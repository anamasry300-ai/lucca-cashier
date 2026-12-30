#!/usr/bin/env node
/**
 * Full backup of the Lucca cashier Supabase project.
 *
 * Writes one self-contained .json.gz: every row of every table, the schema
 * (so the file can rebuild a project without the repo), row counts, money
 * totals and a state fingerprint.
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_KEY=... node tools/backup_export.mjs [outDir]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const URL_BASE = (process.env.SUPABASE_URL || 'https://bwptmmvpyvhfnhrqihqj.supabase.co').replace(/\/+$/, '');
const KEY = process.env.SUPABASE_KEY || '';
const OUT = process.argv[2] || '/workspace/lucca-backups/supabase';
const TABLES = [
  { name: 'restaurants', order: 'id' },
  { name: 'users', order: 'id' },
  { name: 'devices', order: 'id' },
  { name: 'changes', order: 'seq' },
  { name: 'meta', order: 'k' },
  { name: 'ai_usage', order: 'device_id' }
];

if (!KEY) { console.error('SUPABASE_KEY missing'); process.exit(2); }

async function page(table, order, offset) {
  const url = `${URL_BASE}/rest/v1/${table}?select=*&order=${order}.asc`;
  const r = await fetch(url, {
    headers: {
      apikey: KEY, Authorization: 'Bearer ' + KEY,
      Range: `${offset}-${offset + 999}`, 'Range-Unit': 'items'
    }
  });
  if (!r.ok) throw new Error(`${table} ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

async function dumpTable(t) {
  const rows = [];
  for (let off = 0; ; off += 1000) {
    const chunk = await page(t.name, t.order, off);
    rows.push(...chunk);
    if (chunk.length < 1000) break;
  }
  return rows;
}

function latestState(changes) {
  const m = new Map();
  for (const c of changes) m.set(c.entity + '|' + c.entity_id, c);
  return m;
}

function totals(changes) {
  const cur = latestState(changes);
  const byDay = {};
  const add = (d, k, v) => {
    byDay[d] = byDay[d] || { orders: 0, order_total: 0, payments: 0 };
    byDay[d][k] = Math.round((byDay[d][k] + v) * 100) / 100;
  };
  for (const c of cur.values()) {
    const p = c.payload || {};
    if (c.entity === 'orders') {
      if (p.status === 'void') continue;
      const d = String(p.day || '').slice(0, 10);
      byDay[d] = byDay[d] || { orders: 0, order_total: 0, payments: 0 };
      byDay[d].orders += 1;
      add(d, 'order_total', Number(p.total || 0));
    } else if (c.entity === 'payments') {
      const d = String(p.day || '').slice(0, 10);
      add(d, 'payments', Number(p.amount || 0));
    }
  }
  const sum = (k) => Math.round(Object.values(byDay).reduce((s, d) => s + d[k], 0) * 100) / 100;
  return { by_day: byDay, orders_total: sum('order_total'), payments_total: sum('payments') };
}

function fingerprint(changes) {
  const cur = latestState(changes);
  const rows = [...cur.values()]
    .map((c) => [c.entity, c.entity_id, JSON.stringify(c.payload)])
    .sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1));
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

async function main() {
  const takenAt = new Date().toISOString();
  const tables = {};
  for (const t of TABLES) tables[t.name] = await dumpTable(t);
  const schemaPath = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'supabase', 'schema.sql');
  const schemaSql = fs.existsSync(schemaPath) ? fs.readFileSync(schemaPath, 'utf8') : null;
  const counts = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length]));
  const payload = {
    meta: {
      taken_at: takenAt, project_url: URL_BASE, app: 'lucca-cashier',
      schema_sha256: schemaSql ? crypto.createHash('sha256').update(schemaSql).digest('hex') : null,
      format: 1
    },
    schema_sql: schemaSql,
    counts,
    totals: totals(tables.changes || []),
    state_fingerprint: fingerprint(tables.changes || []),
    tables
  };
  const raw = JSON.stringify(payload);
  const sha = crypto.createHash('sha256').update(raw).digest('hex');
  fs.mkdirSync(OUT, { recursive: true });
  const stamp = takenAt.replace(/[:.]/g, '').slice(0, 15) + 'Z';
  const file = path.join(OUT, `supabase_${stamp}.json.gz`);
  fs.writeFileSync(file, zlib.gzipSync(Buffer.from(raw), { level: 9 }));
  const manifest = { file, taken_at: takenAt, sha256: sha, bytes: raw.length, counts, totals: payload.totals, state_fingerprint: payload.state_fingerprint };
  fs.writeFileSync(path.join(OUT, `manifest_${stamp}.json`), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify({ ok: true, file, sha256: sha, counts, orders_total: payload.totals.orders_total, payments_total: payload.totals.payments_total }));
}

main().catch((e) => { console.error(JSON.stringify({ ok: false, error: String(e && e.message || e) })); process.exit(1); });
