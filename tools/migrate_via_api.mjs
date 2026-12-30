/**
 * Push a D1 snapshot into the new backend through the real /api/push route,
 * signed with the migrated device's own secret (no service key needed).
 * Usage: node tools/migrate_via_api.mjs <base-url> <snapshot.json>
 */
import fs from 'node:fs';
import crypto from 'node:crypto';

const BASE = process.argv[2].replace(/\/+$/, '');
const snap = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const dev = snap.devices[0];
const hmac = (s, m) => crypto.createHmac('sha256', s).update(m).digest('hex');
const rand = (n) => crypto.randomBytes(n).toString('hex');

async function call(path, body) {
  const text = JSON.stringify(body);
  const ts = String(Date.now());
  const nonce = rand(8);
  const headers = {
    'content-type': 'application/json',
    'x-device': dev.id, 'x-ts': ts, 'x-nonce': nonce, 'x-sig': hmac(dev.secret, ts + '.' + nonce + '.' + text)
  };
  const r = await fetch(BASE + path, { method: 'POST', headers, body: text });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(path + ' ' + r.status + ' ' + JSON.stringify(j));
  return j;
}

const rows = snap.changes.slice().sort((a, b) => a.seq - b.seq);
let applied = 0, conflicts = 0, last = 0;
for (let i = 0; i < rows.length; i += 200) {
  const batch = rows.slice(i, i + 200).map((r) => ({
    entity: r.entity, entityId: r.entity_id,
    payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload,
    updatedAt: r.updated_at, op: r.op
  }));
  const out = await call('/api/push', { changes: batch });
  applied += out.applied || 0;
  conflicts += (out.conflicts || []).length;
  last = out.seq;
}
console.log(JSON.stringify({ rows: rows.length, applied, conflicts, head_seq: last }));
