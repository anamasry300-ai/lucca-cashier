/**
 * تنبيهات أسعار باتمان: المقارنة بالمتوسط والآخر والأرخص والكمية والاتجاه،
 * ومنع تكرار التنبيه بعد ما أحمد يرد عليه.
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
const buy = (ing, qty, price, supplierId) => S.purchases.create({
  supplierId: supplierId || null, payType: 'cash',
  items: [{ ingredientId: ing.id, qty, unitCost: price }]
});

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

test('أول شراء مفيش تنبيه، والتاني بنفس السعر مفيش تنبيه', async () => {
  const beans = await S.inventory.save({ name: 'بن تنبيه', unit: 'كجم', cost: 300, minStock: 1 });
  const a1 = await buy(beans, 10, 300);
  assert.equal(a1.alerts.length, 0);
  const a2 = await buy(beans, 10, 300);
  assert.equal(a2.alerts.length, 0);
});

test('سعر أعلى من المتوسط بأكتر من ١٠٪ بيعمل تنبيه ويحط السؤال', async () => {
  const milk = await S.inventory.save({ name: 'لبن تنبيه', unit: 'لتر', cost: 25, minStock: 1 });
  await buy(milk, 20, 25);
  await buy(milk, 20, 25);
  const third = await buy(milk, 20, 40); // +60%
  assert.equal(third.alerts.length, 1);
  assert.equal(third.alerts[0].kind, 'above_avg');
  assert.equal(third.alerts[0].refPrice, 25);
  assert.match(third.alerts[0].message, /أغلى ليه/);
  // التنبيه متسجل ومفتوح
  const pending = await S.prices.pending();
  assert.ok(pending.some((a) => a.kind === 'above_avg' && a.ingredientId === milk.id));
});

test('الرد على التنبيه بيمنع تكراره في نفس المدة', async () => {
  const sugar = await S.inventory.save({ name: 'سكر تنبيه', unit: 'كجم', cost: 30, minStock: 1 });
  await buy(sugar, 10, 30);
  await buy(sugar, 10, 30);
  const first = await buy(sugar, 10, 50);
  assert.equal(first.alerts.length, 1);
  await S.prices.resolve(first.alerts[0].id, 'accepted', 'غلاوة السوق');
  // شراء تاني بنفس الغلاء — مفيش تنبيه جديد لنفس النوع
  const second = await buy(sugar, 10, 50);
  assert.equal(second.alerts.filter((a) => a.kind === 'above_avg').length, 0);
});

test('أرخص من مورد تاني بينبّه', async () => {
  const cup = await S.inventory.save({ name: 'كوب تنبيه', unit: 'حبة', cost: 2, minStock: 1 });
  const supA = await S.suppliers.save({ name: 'مورد أغلى' });
  const supB = await S.suppliers.save({ name: 'مورد أرخص' });
  await buy(cup, 100, 1, supB.id);
  await buy(cup, 100, 1, supB.id);
  const dear = await buy(cup, 100, 2, supA.id); // +100% ومورد تاني
  const kinds = dear.alerts.map((a) => a.kind);
  assert.ok(kinds.includes('cheaper_elsewhere'), 'لازم ينبّه إن فيه مورد أرخص: ' + kinds.join(','));
  assert.ok(kinds.includes('above_avg'));
});

test('كمية أقل بنفس الفلوس بينبّه', async () => {
  const cheese = await S.inventory.save({ name: 'جبن تنبيه', unit: 'كجم', cost: 100, minStock: 1 });
  await buy(cheese, 10, 100); // 1000
  const less = await buy(cheese, 9, 100); // 900 مقابل 1000 — كمية أقل بس فلوس أقل، مفيش مشكلة
  assert.equal(less.alerts.filter((a) => a.kind === 'less_qty_same_money').length, 0);
  const less2 = await buy(cheese, 8, 125); // نفس الـ1000 بس ٢٠٪ كمية أقل
  const kinds = less2.alerts.map((a) => a.kind);
  assert.ok(kinds.includes('less_qty_same_money'), 'لازم ينبّه على الكمية: ' + kinds.join(','));
});

test('السعر بيغلى ٣ مرات ورا بعض بينبّه', async () => {
  const choco = await S.inventory.save({ name: 'شوكولاتة تنبيه', unit: 'كجم', cost: 200, minStock: 1 });
  await buy(choco, 5, 200);
  await buy(choco, 5, 205);
  const third = await buy(choco, 5, 210);
  const kinds = third.alerts.map((a) => a.kind);
  assert.ok(kinds.includes('three_rises'), 'لازم ينبّه على الاتجاه: ' + kinds.join(','));
});

test('تغيير نسبة التنبيه بيغيّر الحساسية', async () => {
  const tea = await S.inventory.save({ name: 'شاي تنبيه', unit: 'كجم', cost: 100, minStock: 1 });
  await buy(tea, 10, 100);
  await S.prices.saveSettings({ thresholdPct: 50 });
  const up = await buy(tea, 10, 120); // +20% أقل من ٥٠٪
  assert.equal(up.alerts.filter((a) => a.kind === 'above_avg').length, 0);
  await S.prices.saveSettings({ thresholdPct: 10 });
  const up2 = await buy(tea, 10, 150); // +~35% من المتوسط الجديد
  assert.ok(up2.alerts.some((a) => a.kind === 'above_avg'));
});
