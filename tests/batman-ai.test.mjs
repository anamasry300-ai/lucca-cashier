/**
 * باتمان بالموديل اللغوي: الموديل بيقترح JSON، والعميل بيبني مسودة للمراجعة.
 * مفيش حفظ هنا — الاختبار بيتأكد إن المسودة بتتبني صح وإن الاحتياطي بالكلمات شغال.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const code = fs.readFileSync(path.join(ROOT, 'batman.js'), 'utf8');

function load(aiResult) {
  const settings = {};
  const win = {
    LuccaDB: { getSetting: async (k, d) => (k in settings ? settings[k] : d), setSetting: async (k, v) => { settings[k] = v; } },
    LuccaServices: {
      inventory: { list: async () => [{ id: 'i1', name: 'بن', unit: 'كجم', stock: 5 }] },
      menu: { products: async () => [{ id: 'p1', name: 'كرك', price: 60 }, { id: 'p2', name: 'V60', price: 90 }] },
      tables: { list: async () => [{ id: 't5', number: 5, order: null }] },
      report: { range: async () => ({ total: 0, paymentCount: 0, byMethod: {}, avgTicket: 0 }) }
    },
    LuccaFormat: { money: (n) => String(n) + ' ج.م', number: (n) => String(n), digits: (v) => String(v) },
    LuccaSync: aiResult === null ? undefined : { ai: async () => ({ ok: true, result: aiResult }) },
    addEventListener: () => {}
  };
  new Function('window', 'navigator', code)(win, { onLine: true });
  win.LuccaBatman._settings = settings;
  return win.LuccaBatman;
}

test('مخرجات الموديل لمشتريات بتتحول لمسودة فيها المورد والبنود والسعر', async () => {
  const B = load({
    intent: 'purchase', query: null, period: null, missing: [], question: null, order: null,
    purchase: { supplier: 'مورد التلاجة', invoiceTotal: null, items: [{ name: 'بن', qty: 2, unit: 'كجم', lineTotal: 800 }] }
  });
  const r = await B.ask('اشتريت ٢ كجم بن من مورد التلاجة بـ ٨٠٠');
  assert.ok(r.purchase, 'لازم يطلع مسودة فاتورة');
  assert.equal(r.purchase.supplier, 'مورد التلاجة');
  assert.equal(r.purchase.items[0].qty, 2);
  assert.equal(r.purchase.items[0].lineTotal, 800);
  assert.equal(r.purchase.items[0].unitPrice, 400, 'سعر الوحدة بيتحسب من الإجمالي ÷ الكمية');
  assert.equal(r.purchase.items[0].ingredientId, 'i1', 'لازم يطابق المكوّن الموجود');
  assert.ok(/راجع/.test(r.headline), 'لازم يطلب تأكيد قبل الحفظ');
});

test('لو الموديل سأل سؤال، بنعرض السؤال من غير مسودة (مفيش تخمين)', async () => {
  const B = load({
    intent: 'purchase', query: null, period: null, missing: ['qty'], question: 'الكمية كام؟', order: null,
    purchase: { supplier: null, invoiceTotal: null, items: [{ name: 'بن', qty: null, unit: null, lineTotal: null }] }
  });
  const r = await B.ask('اشتريت بن');
  assert.equal(r.headline, 'الكمية كام؟');
  assert.ok(!r.purchase, 'مفيش مسودة تتسجل قبل ما يجاوب');
});

test('أمر طاولة بيتحول لمسودة أوردر بأسماء المنيو الحقيقية', async () => {
  const B = load({
    intent: 'sale', query: null, period: null, missing: [], question: null, purchase: null,
    order: { table: 5, action: 'open', method: null, items: [{ name: 'كرك', qty: 2 }, { name: 'V60', qty: 1 }] }
  });
  const r = await B.ask('طاولة ٥ عايز ٢ كرك و واحد V60');
  assert.ok(r.order);
  assert.equal(r.order.tableId, 5);
  assert.equal(r.order.items.length, 2);
  assert.equal(r.order.items[0].productId, 'p1');
  assert.equal(r.order.total, 210);
});

test('استعلام مبيعات بيروح لدالة التقرير مع المدى الصح', async () => {
  const B = load({ intent: 'query', query: 'sales', period: 'yesterday', purchase: null, order: null, missing: [], question: null });
  const r = await B.ask('بعت كام امبارح');
  assert.ok(/مفيش مبيعات/.test(r.headline), 'بيستخدم تقرير المبيعات');
});

test('لو الـAI مش متاح بيرجع للمطابقة بالكلمات (أوفلاين)', async () => {
  const B = load(null);
  const r = await B.ask('كام مبيعات النهاردة؟');
  assert.ok(r && r.headline, 'لازم يرد من غير AI');
  assert.equal(B.route('كام مبيعات النهاردة؟'), 'sales');
});

test('مصروف كهرباء: بيفهم إنه مصروف وبيسأل عن المبلغ بدل ما يرمي اختيارات', async () => {
  const B = load({ intent: 'expense', query: null, period: null, purchase: null, order: null, expense: { category: 'كهرباء', amount: null }, missing: ['amount'], question: null });
  const r = await B.ask('سجل مصروف كهرباء');
  assert.ok(/كهرباء/.test(r.headline), 'لازم يقول كهرباء');
  assert.ok(/كام|مبلغ/.test(r.headline), 'لازم يسأل عن المبلغ');
  assert.ok(!r.purchase && !r.order, 'مفيش تسجيل قبل التأكيد');
});

test('جملة غامضة: بيسأل «مصروف ولا مشتريات؟» ويحفظ السؤال للتعلم', async () => {
  const B = load({ intent: 'unknown', query: null, period: null, purchase: null, order: null, expense: null, missing: [], question: 'ده مصروف ولا مشتريات؟' });
  const r = await B.ask('دفعت ٥٠٠ حاجة للكافيه');
  assert.equal(r.headline, 'ده مصروف ولا مشتريات؟');
  assert.deepEqual(r.suggestions, ['مصروف', 'مشتريات']);
  assert.ok(B._settings.batmanClarify && B._settings.batmanClarify.text, 'لازم يحفظ السؤال عشان يتعلم من الإجابة');
});

test('التعلم: إجابة «مصروف» بتتحفظ كأمثلة تتبعت للموديل بعد كده', async () => {
  const B = load({ intent: 'expense', query: null, period: null, purchase: null, order: null, expense: { category: 'كهرباء', amount: 500 }, missing: [], question: null });
  B._settings.batmanClarify = { text: 'دفعت ٥٠٠ كهرباء' };
  const r = await B.ask('مصروف');
  const learned = await B.learnedExamples();
  assert.equal(learned.length, 1, 'لازم يتحفظ مثال واحد');
  assert.equal(learned[0].answer, 'expense');
  assert.ok(/كهرباء/.test(learned[0].text), 'المثال لازم يحمل الجملة الأصلية');
});
