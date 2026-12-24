import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.qrcode = require('../vendor/qrcode.js');
await import('../format.js');
await import('../receipt.js');
const R = globalThis.LuccaReceipt;
const order = { orderNumber:'TEST-123', tableId:14, openedAt:'2026-12-18T14:10:00Z', status:'open', subtotal:160, discount:10, total:150, paidTotal:80, paymentMethod:'cash' };
const items = [{ name:'V60', qty:2, price:80 }];

test('partial receipt retains the discount, recorded payment and outstanding; inputs are escaped', () => {
  const ar = R.html({order, items:[{...items[0], name:'<name> & Café'}], payment:{amount:80, method:'cash', paidAt:'2026-12-18T14:15:00Z'}},{instagram:'<social>'});
  assert.match(ar,/dir="rtl"/);
  assert.match(ar,/إيصال دفعة جزئية/);
  assert.match(ar,/الخصم/);
  assert.match(ar,/المتبقي للدفع<\/span><bdi>70 ج\.م/);
  assert.match(ar,/&lt;name&gt; &amp; Café/);
  assert.match(ar,/&lt;social&gt;/);
  assert.doesNotMatch(ar,/<name>|<social>/);
  assert.match(ar,/class="r-qr"/);
});

test('unpaid print is clearly a draft and does not generate an invoice QR', () => {
  const ar = R.html({order:{...order, paidTotal:0}, items});
  assert.match(ar,/طلب غير مدفوع/);
  assert.doesNotMatch(ar,/class="r-qr"/);
});

test('English reprint preserves stored item names, shows real methods and cash change', () => {
  const en = R.html({order:{...order,status:'settled',paidTotal:150,settledAt:'2026-12-18T15:00:00Z',change:30}, items, payments:[{ method:'card',amount:80 },{ method:'cash',amount:70 }]},{},'en');
  assert.match(en,/dir="ltr"/);
  assert.match(en,/V60/);
  assert.match(en,/Card \/ Cash/);
  assert.match(en,/Cash change<\/span><bdi>30 EGP/);
  assert.doesNotMatch(en,/Still due|Instagram|Facebook/);
});

test('QR data is a text record with invoice number, issuance time and exact total', () => {
  const time = new Date('2026-12-18T14:15:00Z');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(R.qrPayload(order,time))), {receipt:'TEST-123',date:time.toISOString(),total:'150.00',currency:'EGP'});
});

test('both receipt languages print Latin numbers and Cairo dates, preserving RTL for Arabic', () => {
  const legacy = {...order, tableId:'١٤',orderNumber:'TEST-۱۲۳'};
  const payment = {amount:80,method:'cash',paidAt:'2026-12-18T16:02:00Z'};
  for (const lang of ['ar','en']) {
    const html = R.html({order:legacy,items,payment},{phone:'٠١٠٠٠٠٠٠٠٠٠'},lang);
    assert.doesNotMatch(html, /[٠-٩۰-۹]/);
    assert.match(html, /2026\/12\/18 · 6:02 PM/);
    assert.match(html, /TEST-123/);
    assert.match(html, /<bdi>14<\/bdi>/);
  }
  assert.equal(globalThis.LuccaFormat.time('2026-12-18T22:02:00Z'),'12:02 AM');
  assert.equal(globalThis.LuccaFormat.day('2026-12-18'),'2026/12/18');
});

test('shared currency output keeps Latin counts, fractions and the Arabic currency label', () => {
  const F = globalThis.LuccaFormat;
  assert.equal(F.money(70),'70 ج.م');
  assert.equal(F.money('۱۵۰٫۲۵'),'150.25 ج.م');
  assert.equal(F.digits('مدفوع ٨٠ · ١ دفعة'),'مدفوع 80 · 1 دفعة');
});

test('الفاتورة بتوضح خصم الصنف وخصم النسبة', () => {
  const withDiscounts = { ...order, subtotal:140, grossSubtotal:160, itemDiscount:20, discountType:'percent', discountValue:10, discount:14, total:126 };
  const ar = R.html({ order: withDiscounts, items:[{ name:'V60', qty:2, price:80, discount:20, discountType:'percent', discountValue:25 }, { name:'V60', qty:1, price:80 }] });
  assert.match(ar, /خصم أصناف/);
  assert.match(ar, /الخصم \(?10%\)?/);
  assert.match(ar, /−14 ج\.م/);
  assert.match(ar, /126 ج\.م/);
  assert.match(ar, /خصم أصناف 20 ج\.م \(25%\)/);
});
