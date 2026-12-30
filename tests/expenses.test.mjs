/** مصروفات سريعة: تصنيفات جاهزة، ومصروف اليوم لازم يظهر في تقرير اليوم. */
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
  window.LuccaAuth = {
    requireLogin: () => ({ userId: 't', name: 'مدير الاختبار', role: 'manager' }),
    requireManager: () => ({ userId: 't', name: 'مدير الاختبار', role: 'manager' }),
    requireSupervisor: () => ({ userId: 't', name: 'مدير الاختبار', role: 'manager' }),
    currentUser: () => ({ userId: 't', name: 'مدير الاختبار', role: 'manager' }),
    role: () => 'manager', isManager: () => true, touch: () => {}, onIdleLock: () => {}
  };
  load('services.js');
  await window.LuccaDB.seedIfEmpty(window.LUCCA_MENU);
});

test('تصنيفات المصروفات الجاهزة فيها الكهرباء ومشتريات السوق', async () => {
  const S = window.LuccaServices;
  const cats = S.expenses.categories;
  assert.ok(cats.includes('كهرباء'), 'كهرباء');
  assert.ok(cats.includes('مشتريات سوق'), 'مشتريات سوق');
  assert.ok(cats.length >= 8, 'تصنيفات كفاية للتسجيل السريع');
});

test('مصروف بيتسجل بالتصنيف والمبلغ وبيدخل في تقرير اليوم', async () => {
  const S = window.LuccaServices;
  const row = await S.expenses.create({ category: 'كهرباء', amount: 250, note: 'فاتورة الشهر' });
  assert.equal(row.category, 'كهرباء');
  assert.equal(row.amount, 250);
  const rep = await S.report.today();
  assert.ok((rep.expensesTotal || 0) >= 250 - 0.001, 'إجمالي مصروفات اليوم في التقرير');
  assert.ok((rep.expensesByCategory['كهرباء'] || 0) >= 250 - 0.001, 'التصنيف في التقرير');
  assert.equal(rep.net, Math.round(((Number(rep.total) || 0) - rep.expensesTotal) * 100) / 100, 'الصافي بعد المصروفات');
});

test('مبلغ غير صالح مرفوض ومفيش مصروف بيتكتب', async () => {
  const S = window.LuccaServices;
  await assert.rejects(() => S.expenses.create({ category: 'كهرباء', amount: 0 }));
  await assert.rejects(() => S.expenses.create({ category: 'كهرباء', amount: 'abc' }));
});
