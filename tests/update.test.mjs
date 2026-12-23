/**
 * قسم التحديث والمزامنة:
 *  1) نسخة البرنامج لازم تكون واحدة في index.html وsw.js وapp.js — وإلا التحديث بيوصل ناقص.
 *  2) الاستعادة الكاملة من السحابة لازم تقرا من أول تغيير (since=0) مش من آخر seq.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const code = read('sync.js');

function loadSync(opts) {
  const o = opts || {};
  const settings = {
    syncConfig: ('cfg' in o) ? o.cfg : { deviceId: 'dev-1', deviceSecret: 'a'.repeat(64), restaurantId: 'r1', lastSeq: 900, migrated: true }
  };
  const applied = [];
  const win = {
    LuccaDB: {
      getSetting: async (k, d) => (k in settings ? settings[k] : d),
      setSetting: async (k, v) => { settings[k] = v; },
      pendingOutbox: async () => [],
      markSynced: async () => {},
      applyRemote: async (entity, payload) => { applied.push([entity, payload.id]); return { applied: true }; },
      hasEquivalentPayment: async () => false,
      enqueueAllForMigration: async () => 0
    },
    LuccaServices: {},
    addEventListener: () => {},
    crypto: globalThis.crypto
  };
  const calls = [];
  const fetchStub = async (url) => {
    calls.push(url);
    const since = Number((url.match(/since=(\d+)/) || [])[1] || 0);
    const rows = (o.rows || []).filter((r) => r.seq > since);
    return { ok: true, json: async () => ({ ok: true, changes: rows }) };
  };
  new Function('window', 'crypto', 'document', 'fetch', code)(win, globalThis.crypto, undefined, fetchStub);
  return { S: win.LuccaSync, settings, applied, calls };
}

test('نسخة البرنامج متطابقة في index.html وsw.js وapp.js', () => {
  const sw = read('sw.js');
  const html = read('index.html');
  const app = read('app.js');
  const swV = (sw.match(/VERSION\s*=\s*'lucca-cashier-v([\d.]+)'/) || [])[1];
  const appV = (app.match(/APP_VERSION\s*=\s*'([\d.]+)'/) || [])[1];
  assert.ok(swV, 'لازم VERSION في sw.js');
  assert.ok(appV, 'لازم APP_VERSION في app.js');
  assert.equal(appV, swV, 'app.js وsw.js لازم يكونوا نفس النسخة');

  const htmlRefs = [...html.matchAll(/\?v=([\d.]+)/g)].map((m) => m[1]);
  assert.ok(htmlRefs.length > 0, 'لازم ?v= في index.html');
  htmlRefs.forEach((v) => assert.equal(v, appV, 'كل ?v= في index.html لازم يطابق النسخة'));

  const shellRefs = [...sw.matchAll(/\?v=([\d.]+)/g)].map((m) => m[1]);
  assert.ok(shellRefs.length > 0, 'لازم ?v= في SHELL جوه sw.js');
  shellRefs.forEach((v) => assert.equal(v, appV, 'SHELL في sw.js لازم يطابق النسخة'));
});

test('الاستعادة الكاملة بتسحب من أول تغيير حتى لو lastSeq متقدم', async () => {
  const rows = [
    { seq: 1, entity: 'products', entity_id: 'p1', payload: JSON.stringify({ id: 'p1', name: 'كابتشينو' }) },
    { seq: 2, entity: 'orders', entity_id: 'o1', payload: JSON.stringify({ id: 'o1', total: 50 }) },
    { seq: 3, entity: 'payments', entity_id: 'pay1', payload: JSON.stringify({ id: 'pay1', orderId: 'o1' }) }
  ];
  const h = loadSync({ rows });
  const r = await h.S.restoreAll();
  assert.equal(r.received, 3, 'لازم يستقبل كل التغييرات');
  assert.equal(r.applied, 3, 'لازم يطبق كل التغييرات');
  assert.deepEqual(h.applied.map((a) => a[1]), ['p1', 'o1', 'pay1']);
  assert.ok(h.calls[0].includes('since=0'), 'لازم يبدأ من صفر مش من آخر seq');
  assert.equal(h.settings.syncConfig.lastSeq, 3, 'لازم يحدّث آخر seq بعد السحب');
});

test('الاستعادة بترفض لو الجهاز مش مربوط بالسحابة', async () => {
  const h = loadSync({ cfg: null });
  await assert.rejects(() => h.S.restoreAll(), /مش مربوط/);
});

test('الاستعادة بتتجاهل التغييرات المشوهة بدل ما توقف', async () => {
  const rows = [
    { seq: 1, entity: 'products', entity_id: 'bad', payload: '{مش JSON' },
    { seq: 2, entity: 'products', entity_id: 'p2', payload: JSON.stringify({ id: 'p2', name: 'شاي' }) }
  ];
  const h = loadSync({ rows });
  const r = await h.S.restoreAll();
  assert.equal(r.applied, 1, 'السطر السليم بس هو اللي يتطبق');
  assert.deepEqual(h.applied.map((a) => a[1]), ['p2']);
});
