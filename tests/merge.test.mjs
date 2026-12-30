/**
 * سيناريو الجهازين: نفس الطاولة، أوردرين، دمج، ودفعتين مختلفتين.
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

let S, DB;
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
  DB = window.LuccaDB;
  await DB.seedIfEmpty(window.LUCCA_MENU);
  S = window.LuccaServices;
});

test('دمج أوردرين على نفس الطاولة: ٨٠ + ٨٠ = ١٦٠ ومفيش بند تايه', async () => {
  const prods = await S.menu.products();
  const p1 = prods[0];
  const p2 = prods[1];
  const a = await S.order.openForTable(9);
  await S.order.addProduct(a.id, p1, null);
  // جهاز تاني: أوردر تاني على نفس الطاولة (بنحاكيه بإضافة أوردر بمعرّف مختلف)
  const bId = 'dev-other-000001';
  const now = new Date().toISOString();
  await new Promise((res) => {
    const rq = indexedDB.open('lucca_cashier');
    rq.onsuccess = () => {
      const db = rq.result;
      const tx = db.transaction(['orders', 'order_items'], 'readwrite');
      tx.objectStore('orders').put({ id: bId, deviceId: 'dev-other', seq: 1, orderNumber: 'L-OTHER-1', tableId: 9, status: 'open', openedAt: now, day: now.slice(0, 10), subtotal: p2.price, total: p2.price, paidTotal: 0, paymentCount: 0, items: [] });
      tx.objectStore('order_items').put({ id: 'it-b-1', orderId: bId, productId: p2.id, name: p2.name, price: p2.price, qty: 1, addedAt: now });
      tx.oncomplete = res;
    };
  });

  const res = await S.order.merge(a.id, bId);
  const keep = await S.order.get(a.id);
  const drop = await S.order.get(bId);
  const expected = p1.price + p2.price;

  assert.equal(res.moved, 1);
  assert.equal(keep.items.length, 2, 'البنود لازم تكون ٢');
  assert.equal(keep.total, expected, 'الإجمالي لازم يكون ' + expected + ' مش ' + keep.total);
  assert.equal(drop.status, 'merged');
  assert.equal(drop.items.length, 0, 'الأوردر المدموج لازم يبقى فاضي');
  // مفيش بند معلق على أوردر مش موجود
  const allItems = await new Promise((res2) => {
    const rq = indexedDB.open('lucca_cashier');
    rq.onsuccess = () => {
      const tx = rq.result.transaction('order_items', 'readonly');
      const g = tx.objectStore('order_items').getAll();
      g.onsuccess = () => res2(g.result);
    };
  });
  const ids = new Set([a.id, bId]);
  allItems.forEach((it) => {
    if (it.mergedFrom || ids.has(it.orderId)) assert.ok(ids.has(it.orderId), 'بند معلق على أوردر مش موجود: ' + it.orderId);
  });
});

test('دفعتين بنفس المبلغ وبنفس الثانية — الاتنين بيتحسبوا', async () => {
  const prods = await S.menu.products();
  const o = await S.order.openForTable(4);
  await S.order.addProduct(o.id, prods[0], null);
  await S.order.addProduct(o.id, prods[0], null);
  const total = (await S.order.get(o.id)).total;
  const half = Math.round((total / 2) * 100) / 100;
  await S.order.pay(o.id, 'cash', half, half);
  await S.order.pay(o.id, 'cash', half, half);
  const after = await S.order.get(o.id);
  const pays = await S.order.payments(o.id);
  assert.equal(pays.length, 2, 'لازم تكون دفعتين');
  assert.equal(after.status, 'settled');
  assert.equal(after.paidTotal, total);
  assert.equal(new Set(pays.map((p) => p.id)).size, 2, 'كل دفعة ليها معرّف مختلف');
});

test('٨٠ فاتورة ودفع ١٠٠ كاش → الباقي ٢٠', async () => {
  const prods = await S.menu.products();
  const o = await S.order.openForTable(2);
  await S.order.addProduct(o.id, prods[0], null);
  const total = (await S.order.get(o.id)).total;
  const res = await S.order.pay(o.id, 'cash', total, total + 20);
  assert.equal(res.payment.change, 20, 'الباقي لازم يتسجل ٢٠');
  assert.equal(res.payment.amount, total);
  const after = await S.order.get(o.id);
  assert.equal(after.status, 'settled');
  assert.equal(after.change, 20);
});

test('الخصم بعد دفع جزئي مينزّلش الإجمالي تحت المدفوع', async () => {
  const prods = await S.menu.products();
  const o = await S.order.openForTable(3);
  await S.order.addProduct(o.id, prods[0], null);
  const total = (await S.order.get(o.id)).total;
  await S.order.pay(o.id, 'cash', Math.round(total / 2), null);
  await assert.rejects(() => S.order.setDiscount(o.id, total), /أكبر من المسموح/);
});
