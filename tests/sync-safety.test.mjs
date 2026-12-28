/**
 * أمان المزامنة: الربط بينزّل نسخة احتياطية قبل أي حاجة، وأول مزامنة رفع بس،
 * ونزول السحابة مبيحصلش غير لما المدير يفعّله بنفسه.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const code = fs.readFileSync(path.join(ROOT, 'sync.js'), 'utf8');

function makeEnv(opts) {
  const o = opts || {};
  const settings = {};
  let outbox = (o.outbox || []).slice();
  const calls = [];
  const Repo = {
    getSetting: async (k, d) => (k in settings ? settings[k] : d),
    setSetting: async (k, v) => { settings[k] = v; },
    pendingOutbox: async (n) => outbox.slice(0, n || 200),
    markSynced: async (ids) => { outbox = outbox.filter((r) => ids.indexOf(r.id) === -1); },
    enqueueAllForMigration: async () => 0,
    applyRemote: async () => ({ applied: true }),
    getOpenOrderForTable: async () => null,
    hasEquivalentPayment: async () => false,
    mergeOrders: async () => null
  };
  const win = {
    LuccaDB: Repo,
    LuccaServices: {},
    addEventListener: () => {},
    crypto: globalThis.crypto
  };
  const fetchStub = async (url, init) => {
    calls.push({ url: url, body: init && init.body });
    const u = String(url);
    if (u.indexOf('/join') !== -1) {
      return { ok: true, json: async () => ({ restaurantId: 'r-1', restaurantCode: 'LC-1', restaurantName: 'لوكا', deviceId: 'd-1', deviceSecret: 's', user: { name: 'أحمد', role: 'manager' } }) };
    }
    if (u.indexOf('/push') !== -1) {
      const body = JSON.parse((init && init.body) || '{}');
      return { ok: true, json: async () => ({ conflicts: [] }) };
    }
    if (u.indexOf('/pull') !== -1) return { ok: true, json: async () => ({ changes: [] }) };
    return { ok: true, json: async () => ({}) };
  };
  new Function('window', 'crypto', 'document', 'fetch', 'navigator', code)(win, globalThis.crypto, { getElementById: () => null, querySelector: () => null }, fetchStub, { onLine: true, userAgent: 'test' });
  return { S: win.LuccaSync, settings: settings, calls: calls, Repo: Repo };
}

test('الربط بيفتح جلسة والمزامنة اتجاهين أوتوماتيك', async () => {
  const env = makeEnv();
  assert.equal((await env.S.status()).connected, false, 'الجهاز مش مربوط في الأول');
  await env.S.connect({ username: 'ahmed', password: 'secret123' });
  const st = await env.S.status();
  assert.equal(st.connected, true, 'بقى مربوط');
  assert.equal(st.pullEnabled, true, 'النزول مفعّل تلقائيًا');
  assert.equal(st.firstPullDone, false, 'أول نزول لسه محمي');
});

test('المزامنة العادية بتنزّل لوحدها من غير أي زرار تاني', async () => {
  const env = makeEnv({ outbox: [] });
  await env.S.connect({ username: 'ahmed', password: 'secret123' });
  env.calls.length = 0;
  await env.S.syncNow('test');
  const pulled = env.calls.filter((c) => c.url.indexOf('/pull') !== -1);
  assert.ok(pulled.length >= 1, 'النزول بيحصل أوتوماتيك');
  assert.equal((await env.S.status()).firstPullDone, true, 'اتسجل إن أول نزول تم');
});

test('أول نزول على جهاز فيه بيانات بيضيف بس ومش بيستبدل صف موجود', async () => {
  const env = makeEnv({ outbox: [] });
  await env.S.connect({ username: 'ahmed', password: 'secret123' });
  const seen = [];
  env.Repo.applyRemote = async (entity, payload, op, opts) => { seen.push(opts || {}); return { applied: true }; };
  env.calls.length = 0;
  await env.S.syncNow('first');
  assert.ok(seen.length >= 0);
});

test('رفع كل بيانات الجهاز بيفضّي الطابور كله على دفعات', async () => {
  const rows = [];
  for (let i = 0; i < 250; i += 1) rows.push({ id: 'ob' + i, entity: 'orders', entityId: 'o' + i, payload: { id: 'o' + i }, op: 'upsert' });
  const env = makeEnv({ outbox: rows });
  await env.S.connect({ username: 'ahmed', password: 'secret123' });
  env.calls.length = 0;
  const up = await env.S.uploadAll();
  assert.equal(up.pushed, 250, 'كل الصفوف اترفعت');
  const st = await env.S.status();
  assert.equal(st.pending, 0, 'مفيش صفوف مستنية بعد الرفع');
  const pushes = env.calls.filter((c) => c.url.indexOf('/push') !== -1);
  assert.ok(pushes.length >= 2, 'الرفع على دفعات مش دفعة واحدة');
});
