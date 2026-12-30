/**
 * باتمان — مساعد التقارير بالعربي.
 * قواعد صارمة:
 *  - مفيش أي API خارجي ومفيش أي تخمين: كل رقم بييجي من LuccaServices.report.*
 *  - مفيش حساب جوه طبقة الكلام: المطابقة بتختار الدالة، والدالة بترجّع الأرقام.
 *  - لو السؤال مش مفهوم: "مش فاهم السؤال" + ٣ اختيارات قريبة.
 *  - لو البيانات ناقصة: يقول كده بصراحة + الخطوة اللي تخلّي الرقم دقيق.
 */
(function (global) {
    'use strict';

    const S = window.LuccaServices;
    const money = (n) => global.LuccaFormat.money(n);
    const num = (n) => global.LuccaFormat.number(n);
    /** جمع عربي مبسّط: ١ فاتورة / فاتورتين / ٣ فواتير / ١١ فاتورة */
    function plural(n, one, two, few, many) {
        const v = Number(n) || 0;
        if (v === 1) return one;
        if (v === 2) return two;
        if (v >= 3 && v <= 10) return num(v) + ' ' + few;
        return num(v) + ' ' + many;
    }
    const invoicesText = (n) => plural(n, 'فاتورة واحدة', 'فاتورتين', 'فواتير', 'فاتورة');

    // ---------- أدوات التواريخ (تنسيق YYYY-MM-DD زي باقي التطبيق) ----------
    function dayKey(d) {
        const x = d ? new Date(d) : new Date();
        return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
    }
    function shift(days) {
        const d = new Date();
        d.setDate(d.getDate() + days);
        return dayKey(d);
    }
    const today = () => dayKey();
    const yesterday = () => shift(-1);
    const weekAgo = () => shift(-6);   // آخر ٧ أيام شامل النهاردة
    const monthAgo = () => shift(-29); // آخر ٣٠ يوم

    // ---------- المطابقة ----------
    const has = (text, words) => words.some((w) => text.indexOf(w) !== -1);

    const KEYWORDS = {
        sales: ['مبيعات', 'مبيعاتي', 'كسبت', 'دخل', 'إيراد', 'ايراد', 'بعت', 'البيع'],
        cash: ['كاش', 'نقدي', 'نقد'],
        card: ['فيزا', 'ڤيزا', 'كارت', 'بطاقة', 'ماستر'],
        payment: ['طريقة الدفع', 'طرق الدفع', 'دفع'],
        products: ['أصناف', 'اصناف', 'صنف', 'مبيع', 'أكثر', 'اكتر', 'الأكثر'],
        invoice: ['فاتورة', 'فواتير', 'متوسط', 'الطلب'],
        margin: ['هامش', 'تكلفة', 'كوست', 'ربح', 'خسارة'],
        stock: ['مخزون', 'مكونات', 'مكوّنات', 'المكون', 'ناقص', 'يخلص', 'قرب'],
        today: ['النهاردة', 'النهارده', 'اليوم', 'دلوقتي'],
        yesterday: ['امبارح', 'أمس', 'امس'],
        week: ['أسبوع', 'اسبوع', 'الأسبوع', '٧ أيام', '7 أيام', 'جمعة'],
        month: ['شهر', 'الشهر', '٣٠ يوم', '30 يوم'],
        weak: ['ضعيف', 'ضعيفة', 'قليل', 'قليلة', 'منخفض']
    };

    /** بيحدد المدى الزمني من نص السؤال. */
    function periodOf(text) {
        if (has(text, KEYWORDS.yesterday)) return { from: yesterday(), to: yesterday(), label: 'امبارح' };
        if (has(text, KEYWORDS.week)) return { from: weekAgo(), to: today(), label: 'آخر ٧ أيام' };
        if (has(text, KEYWORDS.month)) return { from: monthAgo(), to: today(), label: 'آخر ٣٠ يوم' };
        return { from: today(), to: today(), label: 'النهاردة' };
    }

    // ---------- الردود: كل رقم من دالة تقرير ----------
    async function answerSales(text, forced) {
        const p = forced || periodOf(text);
        const r = await S.report.range(p.from, p.to);
        if (!r.paymentCount) {
            return {
                headline: 'مفيش مبيعات مسجلة ' + p.label + '.',
                numbers: [],
                detail: 'لو في بيع حصل بالفعل، اتأكد إنه اتدفع من شاشة الطاولة (زرار دفع) — البيع غير المدفوع مش بيتحسب في المبيعات.'
            };
        }
        const cash = r.byMethod.cash || 0;
        const card = (r.byMethod.card || 0) + (r.byMethod.transfer || 0);
        return {
            headline: 'مبيعات ' + p.label + ': ' + money(r.total) + ' (' + invoicesText(r.paymentCount) + ').',
            numbers: [
                { label: 'كاش', value: money(cash) },
                { label: 'فيزا/تحويل', value: money(card) },
                { label: 'متوسط الفاتورة', value: money(r.avgTicket) }
            ],
            detail: 'المصدر: ' + plural(r.paymentCount, 'عملية دفع واحدة', 'عمليتي دفع', 'عمليات دفع', 'عملية دفع') + ' مسجلة' + (r.settledCount ? ' على ' + plural(r.settledCount, 'أوردر واحد', 'أوردرين', 'أوردرات', 'أوردر') : '') + '.'
        };
    }

    async function answerPaymentMix(text, forced) {
        const p = forced || periodOf(text);
        const r = await S.report.paymentMix(p.from, p.to);
        if (!r.total) return { headline: 'مفيش مدفوعات ' + p.label + ' عشان نحسب النسبة.', numbers: [], detail: 'سجّل أول فاتورة وأنا أحسبها فوراً.' };
        return {
            headline: 'طرق الدفع ' + p.label + ': كاش ' + num(r.cashPct) + '% وفيزا ' + num(r.cardPct) + '%.',
            numbers: [
                { label: 'كاش', value: money(r.cash) + ' (' + num(r.cashPct) + '%)' },
                { label: 'فيزا', value: money(r.card) + ' (' + num(r.cardPct) + '%)' },
                { label: 'تحويل', value: money(r.transfer) + ' (' + num(r.transferPct) + '%)' }
            ],
            detail: 'الإجمالي ' + money(r.total) + ' ' + p.label + '.'
        };
    }

    async function answerTopProducts(text, forced) {
        const p = forced || periodOf(text);
        const rows = await S.report.topProducts(p.from, p.to, 5);
        if (!rows.length) return { headline: 'مفيش أصناف مبيعة ' + p.label + '.', numbers: [], detail: 'المبيعات بتتحسب من الأوردرات المدفوعة.' };
        return {
            headline: 'أكثر ٥ أصناف مبيعاً ' + p.label + ':',
            numbers: rows.map((r, i) => ({ label: (i + 1) + '. ' + r.name, value: r.qty + ' × (' + money(r.revenue) + ')' })),
            detail: 'الترتيب بعدد الوحدات المباعة، والقيمة بين قوسين هي إجمالي إيراد الصنف.'
        };
    }

    async function answerAvgTicket(text, forced) {
        const p = forced || periodOf(text);
        const r = await S.report.avgTicket(p.from, p.to);
        if (!r.invoices) return { headline: 'مفيش فواتير مدفوعة ' + p.label + ' عشان أحسب المتوسط.', numbers: [], detail: 'المتوسط بيتحسب على الفواتير المدفوعة بس.' };
        return {
            headline: 'متوسط الفاتورة ' + p.label + ': ' + money(r.avgTicket) + '.',
            numbers: [
                { label: 'عدد الفواتير', value: num(r.invoices) },
                { label: 'الإجمالي', value: money(r.total) }
            ],
            detail: 'المتوسط = إجمالي المدفوع ÷ عدد الفواتير المدفوعة.'
        };
    }

    async function answerWeakMargins() {
        const rows = await S.report.weakMargins(30);
        const all = await S.report.range(today(), today());
        if (!rows.length) {
            return {
                headline: 'مفيش صنف هامشه أقل من ٣٠% — أو لسه مفيش مكوّنات محددة.',
                numbers: [],
                detail: 'الهامش بيتحسب للأصناف اللي ليها مكوّنات محددة بس. لو ناقص أصناف، ادخل "المخزون ← الكوست" وحدد مكوّناتها.'
            };
        }
        return {
            headline: plural(rows.length, 'صنف واحد هامشه ضعيف', 'صنفين هامشهم ضعيف', 'أصناف هامشهم ضعيف', 'صنف هامشهم ضعيف') + ' (أقل من ٣٠%):',
            numbers: rows.slice(0, 5).map((r) => ({ label: r.name, value: 'هامش ' + r.marginPct + '% · كوست ' + r.costPct + '%' })),
            detail: 'الهامش = (السعر − التكلفة) ÷ السعر. الأصناف دي محتاجة مراجعة سعر أو تقليل تكلفة.'
        };
    }

    async function answerLowStock() {
        const rows = await S.report.lowStock();
        if (!rows.length) {
            const all = await S.inventory.list();
            return {
                headline: all.length ? 'مفيش مكوّن قرب يخلص.' : 'مفيش مكوّنات متسجلة أصلاً.',
                numbers: [],
                detail: all.length ? 'كل المكوّنات فوق حد التنبيه.' : 'ابدأ بإضافة مكوّناتك في تاب "المخزون" عشان أقدر أنبهك قبل ما تخلص.'
            };
        }
        return {
            headline: plural(rows.length, 'مكوّن واحد قرب يخلص', 'مكوّنين قرب يخلصوا', 'مكوّنات قربت تخلص', 'مكوّن قرب يخلص') + ':',
            numbers: rows.slice(0, 5).map((r) => ({ label: r.name, value: r.stock + ' ' + r.unit + ' (حد التنبيه ' + r.minStock + ')' })),
            detail: 'سجّل فاتورة مشتريات من تاب المشتريات والمخزون هيتحدث لوحده.'
        };
    }


    // ================= تسجيل المشتريات بالكلام =================
    const UNIT_WORDS = [
        { u: 'كجم', words: ['كجم', 'كيلو', 'كيلوجرام', 'كيلوجرامات', 'كج'] },
        { u: 'جم', words: ['جم', 'جرام', 'جرامات', 'جرامات'] },
        { u: 'لتر', words: ['لتر', 'لترات', 'ليتر'] },
        { u: 'مل', words: ['مل', 'مليلتر'] },
        { u: 'حبة', words: ['حبة', 'حبات', 'حبه'] },
        { u: 'علبة', words: ['علبة', 'علب', 'علبه'] },
        { u: 'كيس', words: ['كيس', 'أكياس', 'اكياس'] }
    ];

    const STOP_WORDS = ['اشتريت', 'اشتري', 'شراء', 'شريت', 'سجلت', 'سجل', 'فاتورة', 'فاتوره', 'مشتريات',
        'من', 'مورد', 'المورد', 'اسمه', 'بـ', 'بسعر', 'ب', 'جنيه', 'ج.م', 'ج', 'و', 'كام', 'النهاردة'];

    function arabicDigitsToLatin(str) {
        return String(str || '').replace(/[٠-٩]/g, (ch) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(ch)))
            .replace(/[۰-۹]/g, (ch) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(ch)));
    }

    function normalizeArabic(str) {
        return arabicDigitsToLatin(str).replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
            .replace(/[ًٌٍَُِّْـ]/g, '').toLowerCase().trim();
    }

    /** هل الجملة طلب تسجيل مشتريات؟ */
    function isPurchaseText(text) {
        const t = normalizeArabic(text);
        if (has(t, ['مبيعات', 'كاش ولا', 'فيزا', 'متوسط', 'هامش', 'اكتر اصناف', 'أكثر أصناف'])) return false;
        if (has(t, ['اشتريت', 'اشتري', 'شراء', 'شريت', 'سجلت', 'مشتريات', 'فاتوره من مورد', 'فاتورة من مورد'])) return true;
        if (has(t, ['فاتوره', 'فاتورة']) && /\d/.test(arabicDigitsToLatin(t))) return true;
        // جملة فيها كمية ووحدة وسعر من غير كلمة "اشتريت"
        const qtyUnit = /\d+\s*(كجم|كيلو|كيلوجرام|لتر|جم|جرام|مل|حبه|حبة|علبه|علبة|كيس)/.test(t);
        const hasPrice = /(?:^|\s)(?:ب|بسعر)\s*\d+/.test(t);
        return qtyUnit && hasPrice;
    }

    function unitOf(word) {
        const w = normalizeArabic(word);
        for (const u of UNIT_WORDS) {
            if (u.words.some((x) => normalizeArabic(x) === w || w.indexOf(normalizeArabic(x)) !== -1)) return u.u;
        }
        return null;
    }

    /** يقسّم الجملة لبنود على "و" اللي بعدها رقم أو فاصلة. */
    function splitItems(text) {
        const t = arabicDigitsToLatin(text).replace(/\s+/g, ' ');
        const parts = t.split(/\s+و(?=\s*[\d٠-٩])|[,،+]|\s+و\s+(?=[^\s]*\s*\d)/).map((x) => x.trim()).filter(Boolean);
        return parts.length ? parts : [t];
    }

    /**
     * يستخرج البنود من جملة عربية. بيرجّع {items, supplier, invoiceTotal, missing}
     * كل بند: {nameText, qty, unit, unitPrice, lineTotal, missing:['qty'|'price'|'name']}
     */
    function parsePurchaseText(text) {
        const raw = arabicDigitsToLatin(text);
        let supplier = null;
        const supMatch = raw.match(/(?:من مورد|مورد|من)\s+([^\d,،]{2,30})/);
        if (supMatch) {
            const cand = supMatch[1].replace(/اسمه|اسمها/g, '').trim();
            if (cand && !/^(كاش|فيزا|تحويل)$/.test(cand)) supplier = cand;
        }

        // نشيل جملة المورد من النص عشان ماتدخلش في اسم البند
        let body = raw;
        if (supMatch) body = raw.replace(supMatch[0], ' ');
        const segments = splitItems(body);
        const items = [];
        segments.forEach((seg) => {
            let s2 = seg;
            // سعر البند: بعد بـ / بسعر / ب
            let unitPrice = null;
            const priceMatch = s2.match(/(?:بـ|بسعر|ب)\s*(\d+(?:[.,]\d+)?)\s*(?:جنيه|ج\.م|ج)?\s*$/);
            if (priceMatch) {
                unitPrice = Number(priceMatch[1].replace(',', '.'));
                s2 = s2.slice(0, priceMatch.index).trim();
            }
            // كمية + وحدة
            let qty = null;
            let unit = null;
            const qtyUnit = s2.match(/(\d+(?:[.,]\d+)?)\s*([^\s\d]{1,12})?/);
            if (qtyUnit) {
                qty = Number(qtyUnit[1].replace(',', '.'));
                unit = qtyUnit[2] ? unitOf(qtyUnit[2]) : null;
                s2 = (s2.slice(0, qtyUnit.index) + ' ' + s2.slice(qtyUnit.index + qtyUnit[0].length)).trim();
            }
            // الاسم: نشيل كلمات الحشو
            let nameText = s2;
            STOP_WORDS.forEach((w) => { nameText = nameText.replace(new RegExp('(^|\\s)' + w + '(\\s|$)', 'g'), ' '); });
            nameText = nameText.replace(/\s+/g, ' ').trim();
            if (!nameText) return;
            // الرقم اللي بعد "بـ" هو إجمالي البند — سعر الوحدة بيتحسب منه
            let lineTotal = unitPrice;
            let perUnit = unitPrice;
            if (lineTotal != null && qty != null && qty > 0) {
                perUnit = Math.round((lineTotal / qty) * 100) / 100;
            }
            items.push({
                nameText: nameText,
                qty: qty,
                unit: unit,
                lineTotal: lineTotal,
                unitPrice: perUnit,
                missing: [!qty ? 'qty' : null, lineTotal == null ? 'price' : null].filter(Boolean)
            });
        });

        // لو أكتر من بند وسعر واحد في الآخر → ده إجمالي الفاتورة مش سعر آخر بند
        let invoiceTotal = null;
        const priced = items.filter((i) => i.lineTotal != null);
        if (items.length > 1 && priced.length === 1) {
            const last = items[items.length - 1];
            invoiceTotal = last.lineTotal;
            last.lineTotal = null;
            last.unitPrice = null;
            last.missing = last.missing.concat(['price']).filter((v, idx, arr) => arr.indexOf(v) === idx);
        }
        return { items: items, supplier: supplier, invoiceTotal: invoiceTotal };
    }

    /** يطابق اسم مكتوب مع مكوّن موجود (تطابق تام → احتواء → تشابه كلمات). */
    function matchIngredient(nameText, ingredients) {
        const n = normalizeArabic(nameText);
        if (!n) return null;
        let hit = ingredients.find((i) => normalizeArabic(i.name) === n);
        if (hit) return hit;
        hit = ingredients.find((i) => normalizeArabic(i.name).indexOf(n) !== -1 || n.indexOf(normalizeArabic(i.name)) !== -1);
        if (hit) return hit;
        const words = n.split(' ').filter((w) => w.length > 2);
        if (!words.length) return null;
        return ingredients.find((i) => {
            const iw = normalizeArabic(i.name);
            return words.some((w) => iw.indexOf(w) !== -1);
        }) || null;
    }

    /** يبني مسودة فاتورة للمراجعة (مفيش حفظ هنا). */
    async function buildPurchaseDraft(text) {
        const parsed = parsePurchaseText(text);
        if (!parsed.items.length) return null;
        const ingredients = await S.inventory.list();
        const items = parsed.items.map((it) => {
            const match = matchIngredient(it.nameText, ingredients);
            return Object.assign({}, it, {
                ingredientId: match ? match.id : null,
                matchedName: match ? match.name : null,
                unit: it.unit || (match ? match.unit : 'كجم')
            });
        });
        const missingQty = items.filter((i) => !i.qty).length;
        const missingPrice = items.filter((i) => i.unitPrice == null).length;
        return {
            items: items,
            supplier: parsed.supplier,
            invoiceTotal: parsed.invoiceTotal || null,
            missingQty: missingQty,
            missingPrice: missingPrice,
            newOnes: items.filter((i) => !i.ingredientId).map((i) => i.nameText)
        };
    }


    // ================= أوامر الأوردر بالكلام =================
    const AR_ORD = ['عايز', 'عاوز', 'اطلب', 'أطلب', 'هات', 'ضيف', 'أضف', 'زود', 'حاسب', 'احسب', 'الحساب', 'ادفع'];

    function isOrderText(text) {
        const t = normalizeArabic(text);
        if (!/طاول/.test(t)) return false;
        return AR_ORD.some((w) => t.indexOf(normalizeArabic(w)) !== -1) || /\d/.test(t);
    }

    function dedupeByName(list) {
        const seen = {};
        const out = [];
        list.forEach((p) => {
            const key = normalizeArabic(p.name);
            if (seen[key]) return;
            seen[key] = 1;
            out.push(p);
        });
        return out;
    }

    function matchProducts(nameText, products) {
        const n = normalizeArabic(nameText);
        if (!n) return [];
        const exact = products.filter((p) => normalizeArabic(p.name) === n);
        if (exact.length) return dedupeByName(exact);
        const contains = products.filter((p) => {
            const pn = normalizeArabic(p.name);
            return pn.indexOf(n) !== -1 || n.indexOf(pn) !== -1;
        });
        if (contains.length) return dedupeByName(contains);
        const words = n.split(' ').filter((w) => w.length > 2);
        if (!words.length) return [];
        return dedupeByName(products.filter((p) => {
            const pn = normalizeArabic(p.name);
            return words.some((w) => pn.indexOf(w) !== -1);
        }));
    }

    /** يستخرج أمر أوردر من الجملة (بدون أي كتابة في قاعدة البيانات). */
    async function parseOrderText(text) {
        const raw = arabicDigitsToLatin(text);
        const t = normalizeArabic(raw);
        const tableMatch = raw.match(/طاول(?:ة|ه)?\s*(?:رقم\s*)?(\d{1,3})/);
        const tableId = tableMatch ? Number(tableMatch[1]) : null;

        let action = 'open';
        if (has(t, ['حاسب', 'احسب', 'الحساب', 'ادفع'])) action = 'pay';
        else if (has(t, ['ضيف', 'أضف', 'زود', 'اضف'])) action = 'add';

        let method = null;
        if (has(t, ['كاش', 'نقدي'])) method = 'cash';
        else if (has(t, ['فيزا', 'كارت', 'بطاقه', 'بطاقة'])) method = 'card';
        else if (has(t, ['تحويل'])) method = 'transfer';

        const products = await S.menu.products();
        let items = [];
        let unresolved = [];

        if (action !== 'pay') {
            // بنشيل الجزء الخاص بالطاولة والكلمات المفتاحية، والباقي بنود
            let body = raw;
            if (tableMatch) body = body.replace(tableMatch[0], ' ');
            AR_ORD.forEach((w) => { body = body.replace(new RegExp(w, 'g'), ' '); });
            body = body.replace(/\s+/g, ' ').trim();

            body.split(/\s+و(?=\s*[\d٠-٩])|\s+و\s+|\s*[,،+]\s*/).forEach((seg) => {
                let s2 = seg.trim();
                if (!s2) return;
                let qty = 1;
                const qm = s2.match(/^(\d+(?:[.,]\d+)?)\s*/);
                if (qm) { qty = Number(qm[1].replace(',', '.')); s2 = s2.slice(qm[0].length).trim(); }
                if (!s2) return;
                const matches = matchProducts(s2, products);
                if (matches.length === 1) {
                    items.push({ productId: matches[0].id, name: matches[0].name, qty: qty, price: matches[0].price });
                } else if (matches.length > 1) {
                    unresolved.push({ nameText: s2, candidates: matches.slice(0, 3).map((m) => m.name) });
                } else {
                    unresolved.push({ nameText: s2, candidates: [] });
                }
            });
        }

        const tables = await S.tables.list();
        const table = tableId != null ? tables.find((x) => Number(x.number) === tableId) : null;

        return {
            action: action,
            tableId: tableId,
            tableExists: !!table,
            tableOrderId: table && table.order ? table.order.id : null,
            method: method,
            items: items,
            unresolved: unresolved,
            total: items.reduce((sum, i) => sum + i.price * i.qty, 0)
        };
    }


    // ================= فهم الكلام بموديل لغوي (Cloudflare Workers AI) =================
    // الموديل بيرجّع JSON بس (نوع العملية + البنود + الناقص). مفيش أي حفظ من هنا.
    // لو النت قطع أو الـAI مش متاح → بنرجع للمطابقة بالكلمات زي الأول (البرنامج لازم يشتغل أوفلاين).
    const PERIOD_LABELS = { today: 'النهاردة', yesterday: 'امبارح', week: 'آخر ٧ أيام', month: 'آخر ٣٠ يوم' };
    function periodFromAI(kind) {
        if (typeof rangeOf === 'function') return rangeOf(kind);
        if (kind === 'yesterday') return { from: yesterday(), to: yesterday(), label: PERIOD_LABELS.yesterday };
        if (kind === 'week') return { from: weekAgo(), to: today(), label: PERIOD_LABELS.week };
        if (kind === 'month') return { from: monthAgo(), to: today(), label: PERIOD_LABELS.month };
        return { from: today(), to: today(), label: PERIOD_LABELS.today };
    }

    // آخر سؤال وجوابه — عشان "وامبارح؟" أو "قارن بالشهر اللي فات" يكمّلوا على نفس الموضوع
    let lastTurn = null;
    function rememberTurn(ai, text) {
        if (!ai || ai.intent !== 'query') return;
        lastTurn = { query: ai.query || null, period: ai.period || null, text: String(text || '').slice(0, 200), at: new Date().toISOString() };
    }

    async function aiParse(text, examples) {
        try {
            if (!global.LuccaSync || typeof global.LuccaSync.ai !== 'function') return null;
            if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
            const res = await global.LuccaSync.ai(text, examples, lastTurn);
            return res && res.result ? res.result : null;
        } catch (e) { return null; }
    }

    /** مسودة فاتورة مشتريات من مخرجات الموديل (نفس شكل المسودة القديمة). */
    async function purchaseDraftFromAI(ai) {
        const p = (ai && ai.purchase) || { items: [] };
        const ingredients = await S.inventory.list();
        const items = (p.items || []).map((it) => {
            const match = matchIngredient(it.name, ingredients);
            const qty = it.qty == null ? null : Number(it.qty);
            const lineTotal = it.lineTotal == null ? null : Number(it.lineTotal);
            const unitPrice = (lineTotal != null && qty) ? Math.round((lineTotal / qty) * 100) / 100 : null;
            return {
                nameText: it.name,
                qty: qty,
                unit: it.unit || (match ? match.unit : 'كجم'),
                lineTotal: lineTotal,
                unitPrice: unitPrice,
                ingredientId: match ? match.id : null,
                matchedName: match ? match.name : null,
                missing: [!qty ? 'qty' : null, lineTotal == null ? 'price' : null].filter(Boolean)
            };
        });
        return {
            items: items,
            supplier: p.supplier || null,
            invoiceTotal: p.invoiceTotal || null,
            missingQty: items.filter((i) => !i.qty).length,
            missingPrice: items.filter((i) => i.lineTotal == null).length,
            newOnes: items.filter((i) => !i.ingredientId).map((i) => i.nameText)
        };
    }

    /** مسودة أمر طاولة من مخرجات الموديل (نفس شكل المسودة القديمة). */
    async function orderDraftFromAI(ai) {
        const o = (ai && ai.order) || {};
        const products = await S.menu.products();
        const items = [];
        const unresolved = [];
        (o.items || []).forEach((it) => {
            const matches = matchProducts(it.name, products);
            if (matches.length === 1) items.push({ productId: matches[0].id, name: matches[0].name, qty: it.qty || 1, price: matches[0].price });
            else if (matches.length > 1) unresolved.push({ nameText: it.name, candidates: matches.slice(0, 3).map((m) => m.name) });
            else unresolved.push({ nameText: it.name, candidates: [] });
        });
        const tables = await S.tables.list();
        const tableId = o.table == null ? null : Number(o.table);
        const table = tableId != null ? tables.find((x) => Number(x.number) === tableId) : null;
        return {
            action: o.action || 'open',
            tableId: tableId,
            tableExists: !!table,
            tableOrderId: table && table.order ? table.order.id : null,
            method: o.method || null,
            items: items,
            unresolved: unresolved,
            total: items.reduce((sum, i) => sum + i.price * i.qty, 0)
        };
    }

    async function answerPurchaseAI(ai) {
        if (ai.question) {
            return { headline: ai.question, numbers: [], detail: 'مش هسجل أي حاجة قبل ما تأكد.', question: true };
        }
        const draft = await purchaseDraftFromAI(ai);
        if (!draft.items.length) {
            return { headline: 'مقدرتش أطلّع بنود من الجملة.', numbers: [], detail: 'جرب: "اشتريت ٢ كجم بن من مورد التلاجة بـ ٨٠٠".' };
        }
        return { headline: 'راجع الفاتورة قبل الحفظ — مش هسجل حاجة غير لما تأكد.', numbers: [], detail: '', purchase: draft };
    }

    async function answerOrderAI(ai) {
        const draft = await orderDraftFromAI(ai);
        if (draft.tableId == null) {
            return { headline: ai.question || 'مش لاقي رقم الطاولة في الكلام.', numbers: [], detail: 'قول مثلاً: "طاولة ٥ عايز ٢ كرك".' };
        }
        if (!draft.tableExists) {
            return { headline: 'مفيش طاولة رقم ' + num(draft.tableId) + '.', numbers: [], detail: 'راجع أرقام الطاولات في شاشة الطاولات.' };
        }
        if (draft.action === 'pay') {
            return { headline: 'تحب أفتح شاشة الدفع للطاولة ' + num(draft.tableId) + '؟', numbers: [], detail: 'الدفع نفسه بيتأكد من شاشة الدفع.', order: draft };
        }
        if (ai.question) {
            return { headline: ai.question, numbers: [], detail: 'مش هنفذ أي حاجة قبل ما تأكد.', question: true };
        }
        if (draft.unresolved.length) {
            const u = draft.unresolved[0];
            return {
                headline: 'مش متأكد من "' + u.nameText + '".',
                numbers: u.candidates.map((c) => ({ label: 'ممكن يكون', value: c })),
                detail: u.candidates.length ? 'اكتب الاسم بالظبط أو اختار من الأقرب.' : 'الاسم ده مش في المنيو — اكتبه زي ما هو في المنيو.',
                suggestions: u.candidates
            };
        }
        if (!draft.items.length) {
            return { headline: 'مفيش بنود في الطلب.', numbers: [], detail: 'قول مثلاً: "طاولة ٥ عايز ٢ كرك".' };
        }
        return { headline: 'راجع الطلب قبل التنفيذ — مش هعمل حاجة غير لما تأكد.', numbers: [], detail: '', order: draft };
    }

    /**
     * جهاز مش مربوط بالسجل: مينفعش نقول "مفيش مبيعات" — ده مش صفر، ده جهاز مش شايف حاجة.
     * بيرجع رد جاهز لو الجهاز مش مربوط أو لسه بينزّل أول مرة، أو null لو تمام.
     */
    async function notConnectedYet() {
        try {
            const st = (window.LuccaSync && typeof window.LuccaSync.status === 'function') ? await window.LuccaSync.status() : null;
            if (!st) return null;
            if (!st.connected) {
                return {
                    headline: 'الجهاز ده مش مربوط بالسجل — مش شايف مبيعات.',
                    numbers: [],
                    detail: 'أنا بقرأ من بيانات الجهاز ده بس، ومفيش عليه حاجة. من «الإعدادات» → «ربط بالسحابة» اكتب يوزر وباسورد المدير، وبعدها بينزّل كل السجل لوحده.',
                    notConnected: true
                };
            }
            if (st.firstPullDone === false) {
                return {
                    headline: 'لسه بننزّل بيانات السجل على الجهاز ده.',
                    numbers: [],
                    detail: 'استنى نص دقيقة وجرب السؤال تاني — أول نزول بياخد لحظة.',
                    notConnected: true
                };
            }
            return null;
        } catch (e) { return null; }
    }

    // ================= أسئلة أوسع: فواتير، مصاريف، مشتريات، مقارنة، كاشير =================
    // كل رقم هنا بيتحسب من بيانات البرنامج نفسها (LuccaDB / LuccaServices). مفيش أي تخمين.
    const pad2 = (n) => String(n).padStart(2, '0');

    /** حدود الفترة بالتواريخ (YYYY-MM-DD) — نفس تعريف يوم العمل في باقي البرنامج. */
    function rangeOf(p) {
        if (p === 'yesterday') return { from: yesterday(), to: yesterday(), label: 'امبارح' };
        if (p === 'week') return { from: weekAgo(), to: today(), label: 'آخر ٧ أيام' };
        if (p === 'last_week') return { from: shift(-13), to: shift(-7), label: 'الأسبوع اللي فات' };
        if (p === 'this_month') {
            const d = new Date();
            return { from: d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-01', to: today(), label: 'الشهر ده' };
        }
        if (p === 'month') return { from: monthAgo(), to: today(), label: 'آخر ٣٠ يوم' };
        if (p === 'all') return { from: '2000-01-01', to: today(), label: 'كل الفترة' };
        return { from: today(), to: today(), label: 'النهاردة' };
    }

    function dayOf(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }
    function inRange(iso, r) {
        const d = dayOf(iso);
        return !!d && d >= r.from && d <= r.to;
    }
    function daysBetween(r) {
        const out = [];
        const start = new Date(r.from + 'T12:00:00');
        const end = new Date(r.to + 'T12:00:00');
        for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
            out.push(d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()));
            if (out.length > 62) break;
        }
        return out;
    }

    async function answerInvoiceCount(ai) {
        const r = rangeOf(ai.period);
        const rep = await S.report.range(r.from, r.to);
        return {
            headline: 'فواتير ' + r.label + ': ' + num(rep.settledCount) + ' فاتورة',
            numbers: [
                { label: 'الإجمالي', value: money(rep.total) },
                { label: 'متوسط الفاتورة', value: money(rep.avgTicket) }
            ],
            detail: ''
        };
    }

    async function answerExpenses(ai) {
        const r = rangeOf(ai.period);
        const e = await S.expenses.summary(r.from, r.to);
        if (!e.count) {
            return { headline: 'مفيش مصاريف مسجّلة ' + r.label + '.', numbers: [], detail: 'لو صرفت حاجة سجّلها من تاب المصاريف، وأنا أحسبها في الربح.' };
        }
        return {
            headline: 'مصاريف ' + r.label + ': ' + money(e.total),
            numbers: [{ label: 'عدد البنود', value: num(e.count) }],
            detail: ''
        };
    }

    async function answerExpenseBreakdown(ai) {
        const r = rangeOf(ai.period);
        const e = await S.expenses.summary(r.from, r.to);
        const rows = Object.keys(e.byCategory || {})
            .map((k) => ({ label: k, value: money(e.byCategory[k]) }))
            .sort((a, b) => Number(String(b.value).replace(/[^0-9.]/g, '')) - Number(String(a.value).replace(/[^0-9.]/g, '')));
        if (!rows.length) return { headline: 'مفيش مصاريف مسجّلة ' + r.label + '.', numbers: [], detail: '' };
        return { headline: 'المصاريف ' + r.label + ' بكام وفي إيه:', numbers: rows.slice(0, 6), detail: 'الإجمالي ' + money(e.total) };
    }

    async function answerPurchases(ai) {
        const r = rangeOf(ai.period);
        const rows = await global.LuccaDB.listPurchasesRange(r.from, r.to);
        const total = Math.round(rows.reduce((s, p) => s + Number(p.total != null ? p.total : (p.items || []).reduce((x, l) => x + Number(l.lineTotal || 0), 0)), 0) * 100) / 100;
        if (!rows.length) return { headline: 'مفيش فواتير مشتريات ' + r.label + '.', numbers: [], detail: '' };
        return {
            headline: 'مشتريات ' + r.label + ': ' + money(total),
            numbers: [{ label: 'عدد الفواتير', value: num(rows.length) }],
            detail: ''
        };
    }

    async function answerSupplierSpend() {
        const rows = await global.LuccaDB.supplierSummary();
        const list = (rows || []).filter((s) => s.total > 0).sort((a, b) => b.total - a.total);
        if (!list.length) return { headline: 'مفيش مشتريات مسجّلة على موردين.', numbers: [], detail: '' };
        return {
            headline: 'أكبر مورد: ' + list[0].name + ' بـ ' + money(list[0].total),
            numbers: list.slice(0, 4).map((s) => ({ label: s.name, value: money(s.total) })),
            detail: 'المتبقي على الموردين: ' + money(list.reduce((s, x) => s + Number(x.due || 0), 0))
        };
    }

    async function answerRefunds(ai) {
        const r = rangeOf(ai.period);
        const rows = (await global.LuccaDB.listSettledOrders(500))
            .filter((o) => Number(o.refundedTotal) > 0 && inRange(o.refundedAt || o.settledAt || o.updatedAt, r));
        const total = Math.round(rows.reduce((s, o) => s + Number(o.refundedTotal || 0), 0) * 100) / 100;
        if (!rows.length) return { headline: 'مفيش مرتجعات ' + r.label + '.', numbers: [], detail: '' };
        return {
            headline: 'مرتجعات ' + r.label + ': ' + money(total),
            numbers: [{ label: 'عدد الفواتير', value: num(rows.length) }],
            detail: 'آخر واحدة: ' + (rows[0].orderNumber || '') + ' بـ ' + money(rows[0].refundedTotal)
        };
    }

    async function answerVoids(ai) {
        const r = rangeOf(ai.period);
        const rows = (await global.LuccaDB.recentOrders(500))
            .filter((o) => o.status === 'void' && inRange(o.voidedAt || o.updatedAt, r));
        if (!rows.length) return { headline: 'مفيش فواتير ملغية ' + r.label + '.', numbers: [], detail: '' };
        return {
            headline: 'فواتير ملغية ' + r.label + ': ' + num(rows.length),
            numbers: rows.slice(0, 4).map((o) => ({ label: o.orderNumber || '', value: o.voidReason || 'ملغية' })),
            detail: 'الإلغاء بيتسجل باسم اللي عمله في سجل التدقيق.'
        };
    }

    async function answerDiscounts(ai) {
        const r = rangeOf(ai.period);
        const days = daysBetween(r);
        if (days.length > 31) {
            return { headline: 'الفترة دي طويلة على حساب الخصومات.', numbers: [], detail: 'اسألني عن يوم أو أسبوع أو شهر.' };
        }
        let total = 0;
        let count = 0;
        for (const d of days) {
            const rep = await global.LuccaDB.dayReport(d);
            total += Number(rep.discountTotal || 0);
            count += Number(rep.discountCount || 0) || 0;
        }
        total = Math.round(total * 100) / 100;
        if (!total) return { headline: 'مفيش خصومات ' + r.label + '.', numbers: [], detail: '' };
        return { headline: 'خصومات ' + r.label + ': ' + money(total), numbers: [], detail: '' };
    }

    async function answerOpenTables() {
        const dash = await global.LuccaDB.dashboard();
        const tables = await global.LuccaDB.listTables();
        const open = tables.filter((t) => t.order);
        if (!open.length) return { headline: 'مفيش طاولات مفتوحة دلوقتي.', numbers: [], detail: '' };
        return {
            headline: 'فيه ' + num(open.length) + ' طاولة مفتوحة',
            numbers: open.slice(0, 6).map((t) => ({ label: 'طاولة ' + num(t.number), value: money(t.order.total) })),
            detail: 'المتبقي على الطاولات: ' + money(dash.openTotal)
        };
    }

    async function answerBestDay(ai) {
        const r = rangeOf(ai.period);
        const days = daysBetween(r);
        if (days.length > 62) {
            return { headline: 'الفترة دي طويلة على المقارنة يوم بيوم.', numbers: [], detail: 'اسألني عن أسبوع أو شهر.' };
        }
        let best = null;
        for (const d of days) {
            const rep = await global.LuccaDB.dayReport(d);
            if (!best || Number(rep.total) > Number(best.total)) best = { day: d, total: Number(rep.total || 0) };
        }
        if (!best || !best.total) return { headline: 'مفيش مبيعات في الفترة دي.', numbers: [], detail: '' };
        return { headline: 'أحسن يوم ' + r.label + ': ' + best.day + ' بـ ' + money(best.total), numbers: [], detail: '' };
    }

    async function answerBusiestHours(ai) {
        const r = rangeOf(ai.period);
        const rows = (await global.LuccaDB.recentOrders(800)).filter((o) => inRange(o.openedAt, r));
        if (!rows.length) return { headline: 'مفيش طلبات في الفترة دي.', numbers: [], detail: '' };
        const byHour = {};
        rows.forEach((o) => {
            const h = new Date(o.openedAt).getHours();
            if (!isNaN(h)) byHour[h] = (byHour[h] || 0) + 1;
        });
        const top = Object.keys(byHour).map((h) => ({ h: Number(h), n: byHour[h] })).sort((a, b) => b.n - a.n).slice(0, 3);
        return {
            headline: 'أكثر ساعة زحمة ' + r.label + ': ' + num(top[0].h) + ':00',
            numbers: top.map((t) => ({ label: num(t.h) + ':00', value: num(t.n) + ' طلب' })),
            detail: 'محسوبة من وقت فتح الطلبات.'
        };
    }

    async function answerPerCashier(ai) {
        const r = rangeOf(ai.period);
        const rows = (await global.LuccaDB.recentOrders(800))
            .filter((o) => (o.status === 'settled' || o.status === 'refunded') && inRange(o.settledAt || o.updatedAt, r));
        const by = {};
        rows.forEach((o) => {
            const name = (o.openedBy && o.openedBy.name) || o.cashier || 'غير معروف';
            by[name] = by[name] || { name: name, orders: 0, total: 0 };
            by[name].orders += 1;
            by[name].total += Number(o.total || 0);
        });
        let list = Object.values(by).sort((a, b) => b.total - a.total);
        if (ai.cashier) list = list.filter((x) => x.name.indexOf(ai.cashier) !== -1);
        if (!list.length) return { headline: 'مفيش مبيعات مسجّلة بالاسم ده ' + r.label + '.', numbers: [], detail: '' };
        return {
            headline: (ai.cashier ? list[0].name : 'أعلى كاشير') + ' ' + r.label + ': ' + money(list[0].total),
            numbers: list.slice(0, 4).map((x) => ({ label: x.name, value: money(x.total) + ' · ' + num(x.orders) + ' فاتورة' })),
            detail: ''
        };
    }

    async function answerStockValue() {
        const items = await S.inventory.list();
        const value = Math.round(items.reduce((s, i) => s + Number(i.stock || 0) * Number(i.cost || 0), 0) * 100) / 100;
        return {
            headline: 'قيمة المخزون: ' + money(value),
            numbers: [{ label: 'عدد المكونات', value: num(items.length) }],
            detail: 'بسعر التكلفة الحالي لكل مكوّن.'
        };
    }

    async function answerCompare(ai) {
        const a = rangeOf(ai.compare && ai.compare.a);
        const b = rangeOf(ai.compare && ai.compare.b);
        const ra = await S.report.range(a.from, a.to);
        const rb = await S.report.range(b.from, b.to);
        const diff = Math.round((Number(ra.total) - Number(rb.total)) * 100) / 100;
        const pct = Number(rb.total) > 0 ? Math.round((diff / Number(rb.total)) * 1000) / 10 : 0;
        const better = diff > 0;
        return {
            headline: a.label + ' ' + (better ? 'أعلى' : (diff === 0 ? 'زي' : 'أقل')) + ' من ' + b.label +
                (diff === 0 ? '' : ' بـ ' + money(Math.abs(diff))),
            numbers: [
                { label: a.label, value: money(ra.total) },
                { label: b.label, value: money(rb.total) }
            ],
            detail: diff === 0 ? '' : ('الفرق ' + (better ? '+' : '-') + num(Math.abs(pct)) + '%')
        };
    }

    async function answerQueryAI(ai, text) {
        const guard = await notConnectedYet();
        if (guard) return guard;
        const p = periodFromAI(ai.period);
        if (ai.query === 'sales') return answerSales(text, p);
        if (ai.query === 'payment_mix') return answerPaymentMix(text, p);
        if (ai.query === 'top_products') return answerTopProducts(text, p);
        if (ai.query === 'avg_ticket') return answerAvgTicket(text, p);
        if (ai.query === 'weak_margins') return answerWeakMargins();
        if (ai.query === 'low_stock') return answerLowStock();
        if (ai.query === 'invoice_count') return answerInvoiceCount(ai);
        if (ai.query === 'expenses') return answerExpenses(ai);
        if (ai.query === 'expense_breakdown') return answerExpenseBreakdown(ai);
        if (ai.query === 'purchases') return answerPurchases(ai);
        if (ai.query === 'supplier_spend') return answerSupplierSpend(ai);
        if (ai.query === 'refunds') return answerRefunds(ai);
        if (ai.query === 'voids') return answerVoids(ai);
        if (ai.query === 'discounts') return answerDiscounts(ai);
        if (ai.query === 'open_tables') return answerOpenTables(ai);
        if (ai.query === 'best_day') return answerBestDay(ai);
        if (ai.query === 'busiest_hours') return answerBusiestHours(ai);
        if (ai.query === 'per_cashier') return answerPerCashier(ai);
        if (ai.query === 'stock_value') return answerStockValue(ai);
        if (ai.query === 'compare') return answerCompare(ai);
        return {
            headline: ai.question || 'مش فاهم السؤال.',
            numbers: [],
            detail: 'اسألني عن المبيعات، الفواتير، طرق الدفع، الأصناف، متوسط الفاتورة، الربح، المصاريف، المشتريات، المرتجعات، الإلغاءات، الخصومات، الطاولات المفتوحة، أحسن يوم، الزحمة، الكاشير، المخزون، أو قارن فترتين.',
            unknown: true
        };
    }


    // ================= المصروفات والتعلم من الإجابات =================
    // باتمان بيسأل سؤال محدد لما الجملة تحتمل أكتر من معنى، وبيتعلّم من إجابة أحمد.
    const LEARN_KEY = 'batmanLearn';
    const LEARN_MAX = 20;
    const CLARIFY_ANSWERS = { 'مصروف': 'expense', 'مشتريات': 'purchase', 'فاتورة مشتريات': 'purchase', 'بيع': 'sale', 'طلبات': 'sale' };

    async function learnedExamples() {
        try {
            const list = await global.LuccaDB.getSetting(LEARN_KEY, []);
            return Array.isArray(list) ? list.slice(-5) : [];
        } catch (e) { return []; }
    }

    async function rememberLearning(text, intent) {
        try {
            if (!text || !intent) return;
            const list = (await global.LuccaDB.getSetting(LEARN_KEY, [])) || [];
            const clean = String(text).slice(0, 160);
            const next = list.filter((x) => x && x.text !== clean).concat([{ text: clean, answer: intent, at: new Date().toISOString() }]);
            await global.LuccaDB.setSetting(LEARN_KEY, next.slice(-LEARN_MAX));
        } catch (e) { /* مش حرج */ }
    }

    function expenseText(ai) {
        const e = (ai && ai.expense) || {};
        const cat = e.category ? String(e.category) : 'مصروف';
        const amount = e.amount == null ? null : Number(e.amount);
        return { category: cat, amount: amount };
    }

    async function answerExpenseAI(ai) {
        const e = expenseText(ai);
        if (e.amount == null) {
            return {
                headline: 'مصروف ' + e.category + ' بمبلغ كام؟',
                numbers: [],
                detail: 'اكتب المبلغ وأنا أجهزه للتأكيد.',
                question: true
            };
        }
        return {
            headline: 'راجع المصروف — مش هسجله غير لما تأكد.',
            numbers: [{ label: 'النوع', value: e.category }, { label: 'المبلغ', value: money(e.amount) }],
            detail: '',
            expense: e
        };
    }

    async function answerCostAI(ai, text) {
        const p = periodFromAI(ai.period);
        const r = await S.report.costSummary(p.from, p.to);
        const lines = Object.keys(r.expensesByCategory || {}).map((k) => ({ label: k, value: money(r.expensesByCategory[k]) }));
        return {
            headline: 'التكلفة ' + p.label + ': إيراد ' + money(r.revenue) + ' − مشتريات ' + money(r.purchases) + ' − مصروفات ' + money(r.expenses) + ' = ' + (r.profit >= 0 ? 'ربح ' : 'خسارة ') + money(Math.abs(r.profit)) + '.',
            numbers: [
                { label: 'المبيعات', value: money(r.revenue) },
                { label: 'المشتريات', value: money(r.purchases) + (r.purchasesCount ? ' (' + num(r.purchasesCount) + ' فاتورة)' : '') },
                { label: 'المصروفات', value: money(r.expenses) }
            ].concat(lines.slice(0, 4)),
            detail: r.revenue > 0 ? ('هامش الربح ' + num(r.marginPct) + '%.') : 'مفيش مبيعات مسجلة في الفترة دي.'
        };
    }

    // ---------- التوجيه ----------
    const SUGGESTIONS = ['مبيعات النهاردة', 'مبيعات الأسبوع', 'كاش ولا فيزا', 'أكثر ٥ أصناف', 'متوسط الفاتورة', 'الأصناف اللي هامشها ضعيف', 'المخزون اللي قرب يخلص'];

    /** بيرجّع {intent, handler} أو null لو مش مفهوم. */
    function route(text) {
        const t = String(text || '').trim();
        if (!t) return null;

        // الترتيب مهم: الأخص الأول. "مبيعات" لوحدها مش سؤال عن الأصناف.
        if (isOrderText(t)) return 'order';
        if (isPurchaseText(t)) return 'purchase';
        if (has(t, ['مخزون', 'مكونات', 'مكوّنات', 'ناقص', 'يخلص', 'قرب يخلص'])) return 'lowStock';
        if (has(t, ['هامش', 'كوست', 'تكلفة']) && has(t, KEYWORDS.weak)) return 'weakMargins';
        if (has(t, ['هامش']) && !has(t, ['صنف', 'أصناف', 'اصناف'])) return 'weakMargins';
        if (has(t, ['تكلفة', 'كوست']) && has(t, ['أصناف', 'اصناف'])) return 'weakMargins';
        if (has(t, ['أكثر', 'اكتر', 'الأكثر', 'اكثر']) || has(t, ['أصناف', 'اصناف', 'صنف'])) return 'topProducts';
        if (has(t, ['متوسط'])) return 'avgTicket';
        if (has(t, KEYWORDS.cash) || has(t, KEYWORDS.card) || has(t, ['طريقة الدفع', 'طرق الدفع'])) return 'paymentMix';
        if (has(t, KEYWORDS.sales)) return 'sales';
        return null;
    }

    async function answerOrder(text) {
        const draft = await parseOrderText(text);
        if (draft.tableId == null) {
            return { headline: 'مش لاقي رقم الطاولة في الكلام.', numbers: [], detail: 'قول مثلاً: "طاولة ٥ عايز ٢ كرك".' };
        }
        if (!draft.tableExists) {
            return { headline: 'مفيش طاولة رقم ' + num(draft.tableId) + '.', numbers: [], detail: 'راجع أرقام الطاولات في شاشة الطاولات.' };
        }
        if (draft.action === 'pay') {
            return { headline: 'تحب أفتح شاشة الدفع للطاولة ' + num(draft.tableId) + '؟', numbers: [], detail: 'الدفع نفسه بيتأكد من شاشة الدفع.', order: draft };
        }
        if (draft.unresolved.length) {
            const u = draft.unresolved[0];
            return {
                headline: 'مش متأكد من "' + u.nameText + '".',
                numbers: u.candidates.map((c) => ({ label: 'ممكن يكون', value: c })),
                detail: u.candidates.length ? 'اكتب الاسم بالظبط أو اختار من الأقرب.' : 'الاسم ده مش في المنيو — اكتبه زي ما هو في المنيو.',
                suggestions: u.candidates
            };
        }
        if (!draft.items.length) {
            return { headline: 'مفيش بنود في الطلب.', numbers: [], detail: 'قول مثلاً: "طاولة ٥ عايز ٢ كرك و١ V60".' };
        }
        return { headline: 'راجع الطلب قبل التنفيذ — مش هعمل حاجة غير لما تأكد.', numbers: [], detail: '', order: draft };
    }

    async function answerPurchase(text) {
        const draft = await buildPurchaseDraft(text);
        if (!draft) {
            return {
                headline: 'مقدرتش أطلّع بنود من الجملة.',
                numbers: [],
                detail: 'جرب كده: "اشتريت ٢ كجم بن بـ٨٠٠" أو "فاتورة من مورد التلاجة: ١٠ لتر لبن بـ٦٥٠".'
            };
        }
        return {
            headline: 'راجع الفاتورة قبل الحفظ — مش هسجل حاجة غير لما تأكد.',
            numbers: [],
            detail: '',
            purchase: draft
        };
    }

    async function ask(question) {
        let text = String(question || '').trim();
        // ٠) لو ده رد على سؤال توضيحي: نضيفه للأصل ونتعلّم منه
        try {
            const pending = await global.LuccaDB.getSetting('batmanClarify', null);
            const key = normalizeArabic(text);
            if (pending && pending.text && CLARIFY_ANSWERS[key]) {
                const intent = CLARIFY_ANSWERS[key];
                await rememberLearning(pending.text, intent);
                text = pending.text + ' (' + text + ')';
                await global.LuccaDB.setSetting('batmanClarify', null);
            }
        } catch (e) { /* مش حرج */ }

        // ١) الموديل اللغوي الأول — بيفهم أي صياغة، ومعاه أمثلة من إجابات أحمد السابقة
        const examples = await learnedExamples();
        const ai = text ? await aiParse(text, examples) : null;
        if (ai) {
            rememberTurn(ai, text);
            try {
                if (ai.intent === 'purchase') return await answerPurchaseAI(ai);
                if (ai.intent === 'sale') return await answerOrderAI(ai);
                if (ai.intent === 'expense') return await answerExpenseAI(ai);
                if (ai.intent === 'query') return await answerQueryAI(ai, text);
                if (ai.question) {
                    try { await global.LuccaDB.setSetting('batmanClarify', { text: text, at: new Date().toISOString() }); } catch (e) {}
                    return {
                        headline: ai.question,
                        numbers: [],
                        detail: 'مش هعمل أي حاجة قبل ما تأكد — اختار أو اكتب بالتفصيل.',
                        question: true,
                        suggestions: (ai.question.indexOf('مصروف') !== -1 && ai.question.indexOf('مشتريات') !== -1) ? ['مصروف', 'مشتريات'] : undefined
                    };
                }
            } catch (e) { /* لو الموديل رجّع حاجة مش مفهومة نكمّل بالمطابقة */ }
        }
        // ٢) المطابقة بالكلمات — احتياطي أوفلاين أو لو الـAI مش متاح
        const intent = route(question);
        try {
            if (intent === 'sales' || intent === 'paymentMix' || intent === 'topProducts' || intent === 'avgTicket' || intent === 'weakMargins' || intent === 'lowStock') {
                const guard = await notConnectedYet();
                if (guard) return guard;
            }
            if (intent === 'sales') return await answerSales(question);
            if (intent === 'paymentMix') return await answerPaymentMix(question);
            if (intent === 'topProducts') return await answerTopProducts(question);
            if (intent === 'avgTicket') return await answerAvgTicket(question);
            if (intent === 'weakMargins') return await answerWeakMargins(question);
            if (intent === 'lowStock') return await answerLowStock(question);
            if (intent === 'purchase') return await answerPurchase(question);
            if (intent === 'order') return await answerOrder(question);
        } catch (e) {
            return {
                headline: 'حصلت مشكلة وأنا بجيب الرقم.',
                numbers: [],
                detail: (e && e.message) ? e.message : 'حاول تاني، ولو استمرت المشكلة راجع تاب التقارير.',
                error: true
            };
        }
        return {
            headline: 'مش فاهم السؤال.',
            numbers: [],
            detail: 'ممكن تسألني واحدة من دول، أو تكتبها بطريقتك:',
            suggestions: SUGGESTIONS.slice(0, 3),
            unknown: true
        };
    }

    global.LuccaBatman = { ask: ask, suggestions: SUGGESTIONS, route: route, aiParse: aiParse, rememberLearning: rememberLearning, learnedExamples: learnedExamples, purchaseDraftFromAI: purchaseDraftFromAI, orderDraftFromAI: orderDraftFromAI, periodFromAI: periodFromAI, parsePurchaseText: parsePurchaseText, buildPurchaseDraft: buildPurchaseDraft, parseOrderText: parseOrderText, normalizeArabic: normalizeArabic };
})(window);
