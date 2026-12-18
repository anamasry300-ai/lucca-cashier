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
            const n = Number(v);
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

        async setDiscount(orderId, amount) {
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            if (order.status !== 'open') fail('الطلب مقفول');
            const d = validate.discount(amount, order.subtotal || 0);
            await Repo.setDiscount(orderId, d);
            return Repo.getOrder(orderId);
        },

        /**
         * التحصيل: تحقق كامل قبل أي كتابة، وبعدها معاملة واحدة في المستودع.
         * بترجع {order, items, payment} — الواجهة بتعرض الفاتورة بعد كده بس.
         */
        async settle(orderId, method, received) {
            guardLogin();
            const m = validate.method(method);
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            if (order.status !== 'open') fail('الطلب مش مفتوح — مينفعش يتحصل تاني');
            if (!(order.items || []).length) fail('مفيش أصناف في الطلب');
            const total = validate.money(order.total, 'إجمالي الطلب');
            const rec = validate.received(received, total, m);
            return Repo.settleOrder(orderId, m, rec);
        },

        async void(orderId, reason) {
            guardManager();
            const order = await Repo.getOrder(orderId);
            if (!order) fail('الطلب غير موجود');
            if (order.status === 'settled') fail('الطلب مدفوع — الإلغاء ممنوع، لازم استرداد');
            return Repo.voidOrder(orderId, reason || '');
        },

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
            if (!['cashier', 'manager'].includes(role)) fail('اختار دور صحيح');
            if (!/^\d{4,8}$/.test(String(pin || ''))) fail('الكود لازم من ٤ لـ ٨ أرقام');
            const existing = await Repo.findUserByName(n);
            if (existing) fail('فيه مستخدم بنفس الاسم');
            const user = {
                id: 'u-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
                name: n,
                role: role,
                active: true,
                pin: await Auth.makePinRecord(pin),
                createdAt: new Date().toISOString()
            };
            await Repo.saveUser(user);
            return { id: user.id, name: user.name, role: user.role, active: true };
        },

        async setActive(id, active) {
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
            const users = await Repo.listUsers();
            const u = users.find((x) => x.id === id);
            if (!u) fail('المستخدم غير موجود');
            u.pin = await Auth.makePinRecord(pin);
            await Repo.saveUser(u);
            return true;
        }
    };

    // ================= المنيو =================
    const MenuService = {
        async categories() { return Repo.listCategories(); },
        async products() { return Repo.listProducts(); },

        /**
         * إنشاء أو تعديل صنف. التحقق هنا مش في الواجهة:
         * اسم مش فاضي، سعر رقم موجب، قسم موجود.
         */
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

            const existing = input.id ? (await Repo.listProducts()).find((p) => p.id === input.id) : null;
            const product = {
                id: existing ? existing.id : ('p-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)),
                categoryId: catId,
                name: name,
                price: price,
                description: input.description != null ? String(input.description) : (existing ? existing.description : ''),
                origins: existing ? (existing.origins || []) : [],
                badge: existing ? (existing.badge || null) : null,
                sort: existing ? existing.sort : 999,
                active: input.active !== false
            };
            return Repo.saveProduct(product);
        },

        async setActive(id, active) {
            guardManager();
            const products = await Repo.listProducts();
            const p = products.find((x) => x.id === id);
            if (!p) fail('الصنف غير موجود');
            p.active = Boolean(active);
            return Repo.saveProduct(p);
        },

        async remove(id) {
            guardManager();
            const products = await Repo.listProducts();
            if (!products.some((x) => x.id === id)) fail('الصنف غير موجود');
            return Repo.deleteProduct(id);
        }
    };

    // ================= التقارير =================
    const ReportService = {
        async today() {
            guardManager();
            const r = await Repo.dayReport();
            // تحقق ذاتي: مجموع المدفوعات لازم يساوي الإجمالي المعروض
            const sum = (r.payments || []).reduce((s, p) => s + (p.amount || 0), 0);
            if (Math.abs(sum - r.total) > 0.001) {
                r.warning = 'تحذير: مجموع المدفوعات لا يطابق الإجمالي — راجع السجل';
            }
            return r;
        },
        csv(report) {
            const lines = [['الوقت', 'رقم الفاتورة', 'الطريقة', 'المبلغ']];
            (report.payments || []).forEach((p) => {
                lines.push([new Date(p.paidAt).toLocaleString('ar-EG'), p.orderNumber || '', p.method, p.amount]);
            });
            lines.push(['', '', 'الإجمالي', report.total]);
            return '\uFEFF' + lines.map((l) => l.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');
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
        async snapshots() { return Repo.listSnapshots(); }
    };

    // ================= الإعدادات =================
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
        order: OrderService,
        report: ReportService,
        backup: BackupService,
        settings: SettingsService,
        METHODS
    };
})(window);
