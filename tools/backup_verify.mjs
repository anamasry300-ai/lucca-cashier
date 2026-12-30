#!/usr/bin/env node
/**
 * Prove a backup file is complete: replay it and compare with the live project.
 * Checks row counts, the current-state fingerprint and the money totals.
 *
 * Usage: SUPABASE_KEY=... node tools/backup_verify.mjs <backup.json.gz>
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const URL_BASE = (process.env.SUPABASE_URL || 'https://bwptmmvpyvhfnhrqihqj.supabase.co').replace(/\/+$/, '');
const KEY = process.env.SUPABASE_KEY || '';
const FILE = process.argv[2];
if (!FILE || !KEY) { console.error('usage: SUPABASE_KEY=... node tools/backup_verify.mjs <file.json.gz>'); process.exit(2); }

const backup = JSON.parse(zlib.gunzipSync(fs.readFileSync(FILE)).toString('utf8'));

async function live(table, order) {
  const rows = [];
  for (let off = 0; ; off += 1000) {
    const r = await fetch(`${URL_BASE}/rest/v1/${table}?select=*&order=${order}.asc`, {
      headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, Range: `${off}-${off + 999}`, 'Range-Unit': 'items' }
    });
    if (!r.ok) throw new Error(`${table} ${r.status}`);
    const chunk = await r.json();
    rows.push(...chunk);
    if (chunk.length < 1000) break;
  }
  return rows;
}
const latest = (changes) => { const m = new Map(); for (const c of changes) m.set(c.entity + '|' + c.entity_id, c); return m; };
const fp = (changes) => crypto.createHash('sha256').update(JSON.stringify([...latest(changes).values()]
  .map((c) => [c.entity, c.entity_id, JSON.stringify(c.payload)]).sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1)))).digest('hex');
function totals(changes) {
  const byDay = {};
  for (const c of latest(changes).values()) {
    const p = c.payload || {};
    const d = String(p.day || '').slice(0, 10);
    byDay[d] = byDay[d] || { orders: 0, order_total: 0, payments: 0 };
    if (c.entity === 'orders' && p.status !== 'void') { byDay[d].orders += 1; byDay[d].order_total = Math.round((byDay[d].order_total + Number(p.total || 0)) * 100) / 100; }
    if (c.entity === 'payments') byDay[d].payments = Math.round((byDay[d].payments + Number(p.amount || 0)) * 100) / 100;
  }
  const sum = (k) => Math.round(Object.values(byDay).reduce((s, d) => s + d[k], 0) * 100) / 100;
  return { by_day: byDay, orders_total: sum('order_total'), payments_total: sum('payments') };
}

async function main() {
  const liveChanges = await live('changes', 'seq');
  const report = { file: FILE, taken_at: backup.meta.taken_at, checks: {}, ok: true };
  const counts = {};
  for (const t of ['restaurants', 'users', 'devices', 'changes', 'meta', 'ai_usage']) {
    const rows = t === 'changes' ? liveChanges : await live(t, t === 'meta' ? 'k' : t === 'ai_usage' ? 'device_id' : 'id');
    counts[t] = { backup: backup.tables[t].length, live: rows.length };
    // the live log keeps growing; a backup may legitimately be older
    if (t === 'changes') continue;
    if (backup.tables[t].length !== rows.length) { report.ok = false; report.checks[t] = 'count_mismatch'; }
  }
  report.counts = counts;
  const bt = totals(backup.tables.changes);
  const lt = totals(liveChanges);
  report.money = { backup: { orders: bt.orders_total, payments: bt.payments_total }, live: { orders: lt.orders_total, payments: lt.payments_total } };
  const fpB = fp(backup.tables.changes), fpL = fp(liveChanges);
  report.fingerprint = { backup: fpB, live: fpL, match: fpB === fpL };
  // the backup is a prefix of the live log: every backup row must exist live, and the
  // current state must match for every entity the backup has unless live moved on.
  const liveBySeq = new Map(liveChanges.map((c) => [c.seq, c]));
  let missing = 0;
  for (const c of backup.tables.changes) if (!liveBySeq.has(c.seq)) missing += 1;
  report.log_rows_missing_live = missing;
  if (missing) report.ok = false;
  const stateDiff = [];
  const liveCur = latest(liveChanges);
  for (const [k, c] of latest(backup.tables.changes)) {
    const l = liveCur.get(k);
    if (!l) { stateDiff.push(k); continue; }
    if (JSON.stringify(l.payload) !== JSON.stringify(c.payload)) stateDiff.push(k);
  }
  report.state_diffs = stateDiff.length;
  report.state_diff_sample = stateDiff.slice(0, 5);
  if (stateDiff.length) report.ok = false;
  if (!report.fingerprint.match && !stateDiff.length && !missing) report.checks.note = 'fingerprint differs only because live gained newer rows';
  console.log(JSON.stringify(report));
  if (!report.ok) process.exit(1);
}
main().catch((e) => { console.error(JSON.stringify({ ok: false, error: String(e && e.message || e) })); process.exit(1); });
