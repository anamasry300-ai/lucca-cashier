/**
 * اختبارات حذف الصنف من لوحة المنيو:
 * الحذف + التراجع ١٠ ثواني + تاب الموقوف + الحذف النهائي + المزامنة مع الأجهزة التانية
 * + إن الأوردرات القديمة مش بتتأثر.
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
  window.LuccaAuth = {
    requireLogin: () => ({ userId: 'test', name: 'مدير الاختبار', role: 'manager' }),
    requireManager: () => ({ userId: 'test', name: 'مدير الاختبار', role: 'manager' }),
    requireSupervisor: () => ({ userId: 'test', name: 'مدير الاختبار', role: 'manager' }),
    currentUser: () => ({ userId: 'test', name: 'مدير الاختبار', role: 'manager' }),
    role: () => 'manager',
    isManager: () => true,
    touch: () => {},
    onIdleLock: () => {}
  };
  load('services.js');
  await window.LuccaDB.seedIfEmpty(window.LUCCA_MENU);
});

const S = () => window.LuccaServices;
const DB = () => window.LuccaDB;

test('حذف الصنف بيشيله من القوائم وبيسيبه محفوظ للتراجع', async () => {
  const svc = S();
  const all = await svc.menu.products();
  const target = all[5];
  const saved = await svc.menu.remove(target.id);

  assert.equal(saved.id, target.id, 'نفس المعرّف');
  assert.equal(saved.price, target.price, 'نفس السعر');
  assert.equal(saved.sort, target.sort, 'نفس الترتيب');
  assert.equal(saved.categoryId, target.categoryId, 'نفس القسم');
  assert.equal(saved.name, target.name, 'نفس الاسم');
  assert.ok(saved.deletedAt, 'لازم يتسجل وقت الحذف');
  assert.equal(saved.active, false, 'المحذوف مش متاح للبيع');
  assert.equal(saved.activeBeforeDelete, true, 'بنتذكر إنه كان شغال قبل الحذف');

  const visible = await svc.menu.products();
  assert.ok(!visible.some((p) => p.id === target.id), 'الصنف المحذوف ميشفش في القوائم');
  assert.equal(visible.length, all.length - 1);

  const raw = await svc.menu.allProducts();
  assert.ok(raw.some((p) => p.id === target.id && p.deletedAt), 'لسه موجود في القاعدة عشان التراجع');

  await svc.menu.restore(target.id);
});

test('التراجع بيرجّع الصنف بنفس المعرّف والترتيب والسعر', async () => {
  const svc = S();
  const all = await svc.menu.products();
  const target = all[3];
  const before = Object.assign({}, target);

  await svc.menu.remove(target.id);
  const back = await svc.menu.restore(target.id);

  assert.equal(back.id, before.id);
  assert.equal(back.name, before.name);
  assert.equal(back.price, before.price);
  assert.equal(back.sort, before.sort);
  assert.equal(back.categoryId, before.categoryId);
  assert.equal(back.active, true);
  assert.equal(back.deletedAt, undefined, 'علامة الحذف بتتشال بالتراجع');

  const visible = await svc.menu.products();
  assert.ok(visible.some((p) => p.id === target.id), 'الصنف رجع للقوائم');
  assert.equal(visible.length, all.length, 'عدد الأصناف رجع زي ما كان');
});

test('التراجع بيرجّع حالة الإيقاف اللي كانت قبل الحذف', async () => {
  const svc = S();
  const all = await svc.menu.products();
  const target = all[7];
  await svc.menu.setActive(target.id, false);
  await svc.menu.remove(target.id);
  const back = await svc.menu.restore(target.id);
  assert.equal(back.active, false, 'الصنف كان موقوف قبل الحذف فلازم يرجع موقوف');
  await svc.menu.setActive(target.id, true);
});

test('تاب الموقوف: بيعرض الموقوف بس، والمحذوف مش منه', async () => {
  const svc = S();
  const all = await svc.menu.products();
  const pausedOne = all[10];
  const deletedOne = all[11];
  await svc.menu.setActive(pausedOne.id, false);
  await svc.menu.remove(deletedOne.id);

  const paused = await svc.menu.paused();
  assert.ok(paused.some((p) => p.id === pausedOne.id), 'الصنف الموقوف لازم يظهر في تاب الموقوف');
  assert.ok(!paused.some((p) => p.id === deletedOne.id), 'المحذوف مش في تاب الموقوف');
  assert.ok(paused.every((p) => p.active === false), 'كل اللي في التاب موقوف فعلاً');

  await svc.menu.setActive(pausedOne.id, true);
  await svc.menu.restore(deletedOne.id);
});

test('الحذف النهائي بيمسح الصنف من القاعدة ويسجّل حذف للمزامنة', async () => {
  const svc = S();
  const all = await svc.menu.products();
  const target = all[12];
  await svc.menu.setActive(target.id, false);
  await svc.menu.purge(target.id);

  const raw = await svc.menu.allProducts();
  assert.ok(!raw.some((p) => p.id === target.id), 'الصنف اتمسح خالص من القاعدة');

  const outbox = await DB().pendingOutbox(500);
  const del = outbox.filter((r) => r.entity === 'products' && r.entityId === target.id && r.op === 'delete');
  assert.equal(del.length, 1, 'لازم يتسجل حذف واحد في طابور المزامنة');
});

test('الحذف النهائي مرفوض على صنف شغال (لازم يتوقف الأول)', async () => {
  const svc = S();
  const all = await svc.menu.products();
  const target = all[13];
  await assert.rejects(() => svc.menu.purge(target.id), /وقّف الصنف/);
  const raw = await svc.menu.allProducts();
  assert.ok(raw.some((p) => p.id === target.id), 'الصنف الشغال مش بيتمسح');
});

test('الأوردرات القديمة مش بتتأثر بحذف الصنف', async () => {
  const svc = S();
  const all = await svc.menu.products();
  const target = all[14];
  const order = await svc.order.openForTable(9);
  await svc.order.addProduct(order.id, target, null);
  await svc.order.addProduct(order.id, target, null);
  const before = await svc.order.get(order.id);
  const total = before.total;

  await svc.menu.remove(target.id);

  const after = await svc.order.get(order.id);
  assert.equal(after.total, total, 'إجمالي الأوردر مش بيتغير بالحذف');
  assert.equal(after.items.length, 2, 'بنود الأوردر لسه موجودة');
  assert.ok(after.items.every((it) => it.name === target.name), 'اسم الصنف محفوظ في البند نفسه');
  assert.ok(after.items.every((it) => it.price === target.price), 'سعر البند محفوظ زي وقت البيع');

  await svc.order.pay(order.id, 'cash', total, null);
  const settled = await svc.order.get(order.id);
  assert.equal(settled.status, 'settled', 'الأوردر يتقفل عادي بعد حذف الصنف');
  assert.equal(settled.total, total);

  await svc.menu.restore(target.id);
});

test('الحذف بيتزامن: الصنف بيتسجل في طابور الرفع وعليه علامة حذف', async () => {
  const svc = S();
  const all = await svc.menu.products();
  const target = all[15];
  await svc.menu.remove(target.id);
  const outbox = await DB().pendingOutbox(500);
  const row = outbox.filter((r) => r.entity === 'products' && r.entityId === target.id).pop();
  assert.ok(row, 'لازم يكون فيه صف في طابور المزامنة');
  assert.equal(row.op, 'upsert', 'الحذف القابل للتراجع بيتزامن كتعديل عادي');
  assert.ok(row.payload.deletedAt, 'التعديل فيه علامة الحذف فالأجهزة التانية بتخفيه');
  await svc.menu.restore(target.id);
});

test('جهاز تاني: علامة الحذف بتخفي الصنف من قوائمه', async () => {
  const svc = S();
  const all = await svc.menu.products();
  const target = all[16];
  const tombstone = Object.assign({}, target, {
    active: false,
    activeBeforeDelete: true,
    deletedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
  const res = await DB().applyRemote('products', tombstone, 'upsert');
  assert.equal(res.applied, true);
  const visible = await svc.menu.products();
  assert.ok(!visible.some((p) => p.id === target.id), 'الصنف المحذوف على جهاز تاني ميشفش هنا كمان');
  await svc.menu.restore(target.id);
});

test('جهاز تاني: الحذف النهائي بيتمسح هنا كمان وبيتشاف برضه', async () => {
  const svc = S();
  const all = await svc.menu.products();
  const target = all[17];
  await svc.menu.setActive(target.id, false);

  const res = await DB().applyRemote('products', { id: target.id }, 'delete');
  assert.equal(res.deleted, true, 'لازم يتحذف محلياً');
  const raw = await svc.menu.allProducts();
  assert.ok(!raw.some((p) => p.id === target.id), 'مفيش أثر للصنف بعد الحذف النهائي');

  const outbox = await DB().pendingOutbox(500);
  assert.ok(
    !outbox.some((r) => r.entity === 'products' && r.entityId === target.id && r.op === 'upsert'),
    'أي رفع معلّق للصنف المحذوف بيتلغي عشان مايرجعش'
  );
});
