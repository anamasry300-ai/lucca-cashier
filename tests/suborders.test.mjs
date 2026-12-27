/** الأوردرات الفرعية: كل واحد بإجماليه ودفعه، والطاولة بتتجمع منهم. */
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

test('الطاولة بتتجمع من الأصل + الفرعيات، ودفع فرعي مش بيقفل الطاولة', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const allTables = await S.tables.list();
  const free1 = allTables.find((t) => t.active && !t.order);
  assert.ok(free1, 'محتاج طاولة فاضية');
  const master = await S.order.openForTable(free1.id);
  await S.order.addProduct(master.id, prods[0], null);
  const sub = await S.order.createSubOrder(master.id, null);
  await S.order.addProduct(sub.id, prods[1], null);

  const masterAfter = await S.order.get(master.id);
  const subAfter = await S.order.get(sub.id);
  const roll = await S.order.rollup(master.id);
  assert.equal(roll.grandTotal, Math.round((masterAfter.total + subAfter.total) * 100) / 100, 'إجمالي الطاولة = مجموع الفرعيات');

  // دفع الفرعي بالكامل
  await S.order.pay(sub.id, 'cash', subAfter.total, null);
  const subPaid = await S.order.get(sub.id);
  assert.equal(subPaid.status, 'settled', 'الفرعي اتقفل');
  const masterStill = await S.order.get(master.id);
  assert.equal(masterStill.status, 'open', 'الطاولة لسه مفتوحة بعد دفع فرعي');

  // ممنوع تحصيل الأساسي قبل ما الفرعيات تتقفل
  const sub2 = await S.order.createSubOrder(master.id, null);
  await S.order.addProduct(sub2.id, prods[0], null);
  await assert.rejects(() => S.order.pay(master.id, 'cash', 1000, null), /فرعي/);

  // اقفل الفرعي التاني وبعدها الأساسي → الطاولة كلها تتقفل
  const sub2Fresh = await S.order.get(sub2.id);
  await S.order.pay(sub2.id, 'cash', sub2Fresh.total, null);
  const masterFresh = await S.order.get(master.id);
  await S.order.pay(master.id, 'cash', masterFresh.total, null);
  const masterDone = await S.order.get(master.id);
  assert.ok(['settled', 'closed'].includes(masterDone.status), 'الطاولة اتقفلت بعد آخر فرعي، طلع: ' + masterDone.status);

  // الطاولة بقت فاضية في شبكة الطاولات
  const tables = await S.tables.list();
  const tAfter = tables.find((t) => t.id === free1.id);
  assert.equal(tAfter.order, null, 'الطاولة بقت متاحة');
});

test('الطاولة المشغولة بتعرض إجمالي مجمّع وعدد الفرعيات', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const free = (await S.tables.list()).filter((t) => t.active && !t.order).slice(-1)[0];
  assert.ok(free, 'محتاج طاولة فاضية تانية');
  const master = await S.order.openForTable(free.id);
  await S.order.addProduct(master.id, prods[0], null);
  const sub = await S.order.createSubOrder(master.id, 'حساب تاني');
  await S.order.addProduct(sub.id, prods[2], null);
  const tables = await S.tables.list();
  const t = tables.find((x) => x.id === free.id);
  assert.ok(t.order, 'الطاولة مشغولة');
  assert.equal(t.order.subCount, 1);
  assert.equal(t.order.subsOpen, 1);
  const roll = await S.order.rollup(master.id);
  assert.equal(t.order.rollupTotal, roll.grandTotal, 'الكارت بيعرض إجمالي الطاولة مش الأساسي بس');
});
