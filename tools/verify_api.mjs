/** Compare a D1 snapshot with what the new API actually serves. */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createHash } from 'node:crypto';

const BASE = process.argv[2].replace(/\/+$/, '');
const snap = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const dev = snap.devices[0];
const hmac = (s, m) => crypto.createHmac('sha256', s).update(m).digest('hex');
const rand = (n) => crypto.randomBytes(n).toString('hex');

async function pull(since) {
  const ts = String(Date.now()); const nonce = rand(8);
  const r = await fetch(BASE + '/api/pull?since=' + since, { headers: { 'x-device': dev.id, 'x-ts': ts, 'x-nonce': nonce, 'x-sig': hmac(dev.secret, ts + '.' + nonce + '.') } });
  if (!r.ok) throw new Error('pull ' + r.status + ' ' + await r.text());
  return r.json();
}
let rows = [], last = 0;
for (;;) {
  const j = await pull(last);
  rows = rows.concat(j.changes || []);
  if (!j.changes || j.changes.length < 1000) { last = j.seq; break; }
  last = j.changes[j.changes.length - 1].seq;
}
const summarize = (list) => {
  const latest = new Map();
  for (const r of list) latest.set(r.entity + '|' + r.entity_id, r);
  const pay = [...latest.values()].filter((r) => r.entity === 'payments').map((r) => r.payload);
  const ord = [...latest.values()].filter((r) => r.entity === 'orders').map((r) => r.payload);
  const day = {};
  for (const o of ord) { const d = String(o.day || '').slice(0, 10); day[d] = day[d] || { orders: 0, payments: 0, order_total: 0 }; day[d].orders++; day[d].order_total = Math.round((day[d].order_total + Number(o.total || 0)) * 100) / 100; }
  for (const p of pay) { const d = String(p.day || '').slice(0, 10); day[d] = day[d] || { orders: 0, payments: 0, order_total: 0 }; day[d].payments = Math.round((day[d].payments + Number(p.amount || 0)) * 100) / 100; }
  const fp = createHash('sha256').update(JSON.stringify([...latest.values()].sort((a, b) => a.seq - b.seq).map((r) => [r.entity, r.entity_id, JSON.stringify(r.payload, Object.keys(r.payload || {}).sort())]))).digest('hex');
  return {
    rows: list.length, payments: pay.length, payments_sum: Math.round(pay.reduce((s, p) => s + Number(p.amount || 0), 0) * 100) / 100,
    orders: ord.length, orders_sum: Math.round(ord.reduce((s, o) => s + Number(o.total || 0), 0) * 100) / 100,
    statuses: ord.reduce((m, o) => { m[o.status] = (m[o.status] || 0) + 1; return m; }, {}),
    day, fp
  };
};
const want = summarize(snap.changes.map((r) => ({ ...r, payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload })));
const got = summarize(rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) })));
const keys = ['rows', 'payments', 'payments_sum', 'orders', 'orders_sum'];
let ok = true;
for (const k of keys) { const good = want[k] === got[k]; ok = ok && good; console.log((good ? 'PASS ' : 'FAIL ') + k + ': ' + want[k] + (good ? '' : '  !=  ' + got[k])); }
const st = JSON.stringify(want.statuses) === JSON.stringify(got.statuses);
ok = ok && st; console.log((st ? 'PASS ' : 'FAIL ') + 'statuses: ' + JSON.stringify(want.statuses) + (st ? '' : ' != ' + JSON.stringify(got.statuses)));
let dayDiff = 0;
for (const d of new Set([...Object.keys(want.day), ...Object.keys(got.day)])) {
  const a = want.day[d] || {}, b = got.day[d] || {};
  if (a.orders !== b.orders || a.payments !== b.payments || Math.abs((a.order_total || 0) - (b.order_total || 0)) > 0.001) { dayDiff++; console.log('DAY DIFF ' + d + ' ' + JSON.stringify(a) + ' vs ' + JSON.stringify(b)); }
}
console.log((dayDiff ? 'FAIL ' : 'PASS ') + 'per-day totals (' + Object.keys(want.day).length + ' days)');
console.log('head seq ' + last);
console.log('RESULT ' + (ok && !dayDiff ? 'PASS' : 'FAIL'));
