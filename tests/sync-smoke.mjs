/**
 * Speaks the real client protocol against the new API.
 * Usage: node tests/sync-smoke.mjs https://<deployment>
 * Optional cleanup: SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node tests/sync-smoke.mjs <url> --cleanup
 */
import crypto from 'node:crypto';

const BASE = (process.argv[2] || '').replace(/\/+$/, '');
if (!BASE) { console.error('usage: node tests/sync-smoke.mjs <base-url>'); process.exit(2); }
const CLEAN = process.argv.includes('--cleanup');
const results = [];
const ok = (name, cond, extra) => { results.push([name, !!cond]); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + JSON.stringify(extra) : '')); };

const hex = (b) => Buffer.from(b).toString('hex');
const hmac = (secret, msg) => crypto.createHmac('sha256', secret).update(msg).digest('hex');
const rand = (n) => crypto.randomBytes(n).toString('hex');

let cfg = null;
async function call(path, body, opts = {}) {
  const text = body ? JSON.stringify(body) : '';
  const headers = { 'content-type': 'application/json' };
  if (cfg && !opts.noAuth) {
    const ts = String(Date.now());
    const nonce = opts.nonce || rand(8);
    headers['x-device'] = cfg.deviceId;
    headers['x-ts'] = ts;
    headers['x-nonce'] = nonce;
    headers['x-sig'] = opts.sig || hmac(cfg.deviceSecret, ts + '.' + nonce + '.' + text);
  }
  const res = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers, body: body ? text : undefined });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const stamp = Date.now();
const r = await call('/setup', { restaurantName: 'TEST ' + stamp, username: 'testmgr', displayName: 'Test', password: 'testpass123', deviceName: 'test device 1' }, { noAuth: true });
ok('setup creates a restaurant + device', r.status === 200 && r.data.restaurantId && r.data.deviceSecret, { status: r.status });
if (r.status !== 200) process.exit(1);
cfg = { deviceId: r.data.deviceId, deviceSecret: r.data.deviceSecret };
const rid = r.data.restaurantId;
const code = r.data.restaurantCode;

const order = { id: 'o-test1', deviceId: cfg.deviceId, seq: 1, tableId: 4, status: 'open', total: 120, subtotal: 120, openedAt: new Date().toISOString(), day: new Date().toISOString().slice(0, 10), type: 'table' };
let p = await call('/push', { changes: [{ entity: 'orders', entityId: order.id, payload: order, updatedAt: new Date().toISOString(), op: 'upsert' }] });
ok('push applies an order', p.status === 200 && p.data.applied === 1 && p.data.seq > 0, p.data);

const pay = { id: 'p-test1', orderId: order.id, amount: 120, method: 'cash', day: order.day, paidAt: new Date().toISOString() };
p = await call('/push', { changes: [{ entity: 'payments', entityId: pay.id, payload: pay, updatedAt: new Date().toISOString(), op: 'upsert' }] });
ok('push applies a payment', p.status === 200 && p.data.applied === 1, p.data);
const seqAfterPay = p.data.seq;

p = await call('/push', { changes: [{ entity: 'payments', entityId: pay.id, payload: pay, updatedAt: new Date().toISOString(), op: 'upsert' }] });
ok('a re-sent payment does not create a second row', p.status === 200 && p.data.seq === seqAfterPay, { seq: p.data.seq, was: seqAfterPay });

let g = await call('/pull?since=0');
ok('pull returns rows with payload as text', g.status === 200 && Array.isArray(g.data.changes) && typeof g.data.changes[0].payload === 'string', { n: g.data && g.data.changes && g.data.changes.length });
const parsed = JSON.parse(g.data.changes[0].payload);
ok('pulled payload parses back to the same object', parsed.id === order.id);

g = await call('/pull?since=' + seqAfterPay);
ok('pull since the head returns nothing new', g.status === 200 && g.data.changes.length === 0 && g.data.seq === seqAfterPay, { n: g.data.changes.length });

const ts = String(Date.now()); const nonce = rand(8); const body = JSON.stringify({ changes: [] });
const sig = hmac(cfg.deviceSecret, ts + '.' + nonce + '.' + body);
let res = await fetch(BASE + '/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device': cfg.deviceId, 'x-ts': ts, 'x-nonce': nonce, 'x-sig': sig }, body });
ok('first use of a nonce is accepted', res.status === 200, { status: res.status });
res = await fetch(BASE + '/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device': cfg.deviceId, 'x-ts': ts, 'x-nonce': nonce, 'x-sig': sig }, body });
const replay = await res.json().catch(() => ({}));
ok('the same nonce is refused as a replay', res.status === 401 && replay.error === 'replay', { status: res.status, error: replay.error });

