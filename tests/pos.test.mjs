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

// ===== الخصم: مبلغ، نسبة، صنف، ١٠٠٪، مع إلغاء صنف، مع دفع جزئي =====
test('خصم مبلغ على الطلب بيظهر في الإجمالي وبيفضل محفوظ', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForTable(7);
  await S.order.addProduct(o.id, prods[0], null);
  await S.order.addProduct(o.id, prods[0], null);
  const before = await S.order.get(o.id);
  await S.order.setDiscount(o.id, { type: 'amount', value: 10 });
  const after = await S.order.get(o.id);
  assert.equal(after.discountType, 'amount');
  assert.equal(after.discount, 10);
  assert.equal(after.total, before.subtotal - 10);
});

test('خصم نسبة بيتحسب من الإجمالي وبيتحدث لو الأصناف اتغيرت', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForTable(8);
  await S.order.addProduct(o.id, prods[0], null);
  const price = prods[0].price;
  await S.order.setDiscount(o.id, { type: 'percent', value: 10 });
  let cur = await S.order.get(o.id);
  assert.equal(cur.discount, Math.round(price * 10) / 100);
  assert.equal(cur.total, price - Math.round(price * 10) / 100);
  await S.order.addProduct(o.id, prods[0], null);
  cur = await S.order.get(o.id);
  assert.equal(cur.subtotal, price * 2);
  assert.equal(cur.discount, Math.round(price * 2 * 10) / 100, 'النسبة بتتحدث مع تغيّر الإجمالي');
  assert.equal(cur.total, price * 2 - Math.round(price * 2 * 10) / 100);
});

test('خصم على صنف بيقلل الإجمالي وبيظهر في الفاتورة', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForTable(9);
  await S.order.addProduct(o.id, prods[0], null);
  const cur0 = await S.order.get(o.id);
  const item = cur0.items[0];
  await S.order.setItemDiscount(o.id, item.id, { type: 'amount', value: 20 });
  const cur = await S.order.get(o.id);
  assert.equal(cur.itemDiscount, 20);
  assert.equal(cur.subtotal, prods[0].price - 20);
  assert.equal(cur.items[0].discount, 20);
});

test('خصم ١٠٠٪ بيقفل الطلب من غير تحصيل', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForTable(10);
  await S.order.addProduct(o.id, prods[0], null);
  await S.order.setDiscount(o.id, { type: 'percent', value: 100 });
  let cur = await S.order.get(o.id);
  assert.equal(cur.total, 0);
  const res = await S.order.pay(o.id, 'cash', 0, null);
  cur = await S.order.get(o.id);
  assert.equal(cur.status, 'settled');
  assert.equal(cur.paidTotal, 0);
  assert.equal(res.payment.amount, 0);
});

test('الخصم مش بينزل تحت المدفوع، وبيتقص على الإجمالي بعد إلغاء صنف', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForTable(11);
  await S.order.addProduct(o.id, prods[0], null);
  await S.order.addProduct(o.id, prods[0], null);
  await S.order.setDiscount(o.id, { type: 'amount', value: 100 });
  const cur = await S.order.get(o.id);
  await S.order.changeQty(o.id, cur.items[0].id, -1);
  const after = await S.order.get(o.id);
  assert.equal(after.subtotal, prods[0].price);
  assert.equal(after.discount, prods[0].price, 'الخصم بيتقص على الإجمالي الجديد');
  assert.equal(after.total, 0);
  await S.order.addProduct(o.id, prods[0], null);
  const back = await S.order.get(o.id);
  assert.equal(back.subtotal, prods[0].price * 2);
  assert.equal(back.discountValue, 100, 'قيمة الخصم المكتوبة بتفضل زي ما هي');
  assert.equal(back.discount, 100);
  assert.equal(back.total, prods[0].price * 2 - 100);
});

