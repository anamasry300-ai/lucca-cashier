/**
 * سقف الفاتورة في التقرير:
 * - دفعتين ٨٠ على فاتورة ٨٠ → التقرير ٨٠ + زيادة ٨٠ تحت المراجعة.
 * - دفعتين ٨٠ على فاتورة ١٦٠ → التقرير ١٦٠ بدون زيادة.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('fake-indexeddb/auto');

const ROOT = path.resolve(import.meta.dirname, '..');
const load = (file) => {
  const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
  new Function('window', 'indexedDB', 'IDBKeyRange', 'crypto', 'localStorage', 'navigator', 'document', 'TextEncoder', 'TextDecoder', code)(
    globalThis.window, globalThis.indexedDB, globalThis.IDBKeyRange, globalThis.crypto,
    { getItem: () => null, setItem: () => {}, removeItem: () => {} }, { onLine: true }, undefined, TextEncoder, TextDecoder
  );
};

let S;
before(async () => {
  globalThis.window = globalThis;
  load('menu.js');
  load('db.js');
  window.LuccaAuth = {
    requireLogin: () => ({ userId: 'test', role: 'manager' }),
    requireManager: () => ({ userId: 'test', role: 'manager' }),
    requireSupervisor: () => ({ userId: 'test', role: 'manager' }),
    currentUser: () => ({ userId: 'test', role: 'manager' }),
    role: () => 'manager', isManager: () => true, touch: () => {}, onIdleLock: () => {}
  };
  load('services.js');
  await window.LuccaDB.seedIfEmpty(window.LUCCA_MENU);
  S = window.LuccaServices;
});

async function putPayment(p) {
  await new Promise((res) => {
    const rq = indexedDB.open('lucca_cashier');
    rq.onsuccess = () => {
      const db = rq.result;
      const tx = db.transaction('payments', 'readwrite');
      tx.objectStore('payments').put(p);
      tx.oncomplete = res;
    };
  });
}

async function makeInvoice(table, items) {
  const p = (await S.menu.products()).find((p) => p.name === 'V60');
  assert.equal(p.price, 80);
  const o = await S.order.openForTable(table);
  for (let i = 0; i < items; i++) await S.order.addProduct(o.id, p, null);
  return S.order.get(o.id);
}

const DB = () => window.LuccaDB;
const payment = (order, id, amount, day = order.day) => ({
  id, orderId: order.id, orderNumber: order.orderNumber, method: 'cash', amount,
  paidAt: day + 'T10:00:00.000Z', day, deviceId: id
});

test('two 80 payments on an 80 invoice: 80 counted, 80 held, both retained', async () => {
  const o = await makeInvoice(13, 1);
  await putPayment(payment(o, 'device-a-13', 80));
  await putPayment(payment(o, 'device-b-13', 80));
  const r = await DB().dayReport(o.day);
  assert.equal(r.total, 80);
  assert.equal(r.byMethod.cash, 80);
  assert.equal(r.excessTotal, 80);
  assert.equal(r.excess[0].orderNumber, o.orderNumber);
  assert.equal(r.payments.length, 2);
  assert.equal((await S.report.range(o.day, o.day)).total, 80);
});

test('two 80 payments on a separate 160 invoice: full 160 counted, no hold for that invoice', async () => {
  const o = await makeInvoice(14, 2);
  assert.equal(o.total, 160);
  const before = await DB().dayReport(o.day);
  await putPayment(payment(o, 'device-a-14', 80));
  await putPayment(payment(o, 'device-b-14', 80));
  const after = await DB().dayReport(o.day);
  assert.equal(after.total - before.total, 160);
  assert.equal(after.excessTotal, before.excessTotal);
  assert.equal(after.excess.find((e) => e.orderId === o.id), undefined);
});

test('a later payment cannot reuse the same invoice cap; returning the excess preserves revenue', async () => {
  const o = await makeInvoice(8, 1);
  await putPayment(payment(o, 'prior-payment', 80, '2000-01-01'));
  await putPayment(payment(o, 'duplicate-payment', 80, '2000-01-02'));
  const duplicate = await DB().dayReport('2000-01-02');
  assert.equal(duplicate.total, 0);
  assert.equal(duplicate.excessTotal, 80);
  await putPayment(payment(o, 'excess-return', -80, '2000-01-03'));
  const returned = await DB().dayReport('2000-01-03');
  assert.equal(returned.total, 0);
  assert.equal(returned.excessTotal, 0);
  assert.equal(returned.excessDelta, -80);
});

test('overlapping table visits on two devices warn; sequential visits do not', async () => {
  const day = '2000-02-01';
  const row = (id, tableId, start, end) => ({ id, deviceId: id, tableId, status: 'settled', day,
    openedAt: `${day}T${start}:00.000Z`, settledAt: `${day}T${end}:00.000Z` });
  for (const o of [row('A', 7, '09:00', '10:00'), row('B', 7, '09:30', '10:15'),
    row('C', 9, '09:00', '10:00'), row('D', 9, '10:00', '11:00')]) await DB().applyRemote('orders', o);
  const result = await DB().dayReport(day);
  assert.deepEqual(result.doubleOpened, [{ tableId: 7, devices: 2 }]);
});

test('synced payment rows close a partially paid invoice and a stale order cannot reopen it', async () => {
  const o = await makeInvoice(5, 2);
  await S.order.pay(o.id, 'cash', 80, 80);
  const local = await S.order.get(o.id);
  assert.equal(local.status, 'open');
  const remote = payment(o, 'remote-close-device', 80);
  await DB().applyRemote('payments', remote);
  await DB().applyRemote('orders', { ...local, updatedAt: new Date(Date.now() + 1000).toISOString() });
  await DB().applyRemote('payments', remote);
  await DB().applyRemote('payments', payment(o, 'remote-extra-device', 80));
  const closed = await S.order.get(o.id);
  assert.equal(closed.status, 'settled');
  assert.equal(closed.paidTotal, 160);
  assert.equal(closed.total - closed.paidTotal, 0);
  assert.equal(closed.paymentCount, 3, 'a real excess payment stays in the ledger');
  assert.equal((await S.order.payments(o.id)).length, 3);
  assert.equal(await DB().getOpenOrderForTable(5), null);
  await assert.rejects(() => S.order.pay(o.id, 'cash', 80, 80), /بالكامل/);
  assert.equal((await DB().dayReport(o.day)).excess.find(x => x.orderId === o.id).excess, 80);
});

test('reconciliation preserves both voided and merged orders', async () => {
  for (const [table,status] of [[6,'void'],[4,'merged']]) {
    const o = await makeInvoice(table, 1);
    await DB().applyRemote('orders', { ...o, status });
    await DB().applyRemote('payments', payment(o, 'remote-' + status, 80));
    const after = await S.order.get(o.id);
    assert.equal(after.status, status);
    assert.equal(after.paidTotal, o.paidTotal);
  }
});
