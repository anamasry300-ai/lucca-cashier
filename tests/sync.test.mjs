/**
 * اختبار توقيع المزامنة: HMAC-SHA256 على (ختم الوقت + nonce + الجسم).
 * بيتأكد إن توقيع العميل مطابق لتوقيع مستقل (node crypto) — يعني السيرفر هيقبله.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');
const code = fs.readFileSync(path.join(ROOT, 'sync.js'), 'utf8');

function loadSync() {
  const win = {
    LuccaDB: { getSetting: async () => null, setSetting: async () => {}, pendingOutbox: async () => [], markSynced: async () => {}, applyRemote: async () => ({ applied: false }), enqueueAllForMigration: async () => 0 },
    LuccaServices: {},
    addEventListener: () => {},
    crypto: globalThis.crypto
  };
  new Function('window', 'crypto', 'document', 'fetch', code)(win, globalThis.crypto, undefined, () => {});
  return win.LuccaSync;
}

test('التوقيع مطابق لـ HMAC-SHA256 القياسي', async () => {
  const S = loadSync();
  assert.ok(S && S._sign, 'لازم يكون فيه دالة توقيع');
  const secret = 'a'.repeat(64);
  const ts = '1766000000000';
  const nonce = 'deadbeefdeadbeef';
  const body = JSON.stringify({ changes: [{ entity: 'orders', entityId: 'o-1' }] });
  const msg = ts + '.' + nonce + '.' + body;
  const expected = crypto.createHmac('sha256', secret).update(msg).digest('hex');
  const actual = await S._sign(secret, msg);
  assert.equal(actual, expected);
});

test('أي تغيير في الجسم بيغيّر التوقيع', async () => {
  const S = loadSync();
  const secret = 'b'.repeat(64);
  const base = '1766000000000.n1.';
  const a = await S._sign(secret, base + '{"x":1}');
  const b = await S._sign(secret, base + '{"x":2}');
  assert.notEqual(a, b);
});

test('سر مختلف = توقيع مختلف', async () => {
  const S = loadSync();
  const msg = '1.2.3';
  assert.notEqual(await S._sign('a'.repeat(64), msg), await S._sign('b'.repeat(64), msg));
});

test('الـWorker بيستخدم نفس ترتيب التوقيع', () => {
  const worker = fs.readFileSync(path.join(ROOT, 'sync', 'worker.js'), 'utf8');
  assert.ok(worker.includes("ts + '.' + nonce + '.' + (bodyText || '')"), 'ترتيب التوقيع في السيرفر لازم يطابق العميل');
  assert.ok(worker.includes('x-sig'), 'لازم يقرأ الهيدر x-sig');
  assert.ok(worker.includes('replay'), 'لازم يمنع إعادة الإرسال');
  assert.ok(worker.includes('CLOCK_SKEW_MS'), 'لازم يكون فيه نافذة زمنية');
});
