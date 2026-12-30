/**
 * اختبار سلامة ملفات الواجهة: كل ملف مذكور موجود، الأيقونات والـmanifest سليمة،
 * وإصدار الكاش في index.html مطابق لإصدار الـservice worker.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('كل ملف مذكور في index.html موجود', () => {
  const html = read('index.html');
  const refs = [...html.matchAll(/(?:src|href)="([^"?#]+\.(?:js|css|webmanifest|png))(?:\?[^"]*)?"/g)].map((m) => m[1]);
  assert.ok(refs.length > 5, 'لازم يكون فيه ملفات مذكورة');
  for (const r of refs) {
    assert.ok(fs.existsSync(path.join(ROOT, r)), 'الملف مش موجود: ' + r);
  }
});

test('قايمة الكاش في sw.js كلها ملفات موجودة', () => {
  const sw = read('sw.js');
  const block = sw.match(/const SHELL = \[([\s\S]*?)\];/);
  assert.ok(block, 'لازم يكون فيه SHELL');
  const files = [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1].split('?')[0]);
  assert.ok(files.length > 5);
  for (const f of files) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), 'ملف الكاش مش موجود: ' + f);
  }
});

test('إصدار الكاش متطابق بين index.html و sw.js', () => {
  const html = read('index.html');
  const sw = read('sw.js');
  const htmlVer = html.match(/app\.js\?v=([\d.]+)/);
  const swVer = sw.match(/lucca-cashier-v([\d.]+)/);
  assert.ok(htmlVer && swVer, 'لازم يكون فيه إصدار في الاتنين');
  assert.equal(htmlVer[1], swVer[1], 'نسخة index.html لازم تساوي نسخة الـservice worker');
});

test('manifest سليم وفيه الحقول المطلوبة', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.ok(m.name, 'name مطلوب');
  assert.ok(m.start_url, 'start_url مطلوب');
  assert.equal(m.display, 'standalone');
  assert.ok(Array.isArray(m.icons) && m.icons.length >= 2, 'لازم أيقونتين على الأقل');
  for (const icon of m.icons) {
    assert.ok(fs.existsSync(path.join(ROOT, icon.src.split('?')[0])), 'أيقونة مش موجودة: ' + icon.src);
  }
});

test('مفيش مكتبات خارجية في الواجهة (كل السكربتات محلية)', () => {
  const html = read('index.html');
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  for (const s of scripts) {
    assert.ok(!/^https?:\/\//.test(s), 'سكربت خارجي مش مسموح: ' + s);
  }
});

test('الهيدرز الأمنية موجودة في _headers', () => {
  const h = read('_headers');
  for (const needle of ['Content-Security-Policy', 'X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy']) {
    assert.ok(h.includes(needle), 'هيدر ناقص: ' + needle);
  }
});
