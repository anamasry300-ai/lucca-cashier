/**
 * نموذج الحسابات الجديد: مدير واحد بيوزر نيم وباسورد، موظفين باسم وكود،
 * ومفيش أي تسجيل ذاتي.
 */
import { test, before, after } from 'node:test';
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

let A, DB, firstManager;
before(async () => {
  globalThis.window = globalThis;
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  load('menu.js');
  load('db.js');
  load('auth.js');
  A = window.LuccaAuth;
  DB = window.LuccaDB;
  await DB.seedIfEmpty(window.LUCCA_MENU);
});

test('باسورد ضعيف مرفوض والباسورد القوي مقبول', () => {
  assert.equal(A.isWeakPassword('1234'), true);
  assert.equal(A.isWeakPassword('12345678'), true);
  assert.equal(A.isWeakPassword('password'), true);
  assert.equal(A.isWeakPassword('abcdefgh'), true);      // مفيش أرقام
  assert.equal(A.isWeakPassword('Lucca2026'), false);
  assert.throws(() => A.assertStrongPassword('short1'), /ضعيف/);
});

test('يوزر نيم: حروف إنجليزي/أرقام بس، ٣–٢٤', () => {
  assert.throws(() => A.assertUsername('ab'), /اليوزر/);
  assert.throws(() => A.assertUsername('أحمد'), /اليوزر/);
  assert.equal(A.assertUsername('Ahmed.Cafe'), 'ahmed.cafe');
  assert.equal(A.normalizeUsername('  AHMED  '), 'ahmed');
});

test('إنشاء مدير بيوزر وباسورد + دخول + منع التكرار', async () => {
  const user = await A.createFirstManager({ name: 'أحمد', username: 'Ahmed', password: 'Lucca2026' });
  firstManager = user;
  assert.equal(user.role, 'manager');
  assert.equal(user.username, 'ahmed');
  assert.equal(user.credential, 'password');
  // منع إنشاء مدير تاني
  await assert.rejects(() => A.createFirstManager({ name: 'تاني', username: 'other', password: 'Lucca2026' }), /مدير بالفعل/);
  // دخول صح
  const ok = await A.loginManager('AHMED', 'Lucca2026');
  assert.equal(ok.name, 'أحمد');
  // دخول غلط
  await assert.rejects(() => A.loginManager('ahmed', 'WrongPass1'), /غلط/);
  await assert.rejects(() => A.loginManager('nobody', 'Lucca2026'), /غلط/);
});

test('ترحيل حساب قديم (كود) لباسورد من غير فقدان البيانات', async () => {
  // في الواقع فيه مدير واحد بس — فبنشيل المدير اللي اتعمل في الاختبار اللي فات
  if (firstManager) { await DB.deleteUser(firstManager.id); firstManager = null; }
  // نحاكي حساب مدير قديم: من غير username وبكود
  const legacy = {
    id: 'u-legacy', name: 'مدير قديم', role: 'manager', active: true,
    pin: await A.makePinRecord('274825'), createdAt: new Date().toISOString()
  };
  await DB.saveUser(legacy);
  // الحساب الحالي في الاختبار السابق موجود، فبنشيله من الحساب النشط
  A.logout();
  const needs = await A.managerNeedsUpgrade();
  assert.ok(needs, 'لازم يطلب ترحيل');
  const upgraded = await A.upgradeManagerToPassword({ userId: needs.id, username: 'ahmed', password: 'Lucca2026' });
  assert.equal(upgraded.username, 'ahmed');
  assert.equal(upgraded.credential, 'password');
  // البيانات (الاسم/الدور) زي ما هي
  assert.equal(upgraded.name, needs.name);
  assert.equal(upgraded.role, 'manager');
  // بعد الترحيل مفيش طلب تاني
  assert.equal(await A.managerNeedsUpgrade(), null);
  // والباسورد الجديد بيدخل
  const ok = await A.loginManager('ahmed', 'Lucca2026');
  assert.equal(ok.id, 'u-legacy');
  // والكود القديم مبقاش ينفع
  await assert.rejects(() => A.loginManager('ahmed', '274825'), /غلط/);
});

test('منع يوزر نيم مكرر عند الترحيل', async () => {
  const other = {
    id: 'u-mgr2', name: 'مدير تاني', username: 'taken', role: 'manager', active: true,
    pin: await A.makePinRecord('Lucca2026'), credential: 'password', createdAt: new Date().toISOString()
  };
  await DB.saveUser(other);
  const legacy2 = {
    id: 'u-legacy2', name: 'مدير تالت', role: 'manager', active: true,
    pin: await A.makePinRecord('274825'), createdAt: new Date().toISOString()
  };
  await DB.saveUser(legacy2);
  await assert.rejects(() => A.upgradeManagerToPassword({ userId: 'u-legacy2', username: 'taken', password: 'Lucca2026' }), /مستخدم بالفعل/);
});

after(() => { try { A.logout(); } catch (e) {} });
