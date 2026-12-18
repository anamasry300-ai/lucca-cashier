/**
 * اختبارات منطق الكاشير الحقيقي: الفلوس، الدفع الجزئي، الاسترداد، المخزون.
 * بتشغّل db.js و services.js الحقيقيين على IndexedDB وهمي (fake-indexeddb).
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
    { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    { onLine: true, serviceWorker: undefined }, undefined, TextEncoder, TextDecoder
  );
};

before(async () => {
  globalThis.window = globalThis;
  load('menu.js');
  load('db.js');
  // بديل مبسّط لنظام الدخول: الاختبارات دي بتقيس منطق الكاشير نفسه مش الصلاحيات
  window.LuccaAuth = {
    requireLogin: () => ({ userId: 'test', name: 'مدير الاختبار', role: 'manager' }),
    requireManager: () => ({ userId: 'test', name: 'مدير الاختبار', role: 'manager' }),
    currentUser: () => ({ userId: 'test', name: 'مدير الاختبار', role: 'manager' }),
    role: () => 'manager',
    isManager: () => true,
    touch: () => {},
    onIdleLock: () => {}
  };
  load('services.js');
  await window.LuccaDB.seedIfEmpty(window.LUCCA_MENU);
});

test('المنيو الحقيقي موجود والأسعار أرقام', async () => {
  const cats = window.LUCCA_MENU;
  const items = (cats || []).flatMap((c) => c.items || []);
  assert.ok(items.length > 100, 'المنيو لازم يكون فيه ١٠٠+ صنف، الموجود: ' + items.length);
  for (const p of items) {
    assert.equal(typeof p.price, 'number');
    assert.ok(p.price > 0, 'سعر غير صالح: ' + p.name);
  }
  const db = await window.LuccaServices.menu.products();
  assert.equal(db.length, items.length, 'عدد الأصناف في القاعدة لازم يساوي المنيو');
});

test('فتح أوردر + إضافة بنود + الإجمالي صح', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const p1 = prods[0];
  const p2 = prods[1];
  const o = await S.order.openForTable(2);
  await S.order.addProduct(o.id, p1, null);
  await S.order.addProduct(o.id, p2, null);
  await S.order.addProduct(o.id, p1, null);
  const fresh = await S.order.get(o.id);
  assert.equal(fresh.total, p1.price * 2 + p2.price);
  assert.equal(fresh.items.length, 3);
});

test('الدفع الجزئي: الباقي والمدفوع مضبوطين', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForTable(3);
  await S.order.addProduct(o.id, prods[0], null);
  const total = (await S.order.get(o.id)).total;
  const part = Math.floor(total / 2);
  await S.order.pay(o.id, 'cash', part, null);
  let cur = await S.order.get(o.id);
  assert.equal(cur.status, 'open', 'الأوردر يفضل مفتوح بعد دفعة جزئية');
  assert.equal(cur.paidTotal, part);
  await S.order.pay(o.id, 'card', total - part, null);
  cur = await S.order.get(o.id);
  assert.equal(cur.status, 'settled');
  assert.equal(cur.paidTotal, total);
});

test('الاسترداد: بيرجّع المبلغ ويسجل حركة', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForTable(4);
  await S.order.addProduct(o.id, prods[0], null);
  const total = (await S.order.get(o.id)).total;
  await S.order.pay(o.id, 'cash', total, null);
  const refund = await S.order.refund(o.id, total, 'cash', 'تجربة استرداد');
  assert.equal(refund.payment.amount, -total, 'قيمة الاسترداد سالبة بقيمة المدفوع');
  assert.equal(refund.refunded, total);
  const after = await S.order.get(o.id);
  assert.equal(after.status, 'refunded');
  const pays = await S.order.payments(o.id);
  const sum = pays.reduce((a, p) => a + p.amount, 0);
  assert.ok(Math.abs(sum) < 0.001, 'صافي المدفوعات بعد الاسترداد لازم يكون صفر، طلع: ' + sum);
});

test('المخزون: بيع بيخصم من المكوّنات', async () => {
  const S = window.LuccaServices;
  const ing = await S.inventory.save({ name: 'بن تجربة', unit: 'كجم', cost: 400, minStock: 1 });
  await S.inventory.adjust(ing.id, 10, 'رصيد افتتاحي');
  const prods = await S.menu.products();
  const prod = prods[0];
  await S.cost.setRecipe(prod.id, [{ ingredientId: ing.id, qty: 0.02 }]);
  const o = await S.order.openForTable(6);
  await S.order.addProduct(o.id, prod, null);
  await S.order.pay(o.id, 'cash', null, null);
  const after = (await S.inventory.list()).find((i) => i.id === ing.id);
  assert.ok(after.stock < 10, 'المخزون لازم يقل بعد البيع');
  assert.ok(Math.abs(after.stock - 9.98) < 0.001, 'الخصم لازم يكون ٠.٠٢ كجم');
});
