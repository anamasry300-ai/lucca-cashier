/**
 * Lucca Sync Worker — حسابات على السيرفر + مزامنة أوفلاين-أولاً.
 * D1 + HMAC + nonce + rate limit.
 */
const CORS_OK = ['https://lucca-cashier.pages.dev', 'https://anamasry300-ai.github.io'];
const MAX_BODY = 3 * 1024 * 1024;     // 3MB للدفعة الواحدة
const CLOCK_SKEW_MS = 5 * 60 * 1000;  // نافذة ٥ دقائق للتوقيع
const AI_MODEL = '@cf/openai/gpt-oss-20b';        // سريع ورخيص — الأساسي
const AI_MODEL_STRONG = '@cf/openai/gpt-oss-120b'; // للمراجعة لما الأساسي مايفهمش
const AI_DAILY_LIMIT = 300;                        // سقف لكل جهاز في اليوم
const AI_MAX_TEXT = 600;                           // أقصى طول للجملة

function cors(origin) {
  const ok = CORS_OK.indexOf(origin) !== -1;
  return {
    'Access-Control-Allow-Origin': ok ? origin : CORS_OK[0],
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type, x-device, x-ts, x-nonce, x-sig',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}
function j(data, status, origin) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8' }, cors(origin)) });
}
const enc = new TextEncoder();
function b64(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))); }
function hex(buf) { return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''); }
async function sha256(text) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(text))); }
async function pbkdf2(pin, saltHex, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(saltHex.match(/.{2}/g).map((h) => parseInt(h, 16))), iterations: iterations || 100000, hash: 'SHA-256' }, key, 256);
  return hex(bits);
}
// نفس طريقة العميل: الـsalt بتاعه نص hex بيتاخد كـUTF-8 مش كبايتات
async function pbkdf2Client(pin, saltHex, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(String(saltHex)), iterations: iterations || 100000, hash: 'SHA-256' }, key, 256);
  return hex(bits);
}

async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
function randHex(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function uid(prefix) { return prefix + '-' + randHex(8); }
function nowIso() { return new Date().toISOString(); }
function code() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  for (let i = 0; i < 8; i++) s += chars[a[i] % chars.length];
  return s.slice(0, 4) + '-' + s.slice(4);
}

async function rateLimit(ip, limit) {
  const cache = caches.default;
  const key = 'https://rl.local/' + ip;
  const hit = await cache.match(key);
  const n = (hit ? Number(await hit.text()) : 0) + 1;
  await cache.put(key, new Response(String(n), { headers: { 'cache-control': 'max-age=60' } }));
  return n <= limit;
}

async function deviceAuth(request, env, bodyText) {
  const devId = request.headers.get('x-device');
  const ts = request.headers.get('x-ts');
  const nonce = request.headers.get('x-nonce');
  const sig = request.headers.get('x-sig');
  if (!devId || !ts || !nonce || !sig) return { error: 'missing_auth' };
  if (Math.abs(Date.now() - Number(ts)) > CLOCK_SKEW_MS) return { error: 'stale' };
  const dev = await env.DB.prepare('SELECT * FROM devices WHERE id = ?').bind(devId).first();
  if (!dev || dev.revoked) return { error: 'revoked' };
  const expect = await hmac(dev.secret, ts + '.' + nonce + '.' + (bodyText || ''));
  if (expect !== sig) return { error: 'bad_sig' };
  const nk = 'nonce:' + devId + ':' + nonce;
  const seen = await env.DB.prepare('SELECT k FROM meta WHERE k = ?').bind(nk).first();
  if (seen) return { error: 'replay' };
  await env.DB.prepare('INSERT INTO meta (k, v) VALUES (?, ?)').bind(nk, ts).run();
  await env.DB.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').bind(nowIso(), devId).run();
  return { device: dev };
}


