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
    const money = (n) => (Number(n) || 0).toLocaleString('ar-EG', { maximumFractionDigits: 2 }) + ' ج.م';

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
    async function answerSales(text) {
        const p = periodOf(text);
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
            headline: 'مبيعات ' + p.label + ': ' + money(r.total) + ' من ' + r.paymentCount + ' فاتورة.',
            numbers: [
                { label: 'كاش', value: money(cash) },
                { label: 'فيزا/تحويل', value: money(card) },
                { label: 'متوسط الفاتورة', value: money(r.avgTicket) }
            ],
            detail: 'المصدر: ' + r.paymentCount + ' عملية دفع مسجلة' + (r.settledCount ? ' على ' + r.settledCount + ' أوردر' : '') + '.'
        };
    }

    async function answerPaymentMix(text) {
        const p = periodOf(text);
        const r = await S.report.paymentMix(p.from, p.to);
        if (!r.total) return { headline: 'مفيش مدفوعات ' + p.label + ' عشان نحسب النسبة.', numbers: [], detail: 'سجّل أول فاتورة وأنا أحسبها فوراً.' };
        return {
            headline: 'طرق الدفع ' + p.label + ': كاش ' + r.cashPct + '% وفيزا ' + r.cardPct + '%.',
            numbers: [
                { label: 'كاش', value: money(r.cash) + ' (' + r.cashPct + '%)' },
                { label: 'فيزا', value: money(r.card) + ' (' + r.cardPct + '%)' },
                { label: 'تحويل', value: money(r.transfer) + ' (' + r.transferPct + '%)' }
            ],
            detail: 'الإجمالي ' + money(r.total) + ' ' + p.label + '.'
        };
    }

    async function answerTopProducts(text) {
        const p = periodOf(text);
        const rows = await S.report.topProducts(p.from, p.to, 5);
        if (!rows.length) return { headline: 'مفيش أصناف مبيعة ' + p.label + '.', numbers: [], detail: 'المبيعات بتتحسب من الأوردرات المدفوعة.' };
        return {
            headline: 'أكثر ٥ أصناف مبيعاً ' + p.label + ':',
            numbers: rows.map((r, i) => ({ label: (i + 1) + '. ' + r.name, value: r.qty + ' × (' + money(r.revenue) + ')' })),
            detail: 'الترتيب بعدد الوحدات المباعة، والقيمة بين قوسين هي إجمالي إيراد الصنف.'
        };
    }

    async function answerAvgTicket(text) {
        const p = periodOf(text);
        const r = await S.report.avgTicket(p.from, p.to);
        if (!r.invoices) return { headline: 'مفيش فواتير مدفوعة ' + p.label + ' عشان أحسب المتوسط.', numbers: [], detail: 'المتوسط بيتحسب على الفواتير المدفوعة بس.' };
        return {
            headline: 'متوسط الفاتورة ' + p.label + ': ' + money(r.avgTicket) + '.',
            numbers: [
                { label: 'عدد الفواتير', value: String(r.invoices) },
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
                detail: 'لو لسه محددتش مكوّنات الأصناف، ادخل تاب "المخزون ← الكوست" وحدد مكوّنات كل صنف، وبعدها هاقدر أقولك الهامش الحقيقي.'
            };
        }
        return {
            headline: rows.length + ' صنف هامشهم ضعيف (أقل من ٣٠%):',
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
            headline: rows.length + ' مكوّن قرب يخلص:',
            numbers: rows.slice(0, 5).map((r) => ({ label: r.name, value: r.stock + ' ' + r.unit + ' (حد التنبيه ' + r.minStock + ')' })),
            detail: 'سجّل فاتورة مشتريات من تاب المشتريات والمخزون هيتحدث لوحده.'
        };
    }

    // ---------- التوجيه ----------
    const SUGGESTIONS = ['مبيعات النهاردة', 'مبيعات الأسبوع', 'كاش ولا فيزا', 'أكثر ٥ أصناف', 'متوسط الفاتورة', 'الأصناف اللي هامشها ضعيف', 'المخزون اللي قرب يخلص'];

    /** بيرجّع {intent, handler} أو null لو مش مفهوم. */
    function route(text) {
        const t = String(text || '').trim();
        if (!t) return null;

        // الترتيب مهم: الأخص الأول. "مبيعات" لوحدها مش سؤال عن الأصناف.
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

    async function ask(question) {
        const intent = route(question);
        try {
            if (intent === 'sales') return await answerSales(question);
            if (intent === 'paymentMix') return await answerPaymentMix(question);
            if (intent === 'topProducts') return await answerTopProducts(question);
            if (intent === 'avgTicket') return await answerAvgTicket(question);
            if (intent === 'weakMargins') return await answerWeakMargins(question);
            if (intent === 'lowStock') return await answerLowStock(question);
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

    global.LuccaBatman = { ask: ask, suggestions: SUGGESTIONS, route: route };
})(window);
