/** تعديل الأوردر المقفول: طرق دفع (كاش/فيزا/تحويل/إنستا باي) + تاريخ تعديلات بلا مسح. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const db = fs.readFileSync(path.join(ROOT, 'db.js'), 'utf8');
const services = fs.readFileSync(path.join(ROOT, 'services.js'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

test('طرق الدفع فيها إنستا باي', () => {
  assert.ok(/const METHODS = \['cash', 'card', 'transfer', 'instapay'\]/.test(services));
  assert.ok(/data-method="instapay"/.test(html), 'الزرار لازم يظهر في شاشة الدفع');
});

test('تعديل طريقة الدفع بيسجل تاريخ على الطلب وسطر في السجل', () => {
  assert.ok(/async function editPaymentMethod/.test(db));
  assert.ok(/action: 'payment_method'/.test(db), 'سطر تاريخ على الطلب');
  assert.ok(/payment\.method_change/.test(db), 'سطر في سجل النظام');
  assert.ok(/methodHistory/.test(db), 'الدفعة نفسها بتحتفظ بتاريخ طرقها');
});

test('التعديل للمشرف/المدير بس ومش بيمسح أي دفعة', () => {
  assert.ok(/async changePaymentMethod/.test(services));
  assert.ok(/guardSupervisor\(\);\s*\n\s*const m = validate.method/.test(services));
  assert.ok(!/payments\.delete/.test(db), 'مفيش حذف لدفعة');
});

test('شاشة التقرير فيها قائمة الفواتير المقفولة ومودال التعديل', () => {
  assert.ok(/id="editPayModal"/.test(html));
  assert.ok(/renderSettledList/.test(app));
});

test('الاسترداد بيتسجل في تاريخ الطلب وبيظهر على الفاتورة المقفولة', () => {
  assert.ok(/action: 'refund'/.test(db), 'سطر تاريخ للاسترداد');
  assert.ok(/openRefundFor/.test(app), 'استرداد من قائمة الفواتير المقفولة');
  assert.ok(/↩️ استرداد/.test(app), 'زرار الاسترداد موجود');
});