// ===================== باتمان: فهم الكلام بموديل لغوي =====================
// الموديل بيقترح JSON بس. مفيش أي كتابة على قاعدة البيانات من هنا.
const AI_SYSTEM_PROMPT = `أنت مساعد كاشير في كافيه مصري. بتفهم كلام المدير بالعامية المصرية وبترجّعه JSON بس، من غير أي كلام قبله أو بعده.

المخطط المسموح (ماتضيفش حقول غيره):
{
  "intent": "purchase" | "sale" | "expense" | "query" | "unknown",
  "query": "sales" | "payment_mix" | "top_products" | "avg_ticket" | "weak_margins" | "low_stock" | "cost" | null,
  "period": "today" | "yesterday" | "week" | "month" | null,
  "purchase": { "supplier": string|null, "items": [{"name": string, "qty": number|null, "unit": "كجم"|"جم"|"لتر"|"مل"|"حبة"|"علبة"|"كيس"|null, "lineTotal": number|null}], "invoiceTotal": number|null } | null,
  "order": { "table": number|null, "action": "open"|"add"|"pay"|null, "method": "cash"|"card"|"transfer"|null, "items": [{"name": string, "qty": number}] } | null,
  "expense": { "category": string|null, "amount": number|null } | null,
  "missing": [string],
  "question": string|null
}

قواعد صارمة:
1) كل الأرقام لاتينية 0-9. حوّل أي رقم عربي (٢، ٥) لرقم لاتيني.
2) "بـ ٨٠٠" أو "بـ ٤٥ جنيه" بعد اسم الصنف = إجمالي البند (lineTotal) مش سعر الوحدة.
3) سعر الوحدة بنحسبه إحنا من (lineTotal ÷ qty) — عمرك ما تحط "unitPrice" في missing ومتسألش عنه.
4) المورد مش شرط: لو مش مذكور سيبه null ومتحطوش في missing.
5) اسأل بس لو فيه نقص حقيقي يمنع التسجيل: اسم الصنف مش مفهوم، أو الكمية ناقصة، أو مفيش أي سعر خالص. سؤال واحد قصير بالعامية المصرية في "question" واسم الحقل في "missing". لو كل حاجة واضحة خلي "question": null و "missing": [].
6) لو الجملة فيها أكتر من صنف وسعر واحد بس في آخرها → ده invoiceTotal.
7) أرقام بالحروف: "اتنين"=2، "تلاتة"=3، "واحد"=1، "نص"=0.5.
8) "حاسب/احسب/ادفع/الحساب" = action "pay". "ضيف/زود/أضف" = "add". غير كده "open".
9) أي كلام فيه رقم طاولة أو طلب أصناف لعميل = intent "sale" وحط البيانات في order. كلمة "purchase" للحاجات اللي بتتشتري من مورد/سوق بس.
10) "intent" لازم يطابق الحقل اللي فيه بيانات: فيه order → sale، فيه purchase → purchase، فيه query → query.
11) لو مش فاهم أو الطلب غامض: intent="unknown" و question يسأل.
12) "كاش ولا فيزا" أو "طرق الدفع" = query "payment_mix" (مش سؤال للمستخدم).
12ب) "أشوف التكلفة" أو "الربح" أو "أنا كسبت كام بعد المصاريف" = query "cost".
13) مصاريف التشغيل زي الكهرباء والمايه والغاز والنت والإيجار والمرتبات والصيانة = intent "expense" وحط النوع في expense.category والمبلغ في expense.amount.
14) لو الجملة تحتمل الاتنين (مصروف ولا مشتريات) ومش واضح: intent "unknown" و "question": "ده مصروف ولا مشتريات؟"
15) ممنوع أي شرح أو نص خارج JSON.`;

const AI_UNITS = ['كجم', 'جم', 'لتر', 'مل', 'حبة', 'علبة', 'كيس'];
const AI_QUERIES = ['sales', 'payment_mix', 'top_products', 'avg_ticket', 'weak_margins', 'low_stock', 'cost'];
const AI_PERIODS = ['today', 'yesterday', 'week', 'month'];

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function strOrNull(v, max) {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t ? t.slice(0, max || 80) : null;
}