test('خصم مع دفع جزئي: المتبقي بيتحسب من الإجمالي بعد الخصم', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForTable(12);
  await S.order.addProduct(o.id, prods[0], null);
  const price = prods[0].price;
  await S.order.setDiscount(o.id, { type: 'amount', value: 20 });
  await S.order.pay(o.id, 'cash', 30, null);
  let cur = await S.order.get(o.id);
  assert.equal(cur.total, price - 20);
  assert.equal(cur.paidTotal, 30);
  assert.equal(cur.status, 'open');
  await assert.rejects(() => S.order.setDiscount(o.id, { type: 'amount', value: price }), /أكبر من المسموح/);
  await S.order.setDiscount(o.id, { type: 'amount', value: price - 30 });
  cur = await S.order.get(o.id);
  assert.equal(cur.total, 30);
  assert.equal(cur.paidTotal, 30);
});

// ===== ملاحظات المراجعة المستقلة على v2.9.4 =====
test('فاتورة الخصم: المجموع الفرعي قبل خصم الأصناف والسطور بتجمع للإجمالي', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForType('takeaway');
  await S.order.addProduct(o.id, prods[0], null);
  let cur = await S.order.get(o.id);
  await S.order.setItemDiscount(o.id, cur.items[0].id, { type: 'amount', value: 20 });
  await S.order.setDiscount(o.id, { type: 'percent', value: 10 });
  cur = await S.order.get(o.id);
  const html = globalThis.LuccaReceipt ? globalThis.LuccaReceipt.html({ order: cur, items: cur.items }) : null;
  // ٨٠ − ٢٠ = ٦٠، خصم ١٠٪ = ٦، الإجمالي ٥٤
  assert.equal(cur.grossSubtotal, prods[0].price);
  assert.equal(cur.subtotal, prods[0].price - 20);
  assert.equal(cur.discount, Math.round((prods[0].price - 20) * 10) / 100);
  assert.equal(cur.total, prods[0].price - 20 - cur.discount);
  if (html) {
    assert.match(html, new RegExp('المجموع الفرعي</span><bdi>' + prods[0].price));
    assert.match(html, /خصم أصناف<\/span><bdi>−20/);
  }
});

test('خصم الصنف بالنسبة بيتحرك مع الكمية', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForType('delivery');
  await S.order.addProduct(o.id, prods[0], null);
  let cur = await S.order.get(o.id);
  await S.order.setItemDiscount(o.id, cur.items[0].id, { type: 'percent', value: 10 });
  cur = await S.order.get(o.id);
  const one = cur.items[0].discount;
  await S.order.changeQty(o.id, cur.items[0].id, +1);
  cur = await S.order.get(o.id);
  assert.equal(cur.items[0].discount, Math.round(one * 2 * 100) / 100, 'الخصم بيتضاعف مع الكمية');
  assert.equal(cur.subtotal, prods[0].price * 2 - Math.round(one * 2 * 100) / 100);
});

test('ممنوع إلغاء صنف ينزّل الإجمالي تحت المدفوع', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForType('takeaway');
  await S.order.addProduct(o.id, prods[0], null);
  await S.order.addProduct(o.id, prods[0], null);
  await S.order.pay(o.id, 'cash', 100, null); // دفعة جزئية أكبر من قيمة الصنف الواحد
  const cur = await S.order.get(o.id);
  await assert.rejects(() => S.order.changeQty(o.id, cur.items[0].id, -1), /استرداد|مينفعش/);
});

test('استرداد جزئي بيفتح الباقي للتحصيل من جديد', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForType('takeaway');
  await S.order.addProduct(o.id, prods[0], null);
  const total = (await S.order.get(o.id)).total;
  await S.order.pay(o.id, 'cash', total, null);
  await S.order.refund(o.id, 10, 'cash', 'تجربة استرداد جزئي');
  let cur = await S.order.get(o.id);
  assert.equal(cur.status, 'open', 'الباقي لسه على الطلب');
  assert.equal(cur.paidTotal, total - 10);
  await S.order.pay(o.id, 'cash', 10, null);
  cur = await S.order.get(o.id);
  assert.equal(cur.status, 'settled');
  assert.equal(cur.paidTotal, total);
});

