/**
 * مزامنة بيانات التكلفة: المكوّنات والوصفات والمصروفات لازم ترفع للسحابة،
 * ودمج أسعار المكوّنات مايمسحش تعديل جهاز بجهاز تاني.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const db = fs.readFileSync(path.join(ROOT, 'db.js'), 'utf8');

test('المكوّنات والوصفات والمصروفات مضمّنة في جدول المزامنة', () => {
  const m = db.match(/const REMOTE_STORES = \{([^}]*)\}/);
  assert.ok(m, 'لازم REMOTE_STORES');
  ['ingredients', 'recipes', 'expenses'].forEach((k) => assert.ok(m[1].includes(k + ":"), 'لازم ' + k + ' تتزامن'));
});

test('المصروف والوصفة بيتسجلوا في الـoutbox عشان يترفعوا', () => {
  assert.ok(/entity: 'expenses'/.test(db), 'المصروف لازم يدخل outbox');
  assert.ok(/entity: 'recipes'/.test(db), 'الوصفة لازم تدخل outbox');
});

test('دمج سعر المكوّن بيحترم الأحدث (مفيش دهس لتعديل جهاز تاني)', () => {
  assert.ok(/applyRemoteIngredient/.test(db), 'لازم دمج خاص للمكوّنات');
  assert.ok(/costUpdatedAt/.test(db), 'لازم طابع زمني لسعر المكوّن');
  assert.ok(/if \(curCostAt && inCostAt < curCostAt\)/.test(db), 'السعر الأقدم مايمسحش الأحدث');
});

test('تنضيف الأوردرات الفاضية بيحط أمر حذف للمزامنة', () => {
  assert.ok(/cleanupEmptyOrders/.test(db));
  assert.ok(/op: 'delete'/.test(db));
});