/** تحويل مخرجات الموديل لمخطط ثابت — أي حقل برّه المخطط بيتشال. */
function normalizeAI(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const intent = ['purchase', 'sale', 'expense', 'query', 'unknown'].indexOf(obj.intent) !== -1 ? obj.intent : 'unknown';
  const out = {
    intent: intent,
    query: AI_QUERIES.indexOf(obj.query) !== -1 ? obj.query : null,
    period: AI_PERIODS.indexOf(obj.period) !== -1 ? obj.period : null,
    purchase: null,
    order: null,
    expense: null,
    missing: Array.isArray(obj.missing) ? obj.missing.filter((m) => typeof m === 'string').slice(0, 6) : [],
    question: strOrNull(obj.question, 160)
  };
  if (obj.purchase && typeof obj.purchase === 'object') {
    const items = Array.isArray(obj.purchase.items) ? obj.purchase.items.slice(0, 20).map((it) => ({
      name: strOrNull(it && it.name, 60) || '',
      qty: numOrNull(it && it.qty),
      unit: it && AI_UNITS.indexOf(it.unit) !== -1 ? it.unit : null,
      lineTotal: numOrNull(it && it.lineTotal)
    })).filter((it) => it.name) : [];
    out.purchase = {
      supplier: strOrNull(obj.purchase.supplier, 60),
      items: items,
      invoiceTotal: numOrNull(obj.purchase.invoiceTotal)
    };
  }
  if (obj.order && typeof obj.order === 'object') {
    const items = Array.isArray(obj.order.items) ? obj.order.items.slice(0, 30).map((it) => ({
      name: strOrNull(it && it.name, 60) || '',
      qty: numOrNull(it && it.qty) || 1
    })).filter((it) => it.name) : [];
    out.order = {
      table: numOrNull(obj.order.table),
      action: ['open', 'add', 'pay'].indexOf(obj.order.action) !== -1 ? obj.order.action : null,
      method: ['cash', 'card', 'transfer'].indexOf(obj.order.method) !== -1 ? obj.order.method : null,
      items: items
    };
  }
  if (obj.expense && typeof obj.expense === 'object') {
    out.expense = {
      category: strOrNull(obj.expense.category, 40),
      amount: numOrNull(obj.expense.amount)
    };
  }
  return out;
}

function extractJson(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  const t = String(raw);
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { return null; }
}

async function runAI(env, model, userText, examples) {
  const msgs = [{ role: 'system', content: AI_SYSTEM_PROMPT }];
  (examples || []).slice(0, 5).forEach((ex) => {
    const t = strOrNull(ex && ex.text, 160);
    const a = strOrNull(ex && ex.answer, 40);
    if (!t || !a) return;
    msgs.push({ role: 'user', content: t });
    msgs.push({ role: 'assistant', content: JSON.stringify({ intent: a }) });
  });
  msgs.push({ role: 'user', content: userText });
  const res = await env.AI.run(model, {
    messages: msgs,
    temperature: 0.1,
    max_tokens: 700,
    reasoning_effort: 'low'
  });
  const raw = (res && res.response) || (res && res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content) || null;
  return { obj: normalizeAI(extractJson(raw)), raw: typeof raw === 'string' ? raw : JSON.stringify(raw) };
}

