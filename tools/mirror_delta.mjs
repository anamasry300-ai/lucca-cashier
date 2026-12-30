/**
 * Mirror any new rows from the Cloudflare record into the new backend.
 * Read-only on D1. Pushes through the real /api/push, signed as the migrated device.
 * Usage: node tools/mirror_delta.mjs [--dry]
 * Marker file keeps the last D1 seq already copied: /workspace/lucca-backups/d1_last_seq.txt
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const ACC = '2e537e147aedd350be7f98344c3ef240';
const DB = '45335423-77ef-478e-92d6-eac64a9e62a4';
const REST = 'r-4c4af6dcda5fb0ed';
const API = 'https://lucca-cashier.vercel.app';
const BACKUP_DIR = '/workspace/lucca-backups';
const MARKER = path.join(BACKUP_DIR, 'd1_last_seq.txt');
const CF_TOKEN = fs.readFileSync('/home/sandbox/.vault/cloudflare-api-token-a7m3da3wad-worker-d1-2d7963/password', 'utf8').trim();
const snapFile = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith('d1_snapshot_')).sort().pop();
const snap = JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, snapFile), 'utf8'));
const dev = snap.devices[0];
const dry = process.argv.includes('--dry');

const hmac = (s, m) => crypto.createHmac('sha256', s).update(m).digest('hex');
const rand = (n) => crypto.randomBytes(n).toString('hex');

async function d1(sql, params) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACC}/d1/database/${DB}/query`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + CF_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ sql, params: params || [] })
  });
  const j = await r.json();
  if (!j.success) throw new Error('d1 ' + JSON.stringify(j).slice(0, 200));
  return j.result[0].results;
}
async function push(changes) {
  const text = JSON.stringify({ changes });
  const ts = String(Date.now()); const n = rand(8);
  const r = await fetch(API + '/api/push', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device': dev.id, 'x-ts': ts, 'x-nonce': n, 'x-sig': hmac(dev.secret, ts + '.' + n + '.' + text) },
    body: text
  });
  const j = await r.json();
  if (!r.ok) throw new Error('push ' + r.status + ' ' + JSON.stringify(j));
  return j;
}

const marker = fs.existsSync(MARKER) ? Number(fs.readFileSync(MARKER, 'utf8').trim()) : 0;
const rows = await d1('SELECT seq,entity,entity_id,payload,device_id,updated_at,op FROM changes WHERE restaurant_id=? AND seq>? ORDER BY seq', [REST, marker]);
if (!rows.length) {
  console.log(JSON.stringify({ marker, new_rows: 0, pushed: 0 }));
  process.exit(0);
}
if (dry) {
  console.log(JSON.stringify({ marker, new_rows: rows.length, dry: true, last: rows[rows.length - 1].seq }));
  process.exit(0);
}
let pushed = 0, conflicts = 0;
for (let i = 0; i < rows.length; i += 200) {
  const batch = rows.slice(i, i + 200).map((r) => ({
    entity: r.entity, entityId: r.entity_id, payload: JSON.parse(r.payload),
    updatedAt: r.updated_at, op: r.op
  }));
  const out = await push(batch);
  pushed += out.applied || 0;
  conflicts += (out.conflicts || []).length;
}
fs.writeFileSync(MARKER, String(rows[rows.length - 1].seq));
console.log(JSON.stringify({ marker_before: marker, new_rows: rows.length, pushed, conflicts, marker_after: rows[rows.length - 1].seq }));
