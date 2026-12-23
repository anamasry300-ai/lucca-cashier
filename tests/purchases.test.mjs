/**
 * اختبار المشتريات والموردين:
 * - سعر الوحدة = إجمالي البند ÷ الكمية (ويتخزن مع البند)
 * - نقدي: المدفوع = الإجمالي، والمتبقي صفر
 * - آجل: متبقي + تاريخ استحقاق + دفعة جزئية
 * - متوسط التكلفة المتحرك بيتحدّث بسعر الوحدة الفعلي
 * - ممنوع دفعة أكبر من المتبقي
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
    { onLine: true }, undefined, TextEncoder, TextDecoder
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

test('فاتورة نقدي: سعر الوحدة من إجمالي البند ÷ الكمية', async () => {
  const beans = await S.inventory.save({ name: 'بن شراء', unit: 'كجم', cost: 300, minStock: 1 });
  const sup = await S.suppliers.save({ name: 'مورد البن', phone: '01001234567' });
  const inv = await S.purchases.create({
    supplierId: sup.id, invoiceNo: 'A-1', payType: 'cash',
    items: [{ ingredientId: beans.id, qty: 10, unitCost: 380 }]
  });
  assert.equal(inv.payType, 'cash');
  assert.equal(inv.total, 3800);
  assert.equal(inv.paid, 3800);
  assert.equal(inv.due, undefined); // المتبقي محسوب في الملخص
  assert.equal(inv.items[0].unitPrice, 380);
  // متوسط التكلفة: رصيد صفر + 10×380 = 380
  const ings = await S.inventory.list();
  const b = ings.find((x) => x.id === beans.id);
  assert.equal(b.cost, 380);
  assert.equal(b.stock, 10);
  assert.equal(b.lastCost, 380);
});

test('خصم على البند: سعر الوحدة الفعلي هو اللي بيتخزن وبيتوسط', async () => {
  const milk = await S.inventory.save({ name: 'لبن شراء', unit: 'لتر', cost: 25, minStock: 1 });
  // 20 لتر بـ 500 بدل 600 (خصم 100) → سعر الوحدة 25
  const inv = await S.purchases.create({
    payType: 'cash',
    items: [{ ingredientId: milk.id, qty: 20, unitCost: 30, lineTotal: 500 }]
  });
  assert.equal(inv.total, 500);
  assert.equal(inv.items[0].unitPrice, 25);
  const ings = await S.inventory.list();
  const m = ings.find((x) => x.id === milk.id);
  assert.equal(m.cost, 25);
});

test('فاتورة آجلة: متبقي + دفعة جزئية + رصيد المورد', async () => {
  const sugar = await S.inventory.save({ name: 'سكر شراء', unit: 'كجم', cost: 30, minStock: 1 });
  const sup = await S.suppliers.save({ name: 'مورد السكر', phone: '01112223334' });
  const inv = await S.purchases.create({
    supplierId: sup.id, invoiceNo: 'B-7', payType: 'credit', dueDate: '2026-12-30',
    paid: 200,
    items: [{ ingredientId: sugar.id, qty: 50, unitCost: 40 }]
  });
  assert.equal(inv.total, 2000);
  assert.equal(inv.paid, 200);
  assert.equal(inv.dueDate, '2026-12-30');
  assert.equal(inv.payments.length, 1);

  let bal = (await S.suppliers.balances()).find((b) => b.id === sup.id);
  assert.equal(bal.due, 1800);
  assert.equal(bal.total, 2000);
  assert.equal(bal.paid, 200);
  assert.equal(bal.oldestDue, '2026-12-30');

  // دفعة جزئية تانية
  await S.purchases.pay(inv.id, 800, 'cash', 'دفعة تانية');
  bal = (await S.suppliers.balances()).find((b) => b.id === sup.id);
  assert.equal(bal.due, 1000);

  // دفعة أكبر من المتبقي مرفوضة
  await assert.rejects(() => S.purchases.pay(inv.id, 5000, 'cash'), /أكبر من المتبقي/);

  // سداد كامل
  await S.purchases.pay(inv.id, 1000, 'cash', 'سداد');
  bal = (await S.suppliers.balances()).find((b) => b.id === sup.id);
  assert.equal(bal.due, 0);
  assert.equal(bal.oldestDue, null);
});

test('الفاتورة الآجلة لازم يكون لها مورد', async () => {
  const item = await S.inventory.save({ name: 'أكواب شراء', unit: 'حبة', cost: 1, minStock: 1 });
  await assert.rejects(
    () => S.purchases.create({ payType: 'credit', items: [{ ingredientId: item.id, qty: 100, unitCost: 1 }] }),
    /لازم يكون لها مورد/
  );
});

test('منع تكرار اسم المورد', async () => {
  await S.suppliers.save({ name: 'مورد مكرر' });
  await assert.rejects(() => S.suppliers.save({ name: 'مورد مكرر' }), /نفس الاسم/);
});