/** سقف يومي لكل جهاز — في D1 عشان يعدّي على كل نسخ الـWorker. */
async function aiQuota(env, deviceId) {
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare('SELECT count FROM ai_usage WHERE device_id = ? AND day = ?').bind(deviceId, day).first();
  const used = row ? Number(row.count) : 0;
  if (used >= AI_DAILY_LIMIT) return { ok: false, used: used, day: day };
  await env.DB.prepare('INSERT INTO ai_usage (device_id, day, count) VALUES (?,?,1) ON CONFLICT(device_id, day) DO UPDATE SET count = count + 1').bind(deviceId, day).run();
  return { ok: true, used: used + 1, day: day };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors(origin) });
    const url = new URL(request.url);
    const ip = request.headers.get('CF-Connecting-IP') || 'x';
    // الطلبات لازم تكون من تطبيقنا بس
    if (request.method !== 'OPTIONS' && origin && CORS_OK.indexOf(origin) === -1) {
      return j({ error: 'origin_not_allowed' }, 403, origin);
    }

    try {
      if (url.pathname === '/health') {
        const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM restaurants').first();
        return j({ ok: true, restaurants: r ? r.n : 0 }, 200, origin);
      }

      const text = request.method === 'POST' ? await request.text() : '';
      if (text.length > MAX_BODY) return j({ error: 'too_large', code: 'too_large' }, 413, origin);
      let body = {};
      if (text) { try { body = JSON.parse(text); } catch (e) { return j({ error: 'bad_json' }, 400, origin); } }

      // ---------- إنشاء أول حساب (أول جهاز) ----------
      if (url.pathname === '/setup' && request.method === 'POST') {
        if (!(await rateLimit(ip, 10))) return j({ error: 'too_many', code: 'rate_limited' }, 429, origin);
        const name = String(body.restaurantName || '').trim();
        const user = String(body.username || '').trim().toLowerCase();
        const cred = String(body.password || body.pin || '');
        const isPassword = !!body.password;
        if (!name || !user) return j({ error: 'بيانات ناقصة' }, 400, origin);
        if (isPassword && cred.length < 8) return j({ error: 'الباسورد لازم ٨ حروف على الأقل' }, 400, origin);
        if (!isPassword && !/^\d{4,8}$/.test(cred)) return j({ error: 'كود غير صالح' }, 400, origin);
        const rid = uid('r');
        const rc = code();
        const salt = randHex(16);
        const hash = await pbkdf2(cred, salt);
        const userId = uid('u');
        const devId = uid('d');
        const secret = randHex(32);
        const t = nowIso();
        await env.DB.batch([
          env.DB.prepare('INSERT INTO restaurants (id, code, name, created_at) VALUES (?,?,?,?)').bind(rid, rc, name, t),
          env.DB.prepare('INSERT INTO users (id, restaurant_id, username, name, role, pin_hash, pin_salt, active, updated_at) VALUES (?,?,?,?,?,?,?,1,?)').bind(userId, rid, user, body.displayName || user, 'manager', hash, salt, t),
          env.DB.prepare('INSERT INTO devices (id, restaurant_id, name, secret, created_at, last_seen, revoked) VALUES (?,?,?,?,?,?,0)').bind(devId, rid, body.deviceName || 'جهاز ١', secret, t, t)
        ]);
        return j({ ok: true, restaurantId: rid, restaurantCode: rc, deviceId: devId, deviceSecret: secret, user: { id: userId, username: user, role: 'manager' } }, 200, origin);
      }

      // ---------- فتح جلسة على جهاز جديد (من غير كود مطعم) ----------
      if (url.pathname === '/join' && request.method === 'POST') {
        if (!(await rateLimit(ip, 20))) return j({ error: 'too_many', code: 'rate_limited' }, 429, origin);
        const username = String(body.username || '').trim().toLowerCase();
        const password = String(body.password || '');
        const name = String(body.name || '').trim();
        const pin = String(body.pin || '');
        const legacyCode = String(body.restaurantCode || '').trim().toUpperCase();
        let rest = null;
        let u = null;

        if (legacyCode) {
          // توافق مع النسخ القديمة اللي لسه بتبعت كود المطعم
          rest = await env.DB.prepare('SELECT * FROM restaurants WHERE code = ?').bind(legacyCode).first();
          if (!rest) return j({ error: 'كود المطعم غلط', code: 'no_restaurant' }, 404, origin);
        }

        if (password) {
          // المدير: يوزر نيم + باسورد
          const sqlM = 'SELECT * FROM users WHERE LOWER(username) = ? AND active = 1' + (rest ? ' AND restaurant_id = ?' : '') + ' ORDER BY updated_at DESC LIMIT 1';
          const stM = env.DB.prepare(sqlM);
          const row = rest ? await stM.bind(username, rest.id).first() : await stM.bind(username).first();
          if (!row) return j({ error: 'اليوزر أو الباسورد غلط', code: 'no_user' }, 401, origin);
          const hash = await pbkdf2(password, row.pin_salt);
          if (hash !== row.pin_hash) return j({ error: 'اليوزر أو الباسورد غلط', code: 'bad_pin' }, 401, origin);
          u = row;
          rest = await env.DB.prepare('SELECT * FROM restaurants WHERE id = ?').bind(row.restaurant_id).first();
        } else {
          // الموظف: اسم + كود
          if (!name || !pin) return j({ error: 'بيانات ناقصة' }, 400, origin);
          if (rest) {
            u = await env.DB.prepare('SELECT * FROM users WHERE restaurant_id = ? AND username = ? AND active = 1').bind(rest.id, name).first();
            if (u) {
              const hash = await pbkdf2(pin, u.pin_salt);
              if (hash !== u.pin_hash) return j({ error: 'الكود غلط', code: 'bad_pin' }, 401, origin);
            }
          }
          if (!u) {
            // الموظفين بيتضافوا من الإعدادات وبيوصلوا عبر المزامنة (changes/entity=users)
            const sqlC = "SELECT restaurant_id, op, payload FROM changes WHERE entity = 'users' AND LOWER(json_extract(payload,'$.name')) = LOWER(?)" + (rest ? ' AND restaurant_id = ?' : '') + ' ORDER BY seq DESC LIMIT 1';
            const stC = env.DB.prepare(sqlC);
            const row = rest ? await stC.bind(name, rest.id).first() : await stC.bind(name).first();
            if (!row || row.op === 'delete') return j({ error: 'مفيش حساب بالاسم ده — كلم المدير يضيفك', code: 'no_user' }, 404, origin);
            let p = {};
            try { p = JSON.parse(row.payload) || {}; } catch (e) { p = {}; }
            if (p.active === false) return j({ error: 'الحساب موقوف — كلم المدير', code: 'inactive' }, 403, origin);
            const parts = String(p.pin || '').split('$');
            if (parts.length !== 4 || parts[0] !== 'pbkdf2') return j({ error: 'مفيش حساب بالاسم ده — كلم المدير يضيفك', code: 'no_user' }, 404, origin);
            if (Number(parts[1]) > 100000) return j({ error: 'الكود قديم — خلي المدير يعمل كود جديد للموظف', code: 'pin_legacy' }, 409, origin);
            const hash2 = await pbkdf2Client(pin, parts[2], Number(parts[1]) || 100000);
            if (hash2 !== parts[3]) return j({ error: 'الكود غلط', code: 'bad_pin' }, 401, origin);
            rest = await env.DB.prepare('SELECT * FROM restaurants WHERE id = ?').bind(row.restaurant_id).first();
            u = { id: p.id, username: p.name, name: p.name, role: p.role || 'cashier' };
          }
        }

        if (!rest || !u) return j({ error: 'مفيش حساب مطابق', code: 'no_user' }, 404, origin);
        const devId = uid('d');
        const secret = randHex(32);
        const t = nowIso();
        await env.DB.prepare('INSERT INTO devices (id, restaurant_id, name, secret, created_at, last_seen, revoked) VALUES (?,?,?,?,?,?,0)').bind(devId, rest.id, body.deviceName || 'جهاز', secret, t, t).run();
        return j({ ok: true, restaurantId: rest.id, restaurantCode: rest.code, restaurantName: rest.name, deviceId: devId, deviceSecret: secret, user: { id: u.id, username: u.username, name: u.name || u.username, role: u.role } }, 200, origin);
      }

      // ---------- ترحيل حساب المدير لباسورد ----------
      if (url.pathname === '/manager-credentials' && request.method === 'POST') {
        const auth = await deviceAuth(request, env, text);
        if (auth.error) return j({ error: auth.error }, 401, origin);
        const username = String(body.username || '').trim().toLowerCase();
        const password = String(body.password || '');
        if (!/^[a-z0-9._-]{3,24}$/.test(username)) return j({ error: 'يوزر نيم غير صالح' }, 400, origin);
        if (password.length < 8) return j({ error: 'الباسورد لازم ٨ حروف على الأقل' }, 400, origin);
        const me = await env.DB.prepare("SELECT * FROM users WHERE restaurant_id = ? AND role = 'manager' ORDER BY updated_at LIMIT 1").bind(auth.device.restaurant_id).first();
        if (!me) return j({ error: 'no_manager' }, 404, origin);
        const clash = await env.DB.prepare('SELECT id FROM users WHERE LOWER(username) = ? AND id != ?').bind(username, me.id).first();
        if (clash) return j({ error: 'اليوزر نيم ده مستخدم بالفعل' }, 409, origin);
        const salt = randHex(16);
        const hash = await pbkdf2(password, salt);
        await env.DB.prepare('UPDATE users SET username = ?, pin_hash = ?, pin_salt = ?, updated_at = ? WHERE id = ?').bind(username, hash, salt, nowIso(), me.id).run();
        return j({ ok: true, id: me.id, username: username }, 200, origin);
      }

      // ---------- من هنا لازم توقيع الجهاز ----------
      if (url.pathname === '/login' && request.method === 'POST') {
        const auth = await deviceAuth(request, env, text);
        if (auth.error) return j({ error: auth.error }, 401, origin);
        const u = await env.DB.prepare('SELECT * FROM users WHERE restaurant_id = ? AND username = ? AND active = 1').bind(auth.device.restaurant_id, String(body.username || '')).first();
        if (!u) return j({ error: 'no_user' }, 404, origin);
        const hash = await pbkdf2(String(body.pin || ''), u.pin_salt);
        if (hash !== u.pin_hash) return j({ error: 'bad_pin' }, 401, origin);
        return j({ ok: true, user: { id: u.id, username: u.username, name: u.name, role: u.role } }, 200, origin);
      }

      if (url.pathname === '/push' && request.method === 'POST') {
        const auth = await deviceAuth(request, env, text);
        if (auth.error) return j({ error: auth.error }, 401, origin);
        const changes = Array.isArray(body.changes) ? body.changes : [];
        if (changes.length > 500) return j({ error: 'دفعة كبيرة', code: 'batch' }, 413, origin);
        const stmts = [];
        const conflicts = [];
        for (const c of changes) {
          if (!c || !c.entity || !c.entityId) continue;
          if (c.entity === 'orders' && c.payload && c.payload.tableId && c.payload.status === 'open') {
            const other = await env.DB.prepare(`SELECT o.payload FROM changes o
              WHERE o.restaurant_id = ? AND o.entity = 'orders' AND o.entity_id != ?
                AND json_extract(o.payload, '$.tableId') = ? AND json_extract(o.payload, '$.status') = 'open'
                AND NOT EXISTS (SELECT 1 FROM changes newer WHERE newer.restaurant_id = o.restaurant_id
                  AND newer.entity = 'orders' AND newer.entity_id = o.entity_id AND newer.seq > o.seq)
                AND (COALESCE(json_extract(o.payload, '$.total'), 0) <= 0 OR
                  COALESCE((SELECT SUM(ROUND(json_extract(p.payload, '$.amount') * 100)) FROM changes p
                    WHERE p.restaurant_id = o.restaurant_id AND p.entity = 'payments'
                      AND json_extract(p.payload, '$.orderId') = o.entity_id), 0)
                    < ROUND(json_extract(o.payload, '$.total') * 100))
              ORDER BY o.seq DESC LIMIT 1`).bind(auth.device.restaurant_id, c.entityId, c.payload.tableId).first();
            if (other) {
              const keep = JSON.parse(other.payload);
              conflicts.push({ type: 'table_claimed', tableId: c.payload.tableId, orderId: c.entityId, keepOrderId: keep.id });
              // مفيش أوردر تاني مفتوح على نفس الطاولة — بيترفض ويترجع للدمج
              continue;
            }
          }
          const sql = c.entity === 'payments'
            ? 'INSERT OR IGNORE INTO changes (restaurant_id, entity, entity_id, payload, device_id, updated_at, op) VALUES (?,?,?,?,?,?,?)'
            : 'INSERT INTO changes (restaurant_id, entity, entity_id, payload, device_id, updated_at, op) VALUES (?,?,?,?,?,?,?)';
          stmts.push(env.DB.prepare(sql).bind(auth.device.restaurant_id, c.entity, c.entityId, JSON.stringify(c.payload || {}), auth.device.id, c.updatedAt || nowIso(), c.op || 'put'));
        }
        if (stmts.length) await env.DB.batch(stmts);
        const max = await env.DB.prepare('SELECT MAX(seq) AS s FROM changes WHERE restaurant_id = ?').bind(auth.device.restaurant_id).first();
        return j({ ok: true, applied: stmts.length, conflicts: conflicts, seq: max ? max.s : 0 }, 200, origin);
      }

      if (url.pathname === '/pull') {
        const auth = await deviceAuth(request, env, '');
        if (auth.error) return j({ error: auth.error }, 401, origin);
        const since = Number(url.searchParams.get('since') || 0);
        const rows = await env.DB.prepare('SELECT seq, entity, entity_id, payload, updated_at, op FROM changes WHERE restaurant_id = ? AND seq > ? ORDER BY seq ASC LIMIT 1000').bind(auth.device.restaurant_id, since).all();
        const max = await env.DB.prepare('SELECT MAX(seq) AS s FROM changes WHERE restaurant_id = ?').bind(auth.device.restaurant_id).first();
        return j({ ok: true, changes: rows.results || [], seq: max ? max.s : 0 }, 200, origin);
      }

      // ---------- باتمان: فهم الأمر بالعامية (الموديل بيقترح، والعميل بيسأل قبل أي حفظ) ----------
      if (url.pathname === '/ai' && request.method === 'POST') {
        const auth = await deviceAuth(request, env, text);
        if (auth.error) return j({ error: auth.error }, 401, origin);
        if (!env.AI) return j({ error: 'ai_unavailable' }, 503, origin);
        const q = String(body.text || '').slice(0, AI_MAX_TEXT).trim();
        if (!q) return j({ error: 'empty' }, 400, origin);
        const quota = await aiQuota(env, auth.device.id);
        if (!quota.ok) return j({ error: 'quota', limit: AI_DAILY_LIMIT }, 429, origin);
        const t0 = Date.now();
        let model = AI_MODEL;
        const examples = Array.isArray(body.examples) ? body.examples.slice(0, 5) : [];
        let out;
        try {
          out = await runAI(env, AI_MODEL, q, examples);
        } catch (e) {
          return j({ error: 'ai_failed', detail: String(e && e.message || e).slice(0, 120) }, 502, origin);
        }
        if (!out.obj || out.obj.intent === 'unknown') {
          try {
            const strong = await runAI(env, AI_MODEL_STRONG, q, examples);
            if (strong.obj && (!out.obj || strong.obj.intent !== 'unknown')) { out = strong; model = AI_MODEL_STRONG; }
          } catch (e) { /* الأساسي كفاية */ }
        }
        return j({ ok: true, model: model, ms: Date.now() - t0, used: quota.used, limit: AI_DAILY_LIMIT, result: out.obj, raw: out.obj ? null : String(out.raw || '').slice(0, 200) }, 200, origin);
      }

      if (url.pathname === '/users' && request.method === 'GET') {
        const auth = await deviceAuth(request, env, '');
        if (auth.error) return j({ error: auth.error }, 401, origin);
        const rows = await env.DB.prepare('SELECT id, username, name, role, active, updated_at FROM users WHERE restaurant_id = ?').bind(auth.device.restaurant_id).all();
        return j({ ok: true, users: rows.results || [] }, 200, origin);
      }

      if (url.pathname === '/users' && request.method === 'POST') {
        const auth = await deviceAuth(request, env, text);
        if (auth.error) return j({ error: auth.error }, 401, origin);
        const me = await env.DB.prepare('SELECT role FROM users WHERE id = ?').bind(body.actorId || '').first();
        if (!me || me.role !== 'manager') return j({ error: 'manager_only' }, 403, origin);
        const salt = randHex(16);
        const hash = await pbkdf2(String(body.pin || '1234'), salt);
        const id = body.id || uid('u');
        await env.DB.prepare('INSERT OR REPLACE INTO users (id, restaurant_id, username, name, role, pin_hash, pin_salt, active, updated_at) VALUES (?,?,?,?,?,?,?,?,?)').bind(id, auth.device.restaurant_id, String(body.username || ''), body.name || '', body.role || 'cashier', hash, salt, body.active === 0 ? 0 : 1, nowIso()).run();
        return j({ ok: true, id: id }, 200, origin);
      }

      if (url.pathname === '/devices') {
        const auth = await deviceAuth(request, env, '');
        if (auth.error) return j({ error: auth.error }, 401, origin);
        const rows = await env.DB.prepare('SELECT id, name, created_at, last_seen, revoked FROM devices WHERE restaurant_id = ? ORDER BY created_at').bind(auth.device.restaurant_id).all();
        return j({ ok: true, devices: rows.results || [], current: auth.device.id }, 200, origin);
      }

      if (url.pathname === '/devices/revoke' && request.method === 'POST') {
        const auth = await deviceAuth(request, env, text);
        if (auth.error) return j({ error: auth.error }, 401, origin);
        await env.DB.prepare('UPDATE devices SET revoked = 1 WHERE id = ? AND restaurant_id = ?').bind(String(body.deviceId || ''), auth.device.restaurant_id).run();
        return j({ ok: true }, 200, origin);
      }

      return j({ error: 'not_found' }, 404, origin);
    } catch (e) {
      // التفاصيل بتتسجل عندنا بس — مفيش أي stack أو رسالة داخلية بترجع للعميل
      console.error('sync_error', String(e && e.stack || e));
      return j({ error: 'server_error', code: 'server_error' }, 500, origin);
    }
  }
};
