/**
 * اختبارات إدارة الأقسام وترتيب الأصناف في لوحة المنيو (مرحلة ٢):
 *  - إضافة قسم / تعديل اسمه / ترتيبه / حذف الفاضي بس.
 *  - ترتيب الأصناف جوه القسم، والكاشير بيشوف نفس الترتيب.
 *  - كل ده بيتسجل في الـoutbox ويتزامن مع الأجهزة التانية.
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

const outboxFor = async (entity, id) => {
  const rows = await DB().run(['outbox'], 'readonly', (s) => new Promise((resolve, reject) => {
    const req = s.outbox.getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
  return rows.filter((r) => r.entity === entity && r.entityId === id);
};

test('إضافة قسم: بيروح آخر القائمة وبينزل في الـoutbox', async () => {
  const svc = S();
  const before = await svc.menu.categories();
  const cat = await svc.menu.saveCategory({ title: 'قسم الاختبار', icon: '🧪' });

  assert.ok(cat.id.startsWith('c-'), 'معرّف قسم جديد');
  assert.equal(cat.title, 'قسم الاختبار');
  assert.equal(cat.icon, '🧪');
  assert.ok(cat.sort > 0, 'الترتيب بعد آخر قسم');

  const after = await svc.menu.categories();
  assert.equal(after.length, before.length + 1);
  assert.equal(after[after.length - 1].id, cat.id, 'القسم الجديد آخر واحد');

  const out = await outboxFor('categories', cat.id);
  assert.equal(out.length, 1, 'تغيير القسم لازم يتزامن');
  assert.equal(out[0].op, 'upsert');
});

test('اسم قسم مكرر أو قصير جداً بيترفض', async () => {
  const svc = S();
  const cats = await svc.menu.categories();
  const existing = cats[0];

  await assert.rejects(() => svc.menu.saveCategory({ title: existing.title }), /بنفس الاسم/);
  await assert.rejects(() => svc.menu.saveCategory({ title: 'أ' }), /قصير/);
  await assert.rejects(() => svc.menu.saveCategory({ title: '   ' }), /قصير/);
});

test('تعديل اسم قسم: نفس المعرّف ونفس الترتيب', async () => {
  const svc = S();
  const cat = await svc.menu.saveCategory({ title: 'قسم بيتغير' });
  const renamed = await svc.menu.saveCategory({ id: cat.id, title: 'قسم اتغير خلاص', icon: '✅' });

  assert.equal(renamed.id, cat.id);
  assert.equal(renamed.title, 'قسم اتغير خلاص');
  assert.equal(renamed.sort, cat.sort, 'الاسم بيتغير من غير ما القسم يتنقل');

  const cats = await svc.menu.categories();
  assert.equal(cats.filter((c) => c.id === cat.id).length, 1, 'مفيش نسخة زيادة');
  await svc.menu.removeCategory(cat.id);
});

test('حذف قسم فاضي بينجح، وقسم فيه أصناف بيترفض', async () => {
  const svc = S();
  const empty = await svc.menu.saveCategory({ title: 'قسم فاضي' });
  const gone = await svc.menu.removeCategory(empty.id);
  assert.equal(gone.id, empty.id);

  const cats = await svc.menu.categories();
  assert.ok(!cats.some((c) => c.id === empty.id), 'القسم اتمسح');

  const out = await outboxFor('categories', empty.id);
  assert.equal(out[out.length - 1].op, 'delete', 'الحذف بيتزامن كحذف');

  const products = await svc.menu.products();
  const busy = cats.find((c) => products.some((p) => p.categoryId === c.id));
  assert.ok(busy, 'لازم يبقى فيه قسم فيه أصناف');
  await assert.rejects(() => svc.menu.removeCategory(busy.id), /فيه \d+ صنف/);
  const still = await svc.menu.categories();
  assert.ok(still.some((c) => c.id === busy.id), 'القسم اللي فيه أصناف فضل زي ما هو');
});

test('قسم فيه أصناف محذوفة (لسه في القاعدة) مش بيتمسح', async () => {
  const svc = S();
  const cat = await svc.menu.saveCategory({ title: 'قسم عليه صنف محذوف' });
  const saved = await svc.menu.save({ name: 'صنف للاختبار', price: 10, categoryId: cat.id });
  await svc.menu.remove(saved.id);   // حذف ناعم — لسه في القاعدة

  await assert.rejects(() => svc.menu.removeCategory(cat.id), /محذوف/);

  await svc.menu.purge(saved.id);    // حذف نهائي
  await svc.menu.removeCategory(cat.id);
  const cats = await svc.menu.categories();
  assert.ok(!cats.some((c) => c.id === cat.id));
});

test('ترتيب الأقسام: فوق وتحت، والترتيب بيتحفظ 0..n-1', async () => {
  const svc = S();
  const cats = await svc.menu.categories();
  assert.ok(cats.length >= 3, 'محتاجين 3 أقسام على الأقل');

  const first = cats[0].id;
  const second = cats[1].id;

  // الأول مش بيتحرك لفوق
  await svc.menu.moveCategory(first, -1);
  let now = await svc.menu.categories();
  assert.equal(now[0].id, first, 'أول قسم ثابت');

  await svc.menu.moveCategory(second, -1);
  now = await svc.menu.categories();
  assert.equal(now[0].id, second, 'القسم التاني طلع الأول');
  assert.equal(now[1].id, first, 'والأول نزل تحته');
  assert.deepEqual(now.map((c) => c.sort), now.map((_, i) => i), 'الترتيب 0..n-1');

  await svc.menu.moveCategory(second, 1);
  now = await svc.menu.categories();
  assert.equal(now[0].id, first, 'ورجّعناه مكانه');

  await assert.rejects(() => svc.menu.reorderCategories([first]), /مش كامل/);
});

test('ترتيب الأصناف جوه القسم: السهم بينقل الصنف، والكاشير بيشوف نفس الترتيب', async () => {
  const svc = S();
  const cats = await svc.menu.categories();
  const products = await svc.menu.products();
  const cat = cats.find((c) => products.filter((p) => p.categoryId === c.id).length >= 3);
  assert.ok(cat, 'لازم قسم فيه 3 أصناف على الأقل');

  const seq = async () => (await svc.menu.products())
    .filter((p) => p.categoryId === cat.id)
    .map((p) => p.id);

  const start = await seq();
  const [a, b, c] = start;

  // التاني يطلع فوق الأول
  await svc.menu.moveProduct(b, -1);
  let now = await seq();
  assert.deepEqual(now.slice(0, 3), [b, a, c], 'b طلع فوق a');

  // والأول في القسم مش بيتحرك لفوق
  await svc.menu.moveProduct(b, -1);
  now = await seq();
  assert.deepEqual(now.slice(0, 3), [b, a, c], 'مفيش حركة فوق أول صنف');

  // نرجّع الترتيب
  await svc.menu.moveProduct(b, 1);
  now = await seq();
  assert.deepEqual(now.slice(0, 3), [a, b, c], 'رجّعنا b مكانه');

  const rows = await svc.menu.products();
  const inCat = rows.filter((p) => p.categoryId === cat.id);
  assert.deepEqual(inCat.map((p) => p.sort), inCat.map((_, i) => i), 'ترتيب نظيف 0..n-1');
});

test('الترتيب مش بيعدي حدود القسم', async () => {
  const svc = S();
  const cats = await svc.menu.categories();
  const products = await svc.menu.products();
  const withItems = cats.filter((c) => products.some((p) => p.categoryId === c.id));
  assert.ok(withItems.length >= 2);

  const catA = withItems[0].id;
  const catB = withItems[1].id;
  const lastA = (await svc.menu.products()).filter((p) => p.categoryId === catA).pop();

  await svc.menu.moveProduct(lastA.id, 1);   // آخر واحد — مفيش حركة
  const moved = (await svc.menu.products()).find((p) => p.id === lastA.id);
  assert.equal(moved.categoryId, catA, 'الصنف مش بيتنقل لقسم تاني بالترتيب');
  assert.notEqual(catA, catB);
});

test('الصنف الجديد بيروح آخر قسمه مش أول القائمة', async () => {
  const svc = S();
  const cats = await svc.menu.categories();
  const products = await svc.menu.products();
  const cat = cats.find((c) => products.filter((p) => p.categoryId === c.id).length >= 2);

  const created = await svc.menu.save({ name: 'صنف جديد للترتيب', price: 25, categoryId: cat.id });
  const inCat = (await svc.menu.products()).filter((p) => p.categoryId === cat.id);
  assert.equal(inCat[inCat.length - 1].id, created.id, 'آخر القسم');

  await svc.menu.remove(created.id);
  await svc.menu.purge(created.id);
});

test('تغييرات الأقسام بتتطبق جاية من جهاز تاني (مزامنة)', async () => {
  const remote = { id: 'c-remote-1', title: 'قسم من جهاز تاني', icon: '🍰', sort: 50, updatedAt: new Date().toISOString() };
  const applied = await DB().applyRemote('categories', remote, 'upsert');
  assert.equal(applied.applied, true);

  const cats = await S().menu.categories();
  assert.ok(cats.some((c) => c.id === remote.id), 'القسم وصل من المزامنة');

  const deleted = await DB().applyRemote('categories', { id: remote.id }, 'delete');
  assert.equal(deleted.deleted, true);
  const after = await S().menu.categories();
  assert.ok(!after.some((c) => c.id === remote.id), 'الحذف وصل من المزامنة');
});