const bad = await call('/push', { changes: [] }, { sig: 'deadbeef' });
ok('a wrong signature is refused', bad.status === 401 && bad.data.error === 'bad_sig', bad.data);

const badLogin = await call('/login', { username: 'testmgr', pin: 'wrong' });
ok('login with a wrong password is refused', badLogin.status === 401 && badLogin.data.error === 'bad_pin', badLogin.data);
const goodLogin = await call('/login', { username: 'testmgr', pin: 'testpass123' });
ok('login with the right password works', goodLogin.status === 200 && goodLogin.data.user.role === 'manager', goodLogin.data);

// second device joins with the manager's credentials, then opens the same table
const j = await call('/join', { username: 'testmgr', password: 'testpass123', deviceName: 'test device 2' }, { noAuth: true });
ok('a second device joins with username + password', j.status === 200 && j.data.deviceId && j.data.deviceId !== cfg.deviceId, { status: j.status });
const cfg2 = { deviceId: j.data.deviceId, deviceSecret: j.data.deviceSecret };
const order2 = { ...order, id: 'o-test2', deviceId: cfg2.deviceId, openedAt: new Date(Date.now() + 1000).toISOString() };
const t2 = String(Date.now()); const n2 = rand(8); const b2 = JSON.stringify({ changes: [{ entity: 'orders', entityId: order2.id, payload: order2, updatedAt: new Date().toISOString(), op: 'upsert' }] });
const r2 = await fetch(BASE + '/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device': cfg2.deviceId, 'x-ts': t2, 'x-nonce': n2, 'x-sig': hmac(cfg2.deviceSecret, t2 + '.' + n2 + '.' + b2) }, body: b2 });
const d2 = await r2.json();
// the first order is fully paid, so the table is free again: this must be accepted
ok('an order on a table whose previous order is paid is accepted', r2.status === 200 && (d2.conflicts || []).length === 0, d2);

// now an unpaid open order, then a second device claims the same table
const unpaid = { ...order, id: 'o-test3', total: 90, status: 'open', openedAt: new Date(Date.now() + 2000).toISOString() };
await call('/push', { changes: [{ entity: 'orders', entityId: unpaid.id, payload: unpaid, updatedAt: new Date().toISOString(), op: 'upsert' }] });
const claim = { ...order, id: 'o-test4', deviceId: cfg2.deviceId, total: 90, openedAt: new Date(Date.now() + 3000).toISOString() };
const t3 = String(Date.now()); const n3 = rand(8); const b3 = JSON.stringify({ changes: [{ entity: 'orders', entityId: claim.id, payload: claim, updatedAt: new Date().toISOString(), op: 'upsert' }] });
const r3 = await fetch(BASE + '/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device': cfg2.deviceId, 'x-ts': t3, 'x-nonce': n3, 'x-sig': hmac(cfg2.deviceSecret, t3 + '.' + n3 + '.' + b3) }, body: b3 });
const d3 = await r3.json();
ok('a second open order on an unpaid table is refused as table_claimed', r3.status === 200 && (d3.conflicts || [])[0] && d3.conflicts[0].type === 'table_claimed', d3.conflicts);

const dev = await call('/devices');
ok('devices lists both devices and names the current one', dev.status === 200 && dev.data.devices.length === 2 && dev.data.current === cfg.deviceId, { n: dev.data.devices && dev.data.devices.length });
const us = await call('/users');
ok('users returns the manager', us.status === 200 && us.data.users.some((u) => u.username === 'testmgr' && u.role === 'manager'));

const badOrigin = await fetch(BASE + '/pull?since=0', { headers: { Origin: 'https://evil.example', 'x-device': cfg.deviceId, 'x-ts': String(Date.now()), 'x-nonce': rand(8), 'x-sig': 'x' } });
ok('an unknown origin is refused', badOrigin.status === 403, { status: badOrigin.status });

const health = await fetch(BASE + '/health');
ok('health answers', health.status === 200);

if (CLEAN && process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY) {
  const res2 = await fetch(process.env.SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1/rpc/wipe_restaurant', {
    method: 'POST',
    headers: { apikey: process.env.SUPABASE_SERVICE_KEY, Authorization: 'Bearer ' + process.env.SUPABASE_SERVICE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ p_restaurant_id: rid })
  });
  ok('test restaurant wiped', res2.ok, { status: res2.status });
}

const failed = results.filter((x) => !x[1]);
console.log('\n' + (failed.length ? 'FAILED: ' + failed.map((f) => f[0]).join(', ') : 'ALL ' + results.length + ' CHECKS PASSED'));
process.exit(failed.length ? 1 : 0);
