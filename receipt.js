(function (g) {
    'use strict';
    const labels = {
        ar: { invoice:'فاتورة', draft:'طلب غير مدفوع', partial:'إيصال دفعة جزئية', date:'التاريخ والوقت', type:'نوع الطلب', dine:'داخل الكافيه', takeaway:'تيك أواي', delivery:'دليفري', table:'الطاولة', cashier:'الكاشير', item:'الصنف', qty:'الكمية × السعر', line:'القيمة', subtotal:'المجموع الفرعي', discount:'الخصم', itemsDiscount:'خصم أصناف', gross:'قبل الخصم', total:'الإجمالي', paid:'إجمالي المدفوع', due:'المتبقي للدفع', current:'الدفعة الحالية', change:'الباقي للعميل', method:'طريقة الدفع', cash:'كاش', card:'بطاقة', transfer:'تحويل', thanks:'شكرًا لزيارتكم', qr:'بيانات الفاتورة', demo:'نموذج للطباعة • غير صالح للتحصيل', in:'إنستجرام', fb:'فيسبوك' },
        en: { invoice:'Receipt', draft:'Unpaid order', partial:'Partial payment receipt', date:'Date & time', type:'Order type', dine:'Dine-in', takeaway:'Takeaway', delivery:'Delivery', table:'Table', cashier:'Cashier', item:'Item', qty:'Qty × Price', line:'Amount', subtotal:'Subtotal', discount:'Discount', itemsDiscount:'Item discount', gross:'Before discount', total:'Total', paid:'Total paid', due:'Still due', current:'This payment', change:'Cash change', method:'Payment', cash:'Cash', card:'Card', transfer:'Transfer', thanks:'Thank you for visiting', qr:'Receipt details', demo:'Print sample · Not for payment', in:'Instagram', fb:'Facebook' }
    };
    const F = g.LuccaFormat;
    const escape = (s) => F.digits(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
    const validDate = (value) => { const d = new Date(value || NaN); return Number.isFinite(d.getTime()) ? d : null; };
    function qrPayload(o, stamp) {
        return new URLSearchParams({receipt:F.digits(o.orderNumber).slice(0,90),date:stamp.toISOString(),total:Number(o.total || 0).toFixed(2),currency:'EGP'}).toString();
    }
    function qrSvg(payload) {
        if (typeof g.qrcode !== 'function') return '';
        const code = g.qrcode(0, 'M'); code.addData(payload); code.make();
        const n = code.getModuleCount(); const runs = [];
        for (let y = 0; y < n; y++) for (let x = 0; x < n;) {
            if (!code.isDark(y,x)) { x++; continue; }
            const start = x;
            do { x++; } while (x < n && code.isDark(y,x));
            const w = x - start;
            runs.push(`M${start+4} ${y+4}h${w}v1h-${w}z`);
        }
        return `<svg class="r-qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n+8} ${n+8}" aria-label="QR"><rect width="100%" height="100%" fill="white"/><path fill="black" shape-rendering="crispEdges" d="${runs.join('')}"/></svg>`;
    }
    function html(result, profile = {}, language = 'ar') {
        const isEn = language === 'en'; const l = isEn ? labels.en : labels.ar;
        const money = n => `${F.number(n)} ${isEn ? 'EGP' : 'ج.م'}`;
        const o = result.order; const p = result.payment;
        const items = result.items || []; const history = result.payments || [];
        const paid = Math.max(0, Number(o.paidTotal ?? result.paidTotal ?? (o.status === 'settled' ? o.total : 0)) || 0);
        const due = Math.max(0, Math.round((Number(o.total || 0) - paid) * 100) / 100);
        const partial = paid > 0 && due > 0;
        const draft = (o.status === 'open' || result.settled === false) && paid === 0;
        const title = draft ? l.draft : partial ? l.partial : l.invoice;
        const finalStamp = o.settledAt || (Array.from(history).reverse().find(row => Number(row.amount) > 0) || {}).paidAt;
        const stamp = validDate(partial && p ? p.paidAt : finalStamp) || validDate(o.openedAt);
        const qrStamp = stamp;
        const dt = stamp ? F.dateTime(stamp) : '';
        const methods = [...new Set(history.filter(row => Number(row.amount)>0).map(row => row.method).concat(p?.method || o.paymentMethod || []).filter(Boolean))];
        const cashier = p?.receivedBy?.name || o.settledBy?.name || o.openedBy?.name || o.cashier;
        const change = p?.change ?? o.change;
        const itemDiscount = Math.round((Number(o.itemDiscount) || 0) * 100) / 100;
        const grossSubtotal = Math.round(((Number(o.grossSubtotal != null ? o.grossSubtotal : (Number(o.subtotal || 0) + itemDiscount))) || 0) * 100) / 100;
        const line = (key,value,style='',dir='auto') => `<div class="r-row ${style}"><span>${escape(key)}</span><bdi${dir==='ltr'?' dir="ltr"':''}>${escape(value)}</bdi></div>`;
        const footerAlreadyThanks = /^\s*شكر/.test(String(profile.footer || ''));
        const socials = [[l.in,profile.instagram],[l.fb,profile.facebook]].filter(([,text])=>text);
        const qr = qrStamp && o.orderNumber && !draft ? qrSvg(qrPayload(o,qrStamp)) : '';
        return `<article class="r-paper" lang="${isEn?'en':'ar'}" dir="${isEn?'ltr':'rtl'}">
          <header class="r-head"><svg class="r-brand" viewBox="0 0 212 46" role="img" aria-label="LUCCA"><text x="106" y="36" text-anchor="middle" font-family="Arial,sans-serif" font-size="41" font-weight="700" letter-spacing="10">LUCCA</text></svg>
          <div class="r-specialty" dir="ltr">SPECIALTY COFFEE</div><div class="r-tagline" dir="ltr">Art in every cup</div>
          ${profile.address?`<div class="r-contact"><bdi>${escape(profile.address)}</bdi></div>`:''}${profile.phone?`<div class="r-contact"><bdi dir="ltr">${escape(profile.phone)}</bdi></div>`:''}</header>
          ${result.demo?`<div class="r-demo">${l.demo}</div>`:''}<div class="r-identity"><span>${title}</span><bdi>#${escape(o.orderNumber)}</bdi></div>
          <section class="r-meta">${dt?line(l.date,dt,'','ltr'):''}${line(l.type,o.tableId != null ? l.dine : o.type==='delivery'?l.delivery:l.takeaway)}${o.tableId != null ? line(l.table,F.number(o.tableId)):''}${cashier?line(l.cashier,cashier):''}</section>
          <table class="r-items"><colgroup><col style="width:44%"><col style="width:31%"><col style="width:25%"></colgroup><thead><tr><th>${l.item}</th><th>${l.qty}</th><th>${l.line}</th></tr></thead><tbody>${items.map(i=>{const grossLine=Math.round(i.qty*i.price*100)/100;const d=Math.min(Number(i.discount)||0,grossLine);return `<tr><td><bdi>${escape(isEn && i.nameEn ? i.nameEn : i.name)}</bdi>${d>0?`<div class="r-item-disc">${l.itemsDiscount} ${escape(money(d))}${i.discountType==='percent'?` (${escape(F.number(i.discountValue))}%)`:''}</div>`:''}</td><td><span class="r-calc" dir="ltr"><bdi>${escape(F.number(i.qty))}</bdi><span>×</span><bdi>${escape(F.number(i.price))}</bdi></span></td><td><bdi>${escape(F.number(grossLine-d))}</bdi></td></tr>`}).join('')}</tbody></table>
          <section class="r-totals">${line(l.subtotal,money(grossSubtotal))}${Number(itemDiscount)>0?line(l.itemsDiscount,'−'+money(itemDiscount)):''}${o.discount ? line(o.discountType==='percent'?`${l.discount} (${F.number(o.discountValue)}%)`:l.discount,'−'+money(o.discount)):''}${line(l.total,money(o.total),'r-grand')}${partial && p ? line(l.current,money(p.amount)):''}${(partial || draft) ? line(l.paid,money(paid))+line(l.due,money(due),'r-due'):''}${methods.length ? line(l.method,methods.map(m=>l[m] || m).join(' / ')):''}${Number(change)>0 ? line(l.change,money(change)):''}</section>
          ${qr?`<div class="r-scan">${qr}<div><strong>${l.qr}</strong><div><bdi>#${escape(o.orderNumber)}</bdi></div></div></div>`:''}
          <footer class="r-foot">${isEn || !footerAlreadyThanks ? `<strong>${l.thanks}</strong>` : ''}${isEn && !footerAlreadyThanks?'<div lang="ar" dir="rtl">شكرًا</div>':''}${profile.footer?`<div><bdi>${escape(profile.footer)}</bdi></div>`:''}${socials.map(([name,text])=>`<div>${escape(name)}: <bdi>${escape(text)}</bdi></div>`).join('')}</footer></article>`;
    }
    g.LuccaReceipt = { html, qrPayload };
})(typeof window === 'undefined' ? globalThis : window);