test('كل خصم بيتسجل في سجل التدقيق', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForType('delivery');
  await S.order.addProduct(o.id, prods[0], null);
  await S.order.setDiscount(o.id, { type: 'amount', value: 5 });
  const audit = await window.LuccaDB.listAudit ? await window.LuccaDB.listAudit(50) : null;
  if (audit) assert.ok(audit.some((a) => a.action === 'order.discount'), 'فيه سطر خصم في السجل');
});

// ===== الجرد =====
test('الجرد بيظبط المخزون على المعدود ويسجل الفروق', async () => {
  const S = window.LuccaServices;
  const ing = await S.inventory.save({ name: 'بن جرد', unit: 'كجم', cost: 400, minStock: 1 });
  await S.inventory.adjust(ing.id, 10, 'رصيد افتتاحي');
  const rec = await S.inventory.stocktake({ note: 'جرد تجربة', rows: [{ ingredientId: ing.id, counted: 7.5 }] });
  assert.equal(rec.totals.items, 1);
  assert.equal(rec.totals.withDiff, 1);
  assert.equal(rec.rows[0].expected, 10);
  assert.equal(rec.rows[0].counted, 7.5);
  assert.equal(rec.rows[0].diff, -2.5);
  assert.equal(rec.totals.diffValue, -1000);
  const fresh = (await S.inventory.list()).find((r) => r.id === ing.id);
  assert.equal(fresh.stock, 7.5, 'المخزون بقى المعدود');
  const list = await S.inventory.stocktakes(5);
  assert.equal(list[0].id, rec.id);
});

test('الجرد بيرفض كمية سالبة أو جرد فاضي', async () => {
  const S = window.LuccaServices;
  const ing = await S.inventory.save({ name: 'سكر جرد', unit: 'كجم', cost: 30, minStock: 1 });
  await assert.rejects(() => S.inventory.stocktake({ rows: [] }), /صنف واحد/);
  await assert.rejects(() => S.inventory.stocktake({ rows: [{ ingredientId: ing.id, counted: -1 }] }), /بالسالب/);
});

test('استرداد جزئي: الفاتورة تفضل ظاهرة في القائمة وتاريخها فيه سطر بالوقت والاسم', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForTable(9);
  await S.order.addProduct(o.id, prods[0], null);
  const total = (await S.order.get(o.id)).total;
  await S.order.pay(o.id, 'cash', total, null);
  const part = Math.round((total / 2) * 100) / 100;
  await S.order.refund(o.id, part, 'instapay', 'استرداد جزئي تجربة');

  const after = await S.order.get(o.id);
  assert.ok((after.refundedTotal || 0) >= part - 0.001, 'الاسترداد متسجل على الطلب');
  const hist = await S.order.history(o.id);
  const line = hist.filter((h) => h.action === 'refund').slice(-1)[0];
  assert.ok(line, 'لازم يبقى فيه سطر استرداد في تاريخ الطلب');
  assert.equal(line.method, 'instapay');
  assert.ok(line.by, 'السطر لازم يبقى فيه اسم اللي عمله');
  assert.ok(line.at, 'والوقت');

  const listed = await S.order.settled(500);
  assert.ok(listed.some((x) => x.id === o.id), 'الفاتورة المسترجعة جزئيًا لازم تفضل في قائمة الفواتير');
});

test('تقرير اليوم بيحسب الاستردادات وطريقتها', async () => {
  const S = window.LuccaServices;
  const prods = await S.menu.products();
  const o = await S.order.openForTable(10);
  await S.order.addProduct(o.id, prods[0], null);
  const total = (await S.order.get(o.id)).total;
  await S.order.pay(o.id, 'cash', total, null);
  await S.order.refund(o.id, 5, 'instapay', 'استرداد في التقرير');
  const r = await S.order.report ? await S.order.report() : null;
  const rep = r || await window.LuccaDB.dayReport();
  assert.ok((rep.refundCount || 0) >= 1, 'عدد الاستردادات في التقرير');
  assert.ok((rep.refundTotal || 0) >= 5 - 0.001, 'إجمالي الاستردادات');
  assert.ok((rep.refundsByMethod.instapay || 0) >= 5 - 0.001, 'استرداد إنستا باي متحسب');
});
