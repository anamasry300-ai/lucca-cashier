'use strict';
/**
 * Lucca cashier — sync API on Vercel + Supabase.
 * A literal port of sync/worker.js: same routes, same HMAC device auth,
 * same push/pull semantics. Only the storage engine changed (D1 -> Postgres).
 */
const crypto = require('crypto');

const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const CORS_OK = (process.env.CORS_OK || 'https://lucca-cashier.pages.dev')
  .split(',').map((s) => s.trim()).filter(Boolean);
const MAX_BODY = 3 * 1024 * 1024;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/* ---------------- helpers ---------------- */
function cors(origin) {
  const ok = CORS_OK.indexOf(origin) !== -1;
  return {
    'Access-Control-Allow-Origin': ok ? origin : (CORS_OK[0] || '*'),
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type, x-device, x-ts, x-nonce, x-sig',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}
function json(res, status, data, origin) {
  const body = JSON.stringify(data);
  res.writeHead(status || 200, Object.assign({ 'content-type': 'application/json; charset=utf-8' }, cors(origin)));
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > MAX_BODY) { const e = new Error('too_large'); e.code = 'too_large'; reject(e); req.destroy(); }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
function randHex(n) { return crypto.randomBytes(n).toString('hex'); }
function uid(prefix) { return prefix + '-' + randHex(8); }
function nowIso() { return new Date().toISOString(); }
function code() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  const a = crypto.randomBytes(8);
  for (let i = 0; i < 8; i += 1) s += chars[a[i] % chars.length];
  return s.slice(0, 4) + '-' + s.slice(4);
}
function hmac(secret, msg) {
  return crypto.createHmac('sha256', String(secret)).update(String(msg)).digest('hex');
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
function pbkdf2(pin, saltHex, iterations) {
  return crypto.pbkdf2Sync(String(pin), Buffer.from(String(saltHex), 'hex'), iterations || 100000, 32, 'sha256').toString('hex');
}
// the client takes the hex salt as UTF-8 text, not as bytes — login fails if this differs
function pbkdf2Client(pin, saltHex, iterations) {
  return crypto.pbkdf2Sync(String(pin), String(saltHex), iterations || 100000, 32, 'sha256').toString('hex');
}

/* ---------------- Supabase (PostgREST) ---------------- */
async function sb(path, opts) {
  const o = opts || {};
  const headers = { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, 'content-type': 'application/json' };
  if (o.prefer) headers.Prefer = o.prefer;
  const r = await fetch(SB_URL + '/rest/v1' + path, {
    method: o.method || 'GET',
    headers: headers,
    body: o.body === undefined ? undefined : JSON.stringify(o.body)
  });
  const txt = await r.text();
  let data = null;
  if (txt) { try { data = JSON.parse(txt); } catch (e) { data = txt; } }
  if (!r.ok) { const e = new Error('supabase_' + r.status); e.status = r.status; e.data = data; throw e; }
  return data;
}
async function rpc(name, body) { return sb('/rpc/' + name, { method: 'POST', body: body }); }

/* ---------------- best-effort rate limit (per instance) ---------------- */
const rl = new Map();
function rateLimit(ip, limit) {
  const now = Date.now();
  const rec = rl.get(ip);
  if (!rec || now - rec.t > 60000) { rl.set(ip, { t: now, n: 1 }); return true; }
  rec.n += 1;
  return rec.n <= limit;
}

/* ---------------- device auth (identical to the Worker) ---------------- */
async function deviceAuth(req, bodyText) {
  const devId = req.headers['x-device'];
  const ts = req.headers['x-ts'];
  const nonce = req.headers['x-nonce'];
  const sig = req.headers['x-sig'];
  if (!devId || !ts || !nonce || !sig) return { error: 'missing_auth' };
  if (Math.abs(Date.now() - Number(ts)) > CLOCK_SKEW_MS) return { error: 'stale' };
  const rows = await sb('/devices?id=eq.' + encodeURIComponent(devId) + '&select=*');
  const dev = rows && rows[0];
  if (!dev || dev.revoked) return { error: 'revoked' };
  const expect = hmac(dev.secret, ts + '.' + nonce + '.' + (bodyText || ''));
  if (!safeEqual(expect, sig)) return { error: 'bad_sig' };
  const seen = await sb('/meta', {
    method: 'POST',
    body: { k: 'nonce:' + devId + ':' + nonce, v: String(ts) },
    prefer: 'resolution=ignore-duplicates,return=representation'
  });
  if (!seen || !seen.length) return { error: 'replay' };
  await sb('/devices?id=eq.' + encodeURIComponent(devId), {
    method: 'PATCH', body: { last_seen: nowIso() }, prefer: 'return=minimal'
  });
  return { device: dev };
}

/* ---------------- routes ---------------- */
async function handle(route, req, res) {
  const origin = req.headers.origin || '';
  if (req.method === 'OPTIONS') { res.writeHead(204, cors(origin)); return res.end(); }
  if (origin && CORS_OK.indexOf(origin) === -1) return json(res, 403, { error: 'origin_not_allowed' }, origin);

  const url = new URL(req.url, 'https://' + (req.headers.host || 'localhost'));
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x';

  try {
    if (route === 'health') {
      const rows = await sb('/restaurants?select=id&limit=1000');
      return json(res, 200, { ok: true, restaurants: (rows || []).length }, origin);
    }

    const text = req.method === 'POST' ? await readBody(req) : '';
    if (text.length > MAX_BODY) return json(res, 413, { error: 'too_large', code: 'too_large' }, origin);
    let body = {};
    if (text) { try { body = JSON.parse(text); } catch (e) { return json(res, 400, { error: 'bad_json' }, origin); } }

    /* ---------- first account / first device ---------- */
    if (route === 'setup' && req.method === 'POST') {
      if (!rateLimit(ip, 10)) return json(res, 429, { error: 'too_many', code: 'rate_limited' }, origin);
      const name = String(body.restaurantName || '').trim();
      const user = String(body.username || '').trim().toLowerCase();
      const cred = String(body.password || body.pin || '');
      const isPassword = !!body.password;
      if (!name || !user) return json(res, 400, { error: 'بيانات ناقصة' }, origin);
      if (isPassword && cred.length < 8) return json(res, 400, { error: 'الباسورد لازم ٨ حروف على الأقل' }, origin);
      if (!isPassword && !/^\d{4,8}$/.test(cred)) return json(res, 400, { error: 'كود غير صالح' }, origin);
      const rid = uid('r'); const rc = code();
      const salt = randHex(16); const hash = pbkdf2(cred, salt);
      const userId = uid('u'); const devId = uid('d'); const secret = randHex(32);
      await rpc('setup_restaurant', {
        p_id: rid, p_code: rc, p_name: name,
        p_user_id: userId, p_username: user, p_display: body.displayName || user, p_hash: hash, p_salt: salt,
        p_device_id: devId, p_device_name: body.deviceName || 'جهاز ١', p_secret: secret
      });
      return json(res, 200, { ok: true, restaurantId: rid, restaurantCode: rc, deviceId: devId, deviceSecret: secret, user: { id: userId, username: user, role: 'manager' } }, origin);
    }

    /* ---------- a device joins an existing restaurant ---------- */
    if (route === 'join' && req.method === 'POST') {
      if (!rateLimit(ip, 20)) return json(res, 429, { error: 'too_many', code: 'rate_limited' }, origin);
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      const name = String(body.name || '').trim();
      const pin = String(body.pin || '');
      const legacyCode = String(body.restaurantCode || '').trim().toUpperCase();
      let rest = null; let u = null;

      if (legacyCode) {
        const rr = await sb('/restaurants?code=eq.' + encodeURIComponent(legacyCode) + '&select=*');
        rest = rr && rr[0];
        if (!rest) return json(res, 404, { error: 'كود المطعم غلط', code: 'no_restaurant' }, origin);
      }

      if (password) {
        const row = await rpc('find_user_by_username', { p_restaurant_id: rest ? rest.id : null, p_username: username });
        if (!row) return json(res, 401, { error: 'اليوزر أو الباسورد غلط', code: 'no_user' }, origin);
        if (pbkdf2(password, row.pin_salt) !== row.pin_hash) return json(res, 401, { error: 'اليوزر أو الباسورد غلط', code: 'bad_pin' }, origin);
        u = row;
        const rr = await sb('/restaurants?id=eq.' + encodeURIComponent(row.restaurant_id) + '&select=*');
        rest = rr && rr[0];
      } else {
        if (!name || !pin) return json(res, 400, { error: 'بيانات ناقصة' }, origin);
        if (rest) {
          const uu = await sb('/users?restaurant_id=eq.' + encodeURIComponent(rest.id) + '&username=eq.' + encodeURIComponent(name) + '&active=eq.1&select=*');
          u = uu && uu[0];
          if (u && pbkdf2(pin, u.pin_salt) !== u.pin_hash) return json(res, 401, { error: 'الكود غلط', code: 'bad_pin' }, origin);
        }
        if (!u) {
          // اسم الموظف ممكن يتكرر في أكتر من محل: بنجيب كل المرشحين، ولو أكتر من محل
          // بنطلب كود المحل بدل ما نخمّن — الغلط هنا معناه موظف يدخل على محل تاني.
          const all = await rpc('find_user_change_multi', { p_name: name });
          const live = (all || []).filter((r) => r.op !== 'delete' && r.payload && r.payload.active !== false);
          const restaurants = [...new Set(live.map((r) => r.restaurant_id))];
          if (!restaurants.length) return json(res, 404, { error: 'مفيش حساب بالاسم ده — كلم المدير يضيفك', code: 'no_user' }, origin);
          if (restaurants.length > 1 && !rest) {
            return json(res, 409, {
              error: 'فيه أكتر من محل فيه نفس الاسم — اكتب كود المحل',
              code: 'ambiguous_restaurant', restaurants: restaurants.length
            }, origin);
          }
          const row = live.find((r) => !rest || r.restaurant_id === rest.id);
          if (!row) return json(res, 404, { error: 'مفيش حساب بالاسم ده في المحل ده', code: 'no_user' }, origin);
          const p = row.payload || {};
          if (p.active === false) return json(res, 403, { error: 'الحساب موقوف — كلم المدير', code: 'inactive' }, origin);
          const parts = String(p.pin || '').split('$');
          if (parts.length !== 4 || parts[0] !== 'pbkdf2') return json(res, 404, { error: 'مفيش حساب بالاسم ده — كلم المدير يضيفك', code: 'no_user' }, origin);
          if (Number(parts[1]) > 100000) return json(res, 409, { error: 'الكود قديم — خلي المدير يعمل كود جديد للموظف', code: 'pin_legacy' }, origin);
          const hash2 = pbkdf2Client(pin, parts[2], Number(parts[1]) || 100000);
          if (hash2 !== parts[3]) return json(res, 401, { error: 'الكود غلط', code: 'bad_pin' }, origin);
          const rr = await sb('/restaurants?id=eq.' + encodeURIComponent(row.restaurant_id) + '&select=*');
          rest = rr && rr[0];
          u = { id: p.id, username: p.name, name: p.name, role: p.role || 'cashier' };
        }
      }

      if (!rest || !u) return json(res, 404, { error: 'مفيش حساب مطابق', code: 'no_user' }, origin);
      const devId = uid('d'); const secret = randHex(32);
      await rpc('join_device', { p_restaurant_id: rest.id, p_device_id: devId, p_device_name: body.deviceName || 'جهاز', p_secret: secret });
      return json(res, 200, {
        ok: true, restaurantId: rest.id, restaurantCode: rest.code, restaurantName: rest.name,
        deviceId: devId, deviceSecret: secret,
        user: { id: u.id, username: u.username, name: u.name || u.username, role: u.role }
      }, origin);
    }

    /* ---------- manager moves to username + password ---------- */
    if (route === 'manager-credentials' && req.method === 'POST') {
      const auth = await deviceAuth(req, text);
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!/^[a-z0-9._-]{3,24}$/.test(username)) return json(res, 400, { error: 'يوزر نيم غير صالح' }, origin);
      if (password.length < 8) return json(res, 400, { error: 'الباسورد لازم ٨ حروف على الأقل' }, origin);
      const me = await rpc('manager_of', { p_restaurant_id: auth.device.restaurant_id });
      if (!me) return json(res, 404, { error: 'no_manager' }, origin);
      if (await rpc('username_taken', { p_username: username, p_except_id: me.id })) return json(res, 409, { error: 'اليوزر نيم ده مستخدم بالفعل' }, origin);
      const salt = randHex(16); const hash = pbkdf2(password, salt);
      const out = await rpc('set_manager_credentials', { p_user_id: me.id, p_username: username, p_hash: hash, p_salt: salt });
      return json(res, 200, out, origin);
    }

    /* ---------- from here every call needs a signed device ---------- */
    if (route === 'login' && req.method === 'POST') {
      const auth = await deviceAuth(req, text);
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      const uu = await sb('/users?restaurant_id=eq.' + encodeURIComponent(auth.device.restaurant_id) + '&username=eq.' + encodeURIComponent(String(body.username || '')) + '&active=eq.1&select=*');
      const u = uu && uu[0];
      if (!u) return json(res, 404, { error: 'no_user' }, origin);
      if (pbkdf2(String(body.pin || ''), u.pin_salt) !== u.pin_hash) return json(res, 401, { error: 'bad_pin' }, origin);
      return json(res, 200, { ok: true, user: { id: u.id, username: u.username, name: u.name, role: u.role } }, origin);
    }

    if (route === 'push' && req.method === 'POST') {
      const auth = await deviceAuth(req, text);
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      const changes = Array.isArray(body.changes) ? body.changes : [];
      if (changes.length > 500) return json(res, 413, { error: 'دفعة كبيرة', code: 'batch' }, origin);
      const clean = changes.filter((c) => c && c.entity && c.entityId).map((c) => ({
        entity: c.entity, entityId: c.entityId, payload: c.payload || {},
        updatedAt: c.updatedAt || nowIso(), op: c.op || 'put'
      }));
      const out = await rpc('push_changes', { p_restaurant_id: auth.device.restaurant_id, p_device_id: auth.device.id, p_changes: clean });
      return json(res, 200, { ok: true, applied: out.applied, conflicts: out.conflicts || [], seq: out.seq }, origin);
    }

    if (route === 'pull') {
      const auth = await deviceAuth(req, '');
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      const since = Number(url.searchParams.get('since') || 0);
      const out = await rpc('pull_changes', { p_restaurant_id: auth.device.restaurant_id, p_since: since, p_limit: 1000 });
      // the client JSON.parses every payload, so it goes back as text exactly like D1 did
      const rows = (out.changes || []).map((c) => Object.assign({}, c, { payload: JSON.stringify(c.payload) }));
      return json(res, 200, { ok: true, changes: rows, seq: out.seq }, origin);
    }

    if (route === 'users' && req.method === 'GET') {
      const auth = await deviceAuth(req, '');
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      const rows = await sb('/users?restaurant_id=eq.' + encodeURIComponent(auth.device.restaurant_id) + '&select=id,username,name,role,active,updated_at');
      return json(res, 200, { ok: true, users: rows || [] }, origin);
    }

    if (route === 'users' && req.method === 'POST') {
      const auth = await deviceAuth(req, text);
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      const me = await sb('/users?id=eq.' + encodeURIComponent(String(body.actorId || '')) + '&select=role');
      if (!me || !me[0] || me[0].role !== 'manager') return json(res, 403, { error: 'manager_only' }, origin);
      const salt = randHex(16);
      const hash = pbkdf2(String(body.pin || '1234'), salt);
      const id = body.id || uid('u');
      await rpc('upsert_user', {
        p_id: id, p_restaurant_id: auth.device.restaurant_id,
        p_username: String(body.username || ''), p_name: body.name || '', p_role: body.role || 'cashier',
        p_hash: hash, p_salt: salt, p_active: body.active === 0 ? 0 : 1
      });
      return json(res, 200, { ok: true, id: id }, origin);
    }

    if (route === 'devices') {
      const auth = await deviceAuth(req, '');
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      const rows = await sb('/devices?restaurant_id=eq.' + encodeURIComponent(auth.device.restaurant_id) + '&select=id,name,created_at,last_seen,revoked&order=created_at.asc');
      return json(res, 200, { ok: true, devices: rows || [], current: auth.device.id }, origin);
    }

    if (route === 'devices-revoke' && req.method === 'POST') {
      const auth = await deviceAuth(req, text);
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      await sb('/devices?id=eq.' + encodeURIComponent(String(body.deviceId || '')) + '&restaurant_id=eq.' + encodeURIComponent(auth.device.restaurant_id), {
        method: 'PATCH', body: { revoked: 1 }, prefer: 'return=minimal'
      });
      return json(res, 200, { ok: true }, origin);
    }

    if (route === 'ai' && req.method === 'POST') {
      const auth = await deviceAuth(req, text);
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      return require('./ai').handleAI(req, res, body, auth, json, origin);
    }

    // Batman notifications: the app reads what the watchdog found, and registers
    // its own push endpoint so warnings arrive when the app is closed.
    if (route === 'batman') {
      const op = new URL(req.url, 'https://x').searchParams.get('op') || '';
      if (op === 'notifications' && req.method === 'GET') {
        const auth = await deviceAuth(req, '');
        if (auth.error) return json(res, 401, { error: auth.error }, origin);
        const rows = await sb('/notifications?restaurant_id=eq.' + encodeURIComponent(auth.device.restaurant_id) +
          '&select=id,rule,severity,title,body,action,created_at,read_at&order=created_at.desc&limit=50');
        return json(res, 200, { ok: true, notifications: rows || [] }, origin);
      }
      if (op === 'read' && req.method === 'POST') {
        const auth = await deviceAuth(req, text);
        if (auth.error) return json(res, 401, { error: auth.error }, origin);
        const id = String(body.id || '');
        if (!id) return json(res, 400, { error: 'missing_id' }, origin);
        await sb('/notifications?id=eq.' + encodeURIComponent(id) + '&restaurant_id=eq.' + encodeURIComponent(auth.device.restaurant_id), {
          method: 'PATCH', body: { read_at: nowIso() }, prefer: 'return=minimal'
        });
        return json(res, 200, { ok: true }, origin);
      }
      if (op === 'subscribe' && req.method === 'POST') {
        const auth = await deviceAuth(req, text);
        if (auth.error) return json(res, 401, { error: auth.error }, origin);
        const sub = body.subscription || {};
        const endpoint = String(sub.endpoint || '');
        const keys = sub.keys || {};
        if (!endpoint || !keys.p256dh || !keys.auth) return json(res, 400, { error: 'bad_subscription' }, origin);
        const id = 'sub-' + require('crypto').createHash('sha256').update(endpoint).digest('hex').slice(0, 24);
        await sb('/push_subs?on_conflict=endpoint', {
          method: 'POST',
          body: { id: id, restaurant_id: auth.device.restaurant_id, device_id: auth.device.id, endpoint: endpoint, p256dh: keys.p256dh, auth: keys.auth },
          prefer: 'resolution=merge-duplicates,return=minimal'
        });
        return json(res, 200, { ok: true }, origin);
      }
      return json(res, 404, { error: 'unknown_op' }, origin);
    }

    if (route === 'notifications' && req.method === 'GET') {
      const auth = await deviceAuth(req, '');
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      const rows = await sb('/notifications?restaurant_id=eq.' + encodeURIComponent(auth.device.restaurant_id) +
        '&select=id,rule,severity,title,body,action,created_at,read_at&order=created_at.desc&limit=50');
      return json(res, 200, { ok: true, notifications: rows || [] }, origin);
    }

    if (route === 'notifications-read' && req.method === 'POST') {
      const auth = await deviceAuth(req, text);
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      const id = String(body.id || '');
      if (!id) return json(res, 400, { error: 'missing_id' }, origin);
      await sb('/notifications?id=eq.' + encodeURIComponent(id) + '&restaurant_id=eq.' + encodeURIComponent(auth.device.restaurant_id), {
        method: 'PATCH', body: { read_at: nowIso() }, prefer: 'return=minimal'
      });
      return json(res, 200, { ok: true }, origin);
    }

    if (route === 'push-subscribe' && req.method === 'POST') {
      const auth = await deviceAuth(req, text);
      if (auth.error) return json(res, 401, { error: auth.error }, origin);
      const sub = body.subscription || {};
      const endpoint = String(sub.endpoint || '');
      const keys = sub.keys || {};
      if (!endpoint || !keys.p256dh || !keys.auth) return json(res, 400, { error: 'bad_subscription' }, origin);
      const id = 'sub-' + require('crypto').createHash('sha256').update(endpoint).digest('hex').slice(0, 24);
      await sb('/push_subs?on_conflict=endpoint', {
        method: 'POST',
        body: { id: id, restaurant_id: auth.device.restaurant_id, device_id: auth.device.id, endpoint: endpoint, p256dh: keys.p256dh, auth: keys.auth },
        prefer: 'resolution=merge-duplicates,return=minimal'
      });
      return json(res, 200, { ok: true }, origin);
    }

    return json(res, 404, { error: 'not_found' }, origin);
  } catch (e) {
    console.error('sync_error', e && e.stack || e);
    return json(res, 500, { error: 'server_error', code: 'server_error' }, origin);
  }
}

module.exports = { handle, sb, rpc, json, cors, pbkdf2, pbkdf2Client, hmac, uid, randHex, code, nowIso, safeEqual };
