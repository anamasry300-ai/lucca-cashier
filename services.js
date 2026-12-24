/**
 * لوكا كاشير — طبقة الخدمات (Services)
 * ---------------------------------------------------------------
 * كل قواعد العمل والتحقق هنا، والواجهة (app.js) بتنادي الخدمات بس.
 * الترتيب: UI → Service → Repository (db.js) → IndexedDB
 *
 * أي عملية بترجع نتيجة أو بترمي خطأ برسالة عربي واضحة. الواجهة ما بتقررش
 * ولا بتتحقق من أرقام — بتعرض النتيجة.
 */
(function (global) {
    'use strict';

    const Repo = global.LuccaDB;
    const Auth = global.LuccaAuth;
    const METHODS = ['cash', 'card', 'transfer'];

    function fail(msg) { throw new Error(msg); }

    // ================= التحقق =================
    // ---------- أدوات مساعدة للنصوص والأرقام ----------
    /** يحوّل الأرقام العربية/الفارسية لأرقام إنجليزية ويرجّع رقم. */
    function toNumber(value) {
        if (value == null || value === '') return 0;
        const map = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9', '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9', '٬': '', ',': '', '٫': '.' };
        const cleaned = String(value).replace(/[٠-٩۰-۹٬,٫]/g, (ch) => (map[ch] != null ? map[ch] : ch)).trim();
        const n = Number(cleaned);
        return isFinite(n) ? n : NaN;
    }

    /** يوحّد النص العربي للبحث: حالة الأحرف، الهمزات، التاء المربوطة، الياء، التشكيل، والأرقام. */
    function normalizeText(value) {
        return String(value == null ? '' : value)
            .replace(/[٠-٩]/g, (ch) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(ch)))
            .replace(/[۰-۹]/g, (ch) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(ch)))
            .replace(/[أإآٱ]/g, 'ا')
            .replace(/ى/g, 'ي')
            .replace(/ة/g, 'ه')
            .replace(/[ًٌٍَُِّْـ]/g, '')
            .toLowerCase()
            .trim();
    }

    /** فلوس مختصرة للرسائل: ٣٨٠ بدل ٣٨٠٫٠٠ ج.م */
    function money0(n) {
        const v = Math.round(Number(n) || 0);
        return String(v);
    }

    const validate = {
        tableId(tableId) {
            if (tableId == null) return null;
            const n = Number(tableId);
            if (!Number.isInteger(n) || n <= 0) fail('رقم الطاولة غير صالح');
            return n;
        },
        orderType(type) {
            if (['dine-in', 'takeaway', 'delivery'].indexOf(type) === -1) fail('نوع الطلب غير صالح');
            return type;
        },
        method(m) {
            if (METHODS.indexOf(m) === -1) fail('طريقة الدفع غير معروفة');
            return m;
        },
        money(v, label) {
            const n = toNumber(v);
            if (!isFinite(n) || n < 0) fail((label || 'المبلغ') + ' غير صالح');
            return Math.round(n * 100) / 100;
        },
        discount(v, subtotal) {
            const d = this.money(v || 0, 'الخصم');
            if (d > subtotal) fail('الخصم أكبر من إجمالي الطلب');
            return d;
        },
        received(v, total, method) {
            if (method !== 'cash') return null;
            if (v == null || v === '') return total;
            const r = this.money(v, 'المبلغ المستلم');
            if (r + 0.001 < total) fail('المبلغ المستلم أقل من الإجمالي');
            return r;
        },
        product(p) {
            if (!p || !p.id || typeof p.name !== 'string') fail('صنف غير صالح');
            if (!isFinite(Number(p.price)) || Number(p.price) < 0) fail('سعر الصنف غير صالح');
            return p;
        }
    };

    // ================= الطاولات =================
    const TablesService = {
        async list() { return Repo.listTables(); }
    };

    // ================= الأوردرات =================
    const OrderService = {
        async get(orderId) {
            if (!orderId) fail('طلب غير معروف');
            return Repo.getOrder(orderId);
        },
        async recent(limit) { return Repo.recentOrders(limit || 50); },

        /** ملخص الشاشة الرئيسية — متاح للكاشير (معلومات تشغيل مش تقرير مالي). */
        async dashboard() { return Repo.dashboard(); },

        /** الأكثر مبيعاً — متاح للكاشير كاختصار سريع. */
        async popular(limit) {
            const rows = await Repo.productSales();
            return rows.slice(0, limit || 8);
        },

        async openForTable(tableId) {
            guardLogin();
            const id = validate.tableId(tableId);
            if (id == null) fail('اختار طاولة');
            const existing = await Repo.getOpenOrderForTable(id);
            if (existing) return Repo.getOrder(existing.id);
            const order = await Repo.openOrder({ tableId: id, type: 'dine-in' });
            return Repo.getOrder(order.id);
        },

        async openForType(type) {
            guardLogin();
            const t = validate.orderType(type);
            if (t === 'dine-in') fail('الداخلي بيحتاج طاولة');
            const order = await Repo.openOrder({ tableId: null, type: t });
            return Repo.getOrder(order.id);
        },

        async addProduct(orderId, product, origin) {
            validate.product(product);
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            if (order.status !== 'open') fail('الطلب مقفول — افتح طلب جديد');
            if (origin && origin.price != null) {
                validate.money(origin.price, 'سعر الاختيار');
            }
            await Repo.addItem(orderId, product, origin || null, '');
            return Repo.getOrder(orderId);
        },

        async changeQty(orderId, itemId, delta) {
            if (!itemId) fail('صنف غير معروف');
            if (delta !== 1 && delta !== -1) fail('تغيير كمية غير صالح');
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            if (order.status !== 'open') fail('الطلب مقفول');
            await Repo.changeQty(orderId, itemId, delta);
            return Repo.getOrder(orderId);
        },

        /** خصم الطلب: {type:'amount'|'percent', value} أو رقم (مبلغ). */
        async setDiscount(orderId, input) {
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            if (order.status !== 'open') fail('الطلب مقفول');
            const type = (input && input.type === 'percent') ? 'percent' : 'amount';
            const value = Number(input && input.value != null ? input.value : input) || 0;
            if (value < 0) fail('الخصم غير صالح');
            if (type === 'percent' && value > 100) fail('النسبة لازم تكون من 0 لـ 100');
            if (type === 'amount' && value > (order.subtotal || 0)) fail('الخصم أكبر من إجمالي الطلب');
            await guardCashierDiscount(type === 'percent' ? (order.subtotal || 0) * value / 100 : value, order.subtotal || 0);
            await Repo.setDiscount(orderId, { type: type, value: value });
            return Repo.getOrder(orderId);
        },

        /** كود عجلة الحظ: السيرفر بيرفض/بيقبل — هنا بنسجّل النتيجة على الطلب. */
        async applyWheelCode(orderId, info) {
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            if (order.status !== 'open') fail('الطلب مقفول');
            if (order.wheel && order.wheel.code) fail('فيه كود عجلة متطبق على الطلب بالفعل');
            if (!(Number(info && info.discount) > 0)) fail('الكود ده مش خصم');
            return Repo.setWheelDiscount(orderId, info);
        },

        /** شيل كود العجلة (بيرجع الكود للسيرفر قبل كده عشان ميتحرقش). */
        async clearWheelCode(orderId) {
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            if (order.status !== 'open') fail('الطلب مقفول');
            return Repo.clearWheelDiscount(orderId);
        },

        /** خصم على صنف واحد. */
        async setItemDiscount(orderId, itemId, input) {
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            if (order.status !== 'open') fail('الطلب مقفول');
            const type = (input && input.type === 'percent') ? 'percent' : 'amount';
            const value = Number(input && input.value != null ? input.value : input) || 0;
            if (value < 0) fail('الخصم غير صالح');
            if (type === 'percent' && value > 100) fail('النسبة لازم تكون من 0 لـ 100');
            const item = (order.items || []).find((x) => x.id === itemId);
            const line = item ? (Number(item.price) || 0) * (Number(item.qty) || 0) : 0;
            await guardCashierDiscount(type === 'percent' ? line * value / 100 : value, order.subtotal || 0);
            await Repo.setItemDiscount(orderId, itemId, { type: type, value: value });
            return Repo.getOrder(orderId);
        },

        /**
         * التحصيل: تحقق كامل قبل أي كتابة، وبعدها معاملة واحدة في المستودع.
         * بترجع {order, items, payment} — الواجهة بتعرض الفاتورة بعد كده بس.
         */
        /** الباقي على الطلب = الإجمالي − المدفوع. */
        async remaining(orderId) {
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            return Math.max(0, Math.round(((order.total || 0) - (order.paidTotal || 0)) * 100) / 100);
        },

        /**
         * تسجيل دفعة (كاملة أو جزئية).
         * amount: المبلغ اللي العميل بيدفعه دلوقتي. لو null/فاضي = الباقي كله.
         * received: المبلغ المستلم كاش (اختياري) — الزيادة بترجع باقي للعميل.
         */
        async pay(orderId, method, amount, received) {
            guardLogin();
            const m = validate.method(method);
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            if (order.status === 'settled') fail('الطلب متسجل بالكامل — مينفعش يتحصل تاني');
            if (order.status !== 'open') fail('الطلب مش مفتوح للتحصيل');
            if (!(order.items || []).length) fail('مفيش أصناف في الطلب');

            const total = validate.money(order.total, 'إجمالي الطلب');
            const remaining = Math.max(0, Math.round((total - (order.paidTotal || 0)) * 100) / 100);
            // طلب إجماليه صفر (خصم ١٠٠٪) بيتقفل من غير تحصيل
            const freeOrder = total <= 0.001 && (Number(order.paidTotal) || 0) <= 0.001;
            if (remaining <= 0 && !freeOrder) fail('الطلب مسدد بالكامل');

            const wantsAll = amount == null || amount === '';
            const value = freeOrder ? 0 : (wantsAll ? remaining : validate.money(amount, 'المبلغ المدفوع'));
            if (!(value > 0) && !freeOrder) fail('المبلغ لازم يكون أكبر من صفر');

            let rec = null;
            if (m === 'cash' && received != null && received !== '') {
                rec = validate.money(received, 'المبلغ المستلم');
                if (rec + 0.001 < Math.min(value, remaining)) fail('المبلغ المستلم أقل من المطلوب');
            }
            return Repo.addPayment(orderId, m, value, rec);
        },

        /** دفع الباقي بالكامل (توافق للخلف مع الشاشات القديمة). */
        async settle(orderId, method, received) {
            return this.pay(orderId, method, null, received);
        },

        /**
         * استرداد مبلغ من طلب مدفوع (مدير بس، بسبب إجباري).
         * amount = null → استرداد كل المدفوع.
         */
        async refund(orderId, amount, method, reason) {
            guardSupervisor();
            const why = String(reason || '').trim();
            if (why.length < 3) fail('اكتب سبب الاسترداد (٣ حروف على الأقل)');
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            const paidTotal = Math.round((Number(order.paidTotal) || 0) * 100) / 100;
            if (paidTotal <= 0) fail('مفيش مبلغ مدفوع على الطلب يسترد');
            const wantsAll = amount == null || amount === '';
            const value = wantsAll ? paidTotal : validate.money(amount, 'مبلغ الاسترداد');
            if (!(value > 0)) fail('مبلغ الاسترداد لازم يكون أكبر من صفر');
            if (value > paidTotal + 0.001) fail('مبلغ الاسترداد أكبر من المدفوع (' + paidTotal + ')');
            const m = method ? validate.method(method) : (order.paymentMethod || 'cash');
            return Repo.refundOrder(orderId, value, m, why);
        },

        /** كل دفعات الطلب. */
        async payments(orderId) {
            guardLogin();
            return Repo.paymentsForOrder(orderId);
        },

        async void(orderId, reason) {
            guardSupervisor();
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            if (order.status === 'settled') fail('الطلب مدفوع — الإلغاء ممنوع، لازم استرداد');
            // لو فيه مبلغ مدفوع جزئياً، بيترجع تلقائياً جوه voidOrder
            return Repo.voidOrder(orderId, reason || '');
        },

        async duplicates(day) { return Repo.duplicatePaymentOrders(day); },
        async merge(keepId, dropId) { guardManager(); return Repo.mergeOrders(keepId, dropId); },

        async markPrinted(orderId) { return Repo.markPrinted(orderId); }
    };

    // ================= المستخدمون والصلاحيات =================
    function guardLogin() {
        if (!Auth) fail('نظام الدخول مش محمّل');
        return Auth.requireLogin();
    }
    function guardManager() {
        if (!Auth) fail('نظام الدخول مش محمّل');
        return Auth.requireManager();
    }

    /** الكاشير عنده حد خصم (افتراضي ١٠٪ من إجمالي الطلب) — فوقه محتاج مشرف. */
    async function guardCashierDiscount(amount, subtotal) {
        const who = Auth && Auth.role ? Auth.role() : 'manager';
        if (who !== 'cashier') return true;
        const limitPct = Number(await Repo.getSetting('cashierMaxDiscountPct', 10)) || 10;
        const cap = Math.round((Number(subtotal) || 0) * limitPct) / 100;
        if (Number(amount) > cap + 0.001) {
            fail('الخصم فوق الحد المسموح للكاشير (' + limitPct + '%) — محتاج مشرف أو مدير');
        }
        return true;
    }

    function guardSupervisor() {
        if (!Auth) fail('نظام الدخول مش محمّل');
        return Auth.requireSupervisor();
    }

    const UsersService = {
        async list() {
            guardManager();
            const users = await Repo.listUsers();
            // ممنوع نطلّع أي بصمة كود للواجهة
            return users.map((u) => ({ id: u.id, name: u.name, role: u.role, active: u.active !== false, createdAt: u.createdAt }));
        },

        /** إنشاء مستخدم جديد. المدير بس. الكود ٤-٨ أرقام ومش بيتخزن كنص. */
        async create({ name, pin, role }) {
            guardManager();
            const n = String(name || '').trim();
            if (n.length < 2) fail('اكتب اسم صحيح (حرفين على الأقل)');
            if (!['cashier', 'supervisor', 'manager'].includes(role)) fail('اختار دور صحيح');
            if (!/^\d{4,8}$/.test(String(pin || ''))) fail('الكود لازم من ٤ لـ ٨ أرقام');
            if (Auth.isWeakPin(pin)) fail('الكود ده سهل جداً — اختار كود مش متكرر ولا متسلسل (زي ٢٧٤٨)');
            const existing = await Repo.findUserByName(n);
            if (existing) fail('فيه مستخدم بنفس الاسم — استخدم تعديل بدل ما تضيف حساب مكرر');
            const user = {
                id: 'u-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
                name: n,
                role: role,
                active: true,
                pin: await Auth.makePinRecord(pin),
                createdAt: new Date().toISOString()
            };
            await Repo.saveUser(user);
            await Repo.auditLog('user.create', { name: user.name, role: user.role }, actorInfo());
            return { id: user.id, name: user.name, role: user.role, active: true };
        },

        async setActive(id, active) {
            await Repo.auditLog('user.set_active', { id: id, active: !!active }, actorInfo());
            const me = guardManager();
            if (id === me.userId && active === false) fail('مش ممكن توقف حسابك انت');
            const users = await Repo.listUsers();
            const u = users.find((x) => x.id === id);
            if (!u) fail('المستخدم غير موجود');
            u.active = Boolean(active);
            await Repo.saveUser(u);
            return { id: u.id, name: u.name, role: u.role, active: u.active };
        },

        async resetPin(id, pin) {
            guardManager();
            if (!/^\d{4,8}$/.test(String(pin || ''))) fail('الكود لازم من ٤ لـ ٨ أرقام');
            if (Auth.isWeakPin(pin)) fail('الكود ده سهل جداً — اختار كود مش متكرر ولا متسلسل (زي ٢٧٤٨)');
            const users = await Repo.listUsers();
            const u = users.find((x) => x.id === id);
            if (!u) fail('المستخدم غير موجود');
            u.pin = await Auth.makePinRecord(pin);
            await Repo.saveUser(u);
            await Repo.auditLog('user.reset_pin', { id: u.id, name: u.name }, actorInfo());
            return true;
        },

        /** تعديل الاسم والدور — المدير بس. بيمنع التكرار والاسم الفاضي. */
        async update(id, { name, role }) {
            const me = guardManager();
            const users = await Repo.listUsers();
            const u = users.find((x) => x.id === id);
            if (!u) fail('المستخدم غير موجود');
            if (name != null) {
                const n = String(name).trim();
                if (n.length < 2) fail('اكتب اسم صحيح (حرفين على الأقل)');
                const clash = users.find((x) => x.id !== id && String(x.name || '').trim().toLowerCase() === n.toLowerCase());
                if (clash) fail('فيه مستخدم بنفس الاسم');
                u.name = n;
            }
            if (role != null) {
                if (!['cashier', 'supervisor', 'manager'].includes(role)) fail('اختار دور صحيح');
                if (u.role === 'manager' && role !== 'manager') {
                    const managers = users.filter((x) => x.role === 'manager' && x.active !== false);
                    if (managers.length <= 1) fail('لازم يفضل مدير واحد على الأقل');
                }
                u.role = role;
            }
            await Repo.saveUser(u);
            if (u.id === me.userId) await Auth.refreshRole(u.role);
            await Repo.auditLog('user.update', { id: u.id, name: u.name, role: u.role }, actorInfo());
            return { id: u.id, name: u.name, role: u.role, active: u.active !== false };
        },

        /** حذف حساب مكرر — المدير بس، ومش ممكن تحذف نفسك أو آخر مدير. */
        async remove(id) {
            const me = guardManager();
            if (id === me.userId) fail('مش ممكن تحذف حسابك انت');
            const users = await Repo.listUsers();
            const u = users.find((x) => x.id === id);
            if (!u) fail('المستخدم غير موجود');
            if (u.role === 'manager' && users.filter((x) => x.role === 'manager').length <= 1) fail('لازم يفضل مدير واحد على الأقل');
            await Repo.deleteUser(id);
            await Repo.auditLog('user.delete', { id: u.id, name: u.name }, actorInfo());
            return true;
        }
    };

    // ================= المنيو =================
    /** ترتيب أقسام: بياخد المعرّفات بالترتيب النهائي ويحفظ sort = 0..n-1. */
    async function applyCategoryOrder(ids) {
        const cats = await Repo.listCategories();
        const wanted = (ids || []).map(String);
        if (wanted.length !== cats.length) fail('ترتيب الأقسام مش كامل');
        const byId = {};
        cats.forEach((c) => { byId[c.id] = c; });
        const at = new Date().toISOString();
        const ordered = wanted.map((id, i) => {
            const c = byId[id];
            if (!c) fail('قسم غير معروف في الترتيب');
            return Object.assign({}, c, { sort: i, updatedAt: at });
        });
        await Repo.saveCategories(ordered);
        return ordered;
    }

    const MenuService = {
        async categories() { return Repo.listCategories(); },

        /**
         * إنشاء أو تعديل قسم. التحقق هنا مش في الواجهة:
         * اسم من ٢ لـ٣٠ حرف، مفيش قسمين بنفس الاسم، والأيقونة اختيارية.
         */
        async saveCategory(input) {
            guardManager();
            const title = String((input && input.title) || '').trim();
            if (title.length < 2) fail('اسم القسم قصير جداً');
            if (title.length > 30) fail('اسم القسم طويل جداً');
            const icon = String((input && input.icon) || '').trim().slice(0, 4);
            const cats = await Repo.listCategories();
            const existing = input && input.id ? cats.find((c) => c.id === input.id) : null;
            if (input && input.id && !existing) fail('القسم مش موجود');
            const dup = cats.find((c) => (!existing || c.id !== existing.id) && String(c.title || '').trim() === title);
            if (dup) fail('فيه قسم بنفس الاسم بالفعل');
            const maxSort = cats.reduce((m, c) => Math.max(m, Number(c.sort) || 0), -1);
            const cat = {
                id: existing ? existing.id : ('c-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)),
                title: title,
                icon: icon || (existing && existing.icon) || '•',
                sort: existing ? (Number(existing.sort) || 0) : maxSort + 1,
                updatedAt: new Date().toISOString()
            };
            const saved = await Repo.saveCategory(cat);
            await Repo.auditLog('category.save', { id: saved.id, title: saved.title, was: existing ? existing.title : null }, actorInfo());
            return saved;
        },

        /** حذف قسم — الأقسام الفاضية بس، عشان مفيش صنف يضيع من غير ما حد ياخد باله. */
        async removeCategory(id) {
            guardManager();
            const cats = await Repo.listCategories();
            const cat = cats.find((c) => c.id === id);
            if (!cat) fail('القسم مش موجود');
            const products = await Repo.listProducts();
            const inside = products.filter((p) => p.categoryId === id);
            const live = inside.filter((p) => !p.deletedAt);
            if (live.length) fail('القسم فيه ' + live.length + ' صنف — انقل الأصناف أو احذفها الأول');
            if (inside.length) fail('القسم فيه ' + inside.length + ' صنف محذوف لسه مربوط بيه — احذفه نهائي من «الموقوف» الأول');
            await Repo.deleteCategory(id);
            await Repo.auditLog('category.delete', { id: id, title: cat.title }, actorInfo());
            return { id: id, title: cat.title };
        },

        /** ترتيب الأقسام بالكامل — نفس الترتيب اللي بيظهر في تابات الكاشير. */
        async reorderCategories(ids) {
            guardManager();
            const ordered = await applyCategoryOrder(ids);
            await Repo.auditLog('category.reorder', { ids: ordered.map((c) => c.id) }, actorInfo());
            return ordered;
        },

        /** تحريك قسم لفوق أو لتحت خطوة واحدة (delta سالب = فوق). */
        async moveCategory(id, delta) {
            guardManager();
            const cats = await Repo.listCategories();
            const at = cats.findIndex((c) => c.id === id);
            if (at === -1) fail('القسم مش موجود');
            const to = at + (Number(delta) < 0 ? -1 : 1);
            if (to < 0 || to >= cats.length) return cats;
            const ids = cats.map((c) => c.id);
            const moved = ids.splice(at, 1)[0];
            ids.splice(to, 0, moved);
            const ordered = await applyCategoryOrder(ids);
            await Repo.auditLog('category.move', { id: id, to: to }, actorInfo());
            return ordered;
        },

        /** الأصناف الظاهرة في البرنامج — المحذوف (اللي لسه في مدة التراجع) مش منها. */
        async products() {
            const rows = await Repo.listProducts();
            return rows.filter((p) => !p.deletedAt);
        },

        /** كل الأصناف زي ما هي في القاعدة، بما فيها المحذوفة — للتراجع والحذف النهائي بس. */
        async allProducts() { return Repo.listProducts(); },

        /** الأصناف الموقوفة (مش متاحة للبيع) — تاب «الموقوف». */
        async paused() {
            const rows = await Repo.listProducts();
            return rows.filter((p) => !p.deletedAt && p.active === false);
        },

        /**
         * إنشاء أو تعديل صنف. التحقق هنا مش في الواجهة:
         * اسم مش فاضي، سعر رقم موجب، قسم موجود.
         */
        /** تحميل الخامات الأساسية بأسعار مبدئية (مرة واحدة، وبيتخطى الموجود بالاسم). */
        async seedDefaults() {
            guardManager();
            const existing = await Repo.listIngredients();
            const have = new Set(existing.map((x) => String(x.name || '').trim()));
            let added = 0;
            for (const item of SEED_INGREDIENTS) {
                if (have.has(item.name)) continue;
                await Repo.saveIngredient({
                    id: 'ing-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
                    name: item.name,
                    unit: item.unit,
                    cost: item.cost,
                    stock: 0,
                    minStock: item.minStock,
                    estimated: true,
                    seededAt: new Date().toISOString()
                });
                added += 1;
            }
            await Repo.auditLog('inventory.seed', { added: added }, actorInfo());
            return { added: added, total: SEED_INGREDIENTS.length };
        },

        async save(input) {
            guardManager();
            const name = String(input && input.name || '').trim();
            if (name.length < 2) fail('اسم الصنف قصير جداً');
            if (name.length > 60) fail('اسم الصنف طويل جداً');
            const price = validate.money(input.price, 'السعر');
            if (price <= 0) fail('السعر لازم يكون أكبر من صفر');
            const catId = String(input.categoryId || '');
            const cats = await Repo.listCategories();
            if (!cats.some((c) => c.id === catId)) fail('اختار قسم صحيح');

            const all = await Repo.listProducts();
            const existing = input.id ? all.find((p) => p.id === input.id) : null;
            // الصنف الجديد (أو اللي بيتنقل قسم) بيروح آخر القسم — وبعدين الترتيب بيتظبط بالسهام
            const siblings = all.filter((p) => p.categoryId === catId && !p.deletedAt && (!existing || p.id !== existing.id));
            const maxSort = siblings.reduce((m, p) => Math.max(m, Number(p.sort) || 0), -1);
            const keepSort = existing && existing.categoryId === catId ? existing.sort : maxSort + 1;
            const product = {
                id: existing ? existing.id : ('p-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)),
                categoryId: catId,
                name: name,
                price: price,
                description: input.description != null ? String(input.description) : (existing ? existing.description : ''),
                origins: existing ? (existing.origins || []) : [],
                badge: existing ? (existing.badge || null) : null,
                sort: keepSort,
                active: input.active !== false,
                updatedAt: new Date().toISOString()
            };
            const saved = await Repo.saveProduct(product);
            await Repo.auditLog('product.save', { id: saved.id, name: saved.name, price: saved.price, was: existing ? existing.price : null }, actorInfo());
            return saved;
        },

        async setActive(id, active) {
            guardManager();
            await Repo.auditLog('product.set_active', { id: id, active: !!active }, actorInfo());
            const products = await Repo.listProducts();
            const p = products.find((x) => x.id === id);
            if (!p) fail('الصنف غير موجود');
            p.active = Boolean(active);
            p.updatedAt = new Date().toISOString();
            return Repo.saveProduct(p);
        },

        /**
         * حذف الصنف (نفس زرار 🗑️ في نافذة التعديل).
         * الصنف بيختفي من الكاشير فوراً، وبنسيبه في القاعدة معلَّم `deletedAt`
         * عشان التراجع في ١٠ ثواني يرجّعه بنفس المعرّف والترتيب والسعر.
         * الحذف بيتزامن كتعديل عادي (upsert) فالأجهزة التانية بتخفيه كمان.
         */
        async remove(id) {
            guardManager();
            const products = await Repo.listProducts();
            const p = products.find((x) => x.id === id);
            if (!p) fail('الصنف غير موجود');
            const at = new Date().toISOString();
            const gone = Object.assign({}, p, {
                active: false,
                activeBeforeDelete: p.active !== false,
                deletedAt: at,
                deletedBy: (actorInfo() && actorInfo().name) || '',
                updatedAt: at
            });
            const saved = await Repo.saveProduct(gone);
            await Repo.auditLog('product.delete', { id: saved.id, name: saved.name, price: saved.price }, actorInfo());
            return saved;
        },

        /** تراجع عن الحذف: بيرجّع الصنف بنفس المعرّف والترتيب والسعر وحالة الإيقاف. */
        async restore(id) {
            guardManager();
            const products = await Repo.listProducts();
            const p = products.find((x) => x.id === id);
            if (!p) fail('الصنف مش موجود — التراجع مش ممكن');
            if (!p.deletedAt) return p;
            const back = Object.assign({}, p, {
                active: p.activeBeforeDelete !== false,
                updatedAt: new Date().toISOString()
            });
            delete back.deletedAt;
            delete back.deletedBy;
            delete back.activeBeforeDelete;
            const saved = await Repo.saveProduct(back);
            await Repo.auditLog('product.restore', { id: saved.id, name: saved.name }, actorInfo());
            return saved;
        },

        /** حذف نهائي من تاب «الموقوف» — مفيش تراجع بعد كده. */
        async purge(id) {
            guardManager();
            const products = await Repo.listProducts();
            const p = products.find((x) => x.id === id);
            if (!p) fail('الصنف غير موجود');
            if (p.active !== false && !p.deletedAt) fail('وقّف الصنف الأول قبل الحذف النهائي');
            await Repo.deleteProduct(id);
            await Repo.auditLog('product.purge', { id: id, name: p.name, price: p.price }, actorInfo());
            return { id: id, name: p.name };
        },

        /**
         * ترتيب الصنف جوه قسمه — ده نفس الترتيب اللي الكاشير بيعرضه.
         * السهام في لوحة المنيو بتنادي الدالة دي، والترتيب بيتحفظ لكل القسم
         * (0..n-1) عشان الأرقام تفضل نظيفة ومفيش تعادل بين صنفين.
         */
        async moveProduct(id, delta) {
            guardManager();
            const products = await Repo.listProducts();
            const p = products.find((x) => x.id === id);
            if (!p) fail('الصنف غير موجود');
            const seq = products
                .filter((x) => !x.deletedAt && x.categoryId === p.categoryId)
                .sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0) || String(a.name).localeCompare(String(b.name), 'ar'));
            const at = seq.findIndex((x) => x.id === id);
            const to = at + (Number(delta) < 0 ? -1 : 1);
            if (at === -1 || to < 0 || to >= seq.length) return seq;   // مفيش حركة — أول أو آخر واحد
            const moved = seq.splice(at, 1)[0];
            seq.splice(to, 0, moved);
            const stamp = new Date().toISOString();
            const rows = seq.map((x, i) => (Number(x.sort) === i ? x : Object.assign({}, x, { sort: i, updatedAt: stamp })));
            await Repo.saveProducts(rows);
            await Repo.auditLog('product.reorder', { id: id, categoryId: p.categoryId, to: to }, actorInfo());
            return rows;
        }
    };

    // ================= المخزون والمشتريات والكوست =================
    const UNITS = ['كجم', 'جم', 'لتر', 'مل', 'حبة', 'علبة', 'كيس'];


    // ================= تحويل الوحدات والتكلفة =================
    const UNIT_FAMILY = { 'كجم': 'mass', 'جم': 'mass', 'لتر': 'vol', 'مل': 'vol' };
    const TO_BASE = { 'كجم': 1000, 'جم': 1, 'لتر': 1000, 'مل': 1 };

    /** كمية بالوحدة الصغيرة (جم/مل) بتتحول لوحدة الخامة (كجم/لتر). */
    function convertQty(qty, fromUnit, toUnit) {
        const n = Number(qty) || 0;
        if (!fromUnit || !toUnit || fromUnit === toUnit) return n;
        const f = UNIT_FAMILY[fromUnit];
        const t = UNIT_FAMILY[toUnit];
        if (f && t && f === t) {
            return (n * TO_BASE[fromUnit]) / TO_BASE[toUnit];
        }
        return n; // وحدات مختلفة (حبة/علبة) — بتتاخد زي ما هي
    }

    const COST_DEFAULTS = { targetMarginPct: 35, taxIncluded: false, taxRate: 14 };

    async function costSettings() {
        const out = Object.assign({}, COST_DEFAULTS);
        for (const k of Object.keys(COST_DEFAULTS)) {
            const v = await Repo.getSetting('cost.' + k, null);
            if (v != null) out[k] = v;
        }
        return out;
    }

    const InventoryService = {
        units: UNITS,

        async list() {
            guardLogin();
            const rows = await Repo.listIngredients();
            return rows.map((r) => Object.assign({}, r, {
                low: Number(r.stock || 0) <= Number(r.minStock || 0)
            }));
        },

        /** تحميل الخامات الأساسية بأسعار مبدئية (مرة واحدة، وبيتخطى الموجود بالاسم). */
        async seedDefaults() {
            guardManager();
            const existing = await Repo.listIngredients();
            const have = new Set(existing.map((x) => String(x.name || '').trim()));
            let added = 0;
            for (const item of SEED_INGREDIENTS) {
                if (have.has(item.name)) continue;
                await Repo.saveIngredient({
                    id: 'ing-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
                    name: item.name,
                    unit: item.unit,
                    cost: item.cost,
                    stock: 0,
                    minStock: item.minStock,
                    estimated: true,
                    seededAt: new Date().toISOString()
                });
                added += 1;
            }
            await Repo.auditLog('inventory.seed', { added: added }, actorInfo());
            return { added: added, total: SEED_INGREDIENTS.length };
        },

        async save(input) {
            guardManager();
            const name = String(input && input.name || '').trim();
            if (name.length < 2) fail('اكتب اسم صحيح للمكوّن');
            const unit = UNITS.indexOf(input.unit) !== -1 ? input.unit : 'كجم';
            const cost = validate.money(input.cost, 'التكلفة');
            if (cost <= 0) fail('التكلفة لازم تكون أكبر من صفر');
            const minStock = validate.money(input.minStock || 0, 'حد التنبيه');
            const existing = input.id ? (await Repo.listIngredients()).find((x) => x.id === input.id) : null;
            const item = {
                id: existing ? existing.id : ('ing-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)),
                name: name,
                unit: unit,
                cost: cost,
                lastCost: existing ? (existing.lastCost || cost) : cost,
                stock: existing ? Number(existing.stock || 0) : 0,
                minStock: minStock,
                supplierId: input.supplierId || (existing && existing.supplierId) || null,
                updatedAt: new Date().toISOString()
            };
            return Repo.saveIngredient(item);
        },

        async adjust(id, delta, reason) {
            guardManager();
            if (!id) fail('اختار مكوّن');
            if (!delta) fail('اكتب كمية');
            return Repo.adjustStock(id, delta, reason || 'adjust');
        },

        async lowStock() {
            guardLogin();
            const rows = await Repo.listIngredients();
            return rows.filter((r) => Number(r.stock || 0) <= Number(r.minStock || 0));
        },

        /** جرد فعلي: بيتطلب مدير، وبيظبط المخزون على المعدود. */
        async stocktake({ note, rows }) {
            guardManager();
            const list = (rows || []).filter((r) => r && r.ingredientId && r.counted !== '' && r.counted != null && isFinite(Number(r.counted)));
            if (!list.length) fail('اكتب الكمية المعدودة لصنف واحد على الأقل');
            for (const r of list) {
                if (Number(r.counted) < 0) fail('الكمية المعدودة مش ممكن تكون بالسالب');
            }
            return Repo.applyStocktake({ note: note, rows: list.map((r) => ({ ingredientId: r.ingredientId, counted: Number(r.counted) })) });
        },

        async stocktakes(limit) { guardManager(); return Repo.listStocktakes(limit); },

        async stocktakeById(id) { guardManager(); return Repo.getStocktake(id); }
    };

    const SupplierService = {
        async list() {
            guardLogin();
            const rows = await Repo.listSuppliers();
            return rows.sort((a, b) => String(a.name).localeCompare(String(b.name), 'ar'));
        },

        async save(input) {
            guardManager();
            const name = String((input && input.name) || '').trim();
            if (name.length < 2) fail('اكتب اسم المورد');
            const phone = String((input && input.phone) || '').trim();
            if (phone && !/^[0-9+\-\s]{6,20}$/.test(phone)) fail('رقم التليفون غير صالح');
            const existing = input.id ? (await Repo.listSuppliers()).find((x) => x.id === input.id) : null;
            if (!existing) {
                const clash = (await Repo.listSuppliers()).find((x) => normalizeText(x.name) === normalizeText(name));
                if (clash) fail('فيه مورد بنفس الاسم');
            }
            const sup = {
                id: existing ? existing.id : ('sup-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)),
                name: name,
                phone: phone,
                notes: String((input && input.notes) || '').trim(),
                active: true,
                updatedAt: new Date().toISOString()
            };
            return Repo.saveSupplier(sup);
        },

        /** أرصدة الموردين: إجمالي الفواتير − المدفوع = المتبقي. */
        async balances() {
            guardLogin();
            const rows = await Repo.supplierSummary();
            return rows.sort((a, b) => (b.due - a.due) || String(a.name).localeCompare(String(b.name), 'ar'));
        }
    };

    const PurchaseService = {
        async list(limit) { guardLogin(); return Repo.listPurchases(limit); },

        /**
         * تسجيل فاتورة مشتريات (نقدي أو آجل):
         * - سعر الوحدة الأساسي = إجمالي البند ÷ الكمية (بيتخزن مع البند).
         * - الآجل بيتسجل بمتبقي ودفعة أولى اختيارية وتاريخ استحقاق.
         * - المخزون ومتوسط التكلفة بيتحدّثوا في نفس المعاملة (db.createPurchase).
         */
        async create({ supplierId, invoiceNo, invoiceDate, dueDate, payType, items, paid, note }) {
            guardManager();
            const type = payType === 'credit' ? 'credit' : 'cash';
            const sid = supplierId || null;
            if (type === 'credit' && !sid) fail('الفاتورة الآجلة لازم يكون لها مورد');
            const lines = (items || []).filter((l) => l && l.ingredientId && Number(l.qty) > 0);
            if (!lines.length) fail('ضيف بند واحد على الأقل');
            const clean = lines.map((l) => {
                const qty = validate.money(l.qty, 'الكمية');
                if (qty <= 0) fail('الكمية لازم تكون أكبر من صفر');
                const inputCost = validate.money(l.unitCost, 'سعر الوحدة');
                const lineTotal = Math.round((l.lineTotal != null ? validate.money(l.lineTotal, 'إجمالي البند') : qty * inputCost) * 100) / 100;
                // سعر الوحدة الفعلي بعد أي خصم على البند — هو اللي بيتقارن بيه في تنبيهات الأسعار
                const unitPrice = Math.round((lineTotal / qty) * 10000) / 10000;
                return { ingredientId: l.ingredientId, qty: qty, unitCost: unitPrice, inputCost: inputCost, lineTotal: lineTotal, unitPrice: unitPrice };
            });
            const total = Math.round(clean.reduce((sum, l) => sum + l.lineTotal, 0) * 100) / 100;
            let paidAmount = type === 'cash' ? total : Math.round(validate.money(paid || 0, 'المدفوع') * 100) / 100;
            if (paidAmount > total + 0.009) fail('المدفوع أكبر من إجمالي الفاتورة');
            const now = new Date().toISOString();
            const doc = await Repo.createPurchase({
                supplierId: sid,
                invoiceNo: String(invoiceNo || '').trim(),
                invoiceDate: invoiceDate || null,
                dueDate: type === 'credit' ? (dueDate || null) : null,
                payType: type,
                items: clean,
                total: total,
                paid: paidAmount,
                payments: paidAmount > 0 ? [{ id: 'pp-' + Date.now().toString(36), at: now, amount: paidAmount, method: 'cash', note: type === 'cash' ? 'دفع نقدي' : 'دفعة أولى' }] : [],
                note: String(note || '').trim()
            });
            // باتمان بيقارن أسعار البنود ويحفظ التنبيهات اللي محتاجة سؤال
            let alerts = [];
            try { alerts = await PriceService.checkAndSave(doc); } catch (e) { alerts = []; }
            return Object.assign({}, doc, { alerts: alerts });
        },

        /** دفعة على فاتورة آجلة (كاملة أو جزئية). */
        async pay(purchaseId, amount, method, note) {
            guardManager();
            if (!purchaseId) fail('اختار الفاتورة');
            const value = validate.money(amount, 'المبلغ');
            if (value <= 0) fail('المبلغ لازم يكون أكبر من صفر');
            return Repo.addPurchasePayment(purchaseId, { amount: value, method: method || 'cash', note: note || '' });
        }
    };

    // ================= تنبيهات الأسعار (باتمان) =================
    const PRICE_ALERT_DEFAULTS = { thresholdPct: 10, lookback: 20, repeatWindowDays: 30 };

    const PriceService = {
        async settings() {
            const out = Object.assign({}, PRICE_ALERT_DEFAULTS);
            for (const k of Object.keys(PRICE_ALERT_DEFAULTS)) {
                const v = await Repo.getSetting('priceAlert.' + k, null);
                if (v != null) out[k] = Number(v);
            }
            return out;
        },

        async saveSettings({ thresholdPct }) {
            guardManager();
            const n = validate.money(thresholdPct, 'نسبة التنبيه');
            if (n <= 0 || n > 100) fail('نسبة التنبيه لازم تكون بين ١ و١٠٠');
            await Repo.setSetting('priceAlert.thresholdPct', n);
            return PriceService.settings();
        },

        /**
         * تحليل سعر بند واحد مقابل تاريخ شراء نفس الصنف:
         * متوسط التكلفة، آخر سعر، أرخص سعر مسجّل، موردين تانيين، والكمية مقابل الفلوس.
         */
        async analyzeLine({ ingredientId, qty, unitPrice, supplierId, excludePurchaseId, name }) {
            const cfg = await PriceService.settings();
            const th = Number(cfg.thresholdPct) / 100;
            const all = await Repo.ingredientPurchaseLines(ingredientId);
            const history = all.filter((l) => l.purchaseId !== excludePurchaseId).slice(-Math.max(1, cfg.lookback));
            if (!history.length) return [];
            const alerts = [];
            const label = name || 'الصنف';
            const r2 = (n) => Math.round(n * 100) / 100;

            const totalQty = history.reduce((a, l) => a + l.qty, 0);
            const totalCost = history.reduce((a, l) => a + l.lineTotal, 0);
            const prevAvg = totalQty > 0 ? totalCost / totalQty : 0;
            const last = history[history.length - 1];
            const cheapest = history.reduce((m, l) => (l.unitPrice < m.unitPrice ? l : m), history[0]);

            if (prevAvg > 0 && unitPrice > prevAvg * (1 + th)) {
                alerts.push({
                    kind: 'above_avg',
                    severity: 'high',
                    message: label + ' بقى بـ' + money0(unitPrice) + ' بدل ' + money0(prevAvg) + ' (متوسط آخر ' + history.length + ' شراءات) — جبته أغلى ليه؟',
                    refPrice: r2(prevAvg)
                });
            }
            if (last && last.unitPrice > 0 && unitPrice > last.unitPrice * (1 + th) && (!prevAvg || unitPrice <= prevAvg * (1 + th))) {
                alerts.push({
                    kind: 'above_last',
                    severity: 'med',
                    message: label + ' أغلى من آخر شراء بـ' + Math.round(((unitPrice / last.unitPrice) - 1) * 100) + '% (' + money0(last.unitPrice) + ' → ' + money0(unitPrice) + ')',
                    refPrice: r2(last.unitPrice)
                });
            }
            if (cheapest && cheapest.unitPrice > 0 && cheapest.unitPrice < unitPrice * (1 - th) && cheapest.supplierId !== supplierId) {
                alerts.push({
                    kind: 'cheaper_elsewhere',
                    severity: 'med',
                    message: label + ' كان بـ' + money0(cheapest.unitPrice) + ' من مورد تاني — فرق ' + Math.round(((unitPrice / cheapest.unitPrice) - 1) * 100) + '%',
                    refPrice: r2(cheapest.unitPrice)
                });
            }
            if (last && last.qty > 0 && qty <= last.qty * 0.95) {
                const lastMoney = last.lineTotal;
                const nowMoney = qty * unitPrice;
                // «كمية أقل بنفس الفلوس» = دفعت نفس المبلغ (أو أكتر) وخدت أقل
                if (lastMoney > 0 && nowMoney >= lastMoney * 0.98) {
                    alerts.push({
                        kind: 'less_qty_same_money',
                        severity: 'high',
                        message: 'خدت ' + r2(qty) + ' بدل ' + r2(last.qty) + ' بنفس الفلوس تقريبًا (' + money0(nowMoney) + ' مقابل ' + money0(lastMoney) + ')',
                        refPrice: r2(lastMoney)
                    });
                }
            }
            if (history.length >= 2) {
                const a = history[history.length - 2].unitPrice;
                const b = last.unitPrice;
                if (a < b && b < unitPrice) {
                    alerts.push({
                        kind: 'three_rises',
                        severity: 'high',
                        message: label + ' بيغلى ٣ مرات ورا بعض (' + money0(a) + ' → ' + money0(b) + ' → ' + money0(unitPrice) + ')',
                        refPrice: r2(a)
                    });
                }
            }
            if (supplierId && history.length >= 3) {
                const mine = history.filter((l) => l.supplierId === supplierId);
                if (mine.length >= 2) {
                    const mineAvg = mine.reduce((sum, l) => sum + l.lineTotal, 0) / Math.max(1, mine.reduce((sum, l) => sum + l.qty, 0));
                    if (mineAvg > prevAvg * (1 + th)) {
                        alerts.push({
                            kind: 'expensive_supplier',
                            severity: 'med',
                            message: 'المورد ده بيبيع ' + label + ' أغلى من المتوسط بـ' + Math.round(((mineAvg / prevAvg) - 1) * 100) + '%',
                            refPrice: r2(prevAvg)
                        });
                    }
                }
            }
            return alerts;
        },

        /** بيحفظ تنبيهات الفاتورة اللي لسه محتاجة رد، وبيتجاهل اللي اترد عليه قريب. */
        async checkAndSave(purchase) {
            const items = await Repo.listIngredients();
            const byId = {};
            items.forEach((i) => { byId[i.id] = i; });
            const open = await Repo.listPriceAlerts({ unresolvedOnly: true });
            const resolved = await Repo.listPriceAlerts({ unresolvedOnly: false });
            const cfg = await PriceService.settings();
            const windowMs = Number(cfg.repeatWindowDays) * 24 * 3600 * 1000;
            const saved = [];
            for (const line of (purchase.items || [])) {
                const ing = byId[line.ingredientId];
                const found = await PriceService.analyzeLine({
                    ingredientId: line.ingredientId,
                    qty: Number(line.qty) || 0,
                    unitPrice: Number(line.unitPrice != null ? line.unitPrice : line.unitCost) || 0,
                    supplierId: purchase.supplierId || null,
                    excludePurchaseId: purchase.id,
                    name: ing ? ing.name : 'الصنف'
                });
                for (const a of found) {
                    const dupOpen = open.some((x) => x.ingredientId === line.ingredientId && x.kind === a.kind && !x.resolved);
                    const recentlyAnswered = resolved.some((x) => x.ingredientId === line.ingredientId && x.kind === a.kind && x.resolved && (Date.now() - new Date(x.resolvedAt || 0).getTime()) < windowMs);
                    if (dupOpen || recentlyAnswered) continue;
                    const alert = Object.assign({
                        id: 'pa-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
                        ingredientId: line.ingredientId,
                        ingredientName: ing ? ing.name : '',
                        purchaseId: purchase.id,
                        supplierId: purchase.supplierId || null,
                        unitPrice: Number(line.unitPrice != null ? line.unitPrice : line.unitCost) || 0,
                        qty: Number(line.qty) || 0,
                        at: new Date().toISOString(),
                        resolved: false,
                        decision: null,
                        note: ''
                    }, a);
                    await Repo.savePriceAlert(alert);
                    saved.push(alert);
                }
            }
            return saved;
        },

        async pending() {
            guardLogin();
            const rows = await Repo.listPriceAlerts({ unresolvedOnly: true });
            const items = await Repo.listIngredients();
            const byId = {};
            items.forEach((i) => { byId[i.id] = i; });
            return rows.map((r) => Object.assign({}, r, { unit: (byId[r.ingredientId] || {}).unit || '' }));
        },

        async resolve(alertId, decision, note) {
            guardManager();
            if (!alertId) fail('اختار التنبيه');
            const d = ['accepted', 'rejected', 'noted'].indexOf(decision) !== -1 ? decision : 'noted';
            return Repo.resolvePriceAlert(alertId, d, note);
        }
    };

    const CostService = {
        /** تكلفة صنف = مجموع (كمية المكوّن × تكلفة وحدته). */
        async productCost(productId) {
            const [recipes, ingredients] = await Promise.all([Repo.listRecipes(), Repo.listIngredients()]);
            const recipe = recipes.find((r) => r.productId === productId);
            if (!recipe || !(recipe.lines || []).length) return null;
            const byId = {};
            ingredients.forEach((i) => { byId[i.id] = i; });
            let cost = 0;
            const lines = recipe.lines.map((l) => {
                const ing = byId[l.ingredientId];
                const lineCost = ing ? Number(l.qty) * Number(ing.cost || 0) : 0;
                cost += lineCost;
                return { name: ing ? ing.name : '؟', qty: l.qty, unit: ing ? ing.unit : '', cost: lineCost };
            });
            return { productId: productId, cost: Math.round(cost * 100) / 100, lines: lines };
        },

        /** جدول الكوست لكل الأصناف: التكلفة، السعر، هامش الربح، ونسبة الكوست. */
        async productCosts() {
            guardManager();
            const [products, recipes, ingredients, cfg] = await Promise.all([Repo.listProducts(), Repo.listRecipes(), Repo.listIngredients(), costSettings()]);
            const byId = {};
            ingredients.forEach((i) => { byId[i.id] = i; });
            const taxDivisor = 1 + (Number(cfg.taxRate) || 0) / 100;
            return products.map((p) => {
                const recipe = recipes.find((r) => r.productId === p.id);
                let cost = 0;
                let wastePct = 0;
                if (recipe) {
                    (recipe.lines || []).forEach((l) => {
                        const ing = byId[l.ingredientId];
                        if (!ing) return;
                        // الكمية متخزنة أصلاً بوحدة الخامة (التحويل بيحصل وقت الحفظ)
                        const qty = Number(l.qty) || 0;
                        const waste = Math.max(0, Number(l.waste) || 0);
                        cost += qty * Number(ing.cost || 0) * (1 + waste / 100);
                        wastePct += waste;
                    });
                }
                const hasRecipe = Boolean(recipe && (recipe.lines || []).length);
                // الصافي بعد الضريبة (لو الأسعار شاملة)
                const net = cfg.taxIncluded ? p.price / taxDivisor : p.price;
                const margin = net > 0 ? ((net - cost) / net) * 100 : 0;
                const costPct = net > 0 ? (cost / net) * 100 : 0;
                const target = Number(cfg.targetMarginPct) || 35;
                // السعر اللي يوصّل نسبة الكوست للمستهدف (قبل الضريبة)
                const suggestedNet = target < 100 ? cost / (target / 100) : 0;
                const suggested = cfg.taxIncluded ? suggestedNet * taxDivisor : suggestedNet;
                return {
                    id: p.id, name: p.name, categoryId: p.categoryId,
                    price: p.price,
                    netPrice: Math.round(net * 100) / 100,
                    cost: Math.round(cost * 100) / 100,
                    hasRecipe: hasRecipe,
                    wastePct: Math.round(wastePct * 10) / 10,
                    marginPct: Math.round(margin * 10) / 10,
                    costPct: Math.round(costPct * 10) / 10,
                    targetPct: target,
                    suggested: Math.round(suggested * 100) / 100,
                    aboveTarget: hasRecipe && costPct > target,
                    losing: hasRecipe && cost > net
                };
            });
        },

        async settings() { return costSettings(); },

        async saveSettings(input) {
            guardManager();
            const target = validate.money(input && input.targetMarginPct != null ? input.targetMarginPct : 35, 'المستهدف');
            if (!(target > 0 && target < 100)) fail('المستهدف لازم يكون بين ١ و ١٠٠');
            const rate = validate.money(input && input.taxRate != null ? input.taxRate : 14, 'نسبة الضريبة');
            if (!(rate >= 0 && rate < 100)) fail('نسبة الضريبة غير صالحة');
            await Repo.setSetting('cost.targetMarginPct', target);
            await Repo.setSetting('cost.taxRate', rate);
            await Repo.setSetting('cost.taxIncluded', Boolean(input && input.taxIncluded));
            return costSettings();
        },

        convertQty: convertQty,

        async setRecipe(productId, lines) {
            guardManager();
            const ings = await Repo.listIngredients();
            const byId = {};
            ings.forEach((i) => { byId[i.id] = i; });
            const clean = (lines || []).filter((l) => l && l.ingredientId && Number(l.qty) > 0)
                .map((l) => {
                    const ing = byId[l.ingredientId];
                    const unit = l.unit || (ing ? ing.unit : 'كجم');
                    const waste = Math.max(0, Math.min(90, Number(l.waste) || 0));
                    // بنخزّن الكمية بوحدة الخامة نفسها عشان الحساب يبقى واحد دايماً
                    const qtyInIngredient = convertQty(validate.money(l.qty, 'الكمية'), unit, ing ? ing.unit : unit);
                    return { ingredientId: l.ingredientId, qty: Math.round(qtyInIngredient * 100000) / 100000, unit: ing ? ing.unit : unit, inputQty: validate.money(l.qty, 'الكمية'), inputUnit: unit, waste: waste };
                });
            return Repo.saveRecipe({ productId: productId, lines: clean, updatedAt: new Date().toISOString() });
        },

        async getRecipe(productId) {
            const recipes = await Repo.listRecipes();
            return recipes.find((r) => r.productId === productId) || null;
        }
    };

    // ================= التقارير =================


    // ================= صيانة =================
    const MaintenanceService = {
        /** تنضيف الأوردرات المفتوحة الفاضية — مرة في اليوم، للمدير بس. */
        async cleanupEmptyOrders(force) {
            const me = guardManager();
            const last = await Repo.getSetting('lastEmptyCleanup', null);
            const day = DB.dayKey();
            if (!force && last === day) return { skipped: true, removed: 0 };
            const removed = await Repo.cleanupEmptyOrders();
            await Repo.setSetting('lastEmptyCleanup', day);
            if (removed) await Repo.auditLog('orders.cleanup_empty', { removed: removed }, actorInfo());
            return { skipped: false, removed: removed };
        }
    };

    // ================= المصروفات =================
    const EXPENSE_CATEGORIES = ['كهرباء', 'ماية', 'غاز', 'نت', 'إيجار', 'مرتبات', 'صيانة', 'نقل', 'أخرى'];

    const ExpenseService = {
        categories: EXPENSE_CATEGORIES,
        async list(fromDay, toDay) {
            guardLogin();
            return Repo.listExpenses(fromDay, toDay);
        },
        /** تسجيل مصروف. المبلغ لازم يكون أكبر من صفر. */
        async create({ category, amount, note, day }) {
            guardLogin();
            const cat = EXPENSE_CATEGORIES.indexOf(String(category || '').trim()) !== -1 ? String(category).trim() : 'أخرى';
            const value = Number(String(amount == null ? '' : amount).toString().replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)));
            if (!Number.isFinite(value) || value <= 0) fail('اكتب مبلغ صحيح للمصروف');
            const d = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? String(day) : DB.dayKey();
            const row = {
                id: 'ex-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
                day: d,
                category: cat,
                amount: Math.round(value * 100) / 100,
                note: String(note || '').slice(0, 120),
                createdAt: new Date().toISOString()
            };
            await Repo.saveExpense(row);
            await Repo.auditLog('expense.create', { category: row.category, amount: row.amount, day: row.day }, actorInfo());
            return row;
        },
        async remove(id) {
            guardManager();
            await Repo.deleteExpense(id);
            await Repo.auditLog('expense.delete', { id: id }, actorInfo());
            return true;
        },
        async summary(fromDay, toDay) {
            guardLogin();
            const rows = await Repo.listExpenses(fromDay, toDay);
            const byCategory = {};
            rows.forEach((r) => { byCategory[r.category] = Math.round(((byCategory[r.category] || 0) + Number(r.amount || 0)) * 100) / 100; });
            const total = Math.round(Object.values(byCategory).reduce((a, b) => a + b, 0) * 100) / 100;
            return { rows: rows, byCategory: byCategory, total: total, count: rows.length };
        }
    };

    // ================= خامات أساسية بأسعار مبدئية =================
    // الأسعار دي نقطة بداية من السوق المصري (ديسمبر 2026) — أحمد بيعدّلها.
    const SEED_INGREDIENTS = [
        { name: 'بن تركي', unit: 'كجم', cost: 1680, minStock: 1 },
        { name: 'بن إسبريسو', unit: 'كجم', cost: 1200, minStock: 1 },
        { name: 'نسكافيه', unit: 'كجم', cost: 2450, minStock: 0.25 },
        { name: 'لبن كامل الدسم', unit: 'لتر', cost: 53.5, minStock: 6 },
        { name: 'كريمة خفق', unit: 'لتر', cost: 280, minStock: 2 },
        { name: 'حليب مكثف', unit: 'علبة', cost: 120, minStock: 3 },
        { name: 'سكر', unit: 'كجم', cost: 36.77, minStock: 5 },
        { name: 'كاكاو', unit: 'كجم', cost: 176, minStock: 0.5 },
        { name: 'شاي فتلة', unit: 'كجم', cost: 208, minStock: 0.5 },
        { name: 'سيرب بندق', unit: 'لتر', cost: 200, minStock: 1 },
        { name: 'دقيق', unit: 'كجم', cost: 28, minStock: 2 },
        { name: 'زبدة', unit: 'كجم', cost: 160, minStock: 1 },
        { name: 'بيض', unit: 'طبق', cost: 130, minStock: 2 }
    ];

    const ReportService = {
        async today(day) {
            guardSupervisor();
            const r = await Repo.dayReport(day);
            const rawSum = r.payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
            if (Math.abs(r.total + r.excessDelta - rawSum) > 0.005) {
                r.warning = 'تحذير: حساب اليوم مش مطابق للسجل، راجع المدفوعات';
            }
            return r;
        },
        /** التكلفة والربح: مبيعات − مشتريات − مصروفات. */
        async costSummary(fromDay, toDay) {
            guardSupervisor();
            const sales = await Repo.rangeReport(fromDay, toDay);
            const purchases = await Repo.listPurchasesRange(fromDay, toDay);
            const purchaseTotal = Math.round(purchases.reduce((sum, p) => {
                const v = Number(p.total != null ? p.total : (p.items || []).reduce((s2, l) => s2 + Number(l.lineTotal || 0), 0));
                return sum + (Number.isFinite(v) ? v : 0);
            }, 0) * 100) / 100;
            const expenses = await ExpenseService.summary(fromDay, toDay);
            const revenue = Number(sales.total || 0);
            const profit = Math.round((revenue - purchaseTotal - expenses.total) * 100) / 100;
            return {
                revenue: revenue,
                purchases: purchaseTotal,
                purchasesCount: purchases.length,
                expenses: expenses.total,
                expensesByCategory: expenses.byCategory,
                profit: profit,
                marginPct: revenue > 0 ? Math.round((profit / revenue) * 1000) / 10 : 0
            };
        },

        /** تقرير مدى بالأيام: days = عدد الأيام للخلف (0 = النهاردة، 1 = من امبارح للنهاردة). */
        async range(fromDay, toDay) {
            guardSupervisor();
            return Repo.rangeReport(fromDay, toDay);
        },

        /** أكثر الأصناف مبيعاً في مدى. */
        async topProducts(fromDay, toDay, n) {
            guardSupervisor();
            const r = await Repo.rangeReport(fromDay, toDay);
            return r.products.slice(0, n || 5);
        },

        /** متوسط الفاتورة في مدى. */
        async avgTicket(fromDay, toDay) {
            guardSupervisor();
            const r = await Repo.rangeReport(fromDay, toDay);
            return { avgTicket: r.avgTicket, invoices: r.settledCount, total: r.total };
        },

        /** توزيع طرق الدفع في مدى. */
        async paymentMix(fromDay, toDay) {
            guardSupervisor();
            const r = await Repo.rangeReport(fromDay, toDay);
            const total = r.total || 0;
            const pct = (v) => (total > 0 ? Math.round((v / total) * 1000) / 10 : 0);
            return {
                total: r.total,
                cash: r.byMethod.cash || 0,
                card: r.byMethod.card || 0,
                transfer: r.byMethod.transfer || 0,
                cashPct: pct(r.byMethod.cash || 0),
                cardPct: pct(r.byMethod.card || 0),
                transferPct: pct(r.byMethod.transfer || 0)
            };
        },

        /** أصناف هامشها ضعيف (أقل من حد معين) — بس اللي مكوّناتها محددة. */
        async weakMargins(minMarginPct) {
            guardManager();
            const rows = await CostService.productCosts();
            const threshold = Number(minMarginPct == null ? 30 : minMarginPct);
            return rows.filter((r) => r.hasRecipe && r.marginPct < threshold)
                .sort((a, b) => a.marginPct - b.marginPct);
        },

        /** ملخص المخزون اللي قرب يخلص. */
        async lowStock() {
            guardManager();
            const rows = await Repo.listIngredients();
            return rows.filter((r) => Number(r.stock || 0) <= Number(r.minStock || 0))
                .map((r) => ({ name: r.name, stock: r.stock, unit: r.unit, minStock: r.minStock }));
        },

        csv(report) {
            const lines = [['الوقت', 'رقم الفاتورة', 'الطريقة', 'المبلغ']];
            (report.payments || []).forEach((p) => {
                lines.push([global.LuccaFormat.dateTime(p.paidAt), p.orderNumber || '', p.method, p.amount]);
            });
            lines.push(['', '', 'الإجمالي', report.total]);
            if (report.discountTotal) lines.push(['', '', 'إجمالي الخصومات', report.discountTotal]);
            if (report.grossTotal) lines.push(['', '', 'قبل الخصم', report.grossTotal]);
            return '\uFEFF' + lines.map((l) => l.map((c) => '"' + global.LuccaFormat.digits(c).replace(/"/g, '""') + '"').join(',')).join('\n');
        }
    };

    // ================= النسخ الاحتياطي =================
    const BackupService = {
        async exportAll() { guardManager(); return Repo.exportAll(); },
        async restore(payload) {
            guardManager();
            if (!payload || payload.app !== 'lucca-cashier') fail('الملف مش نسخة احتياطية من لوكا كاشير');
            return Repo.importAll(payload, { replace: false });
        },
        async autoSnapshot() { return Repo.autoSnapshot(); },
        async snapshots() { return Repo.listSnapshots(); },
        /** آخر نسخة تلقائية كاملة (للتنزيل). */
        async latest() {
            guardManager();
            const list = await Repo.listSnapshots();
            if (!list.length) return null;
            const snap = await Repo.getSnapshot(list[0].id);
            return snap ? { id: snap.id, at: snap.at, data: snap.data } : null;
        }
    };

    // ================= الإعدادات =================
    // ---------- أمان: سجل + عداد محاولات (بدون اشتراط مدير) ----------
    function actorInfo() {
        const who = Auth.currentUser ? Auth.currentUser() : null;
        return who ? { name: who.name, role: who.role } : null;
    }

    const SecurityService = {
        async audit(action, detail) {
            const who = Auth.currentUser ? Auth.currentUser() : null;
            return Repo.auditLog(action, typeof detail === 'string' ? detail : JSON.stringify(detail || {}), who ? { name: who.name, role: who.role } : null);
        },
        async getFail() { return Repo.getSystemSetting('loginFail', { count: 0, lockedUntil: 0 }); },
        async setFail(value) { return Repo.setSystemSetting('loginFail', value); },
        // ---------- طابور الصوت ----------
        async queueVoice(entry) { return Repo.queueVoice(entry); },
        async listVoiceQueue() { return Repo.listVoiceQueue(); },
        async deleteVoice(id) { return Repo.deleteVoice(id); },

        async isLockdown() { const v = await Repo.getSystemSetting('lockdown', { on: false }); return !!(v && v.on); },
        async setLockdown(value) { return Repo.setSystemSetting('lockdown', value); }
    };

    const SettingsService = {
        async get(key, fallback) { return Repo.getSetting(key, fallback); },
        async set(key, value) { guardManager(); return Repo.setSetting(key, value); },
        async deviceId() { return Repo.getDeviceId(); }
    };

    global.LuccaServices = {
        validate,
        tables: TablesService,
        menu: MenuService,
        users: UsersService,
        inventory: InventoryService,
        purchases: PurchaseService,
        expenses: ExpenseService,
        maintenance: MaintenanceService,
        suppliers: SupplierService,
        prices: PriceService,
        cost: CostService,
        order: OrderService,
        text: { normalize: normalizeText },
        num: { parse: toNumber },
        report: ReportService,
        backup: BackupService,
        settings: SettingsService,
        security: SecurityService,
        METHODS
    };
})(window);
