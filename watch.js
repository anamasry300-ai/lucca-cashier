/**
 * باتمان — الحارس اللي بيلاحظ من غير ما تسأله.
 * بيشتغل على بيانات الجهاز نفسه (نفس القواعد اللي بتشتغل على السيرفر في watch/rules.mjs)،
 * وبيضيف تنبيهات السيرفر اللي وصلت بالـpush، ويحفظ الكل في الإعدادات عشان يبقى فيه تاريخ.
 * مفيش أي كتابة في البيانات من هنا — تنبيهات بس.
 */
(function (global) {
    'use strict';

    const Repo = global.LuccaDB;
    const KEY = 'batmanNotify';
    const MAX = 200;
    const MIN = 60 * 1000;
    const HOUR = 60 * MIN;
    let running = false;
    let cache = [];

    const money = (n) => global.LuccaFormat.money(n);
    const num = (n) => global.LuccaFormat.number(n);
    const pad2 = (n) => String(n).padStart(2, '0');

    function dayKeyOf(iso, startMinutes) {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return null;
        const s = new Date(d.getTime() - (startMinutes || 0) * MIN);
        return s.getFullYear() + '-' + pad2(s.getMonth() + 1) + '-' + pad2(s.getDate());
    }
    function shiftDay(days) {
        const d = new Date();
        d.setDate(d.getDate() + days);
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }

    async function load() {
        try { cache = (await Repo.getSetting(KEY, [])) || []; } catch (e) { cache = []; }
        return cache;
    }
    async function save() {
        cache = cache.slice(0, MAX);
        try { await Repo.setSetting(KEY, cache); } catch (e) { /* مش حرج */ }
        renderBadge();
    }

    function exists(key) {
        return cache.some((n) => n.key === key && !n.read);
    }

    async function add(n) {
        if (!n || !n.key || exists(n.key)) return false;
        cache.unshift({
            id: 'loc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            key: n.key, at: new Date().toISOString(), rule: n.rule, severity: n.severity || 'info',
            title: n.title, body: n.body || '', action: n.action || null, read: false, source: 'device'
        });
        return true;
    }

    /** القواعد اللي بتتشاف من بيانات الجهاز. */
    async function runRules() {
        const startMinutes = await Repo.businessStartMinutes();
        const today = dayKeyOf(new Date().toISOString(), startMinutes);
        const yesterday = shiftDay(-1);
        const now = Date.now();
        let added = 0;

        const orders = await Repo.recentOrders(500);

        // ١) طاولة مفتوحة بقالها كتير
        const stale = orders.filter((o) => o.status === 'open' && o.openedAt && now - new Date(o.openedAt).getTime() > 6 * HOUR);
        if (stale.length) {
            const oldest = stale.slice().sort((a, b) => String(a.openedAt).localeCompare(String(b.openedAt)))[0];
            added += await add({
                key: 'stale_open:' + dayKeyOf(oldest.openedAt, startMinutes), rule: 'stale_open_order', severity: 'warn',
                title: stale.length === 1 ? 'فيه طاولة مفتوحة بقالها كتير' : 'فيه ' + num(stale.length) + ' طاولات مفتوحة بقالها كتير',
                body: 'أقدمها طاولة ' + num(oldest.tableId || '-') + ' من ' + String(oldest.openedAt).slice(11, 16) + ' بإجمالي ' + money(oldest.total),
                action: { screen: 'tables' }
            }) ? 1 : 0;
        }

        // ٢) طلبات من يوم سابق لسه مفتوحة (الشيفت بيقفل ١ الصبح)
        const carried = orders.filter((o) => o.status === 'open' && dayKeyOf(o.openedAt, startMinutes) < today);
        if (carried.length) {
            const due = carried.reduce((s, o) => s + Math.max(0, Number(o.total || 0) - Number(o.paidTotal || 0)), 0);
            added += await add({
                key: 'carried:' + today, rule: 'carried_unpaid', severity: 'high',
                title: num(carried.length) + ' طلب من يوم سابق لسه مفتوح',
                body: 'المتبقي عليهم ' + money(due) + '. المفروض يكونوا اتقفلوا قبل ما الشيفت يخلص.',
                action: { screen: 'tables' }
            }) ? 1 : 0;
        }

        // ٣) فاتورة مقفولة ناقصة التحصيل (آخر يومين بس — القديم تاريخ مش تنبيه)
        const paidBy = {};
        for (const o of orders) {
            if (o.status !== 'settled' && o.status !== 'refunded') continue;
            const d = dayKeyOf(o.settledAt || o.updatedAt || o.openedAt, startMinutes);
            if (d !== today && d !== yesterday) continue;
            const pays = await Repo.paymentsForOrder(o.id);
            const paid = pays.reduce((s, p) => s + Number(p.amount || 0), 0);
            paidBy[o.id] = paid;
            if (Number(o.total || 0) > 0 && paid < Number(o.total) - 0.5) {
                added += await add({
                    key: 'underpaid:' + o.id, rule: 'settled_underpaid', severity: 'high',
                    title: 'فاتورة مقفولة ناقصة التحصيل',
                    body: 'فاتورة ' + (o.orderNumber || '') + ': مدفوع ' + money(paid) + ' من ' + money(o.total),
                    action: { screen: 'reports' }
                }) ? 1 : 0;
            }
        }

        // ٤) مخزون وصل حد الطلب
        const items = await Repo.listIngredients();
        const low = items.filter((i) => Number(i.stock || 0) <= Number(i.minStock || 0));
        if (low.length) {
            added += await add({
                key: 'low_stock:' + today, rule: 'low_stock', severity: 'info',
                title: num(low.length) + ' مكوّن وصل حد الطلب',
                body: low.slice(0, 3).map((i) => i.name).join('، ') + (low.length > 3 ? ' وغيرهم' : ''),
                action: { screen: 'inventory' }
            }) ? 1 : 0;
        }

        // ٤ب) حركات رفضها السجل (تعارض مزامنة) أو ساعة الجهاز مش مظبوطة
        try {
            const conf = (await Repo.getSetting('syncConflicts', [])) || [];
            const fresh = conf.filter((c) => !c.seen);
            if (fresh.length) {
                const kinds = {};
                fresh.forEach((c) => { kinds[c.type] = (kinds[c.type] || 0) + 1; });
                const skew = kinds.clock_skew || 0;
                const other = fresh.length - skew;
                const title = skew && !other ? 'ساعة الجهاز مش مظبوطة'
                    : 'فيه ' + num(fresh.length) + ' حركة اترفضت في المزامنة';
                const body = skew && !other
                    ? 'السجل رفض ' + num(skew) + ' حركة لأن وقتها في المستقبل. اضبط ساعة الجهاز.'
                    : (skew ? 'منها ' + num(skew) + ' بسبب ساعة الجهاز. ' : '') + 'افتح الإعدادات وشوف التفاصيل قبل ما تعتمد على الأرقام.';
                added += await add({
                    key: 'sync_conflict:' + fresh[0].at, rule: 'sync_conflict', severity: 'high',
                    title: title, body: body, action: { screen: 'settings' }
                }) ? 1 : 0;
                conf.forEach((c) => { if (!c.seen) c.seen = true; });
                try { await Repo.setSetting('syncConflicts', conf); } catch (e) { /* مش حرج */ }
            }
        } catch (e) { /* الحارس ميفشلش عشان المزامنة */ }

        // ٥) جهاز مش واصل آخر المبيعات
        try {
            const st = global.LuccaSync && global.LuccaSync.status ? await global.LuccaSync.status() : null;
            if (st && st.connected && st.lastSyncAt) {
                const lastSync = new Date(st.lastSyncAt).getTime();
                const latest = orders.filter((o) => o.settledAt).map((o) => new Date(o.settledAt).getTime()).sort((a, b) => b - a)[0];
                if (latest && lastSync && latest > lastSync && now - lastSync > 45 * MIN) {
                    added += await add({
                        key: 'device_behind:' + today, rule: 'device_behind', severity: 'high',
                        title: 'الجهاز مش واصل آخر مبيعات',
                        body: 'آخر مزامنة ' + new Date(lastSync).toLocaleTimeString('ar-EG') + '، وفيه بيع بعدها. المبيعات دي مش باينة على الأجهزة التانية.',
                        action: { screen: 'settings' }
                    }) ? 1 : 0;
                }
            }
        } catch (e) { /* الحارس ميفشلش عشان المزامنة */ }

        return added;
    }

    /** تنبيهات السيرفر (اللي وصلت بالـpush وانت مش فاتح البرنامج). */
    async function pullServer() {
        try {
            if (!global.LuccaSync || typeof global.LuccaSync.notifications !== 'function') return 0;
            const res = await global.LuccaSync.notifications();
            const rows = (res && res.notifications) || [];
            let added = 0;
            for (const r of rows) {
                if (cache.some((n) => n.serverId === r.id)) continue;
                cache.push({
                    id: 'srv-' + r.id, serverId: r.id, key: r.id, at: r.created_at, rule: r.rule,
                    severity: r.severity || 'info', title: r.title, body: r.body || '',
                    action: r.action || null, read: !!r.read_at, source: 'server'
                });
                if (!r.read_at) added += 1;
            }
            cache.sort((a, b) => String(b.at).localeCompare(String(a.at)));
            await save();
            return added;
        } catch (e) { return 0; }
    }

    async function run() {
        if (running) return { skipped: true };
        running = true;
        try {
            await load();
            const local = await runRules();
            const remote = await pullServer();
            await save();
            return { added: local + remote };
        } finally { running = false; }
    }

    function unread() { return cache.filter((n) => !n.read); }

    async function markRead(id) {
        const row = cache.find((n) => n.id === id || n.serverId === id);
        if (!row || row.read) return;
        row.read = true;
        await save();
        if (row.serverId && global.LuccaSync && global.LuccaSync.markNotificationRead) {
            try { await global.LuccaSync.markNotificationRead(row.serverId); } catch (e) { /* هيتعلّم مقروء بعدين */ }
        }
    }

    async function markAllRead() {
        for (const n of cache) n.read = true;
        await save();
    }

    function renderBadge() {
        const el = document.getElementById('batmanBadge');
        if (!el) return;
        const n = unread().length;
        el.textContent = n > 9 ? '9+' : String(n);
        el.hidden = n === 0;
    }

    /** تسجيل الجهاز عشان التنبيهات توصل والبرنامج مقفول (Web Push). */
    async function enablePush() {
        try {
            if (!('serviceWorker' in navigator) || !('PushManager' in window)) return { ok: false, reason: 'unsupported' };
            const perm = await Notification.requestPermission();
            if (perm !== 'granted') return { ok: false, reason: 'denied' };
            const reg = await navigator.serviceWorker.ready;
            const sub = await reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(global.LUCCA_VAPID_PUBLIC || '')
            });
            if (global.LuccaSync && global.LuccaSync.subscribePush) await global.LuccaSync.subscribePush(sub.toJSON());
            return { ok: true };
        } catch (e) { return { ok: false, reason: String(e && e.message || e) }; }
    }

    function urlBase64ToUint8Array(base64String) {
        const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
        const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
        const raw = atob(base64);
        const out = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; ++i) out[i] = raw.charCodeAt(i);
        return out;
    }

    global.LuccaWatch = { init: run, run: run, list: () => cache.slice(), unread: unread, markRead: markRead, markAllRead: markAllRead, enablePush: enablePush, renderBadge: renderBadge };
})(window);
