/** برنامج الولاء: كل ٦ طلبات مدفوعة = واحد مجاني، والأختام مربوطة بالطلبات مش بالساعة. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const db = fs.readFileSync(path.join(ROOT, 'db.js'), 'utf8');
const services = fs.readFileSync(path.join(ROOT, 'services.js'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');

test('جدول العملاء موجود وبيتزامن زي باقي البيانات', () => {
  assert.ok(/name: 'customers'/.test(db), 'لازم store للعملاء');
  assert.ok(/customers: 'customers'/.test(db), 'العملاء لازم يتزامنوا');
  assert.ok(/entity: 'customers'/.test(db), 'كل عميل لازم يدخل outbox');
});

test('الهدف ٦ طلبات والطلب السادس هو المجاني', () => {
  assert.ok(/const LOYALTY_TARGET = 6;/.test(services));
  assert.ok(/free: stamps >= LOYALTY_TARGET - 1/.test(services), 'المجاني بعد ٥ أختام');
});

test('الختم بيتحسب مرة واحدة بعد ما الطلب يتقفل', () => {
  assert.ok(/if \(order\.status !== 'settled'\) return null;/.test(services));
  assert.ok(/order\.loyaltyStampedAt/.test(services), 'مفيش ختم مكرر لنفس الطلب');
  assert.ok(/S\.loyalty\.onSettled\(orderId\)/.test(app), 'الواجهة بتنادي الختم بعد الدفع');
});

test('الرقم هو معرّف العميل ومن غير رموز', () => {
  assert.ok(/replace\(\/\[\^0-9\]\/g, ''\)/.test(services));
});

test('الواجهة فيها خانة الرقم وكارت المجاني', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(/id="loyaltyPhone"/.test(html));
  assert.ok(/id="loyaltyFree"/.test(html));
  assert.ok(/id="btnLoyaltyApply"/.test(html));
});
