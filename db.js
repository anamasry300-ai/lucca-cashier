/**
 * Lucca Cashier — طبقة البيانات (IndexedDB)
 * ---------------------------------------------------------------
 * قواعد ثابتة في الملف ده:
 *  1) كل عملية كتابة بتحصل جوه معاملة واحدة (transaction) — الطلب + البنود +
 *     الدفع + سطر المزامنة. لو حصل قطع في النص، المعاملة بترجع لورا كلها.
 *  2) الأوردر ما بيتمسحش أبداً. الحالة بس بتتغير: open → settled / void.
 *  3) حالة الطاولة مش مخزّنة — محسوبة من الأوردرات المفتوحة، فمستحيل تعلق.
 *  4) كل جهاز ليه deviceId، وكل أوردر رقمه deviceId-seq: إعادة المحاولة أو
 *     المزامنة المتكررة مستحيل تعمل أوردر مكرر.
 */
(function (global) {
    'use strict';

    const DB_NAME = 'lucca_cashier';
    const DB_VERSION = 8;
    let upgradeFrom = 0;   // لو الداتابيز اتحدّثت من إصدار قديم، بناخد نسخة أمان بعد الفتح

    const STORE_DEFS = [
        { name: 'settings', keyPath: 'key' },
        { name: 'users', keyPath: 'id', indexes: [['role', 'role'], ['active', 'active']] },
        { name: 'ingredients', keyPath: 'id', indexes: [['name', 'name']] },
        { name: 'suppliers', keyPath: 'id' },
        { name: 'purchases', keyPath: 'id', indexes: [['day', 'day'], ['supplierId', 'supplierId']] },
        { name: 'recipes', keyPath: 'productId' },
        { name: 'stock_moves', keyPath: 'id', indexes: [['ingredientId', 'ingredientId'], ['day', 'day']] },
        { name: 'categories', keyPath: 'id' },
        { name: 'products', keyPath: 'id' },
        { name: 'tables', keyPath: 'id' },
        { name: 'orders', keyPath: 'id', indexes: [['status', 'status'], ['tableId', 'tableId'], ['openedAt', 'openedAt'], ['day', 'day']] },
        { name: 'order_items', keyPath: 'id', indexes: [['orderId', 'orderId']] },
        { name: 'payments', keyPath: 'id', indexes: [['orderId', 'orderId'], ['day', 'day'], ['method', 'method']] },
        { name: 'shifts', keyPath: 'id', indexes: [['openedAt', 'openedAt']] },
        { name: 'outbox', keyPath: 'id', indexes: [['synced', 'synced']] },
        { name: 'stocktakes', keyPath: 'id', indexes: [['day', 'day']] },
        { name: 'price_alerts', keyPath: 'id', indexes: [['ingredientId', 'ingredientId'], ['at', 'at'], ['resolved', 'resolved']] },
        { name: 'snapshots', keyPath: 'id' },
        { name: 'audit', keyPath: 'id', indexes: [['at', 'at']] },
        { name: 'voice_queue', keyPath: 'id', indexes: [['at', 'at']] },
        { name: 'expenses', keyPath: 'id', indexes: [['day', 'day'], ['category', 'category']] },
        { name: 'customers', keyPath: 'id' }
    ];

    let dbPromise = null;

    function openDb() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = (ev) => {
                upgradeFrom = ev.oldVersion || 0;
                const db = req.result;
                for (const def of STORE_DEFS) {
                    if (db.objectStoreNames.contains(def.name)) continue;
                    const store = db.createObjectStore(def.name, { keyPath: def.keyPath });
                    for (const [idxName, path] of (def.indexes || [])) {
                        store.createIndex(idxName, path, { unique: false });
                    }
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
            req.onblocked = () => reject(new Error('قاعدة البيانات مفتوحة في تاب تاني — اقفل التابات القديمة'));
        });
        return dbPromise;
    }

    /**
     * ينفّذ دالة جوه معاملة واحدة.
     * work(stores) بترجع قيمة (أو Promise) والنتيجة بترجع بعد ما المعاملة
     * تخلص بنجاح (oncomplete) — مش بعد ما الكود يخلص. ده اللي يضمن إن
     * "تم" ما تظهرش قبل ما البيانات تتكتب فعلاً.
     */
    async function run(storeNames, mode, work) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            let tx;
            try {
                tx = db.transaction(storeNames, mode);
            } catch (e) { reject(e); return; }

            let result;
            let workError = null;

            tx.oncomplete = () => {
                if (workError) reject(workError);
                else resolve(result);
            };
            tx.onerror = () => reject(tx.error || new Error('فشل حفظ البيانات'));
            tx.onabort = () => reject(workError || tx.error || new Error('تم إلغاء العملية'));

            const stores = {};
            storeNames.forEach((n) => { stores[n] = tx.objectStore(n); });

            Promise.resolve()
                .then(() => work(stores, tx))
                .then(async (r) => {
                    // لو الدالة رجّعت IDBRequest بنستنى نتيجته (عشان run ترجّع بيانات جاهزة)
                    if (r && typeof r === 'object' && 'onsuccess' in r && 'readyState' in r) {
                        result = await reqToPromise(r);
                    } else {
                        result = r;
                    }
                })
                .catch((e) => { workError = e; try { tx.abort(); } catch (_) {} });
        });
    }

    // ---------- أدوات صغيرة ----------
    function reqToPromise(req) {
        return new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    function getAll(store) {
        return reqToPromise(store.getAll());
    }

    function uid(prefix) {
        return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    }

    function dayKey(date) {
        const d = date ? new Date(date) : new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return y + '-' + m + '-' + day;
    }

    /**
     * يوم العمل: بيبدأ الساعة اللي المدير بيحددها (افتراضي ١ صباحًا)،
     * فالشيفت اللي بيخلص ١ ص مش بيتقسم على يومين.
     */
    const DEFAULT_BUSINESS_START = 60;

    async function businessStartMinutes() {
        const raw = await getSetting('businessDayStart', DEFAULT_BUSINESS_START);
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0 || n >= 1440) return DEFAULT_BUSINESS_START;
        return Math.round(n);
    }

    function businessDayKeyOf(value, startMin) {
        const d = value ? new Date(value) : new Date();
        const start = Number(startMin) || 0;
        const mins = d.getHours() * 60 + d.getMinutes();
        const shifted = new Date(d.getTime());
        if (mins < start) shifted.setDate(shifted.getDate() - 1);
        return dayKey(shifted);
    }

    /** بداية ونهاية يوم العمل بالمللي ثانية. */
    function businessWindow(day, startMin) {
        const parts = String(day || dayKey()).split('-').map(Number);
        const start = new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1, Math.floor(startMin / 60), startMin % 60, 0, 0);
        const end = new Date(start.getTime());
        end.setDate(end.getDate() + 1);
        return { start: start.getTime(), end: end.getTime(), startMin: startMin };
    }

    function inWindow(iso, window) {
        const t = Date.parse(iso);
        return Number.isFinite(t) && t >= window.start && t < window.end;
    }

    /** هوية اللي بيعمل الحركة — بتتخزن مع الطلب والدفع والسجل. */
    function actor() {
        try {
            const u = global.LuccaAuth && global.LuccaAuth.currentUser ? global.LuccaAuth.currentUser() : null;
            return u ? { userId: u.userId, name: u.name, role: u.role } : null;
        } catch (e) { return null; }
    }

    // ---------- الإعدادات ----------
    async function getSetting(key, fallback) {
        const db = await openDb();
        const tx = db.transaction('settings', 'readonly');
        const row = await reqToPromise(tx.objectStore('settings').get(key));
        return row ? row.value : fallback;
    }

    async function setSetting(key, value) {
        return run(['settings'], 'readwrite', (s) => {
            s.settings.put({ key: key, value: value });
        });
    }

    async function getDeviceId() {
        let id = await getSetting('deviceId', null);
        if (!id) {
            id = 'dev-' + Math.random().toString(36).slice(2, 8);
            await setSetting('deviceId', id);
        }
        return id;
    }

    // ---------- التهيئة الأولى ----------
    async function seedIfEmpty(menu) {
        const db = await openDb();
        const countTx = db.transaction('products', 'readonly');
        const count = await reqToPromise(countTx.objectStore('products').count());
        if (count > 0) return false;

        await run(['categories', 'products', 'tables', 'settings'], 'readwrite', (s) => {
            (menu || []).forEach((cat, ci) => {
                s.categories.put({ id: cat.id, title: cat.title, icon: cat.icon, sort: ci });
                (cat.items || []).forEach((item, ii) => {
                    s.products.put({
                        id: item.id,
                        categoryId: cat.id,
                        name: item.name,
                        price: item.price,
                        description: item.description || '',
                        origins: item.origins || [],
                        badge: item.badge || null,
                        sort: ii,
                        active: true,
                        seed: true          // منيوهات البداية — مش بيانات المحل
                    });
                });
            });
            // ١٤ طاولة زي ما كانت في البرنامج القديم: ١-٧ خارجي، ٨-١٤ داخلي
            for (let n = 1; n <= 14; n++) {
                s.tables.put({ id: n, number: n, zone: n <= 7 ? 'خارجي' : 'داخلي', active: true });
            }
            const defaults = {
                cafeName: 'LUCCA',
                cafeSub: 'SPECIALTY COFFEE',
                address: 'شارع محمد علي - بجوار كلية التربية - بورسعيد',
                phone: '01010058989',
                footer: 'شكرًا لزيارتكم — هنستناكم تاني',
                currency: 'ج.م',
                printerWidth: 80,
            };
            Object.keys(defaults).forEach((k) => s.settings.put({ key: k, value: defaults[k] }));
        });
        return true;
    }

    // ---------- الطاولات ----------
    async function listTables() {
        const db = await openDb();
        const tx = db.transaction(['tables', 'orders'], 'readonly');
        const tables = await reqToPromise(tx.objectStore('tables').getAll());
        const openOrders = await reqToPromise(tx.objectStore('orders').index('status').getAll('open'));
        const byTable = {};
        const subsByParent = {};
        openOrders.forEach((o) => {
            if (o.parentId) { (subsByParent[o.parentId] = subsByParent[o.parentId] || []).push(o); return; }
            if (o.tableId != null) byTable[String(o.tableId)] = o;
        });
        const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
        return tables
            .sort((a, b) => a.number - b.number)
            .map((t) => {
                const order = byTable[String(t.id)] || null;
                if (order) {
                    const subs = subsByParent[order.id] || [];
                    order.subCount = subs.length;
                    order.subsOpen = subs.filter((o) => o.status === 'open').length;
                    order.rollupTotal = r2((Number(order.total) || 0) + subs.reduce((a, o) => a + (Number(o.total) || 0), 0));
                    order.rollupPaid = r2((Number(order.paidTotal) || 0) + subs.reduce((a, o) => a + (Number(o.paidTotal) || 0), 0));
                }
                return { id: t.id, number: t.number, zone: t.zone, active: t.active !== false, order: order };
            });
    }

    // ---------- الأوردرات ----------

    /** حفظ تعديل على أوردر موجود + تسجيله للمزامنة. */

    /** آخر الأوردرات المقفولة (للمراجعة والتعديل) — الأحدث الأول. */
    /**
     * أوردر فرعي جوه طاولة واحدة: إجمالي ودفع مستقل، والطاولة بتتجمع منهم.
     * الأوردر الأصلي بيفضل مفتوح لحد ما آخر فرعي يتقفل.
     */
    async function createSubOrder(parentOrderId, label) {
        const deviceId = await getDeviceId();
        const cashierName = await getSetting('cashierName', '');
        return run(['orders', 'settings', 'outbox', 'audit'], 'readwrite', async (s) => {
            const parent = await reqToPromise(s.orders.get(parentOrderId));
            if (!parent) throw new Error('الطلب الأصلي غير موجود');
            if (parent.parentId) throw new Error('مينفعش تعمل فرعي جوه فرعي');
            if (parent.status !== 'open') throw new Error('الطلب الأصلي مش مفتوح');
            const all = await reqToPromise(s.orders.getAll());
            const subs = all.filter((o) => o.parentId === parentOrderId);
            const n = subs.length + 1;
            const seqRow = await reqToPromise(s.settings.get('orderSeq'));
            const seq = (seqRow ? seqRow.value : 0) + 1;
            s.settings.put({ key: 'orderSeq', value: seq });
            const now = new Date();
            const id = deviceId + '-' + String(seq).padStart(6, '0');
            const sub = {
                id: id,
                deviceId: deviceId,
                seq: seq,
                orderNumber: (parent.orderNumber || parent.id) + '-ف' + n,
                parentId: parentOrderId,
                label: label || ('فرعي ' + n),
                tableId: parent.tableId != null ? parent.tableId : null,
                type: parent.type || 'dine-in',
                status: 'open',
                openedAt: now.toISOString(),
                day: dayKey(now),
                cashier: cashierName || '',
                openedBy: actor(),
                subtotal: 0,
                discount: 0,
                discountType: 'amount',
                discountValue: 0,
                total: 0,
                printed: false
            };
            s.orders.put(sub);
            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: id, op: 'upsert', payload: sub, at: now.toISOString(), synced: 0 });
            s.audit.put({ id: uid('au'), at: now.toISOString(), action: 'order.sub.create', orderId: id, detail: parent.orderNumber + ' · ' + sub.label, by: actor() });
            return sub;
        });
    }

    /** كل الأوردرات الفرعية لطاولة. */
    async function listSubOrders(parentOrderId) {
        const db = await openDb();
        const tx = db.transaction('orders', 'readonly');
        const all = await reqToPromise(tx.objectStore('orders').getAll());
        return all.filter((o) => o.parentId === parentOrderId)
            .sort((a, b) => String(a.openedAt || '').localeCompare(String(b.openedAt || '')));
    }

    /** تجميع الطاولة: الأصل + الفرعيات = إجمالي واحد. */
    async function tableRollup(parentOrderId) {
        const db = await openDb();
        const tx = db.transaction('orders', 'readonly');
        const parent = await reqToPromise(tx.objectStore('orders').get(parentOrderId));
        const all = await reqToPromise(tx.objectStore('orders').getAll());
        const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
        const subs = all.filter((o) => o.parentId === parentOrderId)
            .sort((a, b) => String(a.openedAt || '').localeCompare(String(b.openedAt || '')))
            .map((o) => ({ id: o.id, label: o.label || '', orderNumber: o.orderNumber, status: o.status,
                total: r2(o.total), paidTotal: r2(o.paidTotal), remaining: r2(Math.max(0, (Number(o.total) || 0) - (Number(o.paidTotal) || 0))) }));
        const own = r2(parent ? parent.total : 0);
        const subsTotal = r2(subs.reduce((a, o) => a + o.total, 0));
        const subsPaid = r2(subs.reduce((a, o) => a + o.paidTotal, 0));
        const ownPaid = r2(parent ? parent.paidTotal : 0);
        return {
            parentId: parentOrderId,
            parentNumber: parent ? parent.orderNumber : '',
            ownTotal: own,
            ownPaid: ownPaid,
            subs: subs,
            subsTotal: subsTotal,
            grandTotal: r2(own + subsTotal),
            paidTotal: r2(ownPaid + subsPaid),
            remaining: r2(Math.max(0, own + subsTotal - ownPaid - subsPaid)),
            openSubs: subs.filter((o) => o.status === 'open').length
        };
    }

    async function listSettledOrders(limit) {
        const rows = await run(['orders'], 'readonly', (s) => reqToPromise(s.orders.getAll()));
        // الفاتورة المسترجعة (كليًا أو جزئيًا) بتفضل ظاهرة — الاسترداد بيتسجل عليها مش بيمسحها
        return rows.filter((o) => o.status === 'settled' || o.status === 'refunded' || (Number(o.refundedTotal) || 0) > 0)
            .sort((a, b) => String(b.settledAt || b.updatedAt || b.refundedAt || '').localeCompare(String(a.settledAt || a.updatedAt || a.refundedAt || '')))
            .slice(0, limit || 30);
    }

    /** تعديل طريقة دفع على أوردر مقفول — من غير أي مسح، وكل تعديل بيتسجل في تاريخ الطلب. */
    async function editPaymentMethod(paymentId, method, meta) {
        const m = meta || {};
        return run(['payments', 'orders', 'audit', 'outbox'], 'readwrite', async (s) => {
            const pay = await reqToPromise(s.payments.get(paymentId));
            if (!pay) throw new Error('الدفعة غير موجودة');
            const from = pay.method;
            if (from === method) return { changed: false, from: from, to: method };
            const now = new Date().toISOString();
            const updated = Object.assign({}, pay, { method: method, updatedAt: now, methodHistory: (pay.methodHistory || []).concat([{ at: now, from: from, to: method, by: m.by || '' }]) });
            s.payments.put(updated);
            const order = await reqToPromise(s.orders.get(pay.orderId));
            if (order) {
                order.history = (order.history || []).concat([{
                    at: now,
                    by: m.by || '',
                    action: 'payment_method',
                    paymentId: paymentId,
                    amount: Number(pay.amount) || 0,
                    from: from,
                    to: method,
                    note: m.reason || ''
                }]);
                order.updatedAt = now;
                s.orders.put(order);
                s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: order.id, op: 'upsert', payload: order, at: now, synced: 0 });
            }
            s.audit.put({ id: uid('au'), at: now, action: 'payment.method_change', orderId: pay.orderId, detail: (m.by || '') + ' ' + from + '→' + method + ' ' + (pay.amount || '') });
            return { changed: true, from: from, to: method, order: order };
        });
    }

    async function saveOrder(order) {
        if (!order || !order.id) throw new Error('طلب غير صالح');
        return run(['orders', 'outbox'], 'readwrite', (s) => {
            order.updatedAt = order.updatedAt || new Date().toISOString();
            s.orders.put(order);
            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: order.id, op: 'upsert', payload: order, at: order.updatedAt, synced: 0 });
            return order;
        });
    }

    async function getOrder(orderId) {
        const db = await openDb();
        const tx = db.transaction(['orders', 'order_items'], 'readonly');
        const order = await reqToPromise(tx.objectStore('orders').get(orderId));
        if (!order) return null;
        const items = await reqToPromise(tx.objectStore('order_items').index('orderId').getAll(orderId));
        order.items = items.sort((a, b) => (a.addedAt || '').localeCompare(b.addedAt || ''));
        return order;
    }

    async function getOpenOrderForTable(tableId) {
        const db = await openDb();
        const tx = db.transaction('orders', 'readonly');
        const open = await reqToPromise(tx.objectStore('orders').index('status').getAll('open'));
        return open.find((o) => !o.parentId && String(o.tableId) === String(tableId)) || null;
    }

    /**
     * يفتح أوردر لطاولة (أو تيك أواي/دليفري بـ tableId = null).
     * لو فيه أوردر مفتوح لنفس الطاولة بيرجّعه بدل ما يعمل واحد جديد.
     */
    async function openOrder(opts) {
        const { tableId, type } = opts || {};
        if (tableId != null) {
            const existing = await getOpenOrderForTable(tableId);
            if (existing) return getOrder(existing.id);
        }
        const deviceId = await getDeviceId();
        // ملاحظة: قراءة الإعدادات بتتم قبل المعاملة — ممنوع نفتح معاملة تانية
        // جوه معاملة readwrite (ده بيعلّق العملية أو يرمي خطأ).
        const cashierName = await getSetting('cashierName', '');
        return run(['orders', 'settings', 'outbox', 'audit'], 'readwrite', async (s) => {
            const seqRow = await reqToPromise(s.settings.get('orderSeq'));
            const seq = (seqRow ? seqRow.value : 0) + 1;
            s.settings.put({ key: 'orderSeq', value: seq });

            const now = new Date();
            const id = deviceId + '-' + String(seq).padStart(6, '0');
            const order = {
                id: id,
                deviceId: deviceId,
                seq: seq,
                orderNumber: 'L' + dayKey(now).replace(/-/g, '').slice(2) + '-' + String(seq).padStart(4, '0') + '-' + String(deviceId).slice(-2).toUpperCase(),
                tableId: tableId != null ? tableId : null,
                type: type || (tableId != null ? 'dine-in' : 'takeaway'),
                status: 'open',
                openedAt: now.toISOString(),
                day: dayKey(now),
                cashier: cashierName || '',
                openedBy: actor(),
                subtotal: 0,
                discount: 0,
                discountType: 'amount',
                discountValue: 0,
                total: 0,
                printed: false
            };
            s.orders.put(order);
            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: id, op: 'upsert', payload: order, at: now.toISOString(), synced: 0 });
            s.audit.put({ id: uid('au'), at: now.toISOString(), action: 'order.open', orderId: id, detail: order.type, by: actor() });
            return order;
        });
    }

    /**
     * التحصيل — العملية الأهم.
     * معاملة واحدة: قفل الأوردر + صف الدفع + سطر المزامنة + سجل.
     * لو رجعت بنجاح، الفلوس مسجلة. لو رمت خطأ، مفيش أي حاجة اتكتبت.
     */
    /**
     * تسجيل دفعة على الطلب (كاملة أو جزئية).
     * - المبلغ المسجل = الأقل بين المدفوع والمتبقي، وأي زيادة بترجع باقي للعميل.
     * - الطلب بيفضل مفتوح لو المتبقي أكبر من صفر، وبيقفل تلقائي لما يتسدد بالكامل.
     * - خصم المخزون بيحصل مرة واحدة بس وقت قفل الطلب.
     */
    async function addPayment(orderId, method, amount, received) {
        const deviceId = await getDeviceId();
        return run(['orders', 'order_items', 'payments', 'outbox', 'audit', 'settings', 'ingredients', 'recipes', 'stock_moves'], 'readwrite', async (s) => {
            const order = await reqToPromise(s.orders.get(orderId));
            if (!order) throw new Error('الطلب غير موجود');
            if (!order.parentId) {
                const allNow = await reqToPromise(s.orders.getAll());
                const openSubs = allNow.filter((o) => o.parentId === orderId && o.status === 'open');
                if (openSubs.length) throw new Error('فيه ' + openSubs.length + ' أوردر فرعي لسه مفتوح — اقفله الأول');
            }
            const items = await reqToPromise(s.order_items.index('orderId').getAll(orderId));
            if (!items.length) throw new Error('مفيش أصناف في الطلب');
            // طلب متحصل عليه بالكامل ممنوع، لكن لو اتعمل استرداد جزئي وفيه متبقي بيتحصل عادي
            if (order.status === 'settled') {
                const totalNow = Math.max(0, Number(order.total) || 0);
                const paidNow = Math.round((Number(order.paidTotal) || 0) * 100) / 100;
                if (paidNow >= totalNow - 0.001) throw new Error('الطلب متسجل بالكامل — مينفعش يتحصل تاني');
                order.status = 'open';
            } else if (order.status !== 'open') throw new Error('الطلب مش مفتوح للتحصيل');

            const total = Math.max(0, Number(order.total) || 0);
            const recorded = await reqToPromise(s.payments.index('orderId').getAll(orderId));
            const paidBefore = recorded.length ? paymentBalance(order, recorded).paid / 100 : Number(order.paidTotal) || 0;
            const remaining = Math.max(0, Math.round((total - paidBefore) * 100) / 100);
            // طلب إجماليه صفر (خصم ١٠٠٪): بيتقفل من غير تحصيل
            const freeOrder = total <= 0.001 && paidBefore <= 0.001;
            if (remaining <= 0 && !freeOrder) throw new Error('الطلب مسدد بالكامل');

            const wanted = Math.round((Number(amount == null ? remaining : amount) || 0) * 100) / 100;
            if (!(wanted > 0) && !freeOrder) throw new Error('المبلغ لازم يكون أكبر من صفر');
            // الكاش: اللي اتحصّل فعلاً هو "المستلم" — والباقي = المستلم − المطلوب
            const receivedNum = (received != null && received !== '') ? Math.round(Number(received) * 100) / 100 : null;
            const applied = freeOrder ? 0 : Math.min(wanted, remaining);
            const change = (receivedNum != null && !freeOrder) ? Math.max(0, Math.round((receivedNum - applied) * 100) / 100) : 0;
            const now = new Date();
            const settledNow = Math.round((paidBefore + applied) * 100) / 100 >= total - 0.001;

            const seqRow = await reqToPromise(s.settings.get('paymentSeq'));
            const pseq = (seqRow ? seqRow.value : 0) + 1;
            s.settings.put({ key: 'paymentSeq', value: pseq });

            const payment = {
                id: deviceId + '-p' + String(pseq).padStart(6, '0'),
                orderId: orderId,
                orderNumber: order.orderNumber,
                method: method,
                amount: applied,
                tendered: receivedNum != null ? receivedNum : applied,
                received: receivedNum != null ? receivedNum : applied,
                change: change,
                paidAt: now.toISOString(),
                day: dayKey(now),
                deviceId: deviceId,
                seq: pseq,
                partial: !settledNow,
                free: freeOrder || undefined,
                receivedBy: actor()
            };
            s.payments.put(payment);

            order.paidTotal = Math.round((paidBefore + applied) * 100) / 100;
            order.paymentCount = (recorded.length ? recorded.filter((p) => Number(p.amount) > 0).length : Number(order.paymentCount) || 0) + 1;
            order.paymentMethod = method;
            if (settledNow) {
                order.status = 'settled';
                order.settledAt = now.toISOString();
                order.settledDay = dayKey(now);
                order.settledBy = actor();
                order.totalPaid = total;
                order.change = change;
            }
            s.orders.put(order);

            // قفل الأوردر الأصلي لما آخر فرعي يتقفل — الطاولة كلها بتتقفل ساعتها بس
            if (settledNow && order.parentId) {
                const parent = await reqToPromise(s.orders.get(order.parentId));
                if (parent && parent.status === 'open') {
                    const allNow = await reqToPromise(s.orders.getAll());
                    const stillOpen = allNow.filter((o) => o.parentId === parent.id && o.status === 'open' && o.id !== order.id);
                    const parentTotal = Number(parent.total) || 0;
                    const parentPaid = Number(parent.paidTotal) || 0;
                    if (!stillOpen.length && parentPaid >= parentTotal - 0.001) {
                        const parentItems = await reqToPromise(s.order_items.index('orderId').getAll(parent.id));
                        const closeAt = new Date();
                        parent.status = (parentItems.length || parentTotal > 0.001) ? 'settled' : 'closed';
                        parent.closedAt = closeAt.toISOString();
                        parent.autoClosed = true;
                        if (parent.status === 'settled') { parent.settledAt = closeAt.toISOString(); parent.settledDay = dayKey(closeAt); }
                        s.orders.put(parent);
                        s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: parent.id, op: 'upsert', payload: parent, at: closeAt.toISOString(), synced: 0 });
                        s.audit.put({ id: uid('au'), at: closeAt.toISOString(), action: 'order.rollup.close', orderId: parent.id, detail: 'اتقفل بعد ما كل الفرعيات اتقفلت', by: actor() });
                    }
                }
            }

            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: orderId, op: 'upsert', payload: order, at: now.toISOString(), synced: 0 });
            s.outbox.put({ id: uid('ob'), entity: 'payments', entityId: payment.id, op: 'upsert', payload: payment, at: now.toISOString(), synced: 0 });
            s.audit.put({ id: uid('au'), at: now.toISOString(), action: settledNow ? 'order.settle' : 'order.partial', orderId: orderId, detail: method + ' ' + applied + ' / متبقي ' + Math.max(0, Math.round((total - order.paidTotal) * 100) / 100), by: actor() });

            // خصم المخزون مرة واحدة بس لما الطلب يقفل
            if (settledNow) {
                const recipes = await reqToPromise(s.recipes.getAll());
                const byProduct = {};
                recipes.forEach((r) => { byProduct[r.productId] = r; });
                for (const it of items) {
                    const rec = byProduct[it.productId];
                    if (!rec || !(rec.lines || []).length) continue;
                    for (const line of rec.lines) {
                        const ing = await reqToPromise(s.ingredients.get(line.ingredientId));
                        if (!ing) continue;
                        const used = Number(line.qty || 0) * Number(it.qty || 0);
                        if (!used) continue;
                        ing.stock = Math.max(0, Number(ing.stock || 0) - used);
                        s.ingredients.put(ing);
                        s.stock_moves.put({ id: uid('mv'), ingredientId: ing.id, qty: -used, type: 'sale', ref: orderId, at: now.toISOString(), day: dayKey(now) });
                        s.outbox.put({ id: uid('ob'), entity: 'ingredients', entityId: ing.id, op: 'upsert', payload: ing, at: now.toISOString(), synced: 0 });
                    }
                }
            }

            return {
                order: order,
                payment: payment,
                items: items,
                settled: settledNow,
                remaining: Math.max(0, Math.round((total - order.paidTotal) * 100) / 100),
                paidTotal: order.paidTotal
            };
        });
    }

    /**
     * استرداد مبلغ من طلب مدفوع.
     * - بيسجل دفعة سالبة (append-only) — مفيش حذف لأي دفعة قديمة.
     * - استرداد كامل بيرجّع المخزون وبيحوّل حالة الطلب لـrefunded.
     * - استرداد جزئي بيسيب الطلب settled والمبلغ المدفوع بيقل.
     */
    async function refundOrder(orderId, amount, method, reason, actorName) {
        const deviceId = await getDeviceId();
        return run(['orders', 'order_items', 'payments', 'outbox', 'audit', 'settings', 'ingredients', 'recipes', 'stock_moves'], 'readwrite', async (s) => {
            const order = await reqToPromise(s.orders.get(orderId));
            if (!order) throw new Error('الطلب غير موجود');
            const paidTotal = Math.round((Number(order.paidTotal) || 0) * 100) / 100;
            if (paidTotal <= 0) throw new Error('مفيش مبلغ مدفوع على الطلب يسترد');
            const value = Math.min(Math.round((Number(amount) || 0) * 100) / 100, paidTotal);
            if (!(value > 0)) throw new Error('مبلغ الاسترداد لازم يكون أكبر من صفر');

            const items = await reqToPromise(s.order_items.index('orderId').getAll(orderId));
            const now = new Date();
            const seqRow = await reqToPromise(s.settings.get('paymentSeq'));
            const pseq = (seqRow ? seqRow.value : 0) + 1;
            s.settings.put({ key: 'paymentSeq', value: pseq });

            const refund = {
                id: deviceId + '-r' + String(pseq).padStart(6, '0'),
                orderId: orderId,
                orderNumber: order.orderNumber,
                method: method || order.paymentMethod || 'cash',
                amount: -value,
                paidAt: now.toISOString(),
                day: dayKey(now),
                deviceId: deviceId,
                seq: pseq,
                type: 'refund',
                reason: reason || '',
                receivedBy: actor(),
                refundOf: orderId
            };
            s.payments.put(refund);

            order.paidTotal = Math.round((paidTotal - value) * 100) / 100;
            order.refundedTotal = Math.round(((Number(order.refundedTotal) || 0) + value) * 100) / 100;
            const full = order.paidTotal <= 0.001;
            if (full) {
                order.status = 'refunded';
                order.refundedAt = now.toISOString();
                order.refundedBy = actor();
            } else if ((Number(order.total) || 0) - order.paidTotal > 0.001) {
                // استرداد جزئي: الباقي لسه على الطلب وممكن يتحصل تاني
                order.status = 'open';
            }
            order.history = (order.history || []).concat([{
                at: now.toISOString(),
                by: actorName || actor() || '',
                action: 'refund',
                amount: value,
                method: refund.method,
                note: reason || ''
            }]);
            s.orders.put(order);

            // استرداد كامل لطلب كان متحصل → نرجّع بالظبط اللي اتخصم وقت البيع
            if (full && order.settledAt) {
                const moves = await reqToPromise(s.stock_moves.getAll());
                const back = {};
                moves.forEach((m) => {
                    if (m.ref === orderId && m.type === 'sale') {
                        back[m.ingredientId] = Math.round(((back[m.ingredientId] || 0) + Math.abs(Number(m.qty) || 0)) * 1000) / 1000;
                    }
                });
                for (const ingId of Object.keys(back)) {
                    const qtyBack = back[ingId];
                    if (!qtyBack) continue;
                    const ing = await reqToPromise(s.ingredients.get(ingId));
                    if (!ing) continue;
                    ing.stock = Math.round((Number(ing.stock || 0) + qtyBack) * 1000) / 1000;
                    s.ingredients.put(ing);
                    s.stock_moves.put({ id: uid('mv'), ingredientId: ing.id, qty: qtyBack, type: 'refund', ref: orderId, at: now.toISOString(), day: dayKey(now) });
                    s.outbox.put({ id: uid('ob'), entity: 'ingredients', entityId: ing.id, op: 'upsert', payload: ing, at: now.toISOString(), synced: 0 });
                }
            }

            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: orderId, op: 'upsert', payload: order, at: now.toISOString(), synced: 0 });
            s.outbox.put({ id: uid('ob'), entity: 'payments', entityId: refund.id, op: 'upsert', payload: refund, at: now.toISOString(), synced: 0 });
            s.audit.put({ id: uid('au'), at: now.toISOString(), action: full ? 'order.refund.full' : 'order.refund.partial', orderId: orderId, detail: value + ' · ' + (reason || ''), by: actor() });

            return { order: order, payment: refund, items: items, full: full, refunded: value, remainingPaid: order.paidTotal };
        });
    }

    /** بنود الطلب بعد خصم كل صنف: الإجمالي والخصم الكلي. */
    function lineTotals(items) {
        let gross = 0;
        let itemDiscount = 0;
        (items || []).forEach((it) => {
            const line = Math.round((Number(it.price) || 0) * (Number(it.qty) || 0) * 100) / 100;
            // خصم الصنف بالنscبة بيتحسب من الكمية الحالية، مش رقم ثابت وقت الإدخال
            const stored = Number(it.discount) || 0;
            const raw = it.discountType === 'percent'
                ? (line * Math.min(Number(it.discountValue) || 0, 100)) / 100
                : stored;
            const d = Math.max(0, Math.min(Math.round(raw * 100) / 100, line));
            gross += line;
            itemDiscount += d;
        });
        return {
            gross: Math.round(gross * 100) / 100,
            itemDiscount: Math.round(itemDiscount * 100) / 100,
            subtotal: Math.round((gross - itemDiscount) * 100) / 100
        };
    }

    /** خصم الطلب كقيمة: نسبة من الإجمالي أو مبلغ ثابت، ومقصوص على الإجمالي. */
    function discountAmount(order, subtotal) {
        const type = order.discountType === 'percent' ? 'percent' : 'amount';
        const value = Math.max(0, Number(order.discountValue != null ? order.discountValue : (order.discount || 0)) || 0);
        const raw = type === 'percent' ? (subtotal * Math.min(value, 100)) / 100 : value;
        return Math.round(Math.min(Math.max(0, raw), subtotal) * 100) / 100;
    }

    async function recalcOrder(s, orderId) {
        const items = await reqToPromise(s.order_items.index('orderId').getAll(orderId));
        const order = await reqToPromise(s.orders.get(orderId));
        if (!order) throw new Error('الطلب غير موجود');
        const t = lineTotals(items);
        // نثبّت مبلغ خصم الصنف المحسوب عشان الفاتورة والتقرير يقرأوا نفس الرقم
        items.forEach((it) => {
            if (it.discountType !== 'percent') return;
            const line = Math.round((Number(it.price) || 0) * (Number(it.qty) || 0) * 100) / 100;
            const amount = Math.round(Math.min((line * Math.min(Number(it.discountValue) || 0, 100)) / 100, line) * 100) / 100;
            if (Math.abs((Number(it.discount) || 0) - amount) > 0.001) {
                it.discount = amount;
                s.order_items.put(it);
            }
        });
        order.grossSubtotal = t.gross;
        order.itemDiscount = t.itemDiscount;
        order.subtotal = t.subtotal;
        order.discountType = order.discountType === 'percent' ? 'percent' : 'amount';
        order.discountValue = Math.max(0, Number(order.discountValue != null ? order.discountValue : (order.discount || 0)) || 0);
        order.discount = discountAmount(order, t.subtotal);
        order.total = Math.max(0, Math.round((t.subtotal - order.discount) * 100) / 100);
        s.orders.put(order);
        return order;
    }

    async function addItem(orderId, product, origin, note) {
        return run(['orders', 'order_items', 'outbox'], 'readwrite', async (s) => {
            const order = await reqToPromise(s.orders.get(orderId));
            if (!order) throw new Error('الطلب غير موجود');
            if (order.status !== 'open') throw new Error('الطلب مقفول');

            const now = new Date().toISOString();
            const price = (origin && origin.price != null) ? origin.price : product.price;
            const name = product.name + (origin && origin.name ? ' — ' + origin.name : '');
            const item = {
                id: uid('it'),
                orderId: orderId,
                productId: product.id,
                name: name,
                price: price,
                qty: 1,
                note: note || '',
                addedAt: now
            };
            s.order_items.put(item);
            const updated = await recalcOrder(s, orderId);
            s.outbox.put({ id: uid('ob'), entity: 'order_items', entityId: item.id, op: 'upsert', payload: item, at: now, synced: 0 });
            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: orderId, op: 'upsert', payload: updated, at: now, synced: 0 });
            return updated;
        });
    }

    async function changeQty(orderId, itemId, delta) {
        return run(['orders', 'order_items', 'outbox'], 'readwrite', async (s) => {
            const item = await reqToPromise(s.order_items.get(itemId));
            if (!item) throw new Error('الصنف غير موجود');
            const qty = (item.qty || 0) + delta;
            // ممنوع الإجمالي ينزل تحت المدفوع — لازم استرداد الفرق الأول
            const orderNow = await reqToPromise(s.orders.get(orderId));
            if (orderNow && (Number(orderNow.paidTotal) || 0) > 0 && delta < 0) {
                const all = await reqToPromise(s.order_items.index('orderId').getAll(orderId));
                const next = all.map((it) => (it.id === itemId ? Object.assign({}, it, { qty: Math.max(0, qty) }) : it)).filter((it) => (Number(it.qty) || 0) > 0);
                const t = lineTotals(next);
                const nextTotal = Math.max(0, Math.round((t.subtotal - discountAmount(orderNow, t.subtotal)) * 100) / 100);
                const paid = Math.round((Number(orderNow.paidTotal) || 0) * 100) / 100;
                if (paid > nextTotal + 0.001) {
                    throw new Error('مينفعش تلغي الصنف — المدفوع (' + paid + ' ج.م) أكبر من الإجمالي الجديد (' + nextTotal + ' ج.م). اعمل استرداد الفرق الأول.');
                }
            }
            const now = new Date().toISOString();
            if (qty <= 0) {
                s.order_items.delete(itemId);
                s.outbox.put({ id: uid('ob'), entity: 'order_items', entityId: itemId, op: 'delete', payload: { id: itemId }, at: now, synced: 0 });
            } else {
                item.qty = qty;
                s.order_items.put(item);
                s.outbox.put({ id: uid('ob'), entity: 'order_items', entityId: itemId, op: 'upsert', payload: item, at: now, synced: 0 });
            }
            const updated = await recalcOrder(s, orderId);
            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: orderId, op: 'upsert', payload: updated, at: now, synced: 0 });
            return updated;
        });
    }

    /** خصم الطلب: {type:'amount'|'percent', value} أو رقم (مبلغ) للتوافق. */
    async function setDiscount(orderId, input) {
        // لازم order_items في نطاق المعاملة لأن recalcOrder بيقرأ بنود الطلب
        return run(['orders', 'order_items', 'outbox', 'audit'], 'readwrite', async (s) => {
            const order = await reqToPromise(s.orders.get(orderId));
            if (!order) throw new Error('الطلب غير موجود');
            if (order.status !== 'open') throw new Error('الطلب مقفول');
            const items = await reqToPromise(s.order_items.index('orderId').getAll(orderId));
            const t = lineTotals(items);
            const paid = Number(order.paidTotal) || 0;
            const type = (input && input.type === 'percent') ? 'percent' : 'amount';
            const value = Math.max(0, Number(input && input.value != null ? input.value : input) || 0);
            if (type === 'percent' && value > 100) throw new Error('النسبة لازم تكون من 0 لـ 100');
            const probe = { discountType: type, discountValue: value };
            const amount = discountAmount(probe, t.subtotal);
            // ممنوع الخصم ينزّل الإجمالي تحت المدفوع — الفرق بيتسجل استرداد مش خصم
            const maxDiscount = Math.max(0, Math.round((t.subtotal - paid) * 100) / 100);
            if (amount > maxDiscount + 0.001) {
                throw new Error('الخصم أكبر من المسموح — المدفوع ' + paid + ' ج.م، أقصى خصم ' + maxDiscount + ' ج.م. اعمل استرداد للفرق.');
            }
            order.discountType = type;
            order.discountValue = value;
            order.discount = amount;
            s.orders.put(order);
            const updated = await recalcOrder(s, orderId);
            s.audit.put({ id: uid('au'), at: new Date().toISOString(), action: 'order.discount', orderId: orderId, detail: type + ' ' + value + ' = ' + amount + ' ج.م · ' + order.orderNumber, by: actor() });
            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: orderId, op: 'upsert', payload: updated, at: new Date().toISOString(), synced: 0 });
            return updated;
        });
    }

    /** خصم على صنف واحد: {type:'amount'|'percent', value} أو رقم (مبلغ) للتوافق. */
    async function setItemDiscount(orderId, itemId, input) {
        return run(['orders', 'order_items', 'outbox', 'audit'], 'readwrite', async (s) => {
            const order = await reqToPromise(s.orders.get(orderId));
            if (!order) throw new Error('الطلب غير موجود');
            if (order.status !== 'open') throw new Error('الطلب مقفول');
            const items = await reqToPromise(s.order_items.index('orderId').getAll(orderId));
            const item = items.find((it) => it.id === itemId);
            if (!item) throw new Error('الصنف غير موجود');
            const t0 = lineTotals(items);
            const line = Math.round((Number(item.price) || 0) * (Number(item.qty) || 0) * 100) / 100;
            const type = (input && input.type === 'percent') ? 'percent' : 'amount';
            const value = Math.max(0, Number(input && input.value != null ? input.value : input) || 0);
            if (type === 'percent' && value > 100) throw new Error('النسبة لازم تكون من 0 لـ 100');
            const raw = type === 'percent' ? (line * value) / 100 : value;
            const amount = Math.round(Math.min(Math.max(0, raw), line) * 100) / 100;
            const paid = Number(order.paidTotal) || 0;
            const nextSubtotal = Math.round((t0.subtotal - (Number(item.discount) || 0) + amount) * 100) / 100;
            const nextTotal = Math.max(0, Math.round((nextSubtotal - discountAmount(order, nextSubtotal)) * 100) / 100);
            if (paid > nextTotal + 0.001) {
                throw new Error('الخصم ينزّل الإجمالي تحت المدفوع (' + paid + ' ج.م). اعمل استرداد للفرق الأول.');
            }
            item.discountType = type;
            item.discountValue = value;
            item.discount = amount;
            s.order_items.put(item);
            s.audit.put({ id: uid('au'), at: new Date().toISOString(), action: 'order.item_discount', orderId: orderId, detail: type + ' ' + value + ' = ' + amount + ' ج.م · ' + item.name, by: actor() });
            s.outbox.put({ id: uid('ob'), entity: 'order_items', entityId: item.id, op: 'upsert', payload: item, at: new Date().toISOString(), synced: 0 });
            const updated = await recalcOrder(s, orderId);
            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: orderId, op: 'upsert', payload: updated, at: new Date().toISOString(), synced: 0 });
            return updated;
        });
    }

    /**
     * التحصيل — العملية الأهم.
     * معاملة واحدة: قفل الأوردر + صف الدفع + سطر المزامنة + سجل.
     * لو رجعت بنجاح، الفلوس مسجلة. لو رمت خطأ، مفيش أي حاجة اتكتبت.
     */
    async function settleOrder(orderId, method, received) {
        const deviceId = await getDeviceId();
        return run(['orders', 'order_items', 'payments', 'outbox', 'audit', 'settings', 'ingredients', 'recipes', 'stock_moves'], 'readwrite', async (s) => {
            const order = await reqToPromise(s.orders.get(orderId));
            if (!order) throw new Error('الطلب غير موجود');
            if (order.status === 'settled') throw new Error('الطلب متسجل بالفعل');
            if (order.status === 'void') throw new Error('الطلب ملغي');

            const items = await reqToPromise(s.order_items.index('orderId').getAll(orderId));
            if (!items.length) throw new Error('مفيش أصناف في الطلب');

            const now = new Date();
            const total = Math.max(0, order.total || 0);
            const seqRow = await reqToPromise(s.settings.get('paymentSeq'));
            const pseq = (seqRow ? seqRow.value : 0) + 1;
            s.settings.put({ key: 'paymentSeq', value: pseq });

            order.status = 'settled';
            order.settledAt = now.toISOString();
            order.settledDay = dayKey(now);
            order.settledBy = actor();
            order.paymentMethod = method;
            order.totalPaid = total;
            order.change = (method === 'cash' && received != null) ? Math.max(0, Number(received) - total) : 0;
            s.orders.put(order);

            const payment = {
                id: deviceId + '-p' + String(pseq).padStart(6, '0'),
                orderId: orderId,
                orderNumber: order.orderNumber,
                method: method,
                amount: total,
                received: received != null ? Number(received) : null,
                change: order.change,
                paidAt: now.toISOString(),
                day: dayKey(now),
                deviceId: deviceId,
                seq: pseq,
                receivedBy: actor()
            };
            s.payments.put(payment);

            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: orderId, op: 'upsert', payload: order, at: now.toISOString(), synced: 0 });
            s.outbox.put({ id: uid('ob'), entity: 'payments', entityId: payment.id, op: 'upsert', payload: payment, at: now.toISOString(), synced: 0 });

            // خصم المخزون حسب مكوّنات كل صنف (لو الصنف ليه مكوّنات محددة)
            const recipes = await reqToPromise(s.recipes.getAll());
            const byProduct = {};
            recipes.forEach((r) => { byProduct[r.productId] = r; });
            for (const it of items) {
                const rec = byProduct[it.productId];
                if (!rec || !(rec.lines || []).length) continue;
                for (const line of rec.lines) {
                    const ing = await reqToPromise(s.ingredients.get(line.ingredientId));
                    if (!ing) continue;
                    const used = Number(line.qty || 0) * Number(it.qty || 0);
                    if (!used) continue;
                    const available = Number(ing.stock || 0);
                    const applied = Math.min(used, available);
                    ing.stock = Math.max(0, available - used);
                    s.ingredients.put(ing);
                    // بنسجل اللي اتخصم فعلاً — عشان الاسترداد يرجّع نفس الرقم بالظبط
                    s.stock_moves.put({ id: uid('mv'), ingredientId: ing.id, qty: -applied, requested: used, type: 'sale', ref: orderId, at: now.toISOString(), day: dayKey(now) });
                    s.outbox.put({ id: uid('ob'), entity: 'ingredients', entityId: ing.id, op: 'upsert', payload: ing, at: now.toISOString(), synced: 0 });
                }
            }
            s.audit.put({ id: uid('au'), at: now.toISOString(), action: 'order.settle', orderId: orderId, detail: method + ' ' + total, by: actor() });

            return { order: order, payment: payment, items: items };
        });
    }

    async function voidOrder(orderId, reason) {
        const paidNow = await getOrder(orderId).then((o) => Number(o && o.paidTotal) || 0);
        if (paidNow > 0) {
            // مدفوع جزئياً: بنرجّع الفلوس الأول وبعدين نلغي
            await refundOrder(orderId, paidNow, null, (reason || 'إلغاء') + ' — استرداد تلقائي');
        }
        return run(['orders', 'outbox', 'audit'], 'readwrite', async (s) => {
            const order = await reqToPromise(s.orders.get(orderId));
            if (!order) throw new Error('الطلب غير موجود');
            if (order.status === 'settled') throw new Error('الطلب مدفوع — لازم استرداد مش إلغاء');
            const now = new Date().toISOString();
            order.status = 'void';
            order.voidedAt = now;
            order.voidReason = reason || '';
            order.voidedBy = actor();
            s.orders.put(order);
            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: orderId, op: 'upsert', payload: order, at: now, synced: 0 });
            s.audit.put({ id: uid('au'), at: now, action: 'order.void', orderId: orderId, detail: reason || '', by: actor() });
            return order;
        });
    }

    async function markPrinted(orderId) {
        return run(['orders'], 'readwrite', async (s) => {
            const order = await reqToPromise(s.orders.get(orderId));
            if (!order) return;
            order.printed = true;
            order.printedAt = new Date().toISOString();
            s.orders.put(order);
        });
    }

    // ---------- التقارير ----------
    async function cappedPayments(tx, payments, fromDay, toDay, startMin) {
        const start = Number(startMin == null ? 60 : startMin);
        // Allocate the cap across the invoice's full ledger, then sum only today's deltas.
        const byOrder = new Map();
        for (const p of payments) {
            const key = p.orderId || p.id;
            if (!byOrder.has(key)) byOrder.set(key, []);
            byOrder.get(key).push(p);
        }
        const orderStore = tx.objectStore('orders');
        const ledger = tx.objectStore('payments').index('orderId');
        const groups = await Promise.all([...byOrder].map(async ([key, today]) => {
            const orderId = today[0].orderId;
            const [order, rows] = orderId ? await Promise.all([
                reqToPromise(orderStore.get(orderId)), reqToPromise(ledger.getAll(orderId))
            ]) : [null, today];
            return { key, order, rows };
        }));
        const cents = (n) => Math.round((Number(n) || 0) * 100);
        const byMethod = { cash: 0, card: 0, transfer: 0 };
        let total = 0;
        let excessDelta = 0;
        const excess = [];
        for (const { key, order, rows } of groups) {
            const cap = order ? Math.max(0, cents(order.total)) : Infinity;
            let gross = 0;
            // الصفوف اللي بترجع من السجل مش معاها bizDay — بنحسبها من وقت الدفع
            const dayOf = (p) => p.bizDay || (p.paidAt ? businessDayKeyOf(p.paidAt, start) : p.day);
            const relevant = rows.filter((p) => dayOf(p) <= toDay).sort((a, b) =>
                dayOf(a).localeCompare(dayOf(b)) || String(a.paidAt || '').localeCompare(String(b.paidAt || '')) || a.id.localeCompare(b.id));
            for (const p of relevant) {
                const amount = cents(p.amount);
                const counted = Math.min(cap, gross + amount) - Math.min(cap, gross);
                gross += amount;
                if (dayOf(p) < fromDay) continue;
                byMethod[p.method] = (byMethod[p.method] || 0) + counted;
                total += counted;
                excessDelta += amount - counted;
            }
            if (gross > cap) excess.push({ orderId: key, orderNumber: order.orderNumber, total: cap / 100,
                excess: (gross - cap) / 100, payments: relevant.length });
        }
        for (const method of Object.keys(byMethod)) byMethod[method] /= 100;

        return { byMethod, total, excessDelta, excess };
    }

    async function dayReport(day) {
        const startMin = await businessStartMinutes();
        const d = day || businessDayKeyOf(null, startMin);
        const window = businessWindow(d, startMin);
        const db = await openDb();
        const tx = db.transaction(['payments', 'orders', 'order_items'], 'readonly');
        // التجميع بالطابع الزمني الحقيقي جوّه يوم العمل — مش بالتاريخ المخزّن
        const allPayments = await reqToPromise(tx.objectStore('payments').getAll());
        const payments = allPayments.filter((p) => inWindow(p.paidAt, window)).map((p) => Object.assign({}, p, { bizDay: d }));
        const allOrders = await reqToPromise(tx.objectStore('orders').getAll());
        const orders = allOrders.filter((o) => inWindow(o.openedAt, window));

        const { byMethod, total, excessDelta, excess } = await cappedPayments(tx, payments, d, d, startMin);

        // Different, overlapping closed orders on the same table are suspicious;
        // sequential visits paid on different devices are normal.
        const tableOrders = new Map();
        const clashes = new Map();
        for (const o of orders) {
            const start = Date.parse(o.openedAt), end = Date.parse(o.settledAt);
            if (o.tableId == null || o.status !== 'settled' || !o.deviceId || !(end > start)) continue;
            const key = String(o.tableId);
            const group = tableOrders.get(key) || [];
            for (const other of group) {
                if (other.deviceId === o.deviceId || start >= other.end || other.start >= end) continue;
                if (!clashes.has(key)) clashes.set(key, new Set());
                clashes.get(key).add(o.deviceId).add(other.deviceId);
            }
            group.push({ start, end, deviceId: o.deviceId });
            tableOrders.set(key, group);
        }
        const doubleOpened = [...clashes].map(([tableId, devices]) => ({ tableId: Number(tableId), devices: devices.size }));

        const openCount = orders.filter((o) => o.status === 'open').length;
        const voidCount = orders.filter((o) => o.status === 'void').length;
        const excessTotal = excess.reduce((a, e) => a + e.excess, 0);
        const settledToday = orders.filter((o) => o.status === 'settled');
        const discountTotal = Math.round(settledToday.reduce((a, o) => a + (Number(o.discount) || 0) + (Number(o.itemDiscount) || 0), 0) * 100) / 100;
        const grossTotal = Math.round(settledToday.reduce((a, o) => a + (Number(o.grossSubtotal != null ? o.grossSubtotal : o.subtotal) || 0), 0) * 100) / 100;
        const refundRows = payments.filter((p) => p.type === 'refund' || (Number(p.amount) || 0) < 0);
        const refundTotal = Math.round(refundRows.reduce((a, p) => a + Math.abs(Number(p.amount) || 0), 0) * 100) / 100;
        const refundsByMethod = {};
        refundRows.forEach((p) => { refundsByMethod[p.method] = Math.round(((refundsByMethod[p.method] || 0) + Math.abs(Number(p.amount) || 0)) * 100) / 100; });

        return {
            day: d,
            businessStart: window.startMin,
            windowStart: new Date(window.start).toISOString(),
            windowEnd: new Date(window.end).toISOString(),
            total: total / 100,
            excessDelta: excessDelta / 100,
            byMethod: byMethod,
            paymentCount: payments.length,
            orderCount: orders.filter((o) => o.status === 'settled').length,
            openCount: openCount,
            voidCount: voidCount,
            payments: payments.sort((a, b) => (b.paidAt || '').localeCompare(a.paidAt || '')),
            orders: orders.sort((a, b) => (b.openedAt || '').localeCompare(a.openedAt || '')),
            excess: excess,
            excessTotal: Math.round(excessTotal * 100) / 100,
            discountTotal: discountTotal,
            grossTotal: grossTotal,
            refundCount: refundRows.length,
            refundTotal: refundTotal,
            refundsByMethod: refundsByMethod,
            doubleOpened: doubleOpened
        };
    }

    async function recentOrders(limit) {
        const db = await openDb();
        const tx = db.transaction('orders', 'readonly');
        const all = await reqToPromise(tx.objectStore('orders').getAll());
        return all.sort((a, b) => (b.openedAt || '').localeCompare(a.openedAt || '')).slice(0, limit || 30);
    }

    // ---------- المنيو (المستودع) ----------
    async function listCategories() {
        const db = await openDb();
        const tx = db.transaction('categories', 'readonly');
        const rows = await reqToPromise(tx.objectStore('categories').getAll());
        return rows.sort((a, b) => (a.sort || 0) - (b.sort || 0));
    }

    async function listProducts() {
        const db = await openDb();
        const tx = db.transaction('products', 'readonly');
        const rows = await reqToPromise(tx.objectStore('products').getAll());
        return rows.sort((a, b) => (a.sort || 0) - (b.sort || 0));
    }

    async function saveProduct(product) {
        return run(['products', 'outbox', 'audit'], 'readwrite', (s) => {
            s.products.put(product);
            s.outbox.put({ id: uid('ob'), entity: 'products', entityId: product.id, op: 'upsert', payload: product, at: new Date().toISOString(), synced: 0 });
            s.audit.put({ id: uid('au'), at: new Date().toISOString(), action: 'product.save', orderId: product.id, detail: product.name + ' ' + product.price });
            return product;
        });
    }

    async function deleteProduct(id) {
        return run(['products', 'outbox'], 'readwrite', (s) => {
            s.products.delete(id);
            s.outbox.put({ id: uid('ob'), entity: 'products', entityId: id, op: 'delete', payload: { id: id }, at: new Date().toISOString(), synced: 0 });
        });
    }

    /** الأكثر مبيعاً: عدد الوحدات لكل صنف من الأوردرات المدفوعة. */
    async function productSales(limitDays) {
        const db = await openDb();
        const tx = db.transaction(['orders', 'order_items'], 'readonly');
        const orders = await reqToPromise(tx.objectStore('orders').getAll());
        const settled = orders.filter((o) => o.status === 'settled');
        const items = await reqToPromise(tx.objectStore('order_items').getAll());
        const settledIds = {};
        settled.forEach((o) => { settledIds[o.id] = true; });
        const byProduct = {};
        items.forEach((it) => {
            if (!settledIds[it.orderId]) return;
            const k = it.productId;
            if (!byProduct[k]) byProduct[k] = { productId: k, name: it.name, qty: 0, revenue: 0 };
            byProduct[k].qty += it.qty || 0;
            byProduct[k].revenue += (it.price || 0) * (it.qty || 0);
        });
        return Object.values(byProduct).sort((a, b) => b.qty - a.qty);
    }

    /** ملخص سريع للشاشة الرئيسية: مشغول/مفتوح/فواتير النهاردة. */
    async function dashboard() {
        const startMin = await businessStartMinutes();
        const window = businessWindow(businessDayKeyOf(null, startMin), startMin);
        const db = await openDb();
        const tx = db.transaction(['orders', 'payments'], 'readonly');
        const orders = await reqToPromise(tx.objectStore('orders').getAll());
        const payments = (await reqToPromise(tx.objectStore('payments').getAll())).filter((p) => inWindow(p.paidAt, window));
        const open = orders.filter((o) => o.status === 'open');
        const settledToday = orders.filter((o) => o.status === 'settled' && inWindow(o.settledAt, window));
        return {
            busy: open.filter((o) => o.tableId != null).length,
            openTotal: open.reduce((s, o) => s + Math.max(0, (o.total || 0) - (o.paidTotal || 0)), 0),
            todayInvoices: settledToday.length,
            todayTotal: payments.reduce((s, p) => s + (p.amount || 0), 0)
        };
    }

    // ---------- المستخدمون ----------
    async function listUsers() {
        const db = await openDb();
        const tx = db.transaction('users', 'readonly');
        const rows = await reqToPromise(tx.objectStore('users').getAll());
        return rows.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
    }

    async function getUser(id) {
        const db = await openDb();
        const tx = db.transaction('users', 'readonly');
        return reqToPromise(tx.objectStore('users').get(id));
    }

    async function findUserByName(name) {
        const rows = await listUsers();
        const n = String(name || '').trim().toLowerCase();
        return rows.find((u) => String(u.name || '').trim().toLowerCase() === n) || null;
    }

    async function findUserByUsername(username) {
        const rows = await listUsers();
        const u = String(username || '').trim().toLowerCase();
        if (!u) return null;
        return rows.find((x) => String(x.username || '').trim().toLowerCase() === u) || null;
    }

    async function saveUser(user) {
        return run(['users', 'outbox', 'audit'], 'readwrite', (s) => {
            s.users.put(user);
            s.outbox.put({ id: uid('ob'), entity: 'users', entityId: user.id, op: 'upsert', payload: user, at: new Date().toISOString(), synced: 0 });
            s.audit.put({ id: uid('au'), at: new Date().toISOString(), action: 'user.save', orderId: user.id, detail: user.name + ' ' + user.role + ' ' + (user.active ? 'active' : 'disabled') });
            return user;
        });
    }

    async function deleteUser(id) {
        return run(['users', 'outbox', 'audit'], 'readwrite', (s) => {
            s.users.delete(id);
            s.outbox.put({ id: uid('ob'), entity: 'users', entityId: id, op: 'delete', payload: { id: id }, at: new Date().toISOString(), synced: 0 });
            s.audit.put({ id: uid('au'), at: new Date().toISOString(), action: 'user.delete', orderId: id, detail: '' });
            return true;
        });
    }

    async function countUsers() {
        const db = await openDb();
        const tx = db.transaction('users', 'readonly');
        return reqToPromise(tx.objectStore('users').count());
    }

    /**
     * تقرير مدى: يجمع المدفوعات والأوردرات والأصناف بين يومين (شامل الطرفين).
     * fromDay/toDay بصيغة YYYY-MM-DD. كل الأرقام اللي باتمان بيقولها بتيجي من هنا.
     */


    // ---------- عملاء الولاء (الرقم هو المعرّف) ----------
    async function getCustomer(phone) {
        const rows = await run(['customers'], 'readonly', (s) => reqToPromise(s.customers.get(String(phone))));
        return rows || null;
    }
    async function listCustomers() {
        return run(['customers'], 'readonly', (s) => reqToPromise(s.customers.getAll()));
    }
    async function saveCustomer(row) {
        return run(['customers', 'outbox'], 'readwrite', (s) => {
            s.customers.put(row);
            s.outbox.put({ id: uid('ob'), entity: 'customers', entityId: row.id, op: 'upsert', payload: row, at: row.updatedAt || new Date().toISOString(), synced: 0 });
            return row;
        });
    }
    // ---------- المصروفات (كهرباء/إيجار/مرتبات…) ----------
    async function saveExpense(row) {
        return run(['expenses', 'outbox'], 'readwrite', (s) => {
            s.expenses.put(row);
            s.outbox.put({ id: uid('ob'), entity: 'expenses', entityId: row.id, op: 'upsert', payload: row, at: row.createdAt || new Date().toISOString(), synced: 0 });
            return row;
        });
    }
    async function listExpenses(fromDay, toDay) {
        const rows = await run(['expenses'], 'readonly', (s) => reqToPromise(s.expenses.getAll()));
        return rows.filter((r) => (!fromDay || String(r.day) >= String(fromDay)) && (!toDay || String(r.day) <= String(toDay)))
            .sort((a, b) => String(b.day).localeCompare(String(a.day)));
    }
    async function deleteExpense(id) {
        return run(['expenses', 'outbox'], 'readwrite', (s) => {
            s.expenses.delete(id);
            s.outbox.put({ id: uid('ob'), entity: 'expenses', entityId: id, op: 'delete', payload: { id: id }, at: new Date().toISOString(), synced: 0 });
            return true;
        });
    }
    async function listPurchasesRange(fromDay, toDay) {
        const rows = await run(['purchases'], 'readonly', (s) => reqToPromise(s.purchases.getAll()));
        return rows.filter((r) => {
            const d = String(r.invoiceDate || r.day || '').slice(0, 10);
            return (!fromDay || d >= fromDay) && (!toDay || d <= toDay);
        });
    }


    /** تنضيف الأوردرات المفتوحة الفاضية (من غير بنود) الأقدم من ٢٤ ساعة. */
    async function cleanupEmptyOrders(olderThanMs) {
        const cutoff = new Date(Date.now() - (olderThanMs || 24 * 3600 * 1000)).toISOString();
        return run(['orders', 'order_items', 'outbox'], 'readwrite', async (s) => {
            const all = await reqToPromise(s.orders.getAll());
            const items = await reqToPromise(s.order_items.getAll());
            const has = new Set(items.map((i) => i.orderId));
            const empty = all.filter((o) => o.status === 'open' && !has.has(o.id) && String(o.openedAt || o.createdAt || '') < cutoff);
            empty.forEach((o) => {
                s.orders.delete(o.id);
                s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: o.id, op: 'delete', payload: { id: o.id }, at: new Date().toISOString(), synced: 0 });
            });
            return empty.length;
        });
    }

    async function rangeReport(fromDay, toDay) {
        const startMin = await businessStartMinutes();
        const window = { start: businessWindow(fromDay, startMin).start, end: businessWindow(toDay, startMin).end };
        const db = await openDb();
        const tx = db.transaction(['payments', 'orders', 'order_items'], 'readonly');
        const allPayments = await reqToPromise(tx.objectStore('payments').getAll());
        const payments = allPayments.filter((p) => inWindow(p.paidAt, window))
            .map((p) => Object.assign({}, p, { bizDay: businessDayKeyOf(p.paidAt, startMin) }));
        const allOrders = await reqToPromise(tx.objectStore('orders').getAll());
        const orders = allOrders.filter((o) => inWindow(o.openedAt, window));

        const capped = cappedPayments(tx, payments, fromDay, toDay, startMin);

        const settled = orders.filter((o) => o.status === 'settled');
        const settledIds = new Set(settled.map((o) => o.id));
        const itemsAll = await reqToPromise(tx.objectStore('order_items').getAll());
        const items = itemsAll.filter((it) => settledIds.has(it.orderId));

        const byProduct = {};
        items.forEach((it) => {
            const k = it.productId || it.name;
            if (!byProduct[k]) byProduct[k] = { productId: k, name: it.name, qty: 0, revenue: 0 };
            byProduct[k].qty += it.qty || 0;
            byProduct[k].revenue += (it.price || 0) * (it.qty || 0);
        });

        const { byMethod, total: totalCents, excess } = await capped;
        const total = totalCents / 100;
        const paidOrders = new Set(payments.map((p) => p.orderId)).size;
        return {
            fromDay: fromDay,
            toDay: toDay,
            paidOrders: paidOrders,
            total: Math.round(total * 100) / 100,
            byMethod: byMethod,
            excess: excess,
            excessTotal: excess.reduce((sum, row) => sum + Math.round(row.excess * 100), 0) / 100,
            paymentCount: payments.length,
            settledCount: settled.length,
            avgTicket: paidOrders ? Math.round((total / paidOrders) * 100) / 100 : 0,
            products: Object.values(byProduct).sort((a, b) => b.qty - a.qty),
            payments: payments
        };
    }



    // ---------- منع احتساب الدفعة مرتين (جهازين أوفلاين) ----------
    /** نفس الدفعة بالظبط (نفس المعرّف الفريد deviceId-seq) — مش مطابقة بالمبلغ. */
    async function hasEquivalentPayment(p) {
        if (!p || !p.id) return false;
        const db = await openDb();
        const tx = db.transaction('payments', 'readonly');
        const found = await reqToPromise(tx.objectStore('payments').get(p.id));
        return Boolean(found);
    }

    /** أي فاتورة عليها دفعات أكتر من اللازم (مجموعها أكبر من إجماليها). */
    async function duplicatePaymentOrders(day) {
        const db = await openDb();
        const tx = db.transaction(['payments', 'orders'], 'readonly');
        const payments = await reqToPromise(tx.objectStore('payments').getAll());
        const orders = await reqToPromise(tx.objectStore('orders').getAll());
        const byId = {};
        orders.forEach((o) => { byId[o.id] = o; });
        const groups = {};
        payments.forEach((p) => {
            if (!p.orderId) return;
            if (day && String(p.day) !== String(day)) return;
            groups[p.orderId] = groups[p.orderId] || [];
            groups[p.orderId].push(p);
        });
        const out = [];
        Object.keys(groups).forEach((orderId) => {
            const rows = groups[orderId];
            const sum = rows.reduce((a, p) => a + (Number(p.amount) || 0), 0);
            const o = byId[orderId];
            const total = o ? Number(o.total) || 0 : 0;
            const devices = new Set(rows.map((r) => r.deviceId));
            if (sum > total + 0.01 || (devices.size > 1 && rows.length > 1)) {
                out.push({
                    orderId: orderId,
                    orderNumber: o ? o.orderNumber : orderId,
                    total: total,
                    paidSum: Math.round(sum * 100) / 100,
                    excess: Math.round((sum - total) * 100) / 100,
                    payments: rows.length,
                    deviceCount: devices.size,
                    multiDevice: devices.size > 1
                });
            }
        });
        return out;
    }

    /** دمج أوردر مكرر على نفس الطاولة: البنود تتنقل للأقدم والأحدث يتعلّم مدموج. */
    /** إعادة حساب إجمالي أوردر من بنوده (مصدر الحقيقة البنود مش رقم محفوظ). */
    async function recalcTotalsFromItems(s, orderId) {
        const order = await reqToPromise(s.orders.get(orderId));
        if (!order) return null;
        const items = await reqToPromise(s.order_items.index('orderId').getAll(orderId));
        const subtotal = Math.round(items.reduce((a, it) => a + (Number(it.price) || 0) * (Number(it.qty) || 0), 0) * 100) / 100;
        const discount = Number(order.discount) || 0;
        order.subtotal = subtotal;
        order.total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
        order.itemCount = items.length;
        s.orders.put(order);
        return order;
    }

    async function mergeOrders(keepId, dropId) {
        return run(['orders', 'order_items', 'outbox', 'audit'], 'readwrite', async (s) => {
            if (keepId === dropId) return null;
            const keep = await reqToPromise(s.orders.get(keepId));
            const drop = await reqToPromise(s.orders.get(dropId));
            if (!keep || !drop) return null;
            const now = new Date().toISOString();
            const items = await reqToPromise(s.order_items.index('orderId').getAll(dropId));
            items.forEach((it) => {
                it.orderId = keepId;
                it.mergedFrom = dropId;
                s.order_items.put(it);
                s.outbox.put({ id: uid('ob'), entity: 'order_items', entityId: it.id, op: 'upsert', payload: it, at: now, synced: 0 });
            });
            drop.status = 'merged';
            drop.mergedInto = keepId;
            drop.mergedAt = now;
            s.orders.put(drop);
            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: dropId, op: 'upsert', payload: drop, at: now, synced: 0 });
            s.audit.put({ id: uid('au'), at: now, action: 'order.merge', orderId: keepId, detail: 'من ' + dropId + ' — ' + items.length + ' بند', by: actor() });
            const keepAfter = await recalcTotalsFromItems(s, keepId);
            s.outbox.put({ id: uid('ob'), entity: 'orders', entityId: keepId, op: 'upsert', payload: keepAfter, at: now, synced: 0 });
            return { keepId: keepId, dropId: dropId, moved: items.length, total: keepAfter.total };
        });
    }

    // ---------- دعم المزامنة ----------
    async function pendingOutbox(limit) {
        const db = await openDb();
        const tx = db.transaction('outbox', 'readonly');
        const rows = await reqToPromise(tx.objectStore('outbox').getAll());
        return rows.filter((r) => !r.synced).sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(0, limit || 200);
    }

    async function markSynced(ids) {
        if (!ids || !ids.length) return 0;
        return run(['outbox'], 'readwrite', (s) => {
            ids.forEach((id) => {
                const rq = s.outbox.get(id);
                rq.onsuccess = () => {
                    const row = rq.result;
                    if (row) { row.synced = 1; s.outbox.put(row); }
                };
            });
        });
    }

    const REMOTE_STORES = { orders: 'orders', order_items: 'order_items', payments: 'payments', products: 'products', ingredients: 'ingredients', recipes: 'recipes', expenses: 'expenses', customers: 'customers', users: 'users', settings: 'settings' };

    function paymentBalance(order, rows) {
        const cents = (amount) => Math.round((Number(amount) || 0) * 100);
        const total = Math.max(0, cents(order.total));
        const net = rows.reduce((sum, p) => sum + cents(p.amount), 0);
        return { total, net, paid: Math.min(total, Math.max(0, net)) };
    }

    async function reconcilePaymentOrder(s, id) {
        const order = await reqToPromise(s.orders.get(id));
        if (!order || !['open', 'settled'].includes(order.status)) return false;
        const rows = await reqToPromise(s.payments.index('orderId').getAll(id));
        // Older backups can contain paid order snapshots with no matching payment rows.
        if (!rows.length) return false;
        const balance = paymentBalance(order, rows);
        const count = rows.filter((p) => Number(p.amount) > 0).length;
        const fullyPaid = order.status === 'open' && balance.total > 0 && balance.paid >= balance.total;
        if (!fullyPaid && order.paidTotal === balance.paid / 100 && order.paymentCount === count) return false;
        order.paidTotal = balance.paid / 100;
        order.paymentCount = count;
        if (fullyPaid) {
            const latest = rows.filter((p) => Number(p.amount) > 0).sort((a, b) =>
                String(a.paidAt || '').localeCompare(String(b.paidAt || '')) || a.id.localeCompare(b.id)).pop();
            order.status = 'settled';
            order.settledAt = latest.paidAt || order.updatedAt || order.openedAt;
            order.settledDay = latest.day || order.day;
            order.settledBy = latest.receivedBy || null;
            order.paymentMethod = latest.method;
            order.totalPaid = balance.paid / 100;
            order.change = Number(latest.change) || 0;
        }
        // The ledger replicates. Do not enqueue this derived snapshot or deduct stock on every receiving device.
        s.orders.put(order);
        return true;
    }

    async function repairPaymentOrdersOnce() {
        return run(['orders', 'payments', 'settings'], 'readwrite', async (s) => {
            const key = 'orderPaymentLedgerReconciled';
            if (await reqToPromise(s.settings.get(key))) return;
            const ids = await reqToPromise(s.orders.index('status').getAllKeys('open'));
            for (const id of ids) await reconcilePaymentOrder(s, id);
            s.settings.put({ key, value: true });
        });
    }

    /** Apply a remote order/payment and derive its payment state in the same transaction. */
    /**
     * تطبيق تغيير جاي من جهاز تاني.
     * `op = 'delete'` معناها إن السجل اتحذف نهائي على الجهاز التاني — بنمسحه هنا كمان،
     * وبنلغي أي رفع معلّق ليه عشان مايرجعش تاني مع أول مزامنة.
     * (الصنف المحذوف بالتراجع مش delete — ده upsert عادي وفيه deletedAt، فبيختفي من القوائم بس.)
     */
    async function applyRemoteIngredient(payload) {
        return run(['ingredients'], 'readwrite', async (s) => {
            const cur = await reqToPromise(s.ingredients.get(payload.id));
            if (!cur) { s.ingredients.put(payload); return { applied: true, isNew: true }; }
            const merged = Object.assign({}, cur, payload);
            const inCostAt = String(payload.costUpdatedAt || payload.updatedAt || '');
            const curCostAt = String(cur.costUpdatedAt || cur.updatedAt || '');
            if (curCostAt && inCostAt < curCostAt) { merged.cost = cur.cost; merged.costUpdatedAt = cur.costUpdatedAt; }
            const inStockAt = String(payload.stockUpdatedAt || payload.updatedAt || '');
            const curStockAt = String(cur.stockUpdatedAt || cur.updatedAt || '');
            if (curStockAt && inStockAt < curStockAt) { merged.stock = cur.stock; merged.stockUpdatedAt = cur.stockUpdatedAt; }
            s.ingredients.put(merged);
            return { applied: true };
        });
    }

    async function applyRemote(entity, payload, op, opts) {
        const store = REMOTE_STORES[entity];
        if (!store || !payload || !payload.id || (entity === 'payments' && !payload.orderId)) return { applied: false, reason: 'unknown' };
        if (entity === 'ingredients') return applyRemoteIngredient(payload);
        if (op === 'delete') {
            return run([store, 'outbox'], 'readwrite', async (s) => {
                const cur = await reqToPromise(s[store].get(payload.id));
                if (cur) s[store].delete(payload.id);
                const pending = await reqToPromise(s.outbox.getAll());
                pending.forEach((r) => {
                    if (r.entity === entity && r.entityId === payload.id) s.outbox.delete(r.id);
                });
                return { applied: !!cur, deleted: !!cur };
            });
        }
        const related = entity === 'orders' || entity === 'payments';
        return run(related ? ['orders', 'payments'] : [store], 'readwrite', async (s) => {
            const cur = await reqToPromise(s[store].get(payload.id));
            if (entity === 'payments' && cur) return { applied: false, reason: 'exists' };
            // أول نزول على جهاز فيه بيانات: بنضيف اللي مش موجود بس، ومبنستبدلش أي صف محلي
            if (opts && opts.noOverwrite && cur) {
                if (related) await reconcilePaymentOrder(s, entity === 'payments' ? payload.orderId : payload.id);
                return { applied: false, reason: 'kept-local' };
            }
            const incomingAt = payload.updatedAt || payload.at || payload.settledAt || payload.openedAt || '';
            const curAt = cur ? (cur.updatedAt || cur.at || cur.settledAt || cur.openedAt || '') : '';
            if (!cur || String(incomingAt) >= String(curAt)) {
                s[store].put(payload);
                if (related) await reconcilePaymentOrder(s, entity === 'payments' ? payload.orderId : payload.id);
                return { applied: true, isNew: !cur };
            }
            if (related) await reconcilePaymentOrder(s, entity === 'payments' ? payload.orderId : payload.id);
            return { applied: false, reason: 'older' };
        });
    }

    /** أول مزامنة: بنحوّل كل البيانات الموجودة لطلبات رفع مرة واحدة. */
    async function enqueueAllForMigration() {
        const stores = ['orders', 'order_items', 'payments', 'products', 'ingredients'];
        let count = 0;
        for (const name of stores) {
            const rows = await run([name], 'readonly', (s) => reqToPromise(s[name].getAll()));
            await run([name, 'outbox'], 'readwrite', (s) => {
                rows.forEach((r) => {
                    if (!r || !r.id) return;
                    // صفوف المنيو الافتراضية مش بيانات المحل: جهاز جديد بيدخل على محل شغال
                    // مايصحّش يرفعها، وإلا بيمسح أسعار وأصناف أحمد الحقيقية.
                    if (r.seed === true) return;
                    s.outbox.put({ id: uid('ob'), entity: name, entityId: r.id, op: 'upsert', payload: r, at: r.updatedAt || r.openedAt || new Date().toISOString(), synced: 0 });
                    count += 1;
                });
            });
        }
        return count;
    }

    /**
     * بعد أول نزول على جهاز دخل على محل شغال: أي صف لسه عليه علامة seed
     * معناه إن المحل مش عنده حاجة بالـid ده — فبيتشال من الجهاز، عشان الشاشات
     * ما تبقاش فيها منيو افتراضي مخلوط مع منيو المحل الحقيقي.
     */
    async function purgeSeedRows() {
        const stores = ['products', 'categories', 'tables'];
        let removed = 0;
        for (const name of stores) {
            removed += await run([name, 'outbox'], 'readwrite', async (s) => {
                const rows = await reqToPromise(s[name].getAll());
                const stale = rows.filter((r) => r && r.seed === true);
                stale.forEach((r) => s[name].delete(r.id));
                const pending = await reqToPromise(s.outbox.getAll());
                pending.forEach((row) => {
                    if (row.entity === name && stale.some((x) => x.id === row.entityId)) s.outbox.delete(row.id);
                });
                return stale.length;
            });
        }
        return removed;
    }

    // ---------- طابور التسجيلات الصوتية (مفيش تسجيل بيضيع) ----------
    async function queueVoice(entry) {
        return run(['voice_queue'], 'readwrite', (s) => {
            s.voice_queue.put(entry);
            return entry;
        });
    }

    async function listVoiceQueue() {
        const db = await openDb();
        const tx = db.transaction('voice_queue', 'readonly');
        const rows = await reqToPromise(tx.objectStore('voice_queue').getAll());
        return rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    }

    async function deleteVoice(id) {
        return run(['voice_queue'], 'readwrite', (s) => { s.voice_queue.delete(id); });
    }

    /** كل دفعات طلب معيّن، الأقدم الأول. */
    async function paymentsForOrder(orderId) {
        const db = await openDb();
        const tx = db.transaction('payments', 'readonly');
        const rows = await reqToPromise(tx.objectStore('payments').getAll());
        return rows.filter((p) => p.orderId === orderId).sort((a, b) => String(a.paidAt).localeCompare(String(b.paidAt)));
    }

    /** تسجيل حدث أمني/إداري في سجل التدقيق. */
    async function auditLog(action, detail, by) {
        return run(['audit'], 'readwrite', (s) => {
            s.audit.put({ id: uid('au'), at: new Date().toISOString(), action: action, detail: detail || '', by: by || actor() });
        });
    }

    /** إعدادات محفوظة بدون اشتراط صلاحية مدير (تُستخدم لعداد المحاولات وحالة القفل فقط). */
    async function setSystemSetting(key, value) {
        return run(['settings'], 'readwrite', (s) => {
            s.settings.put({ key: key, value: value });
        });
    }

    async function getSystemSetting(key, fallback) {
        return getSetting(key, fallback);
    }

    // ---------- المخزون والمشتريات والكوست ----------
    async function listIngredients() {
        const db = await openDb();
        const tx = db.transaction('ingredients', 'readonly');
        const rows = await reqToPromise(tx.objectStore('ingredients').getAll());
        return rows.sort((a, b) => String(a.name).localeCompare(String(b.name), 'ar'));
    }

    async function saveIngredient(item) {
        return run(['ingredients', 'outbox'], 'readwrite', async (s) => {
            const prev = await reqToPromise(s.ingredients.get(item.id));
            const now = new Date().toISOString();
            if (!prev || Number(prev.cost) !== Number(item.cost)) item.costUpdatedAt = now;
            if (!prev || Number(prev.stock) !== Number(item.stock)) item.stockUpdatedAt = now;
            item.updatedAt = now;
            s.ingredients.put(item);
            s.outbox.put({ id: uid('ob'), entity: 'ingredients', entityId: item.id, op: 'upsert', payload: item, at: new Date().toISOString(), synced: 0 });
            return item;
        });
    }

    async function listSuppliers() {
        const db = await openDb();
        const tx = db.transaction('suppliers', 'readonly');
        return reqToPromise(tx.objectStore('suppliers').getAll());
    }

    async function saveSupplier(sup) {
        return run(['suppliers', 'outbox'], 'readwrite', (s) => {
            s.suppliers.put(sup);
            s.outbox.put({ id: uid('ob'), entity: 'suppliers', entityId: sup.id, op: 'upsert', payload: sup, at: new Date().toISOString(), synced: 0 });
            return sup;
        });
    }

    async function listPurchases(limit) {
        const db = await openDb();
        const tx = db.transaction('purchases', 'readonly');
        const rows = await reqToPromise(tx.objectStore('purchases').getAll());
        return rows.sort((a, b) => (b.at || '').localeCompare(a.at || '')).slice(0, limit || 40);
    }

    /**
     * تسجيل فاتورة مشتريات: بنود + زيادة المخزون + سطر مخزون لكل صنف + طابور مزامنة.
     * كله في معاملة واحدة — لو حصل قطع، مفيش فاتورة ومفيش مخزون اتزود.
     */
    async function createPurchase(purchase) {
        return run(['purchases', 'ingredients', 'stock_moves', 'outbox', 'audit'], 'readwrite', async (s) => {
            const now = new Date();
            const doc = Object.assign({ paid: 0, payments: [], payType: 'cash' }, purchase, {
                id: purchase.id || uid('pur'),
                at: now.toISOString(),
                day: purchase.day || dayKey(now),
                by: actor()
            });
            s.purchases.put(doc);
            for (const line of (doc.items || [])) {
                const ing = await reqToPromise(s.ingredients.get(line.ingredientId));
                if (!ing) continue;
                // متوسط التكلفة المرجّح: بنحسب على الرصيد القديم قبل ما نزوّد المخزون
                const oldQty = Number(ing.stock || 0);
                const oldCost = Number(ing.cost || 0);
                const addQty = Number(line.qty || 0);
                const addCost = Number(line.unitCost || 0);
                const newQty = oldQty + addQty;
                ing.cost = newQty > 0 ? ((oldQty * oldCost) + (addQty * addCost)) / newQty : addCost;
                ing.stock = newQty;
                ing.lastCost = addCost;
                s.ingredients.put(ing);
                s.stock_moves.put({ id: uid('mv'), ingredientId: ing.id, qty: Number(line.qty || 0), type: 'purchase', ref: doc.id, at: now.toISOString(), day: dayKey(now) });
            }
            s.outbox.put({ id: uid('ob'), entity: 'purchases', entityId: doc.id, op: 'upsert', payload: doc, at: now.toISOString(), synced: 0 });
            s.audit.put({ id: uid('au'), at: now.toISOString(), action: 'purchase.create', orderId: doc.id, detail: 'total ' + doc.total, by: actor() });
            return doc;
        });
    }

    /** دفعة على فاتورة مشتريات (كاملة أو جزئية) — بتتسجل في الفاتورة وفي طابور المزامنة. */
    async function addPurchasePayment(purchaseId, payment) {
        return run(['purchases', 'outbox', 'audit'], 'readwrite', async (s) => {
            const p = await reqToPromise(s.purchases.get(purchaseId));
            if (!p) throw new Error('الفاتورة مش موجودة');
            const amount = Math.round((Number(payment && payment.amount) || 0) * 100) / 100;
            if (!(amount > 0)) throw new Error('المبلغ لازم يكون أكبر من صفر');
            const total = Math.round((Number(p.total) || 0) * 100) / 100;
            const paid = Math.round(((Number(p.paid) || 0) + amount) * 100) / 100;
            if (paid > total + 0.009) throw new Error('المبلغ أكبر من المتبقي على الفاتورة');
            p.paid = paid;
            p.payments = (p.payments || []).concat([{
                id: uid('pp'),
                at: new Date().toISOString(),
                amount: amount,
                method: (payment && payment.method) || 'cash',
                note: String((payment && payment.note) || '')
            }]);
            s.purchases.put(p);
            const now = new Date();
            s.outbox.put({ id: uid('ob'), entity: 'purchases', entityId: p.id, op: 'upsert', payload: p, at: now.toISOString(), synced: 0 });
            s.audit.put({ id: uid('au'), at: now.toISOString(), action: 'purchase.payment', orderId: p.id, detail: 'paid ' + amount, by: actor() });
            return p;
        });
    }

    /** رصيد كل مورد: إجمالي الفواتير، المدفوع، المتبقي، وأقدم تاريخ استحقاق. */
    async function supplierSummary() {
        const db = await openDb();
        const tx = db.transaction(['suppliers', 'purchases'], 'readonly');
        const sups = await reqToPromise(tx.objectStore('suppliers').getAll());
        const purs = await reqToPromise(tx.objectStore('purchases').getAll());
        const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
        const map = {};
        sups.forEach((sp) => {
            map[sp.id] = { id: sp.id, name: sp.name, phone: sp.phone || '', notes: sp.notes || '', invoices: 0, total: 0, paid: 0, due: 0, lastAt: null, oldestDue: null };
        });
        purs.forEach((p) => {
            const sid = p.supplierId || '__none';
            if (!map[sid]) map[sid] = { id: sid, name: 'بدون مورد', phone: '', notes: '', invoices: 0, total: 0, paid: 0, due: 0, lastAt: null, oldestDue: null };
            const m = map[sid];
            const t = r2(p.total);
            const pd = r2(p.paid);
            m.invoices += 1;
            m.total = r2(m.total + t);
            m.paid = r2(m.paid + pd);
            m.due = r2(m.due + (t - pd));
            if (!m.lastAt || String(p.at || '') > m.lastAt) m.lastAt = p.at || null;
            if (t - pd > 0.009) {
                const d = p.dueDate || p.day || '';
                if (d && (!m.oldestDue || d < m.oldestDue)) m.oldestDue = d;
            }
        });
        return Object.keys(map).map((k) => map[k]);
    }

    // ---------- تنبيهات الأسعار (باتمان) ----------
    /** كل بنود الشراء لصنف واحد، الأحدث الأول — أساس مقارنة الأسعار. */
    async function ingredientPurchaseLines(ingredientId) {
        const db = await openDb();
        const tx = db.transaction('purchases', 'readonly');
        const rows = await reqToPromise(tx.objectStore('purchases').getAll());
        const out = [];
        rows.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
        rows.forEach((p) => {
            (p.items || []).forEach((line) => {
                if (line.ingredientId !== ingredientId) return;
                out.push({
                    purchaseId: p.id,
                    at: p.at,
                    day: p.day,
                    supplierId: p.supplierId || null,
                    invoiceNo: p.invoiceNo || '',
                    qty: Number(line.qty) || 0,
                    unitPrice: Number(line.unitPrice != null ? line.unitPrice : line.unitCost) || 0,
                    lineTotal: Number(line.lineTotal != null ? line.lineTotal : (line.qty || 0) * (line.unitCost || 0)) || 0
                });
            });
        });
        return out;
    }

    async function savePriceAlert(alert) {
        return run(['price_alerts', 'outbox'], 'readwrite', (s) => {
            s.price_alerts.put(alert);
            s.outbox.put({ id: uid('ob'), entity: 'price_alerts', entityId: alert.id, op: 'upsert', payload: alert, at: new Date().toISOString(), synced: 0 });
            return alert;
        });
    }

    async function listPriceAlerts(opts) {
        const db = await openDb();
        const tx = db.transaction('price_alerts', 'readonly');
        const rows = await reqToPromise(tx.objectStore('price_alerts').getAll());
        const onlyOpen = !opts || opts.unresolvedOnly !== false;
        const list = onlyOpen ? rows.filter((a) => !a.resolved) : rows;
        return list.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    }

    async function resolvePriceAlert(id, decision, note) {
        return run(['price_alerts', 'outbox', 'audit'], 'readwrite', async (s) => {
            const a = await reqToPromise(s.price_alerts.get(id));
            if (!a) throw new Error('التنبيه مش موجود');
            a.decision = decision || 'noted';
            a.note = String(note || '');
            a.resolved = true;
            a.resolvedAt = new Date().toISOString();
            s.price_alerts.put(a);
            const now = new Date();
            s.outbox.put({ id: uid('ob'), entity: 'price_alerts', entityId: a.id, op: 'upsert', payload: a, at: now.toISOString(), synced: 0 });
            s.audit.put({ id: uid('au'), at: now.toISOString(), action: 'price_alert.resolve', orderId: a.id, detail: a.kind + ' ' + a.decision + ' ' + a.note, by: actor() });
            return a;
        });
    }

    async function adjustStock(ingredientId, delta, reason) {
        return run(['ingredients', 'stock_moves', 'outbox'], 'readwrite', async (s) => {
            const ing = await reqToPromise(s.ingredients.get(ingredientId));
            if (!ing) throw new Error('الصنف مش موجود في المخزون');
            ing.stock = Math.max(0, Number(ing.stock || 0) + Number(delta || 0));
            s.ingredients.put(ing);
            const now = new Date();
            s.stock_moves.put({ id: uid('mv'), ingredientId: ing.id, qty: Number(delta || 0), type: reason || 'adjust', at: now.toISOString(), day: dayKey(now) });
            s.outbox.put({ id: uid('ob'), entity: 'ingredients', entityId: ing.id, op: 'upsert', payload: ing, at: now.toISOString(), synced: 0 });
            return ing;
        });
    }

    async function listRecipes() {
        const db = await openDb();
        const tx = db.transaction('recipes', 'readonly');
        return reqToPromise(tx.objectStore('recipes').getAll());
    }

    async function saveRecipe(recipe) {
        recipe = Object.assign({}, recipe, { updatedAt: recipe.updatedAt || new Date().toISOString() });
        return run(['recipes', 'outbox'], 'readwrite', (s) => {
            s.recipes.put(recipe);
            s.outbox.put({ id: uid('ob'), entity: 'recipes', entityId: recipe.productId, op: 'upsert', payload: recipe, at: recipe.updatedAt, synced: 0 });
            s.outbox.put({ id: uid('ob'), entity: 'recipes', entityId: recipe.productId, op: 'upsert', payload: recipe, at: new Date().toISOString(), synced: 0 });
            return recipe;
        });
    }

    // ---------- نسخة احتياطية ----------
    async function exportAll() {
        const db = await openDb();
        const names = STORE_DEFS.map((s) => s.name);
        const tx = db.transaction(names, 'readonly');
        const data = { app: 'lucca-cashier', version: 1, exportedAt: new Date().toISOString(), stores: {} };
        for (const n of names) {
            data.stores[n] = await reqToPromise(tx.objectStore(n).getAll());
        }
        return data;
    }

    async function importAll(payload, opts) {
        if (!payload || payload.app !== 'lucca-cashier' || !payload.stores) {
            throw new Error('الملف مش نسخة احتياطية من لوكا كاشير');
        }
        const names = STORE_DEFS.map((s) => s.name);
        return run(names, 'readwrite', (s) => {
            names.forEach((n) => {
                const rows = payload.stores[n] || [];
                if (opts && opts.replace) s[n].clear();
                rows.forEach((r) => s[n].put(r));
            });
        });
    }

    async function autoSnapshot() {
        const today = businessDayKeyOf(null, await businessStartMinutes());
        const db = await openDb();
        const tx = db.transaction('snapshots', 'readonly');
        const existing = await reqToPromise(tx.objectStore('snapshots').get(today));
        if (existing) return false;

        const data = await exportAll();
        await run(['snapshots'], 'readwrite', (s) => {
            s.snapshots.put({ id: today, at: new Date().toISOString(), data: data });
        });
        // نمسك آخر ٧ نسخ بس
        const db2 = await openDb();
        const tx2 = db2.transaction('snapshots', 'readonly');
        const all = await reqToPromise(tx2.objectStore('snapshots').getAll());
        const old = all.sort((a, b) => a.id.localeCompare(b.id)).slice(0, Math.max(0, all.length - 7));
        if (old.length) {
            await run(['snapshots'], 'readwrite', (s) => old.forEach((o) => s.snapshots.delete(o.id)));
        }
        return true;
    }

    // ---------- الجرد ----------
    /**
     * جرد فعلي: بيسجّل المعدود مقابل المتوقع، وبيظبط المخزون على المعدود،
     * وكل فرق بيتسجل حركة مخزون من نوع stocktake.
     */
    async function applyStocktake({ note, rows }) {
        const startMin = await businessStartMinutes();
        const day = businessDayKeyOf(null, startMin);
        const list = Array.isArray(rows) ? rows : [];
        if (!list.length) throw new Error('مفيش أصناف في الجرد');
        const deviceId = await getDeviceId();
        return run(['stocktakes', 'ingredients', 'stock_moves', 'outbox', 'audit', 'settings'], 'readwrite', async (s) => {
            const now = new Date();
            const seqRow = await reqToPromise(s.settings.get('stocktakeSeq'));
            const seq = (seqRow ? seqRow.value : 0) + 1;
            s.settings.put({ key: 'stocktakeSeq', value: seq });
            const id = 'st-' + day.replace(/-/g, '') + '-' + String(seq).padStart(3, '0');
            const out = [];
            for (const row of list) {
                const ing = await reqToPromise(s.ingredients.get(row.ingredientId));
                if (!ing) continue;
                const expected = Math.round((Number(ing.stock) || 0) * 1000) / 1000;
                const counted = Math.round((Number(row.counted) || 0) * 1000) / 1000;
                const diff = Math.round((counted - expected) * 1000) / 1000;
                out.push({ ingredientId: ing.id, name: ing.name, unit: ing.unit, expected: expected, counted: counted, diff: diff, cost: Number(ing.cost) || 0 });
                if (!diff) continue;
                ing.stock = counted;
                s.ingredients.put(ing);
                s.stock_moves.put({ id: uid('mv'), ingredientId: ing.id, qty: diff, type: 'stocktake', ref: id, at: now.toISOString(), day: day, by: actor() });
                s.outbox.put({ id: uid('ob'), entity: 'ingredients', entityId: ing.id, op: 'upsert', payload: ing, at: now.toISOString(), synced: 0 });
            }
            const diffValue = Math.round(out.reduce((a, r) => a + (r.diff * (r.cost || 0)), 0) * 100) / 100;
            const record = {
                id: id,
                day: day,
                at: now.toISOString(),
                by: actor(),
                note: String(note || '').slice(0, 200),
                rows: out,
                totals: { items: out.length, withDiff: out.filter((r) => r.diff).length, diffValue: diffValue }
            };
            s.stocktakes.put(record);
            s.outbox.put({ id: uid('ob'), entity: 'stocktakes', entityId: id, op: 'upsert', payload: record, at: now.toISOString(), synced: 0 });
            s.audit.put({ id: uid('au'), at: now.toISOString(), action: 'stock.take', orderId: id, detail: out.length + ' صنف · فرق ' + diffValue + ' ج.م', by: actor() });
            return record;
        });
    }

    async function listStocktakes(limit) {
        const db = await openDb();
        const tx = db.transaction('stocktakes', 'readonly');
        const all = await reqToPromise(tx.objectStore('stocktakes').getAll());
        return all.sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, limit || 30);
    }

    async function getStocktake(id) {
        const db = await openDb();
        const tx = db.transaction('stocktakes', 'readonly');
        return reqToPromise(tx.objectStore('stocktakes').get(id));
    }

    async function getSnapshot(id) {
        const db = await openDb();
        const tx = db.transaction('snapshots', 'readonly');
        return reqToPromise(tx.objectStore('snapshots').get(id));
    }

    async function listSnapshots() {
        const db = await openDb();
        const tx = db.transaction('snapshots', 'readonly');
        const all = await reqToPromise(tx.objectStore('snapshots').getAll());
        return all.sort((a, b) => b.id.localeCompare(a.id)).map((s2) => ({ id: s2.id, at: s2.at }));
    }

    // ---------- طابور المزامنة ----------
    async function pendingSync() {
        const db = await openDb();
        const tx = db.transaction('outbox', 'readonly');
        const rows = await reqToPromise(tx.objectStore('outbox').index('synced').getAll(0));
        return rows.length;
    }

    async function markSynced(ids) {
        if (!ids || !ids.length) return;
        await run(['outbox'], 'readwrite', async (s) => {
            for (const id of ids) {
                const row = await reqToPromise(s.outbox.get(id));
                if (row) { row.synced = 1; s.outbox.put(row); }
            }
        });
    }

    async function syncBatch(limit) {
        const db = await openDb();
        const tx = db.transaction('outbox', 'readonly');
        const rows = await reqToPromise(tx.objectStore('outbox').index('synced').getAll(0));
        return rows.slice(0, limit || 200);
    }

    global.LuccaDB = {
        openDb,
        run,
        uid,
        dayKey,
        getSetting,
        businessStartMinutes,
        businessDayKeyOf,
        businessWindow,
        setSetting,
        getDeviceId,
        seedIfEmpty,
        listTables,
        listUsers,
        deleteUser,
        listIngredients,
        saveIngredient,
        listSuppliers,
        saveSupplier,
        listPurchases,
        createPurchase,
        addPurchasePayment,
        supplierSummary,
        ingredientPurchaseLines,
        savePriceAlert,
        listPriceAlerts,
        resolvePriceAlert,
        adjustStock,
        listRecipes,
        saveRecipe,
        productSales,
        dashboard,
        getUser,
        findUserByName,
        findUserByUsername,
        saveUser,
        countUsers,
        listCategories,
        listProducts,
        saveProduct,
        deleteProduct,
        getOrder,
        saveOrder,
        createSubOrder,
        listSubOrders,
        tableRollup,
        listSettledOrders,
        editPaymentMethod,
        getOpenOrderForTable,
        openOrder,
        addItem,
        changeQty,
        setDiscount,
        setItemDiscount,
        settleOrder,
        addPayment,
        refundOrder,
        paymentsForOrder,
        hasEquivalentPayment,
        duplicatePaymentOrders,
        mergeOrders,
        pendingOutbox,
        markSynced,
        applyRemote,
        repairPaymentOrdersOnce,
        enqueueAllForMigration,
        purgeSeedRows,
        queueVoice,
        listVoiceQueue,
        deleteVoice,
        voidOrder,
        markPrinted,
        dayReport,
        rangeReport,
        saveExpense,
        getCustomer,
        listCustomers,
        saveCustomer,
        listExpenses,
        deleteExpense,
        listPurchasesRange,
        cleanupEmptyOrders,
        auditLog,
        setSystemSetting,
        upgradeFrom: () => upgradeFrom,
        getSystemSetting,
        recentOrders,
        exportAll,
        importAll,
        autoSnapshot,
        listSnapshots,
        getSnapshot,
        applyStocktake,
        listStocktakes,
        getStocktake,
        pendingSync,
        markSynced,
        syncBatch
    };
})(window);
