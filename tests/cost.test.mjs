/**
 * اختبار حساب التكلفة: وحدات صغيرة (جم/مل) + فاقد + ضريبة + سعر مقترح.
 * الأرقام متحسوبة يدوي في التعليقات، والاختبار بيقارن.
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

test('تحويل الوحدات: جرام → كجم ومل → لتر', () => {
  assert.equal(S.cost.convertQty(18, 'جم', 'كجم'), 0.018);
  assert.equal(S.cost.convertQty(200, 'مل', 'لتر'), 0.2);
  assert.equal(S.cost.convertQty(2, 'كجم', 'كجم'), 2);
  assert.equal(S.cost.convertQty(3, 'حبة', 'حبة'), 3);
});

test('التكلفة بالفاقد والضريبة والسعر المقترح على ٣ أصناف', async () => {
  const bean = await S.inventory.save({ name: 'بن حبوب', unit: 'كجم', cost: 400, minStock: 1 });
  const milk = await S.inventory.save({ name: 'لبن', unit: 'لتر', cost: 25, minStock: 1 });
  const cup = await S.inventory.save({ name: 'كوب ورقي', unit: 'حبة', cost: 1.5, minStock: 10 });
  const croissant = await S.inventory.save({ name: 'كرواسون', unit: 'حبة', cost: 12, minStock: 5 });

  const prods = await S.menu.products();
  const v60 = prods.find((p) => p.name === 'V60');
  const latte = prods.find((p) => /لاتيه|Latte/i.test(p.name)) || prods[1];
  const crois = prods.find((p) => /كرواسون/i.test(p.name)) || prods[2];

  // V60: ١٨ جم بن (٧.٢) + فاقد ١٠٪ (٠.٧٢) + كوب ١.٥ = ٩.٤٢
  await S.cost.setRecipe(v60.id, [
    { ingredientId: bean.id, qty: 18, unit: 'جم', waste: 10 },
    { ingredientId: cup.id, qty: 1, unit: 'حبة', waste: 0 }
  ]);
  // لاتيه: ١٨ جم بن (٧.٢+٠.٧٢) + ٢٠٠ مل لبن (٥) + فاقد ٥٪ (٠.٢٥) + كوب ١.٥ = ١٤.٦٧
  await S.cost.setRecipe(latte.id, [
    { ingredientId: bean.id, qty: 18, unit: 'جم', waste: 10 },
    { ingredientId: milk.id, qty: 200, unit: 'مل', waste: 5 },
    { ingredientId: cup.id, qty: 1, unit: 'حبة', waste: 0 }
  ]);
  // كرواسون: ١ حبة بـ١٢
  await S.cost.setRecipe(crois.id, [{ ingredientId: croissant.id, qty: 1, unit: 'حبة', waste: 0 }]);

  const rows = await S.cost.productCosts();
  const r1 = rows.find((r) => r.id === v60.id);
  const r2 = rows.find((r) => r.id === latte.id);
  const r3 = rows.find((r) => r.id === crois.id);

  assert.ok(Math.abs(r1.cost - 9.42) < 0.01, 'V60 المفروض ٩.٤٢ طلع ' + r1.cost);
  assert.ok(Math.abs(r2.cost - 14.67) < 0.01, 'اللاتيه المفروض ١٤.٦٧ طلع ' + r2.cost);
  assert.ok(Math.abs(r3.cost - 12) < 0.01, 'الكرواسون المفروض ١٢ طلع ' + r3.cost);

  // كوست% = التكلفة ÷ السعر
  assert.ok(Math.abs(r1.costPct - (9.42 / v60.price) * 100) < 0.2);
  // السعر المقترح للمستهدف ٣٥٪ = التكلفة ÷ ٠.٣٥
  assert.ok(Math.abs(r2.suggested - 14.67 / 0.35) < 0.05, 'السعر المقترح غلط: ' + r2.suggested);
  assert.equal(r1.aboveTarget, (9.42 / v60.price) * 100 > 35);
});

test('الضريبة: الصافي والهامش بيتحسبوا على السعر من غير ضريبة', async () => {
  await S.cost.saveSettings({ targetMarginPct: 30, taxRate: 14, taxIncluded: true });
  const cfg = await S.cost.settings();
  assert.equal(cfg.taxIncluded, true);
  assert.equal(cfg.taxRate, 14);

  const rows = await S.cost.productCosts();
  const r = rows.find((x) => x.hasRecipe);
  const expectedNet = Math.round((r.price / 1.14) * 100) / 100;
  assert.ok(Math.abs(r.netPrice - expectedNet) < 0.02, 'الصافي المفروض ' + expectedNet + ' طلع ' + r.netPrice);
  const expectedCostPct = (r.cost / expectedNet) * 100;
  assert.ok(Math.abs(r.costPct - expectedCostPct) < 0.2);
  // السعر المقترح شامل الضريبة
  const sugNet = r.cost / 0.30;
  assert.ok(Math.abs(r.suggested - sugNet * 1.14) < 0.1, 'المقترح لازم يرجع شامل الضريبة');
});
