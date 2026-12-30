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
// timestamps relative to now: a fixed date can fall in the server's future, and
// the skew guard (correctly) pulls those back to server time
const T0 = Date.now() - 60 * 60 * 1000;
const at = (min) => new Date(T0 + min * 60 * 1000).toISOString();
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
  let r = await push(A, [{ entity: 'orders', entityId: 'o-' + RUN, payload: order(1, 100, at(0)), updatedAt: at(0) }]);
  check('A opens the order', r.applied === 1 && !r.conflicts.length, r);

  // 2. B adds items, newer revision
  r = await push(B, [{ entity: 'orders', entityId: 'o-' + RUN, payload: order(2, 160, at(5)), updatedAt: at(5) }]);
  check('B newer revision applied', r.applied === 1, r);
  check('current state is B revision', (await current('orders', 'o-' + RUN)).rev === 2, await current('orders', 'o-' + RUN));

  // 3. A comes back offline with an older revision - must not overwrite B
  r = await push(A, [{ entity: 'orders', entityId: 'o-' + RUN, payload: order(3, 120, at(2)), updatedAt: at(2) }]);
  check('stale revision refused', r.applied === 0 && r.conflicts.some((c) => c.type === 'stale_revision'), r);
  check('current state still B revision', (await current('orders', 'o-' + RUN)).rev === 2, await current('orders', 'o-' + RUN));

  // 4. B retries the same row (network retry) - nothing changes
  const before = (await pull(0)).changes.length;
  r = await push(B, [{ entity: 'orders', entityId: 'o-' + RUN, payload: order(2, 160, at(5)), updatedAt: at(5) }]);
  const after = (await pull(0)).changes.length;
  check('retry is a no-op', r.applied === 0 && r.duplicates === 1 && before === after, { r, before, after });

  // 5. payments: same payment pushed twice is stored once
  const pay = { id: 'p-' + RUN, orderId: 'o-' + RUN, orderNumber: 'L1', amount: 100, method: 'cash', day: '2026-12-30', paidAt: at(10), updatedAt: at(10) };
  r = await push(B, [{ entity: 'payments', entityId: 'p-' + RUN, payload: pay, updatedAt: at(10) }]);
  check('payment applied once', r.applied === 1, r);
  r = await push(A, [{ entity: 'payments', entityId: 'p-' + RUN, payload: pay, updatedAt: at(10) }]);
  const payRows = (await pull(0)).changes.filter((c) => c.entity === 'payments' && c.entity_id === 'p-' + RUN);
  check('duplicate payment stored once', payRows.length === 1 && r.applied === 0, { r, payRows: payRows.length });

  // 6. two devices open the same table at the same time
  const other = order(1, 50, at(30)); other.id = 'o2-' + RUN;
  r = await push(B, [{ entity: 'orders', entityId: 'o2-' + RUN, payload: other, updatedAt: at(30) }]);
  check('second open order on the same table refused', r.applied === 0 && r.conflicts.some((c) => c.type === 'table_claimed'), r);

  // 7. the same cash payment recorded on two devices offline: one payment in reality
  const pay2 = { id: 'p2-' + RUN, orderId: 'o-' + RUN, orderNumber: 'L1', amount: 100, method: 'cash', day: '2026-12-30', paidAt: at(11), updatedAt: at(11) };
  r = await push(A, [{ entity: 'payments', entityId: 'p2-' + RUN, payload: pay2, updatedAt: at(11) }]);
  check('equivalent payment from a second device refused', r.applied === 0 && r.conflicts.some((c) => c.type === 'duplicate_payment'), r);

  // 8. a device whose clock is two hours ahead must not win forever
  const future = order(9, 300, new Date(Date.now() + 2 * 3600 * 1000).toISOString());
  r = await push(A, [{ entity: 'orders', entityId: 'o-' + RUN, payload: future, updatedAt: new Date(Date.now() + 2 * 3600 * 1000).toISOString() }]);
  check('future timestamp is pulled back to server time', r.skewed === 1 && r.applied === 1, r);
  const afterSkew = await current('orders', 'o-' + RUN);
  const skewAge = Math.abs(Date.now() - new Date(afterSkew.updatedAt).getTime());
  check('skewed row carries server time, not the future', skewAge < 5 * 60 * 1000, { updatedAt: afterSkew.updatedAt });
  // and a normal edit from the other device now wins
  r = await push(B, [{ entity: 'orders', entityId: 'o-' + RUN, payload: order(10, 310, new Date().toISOString()), updatedAt: new Date().toISOString() }]);
  check('a normal edit still wins after a skewed one', r.applied === 1 && (await current('orders', 'o-' + RUN)).rev === 10, r);

  // 9. replay of an offline row across the 1 am business-day boundary keeps its own day
  const lateNight = {
    id: 'o3-' + RUN, deviceId: 'dev', seq: 3, orderNumber: 'L2', tableId: 2, type: 'dine-in', status: 'open',
    openedAt: '2026-12-29T22:30:00.000Z', day: '2026-12-29', cashier: '', subtotal: 20, discount: 0, total: 20,
    printed: false, updatedAt: '2026-12-29T22:30:00.000Z', rev: 1
  };
  r = await push(B, [{ entity: 'orders', entityId: 'o3-' + RUN, payload: lateNight, updatedAt: '2026-12-29T22:30:00.000Z' }]);
  const stored = await current('orders', 'o3-' + RUN);
  check('replayed row keeps the day it was taken on', r.applied === 1 && stored.day === '2026-12-29' && stored.openedAt === '2026-12-29T22:30:00.000Z', stored);

  // 10. a genuine split payment (two halves, minutes apart) must still go through
  const order2 = { ...order(1, 200, at(40)), id: 'o4-' + RUN, orderNumber: 'L4', tableId: 3 };
  const opened = await push(A, [{ entity: 'orders', entityId: 'o4-' + RUN, payload: order2, updatedAt: at(40) }]);
  check('split-payment order opened on its own table', opened.applied === 1, opened);
  const half = (n, when) => ({ id: 'p' + n + '-' + RUN, orderId: 'o4-' + RUN, orderNumber: 'L4', amount: 50, method: 'cash', day: '2026-12-30', paidAt: when, updatedAt: when });
  r = await push(A, [{ entity: 'payments', entityId: 'p1-' + RUN, payload: half(1, at(41)), updatedAt: at(41) }]);
  check('first half of a split payment accepted', r.applied === 1, r);
  r = await push(B, [{ entity: 'payments', entityId: 'p2-' + RUN, payload: half(2, at(43)), updatedAt: at(43) }]);
  check('second half from the other device accepted (it does not overpay)', r.applied === 1 && !r.conflicts.some((c) => c.type === 'duplicate_payment'), r);

  const passed = results.filter((x) => x.pass).length;
  console.log(JSON.stringify({ restaurant: REST, passed, total: results.length, results }, null, 1));
  process.exit(passed === results.length ? 0 : 1);
})().catch((e) => { console.error('ERROR ' + (e && e.message || e)); process.exit(1); });
