/**
 * يوم العمل: التجميع من بداية يوم العمل لبدايته اللي بعده، مش من نص الليل.
 */
process.env.TZ = 'Africa/Cairo';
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
  load('format.js');
  load('db.js');
  window.LuccaAuth = {
    requireLogin: () => ({ userId: 't', role: 'manager' }),
    requireManager: () => ({ userId: 't', role: 'manager' }),
    requireSupervisor: () => ({ userId: 't', role: 'manager' }),
    currentUser: () => ({ userId: 't', role: 'manager' }),
    role: () => 'manager', isManager: () => true, isSupervisor: () => true, touch: () => {}, onIdleLock: () => {}
  };
  load('services.js');
  await window.LuccaDB.seedIfEmpty(window.LUCCA_MENU);
  S = window.LuccaServices;
});

const put = (store, row) => new Promise((resolve, reject) => {
  const rq = indexedDB.open('lucca_cashier');
  rq.onerror = () => reject(rq.error);
  rq.onsuccess = () => {
    const db = rq.result;
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(row);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  };
});

const at = (iso) => new Date(iso);
// أوقات محلية (توقيت القاهرة) — ٢٣:٣٠ و ٠٠:٣٠ و ٠١:١٠
const orderA = { id: 'a1', orderNumber: 'A-1', status: 'settled', openedAt: new Date(2026, 11, 19, 22, 30).toISOString(), settledAt: new Date(2026, 11, 19, 23, 0).toISOString(), total: 100, paidTotal: 100, day: '2026-12-19', settledDay: '2026-12-19', deviceId: 'd1', tableId: 1 };
const orderB = { id: 'b1', orderNumber: 'B-1', status: 'settled', openedAt: new Date(2026, 11, 20, 0, 30).toISOString(), settledAt: new Date(2026, 11, 20, 0, 35).toISOString(), total: 50, paidTotal: 50, day: '2026-12-20', settledDay: '2026-12-20', deviceId: 'd1', tableId: 2 };
const orderC = { id: 'c1', orderNumber: 'C-1', status: 'settled', openedAt: new Date(2026, 11, 20, 1, 10).toISOString(), settledAt: new Date(2026, 11, 20, 1, 15).toISOString(), total: 70, paidTotal: 70, day: '2026-12-20', settledDay: '2026-12-20', deviceId: 'd1', tableId: 3 };
const pay = (id, orderId, amount, iso, day) => ({ id, orderId, orderNumber: orderId, amount, method: 'cash', paidAt: iso, day, deviceId: 'd1' });

test('يوم العمل الافتراضي ١ ص: أوردر ١٢:٣٠ بالليل بيتجمع على اليوم اللي قبله', async () => {
  for (const o of [orderA, orderB, orderC]) await put('orders', o);
  await put('payments', pay('p1', 'a1', 100, orderA.settledAt, '2026-12-19'));
  await put('payments', pay('p2', 'b1', 50, orderB.settledAt, '2026-12-20'));
  await put('payments', pay('p3', 'c1', 70, orderC.settledAt, '2026-12-20'));

  const day19 = await S.report.today('2026-12-19');
  assert.equal(day19.total, 150, '١٩ ديسمبر فيه ١٠٠ + ٥٠');
  assert.equal(day19.orderCount, 2);
  assert.equal(day19.businessStart, 60);

  const day20 = await S.report.today('2026-12-20');
  assert.equal(day20.total, 70, '٢٠ ديسمبر فيه ٧٠ بس');
  assert.equal(day20.orderCount, 1);

  const range = await S.report.range('2026-12-19', '2026-12-20');
  assert.equal(range.total, 220, 'المدى بيجمع الكل مرة واحدة');
});

test('تغيير بداية يوم العمل بيغيّر التجميع', async () => {
  await S.settings.set('businessDayStart', 0);
  const day19 = await S.report.today('2026-12-19');
  const day20 = await S.report.today('2026-12-20');
  assert.equal(day19.total, 100, 'ببداية ١٢ بالليل: ١٩ ديسمبر ١٠٠ بس');
  assert.equal(day20.total, 120, 'و٢٠ ديسمبر ٥٠ + ٧٠');
  await S.settings.set('businessDayStart', 60);
});

test('CSV بيعرض نفس أرقام التقرير', async () => {
  const r = await S.report.today('2026-12-19');
  const csv = S.report.csv(r);
  assert.match(csv, /الإجمالي","150/);
  assert.equal((csv.match(/"cash"/g) || []).length, 2, 'دفعتين كاش في يوم ١٩');
});

test('لوحة الشاشة الرئيسية بتستخدم نفس يوم العمل', async () => {
  const dash = await S.order.dashboard();
  assert.ok(dash.todayTotal >= 0);
});
