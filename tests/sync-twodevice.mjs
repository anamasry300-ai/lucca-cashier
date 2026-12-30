/**
 * Two-device sync test against a real (scratch) Supabase project.
 *
 *   BASE=https://<ref>.supabase.co KEY=<service_role> node tests/sync-twodevice.mjs
 *
 * Proves the push rules that keep two devices honest:
 *  - a newer revision wins
 *  - an older revision arriving late is refused, not applied (last write wins on the row's own timestamp)
 *  - a retry of a row already stored changes nothing
 *  - a second device opening the same table is refused and told to merge
 */
const BASE = (process.env.BASE || '').replace(/\/+$/, '');
const KEY = process.env.KEY || '';
if (!BASE || !KEY) { console.error('BASE and KEY are required'); process.exit(2); }
const H = { apikey: KEY, Authorization: 'Bearer ' + KEY, 'content-type': 'application/json' };

const rpc = async (fn, args) => {
  const r = await fetch(`${BASE}/rest/v1/rpc/${fn}`, { method: 'POST', headers: H, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`${fn} ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r.json();
};

const REST = 'r-test-' + Date.now();
const RUN = Date.now().toString(36);
const A = { id: 'd-a-' + RUN, name: 'laptop', secret: 'secret-a' };
const B = { id: 'd-b-' + RUN, name: 'phone', secret: 'secret-b' };
const order = (rev, total, at) => ({
  id: 'o-' + RUN, deviceId: 'dev', seq: 1, orderNumber: 'L1', tableId: 1, type: 'dine-in', status: 'open',
  openedAt: '2026-12-30T09:00:00.000Z', day: '2026-12-30', cashier: '', subtotal: total, discount: 0,
  total: total, printed: false, updatedAt: at, rev: rev
});
const push = (dev, changes) => rpc('push_changes', { p_restaurant_id: REST, p_device_id: dev.id, p_changes: changes });
const pull = (since) => rpc('pull_changes', { p_restaurant_id: REST, p_since: since || 0, p_limit: 1000 });
const current = async (entity, id) => {
  const rows = (await pull(0)).changes.filter((c) => c.entity === entity && c.entity_id === id);
  return rows.length ? rows[rows.length - 1].payload : null;
};

const results = [];
const check = (name, cond, detail) => { results.push({ name, pass: !!cond, detail }); if (!cond) console.log('FAIL ' + name + ' ' + JSON.stringify(detail)); };

(async () => {
  await rpc('setup_restaurant', {
    p_id: REST, p_code: 'T' + Date.now().toString().slice(-6), p_name: 'test',
    p_user_id: 'u-' + RUN, p_username: 'mgr', p_display: 'mgr', p_hash: 'h', p_salt: 's',
    p_device_id: A.id, p_device_name: A.name, p_secret: A.secret
  });
  await rpc('join_device', { p_restaurant_id: REST, p_device_id: B.id, p_device_name: B.name, p_secret: B.secret });

  // 1. A takes the order
  let r = await push(A, [{ entity: 'orders', entityId: 'o-' + RUN, payload: order(1, 100, '2026-12-30T10:00:00.000Z'), updatedAt: '2026-12-30T10:00:00.000Z' }]);
  check('A opens the order', r.applied === 1 && !r.conflicts.length, r);

  // 2. B adds items, newer revision
  r = await push(B, [{ entity: 'orders', entityId: 'o-' + RUN, payload: order(2, 160, '2026-12-30T10:05:00.000Z'), updatedAt: '2026-12-30T10:05:00.000Z' }]);
  check('B newer revision applied', r.applied === 1, r);
  check('current state is B revision', (await current('orders', 'o-' + RUN)).rev === 2, await current('orders', 'o-' + RUN));

  // 3. A comes back offline with an older revision - must not overwrite B
  r = await push(A, [{ entity: 'orders', entityId: 'o-' + RUN, payload: order(3, 120, '2026-12-30T10:02:00.000Z'), updatedAt: '2026-12-30T10:02:00.000Z' }]);
  check('stale revision refused', r.applied === 0 && r.conflicts.some((c) => c.type === 'stale_revision'), r);
  check('current state still B revision', (await current('orders', 'o-' + RUN)).rev === 2, await current('orders', 'o-' + RUN));

  // 4. B retries the same row (network retry) - nothing changes
  const before = (await pull(0)).changes.length;
  r = await push(B, [{ entity: 'orders', entityId: 'o-' + RUN, payload: order(2, 160, '2026-12-30T10:05:00.000Z'), updatedAt: '2026-12-30T10:05:00.000Z' }]);
  const after = (await pull(0)).changes.length;
  check('retry is a no-op', r.applied === 0 && r.duplicates === 1 && before === after, { r, before, after });

  // 5. payments: same payment pushed twice is stored once
  const pay = { id: 'p-' + RUN, orderId: 'o-' + RUN, orderNumber: 'L1', amount: 100, method: 'cash', day: '2026-12-30', paidAt: '2026-12-30T10:10:00.000Z', updatedAt: '2026-12-30T10:10:00.000Z' };
  r = await push(B, [{ entity: 'payments', entityId: 'p-' + RUN, payload: pay, updatedAt: '2026-12-30T10:10:00.000Z' }]);
  check('payment applied once', r.applied === 1, r);
  r = await push(A, [{ entity: 'payments', entityId: 'p-' + RUN, payload: pay, updatedAt: '2026-12-30T10:10:00.000Z' }]);
  const payRows = (await pull(0)).changes.filter((c) => c.entity === 'payments' && c.entity_id === 'p-' + RUN);
  check('duplicate payment stored once', payRows.length === 1 && r.applied === 0, { r, payRows: payRows.length });

  // 6. two devices open the same table at the same time
  const other = order(1, 50, '2026-12-30T11:00:00.000Z'); other.id = 'o2-' + RUN;
  r = await push(B, [{ entity: 'orders', entityId: 'o2-' + RUN, payload: other, updatedAt: '2026-12-30T11:00:00.000Z' }]);
  check('second open order on the same table refused', r.applied === 0 && r.conflicts.some((c) => c.type === 'table_claimed'), r);

  const passed = results.filter((x) => x.pass).length;
  console.log(JSON.stringify({ restaurant: REST, passed, total: results.length, results }, null, 1));
  process.exit(passed === results.length ? 0 : 1);
})().catch((e) => { console.error('ERROR ' + (e && e.message || e)); process.exit(1); });
