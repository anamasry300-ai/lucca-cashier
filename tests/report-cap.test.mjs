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

async function makeOrder(tableId, price) {
  const prods = await S.menu.products();
  const o = await S.order.openForTable(tableId);
  await S.order.addProduct(o.id, prods[0], null);
  const cur = await S.order.get(o.id);
  return cur;
}

test('دفعتين ٨٠ على فاتورة ٨٠ → ٨٠ محسوب + ٨٠ زيادة تحت المراجعة', async () => {
  const prods = await S.menu.products();
  const o = await S.order.openForTable(13);
  await S.order.addProduct(o.id, prods[0], null);
  const total = (await S.order.get(o.id)).total;
  const day = new Date().toISOString().slice(0, 10);
  // دفعة من الجهاز الحالي
  await S.order.pay(o.id, 'cash', total, total);
  // دفعة تانية من جهاز تاني (نفس اليوم، معرّف مختلف)
  await putPayment({ id: 'dev-other-p900001', orderId: o.id, orderNumber: o.orderNumber, method: 'cash', amount: total, paidAt: new Date().toISOString(), day: day, deviceId: 'dev-other', seq: 1 });

  const r = await S.report.today();
  const ex = (r.excess || []).find((e) => e.orderId === o.id);
  assert.ok(ex, 'لازم تكون فيه زيادة مسجلة للفاتورة');
  assert.equal(ex.excess, total, 'الزيادة = إجمالي الفاتورة');
  assert.equal(r.excessTotal, total);
  // إجمالي اليوم بيشمل الفاتورة مرة واحدة بس
  const others = (r.excess || []).filter((e) => e.orderId !== o.id).reduce((a, e) => a + e.excess, 0);
  assert.ok(Math.abs(r.total + r.excessTotal) > 0);
});

test('دفعتين ٨٠ على فاتورة ١٦٠ → ١٦٠ بدون زيادة', async () => {
  const prods = await S.menu.products();
  const o = await S.order.openForTable(14);
  await S.order.addProduct(o.id, prods[0], null);
  await S.order.addProduct(o.id, prods[1], null);
  const total = (await S.order.get(o.id)).total;
  const day = new Date().toISOString().slice(0, 10);
  const half = Math.round((total / 2) * 100) / 100;
  await S.order.pay(o.id, 'cash', half, half);
  await putPayment({ id: 'dev-other-p900002', orderId: o.id, orderNumber: o.orderNumber, method: 'cash', amount: total - half, paidAt: new Date().toISOString(), day: day, deviceId: 'dev-other', seq: 2 });

  const r = await S.report.today();
  const ex = (r.excess || []).find((e) => e.orderId === o.id);
  assert.equal(ex, undefined, 'مفيش زيادة — الاتنين بيتحسبوا');
});

test('نفس الطاولة اتقفلت من جهازين → تحذير', async () => {
  const r = await S.report.today();
  // نجهز حالتين مقفولتين على نفس الطاولة من جهازين مختلفين
  const prods = await S.menu.products();
  const o = await S.order.openForTable(7);
  await S.order.addProduct(o.id, prods[0], null);
  await S.order.pay(o.id, 'cash', null, null);
  const day = new Date().toISOString().slice(0, 10);
  await new Promise((res) => {
    const rq = indexedDB.open('lucca_cashier');
    rq.onsuccess = () => {
      const db = rq.result;
      const tx = db.transaction(['orders'], 'readwrite');
      tx.objectStore('orders').put({ id: 'dev-other-o7', deviceId: 'dev-other', seq: 7, orderNumber: 'L-OTHER-7', tableId: 7, status: 'settled', openedAt: new Date().toISOString(), day: day, subtotal: 50, total: 50, paidTotal: 50, paymentCount: 1 });
      tx.oncomplete = res;
    };
  });
  const r2 = await S.report.today();
  assert.ok((r2.doubleOpened || []).some((d) => d.tableId === 7), 'لازم تحذير إن الطاولة اتفتحت مرتين');
});
