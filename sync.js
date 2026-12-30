/**
 * لوكا كاشير — المزامنة السحابية (Vercel + Supabase)
 * ---------------------------------------------------------------
 * - الجهاز بيفضل شغال أوفلاين عادي. المزامنة بتحصل في الخلفية لما النت يرجع.
 * - كل كتابة بتتسجل في outbox محلي، والمزامنة بترفعها وتفضّيها.
 * - التوقيع HMAC لكل طلب + nonce (منع إعادة) + ختم زمني.
 * - مفيش شاشة تحميل: كل ده في الخلفية.
 */
(function (global) {
    'use strict';

    const Repo = global.LuccaDB;
    const S = global.LuccaServices;
    const BASE = 'https://lucca-cashier.vercel.app/api';
    const CFG_KEY = 'syncConfig';
    let timer = null;
    let busy = false;
    let lastError = null;

    function hex(buf) { return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join(''); }

    async function hmac(secret, msg) {
        const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
    }

    function randHex(n) {
        const a = new Uint8Array(n);
        crypto.getRandomValues(a);
        return Array.from(a).map((b) => b.toString(16).padStart(2, '0')).join('');
    }

    async function cfg() { return (await Repo.getSetting(CFG_KEY, null)) || null; }
    async function saveCfg(v) { await Repo.setSetting(CFG_KEY, v); }

    async function call(path, body, opts) {
        const o = opts || {};
        const text = body ? JSON.stringify(body) : '';
        const headers = { 'content-type': 'application/json' };
        const c = await cfg();
        if (c && !o.noAuth) {
            const ts = String(Date.now());
            const nonce = randHex(8);
            headers['x-device'] = c.deviceId;
            headers['x-ts'] = ts;
            headers['x-nonce'] = nonce;
            headers['x-sig'] = await hmac(c.deviceSecret, ts + '.' + nonce + '.' + text);
        }
        const res = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: headers, body: body ? text : undefined });
        let data = null;
        try { data = await res.json(); } catch (e) { data = null; }
        if (!res.ok) {
            const err = new Error((data && (data.error || data.code)) || ('HTTP ' + res.status));
            err.status = res.status;
            err.code = data && data.code;
            throw err;
        }
        return data;
    }

    // ---------- الإعداد ----------
    async function setup(info) {
        const data = await call('/setup', {
            restaurantName: info.restaurantName,
            username: info.username,
            displayName: info.displayName || info.username,
            password: info.password,
            deviceName: info.deviceName || 'الجهاز الرئيسي'
        }, { noAuth: true });
        await saveCfg({
            restaurantId: data.restaurantId,
            restaurantCode: data.restaurantCode,
            restaurantName: info.restaurantName,
            deviceId: data.deviceId,
            deviceSecret: data.deviceSecret,
            lastSeq: 0,
            lastSyncAt: null,
            migrated: false,
            syncBase: BASE
        });
        return data;
    }

    /**
     * فتح جلسة على جهاز جديد — من غير كود مطعم.
     * المدير: { username, password } · الموظف: { name, pin }
     */
    async function join(info) {
        const payload = {
            deviceName: info.deviceName || (navigator.userAgent.indexOf('Mobile') !== -1 ? 'موبايل' : 'جهاز')
        };
        if (info.password) {
            payload.username = info.username;
            payload.password = info.password;
        } else {
            payload.name = info.name;
            payload.pin = info.pin;
        }
        const data = await call('/join', payload, { noAuth: true });
        await saveCfg({
            restaurantId: data.restaurantId,
            restaurantCode: data.restaurantCode || '',
            restaurantName: data.restaurantName || '',
            deviceId: data.deviceId,
            deviceSecret: data.deviceSecret,
            lastSeq: 0,
            lastSyncAt: null,
            migrated: false,
            syncBase: BASE
        });
        return data;
    }

    /** بعد ترحيل حساب المدير لباسورد: بنبلّغ السيرفر باليوزر والباسورد الجديد. */
    async function setManagerCredentials({ username, password }) {
        return call('/manager-credentials', { username: username, password: password });
    }

    async function login(username, pin) {
        return call('/login', { username: username, pin: pin });
    }

    // ---------- المزامنة ----------

    /**
     * كل رفض من السجل بيتسجل محلياً — النوع والحركة والوقت — عشان يظهر في تنبيهات
     * باتمان بدل ما يضيع. ساعة الجهاز المتقدمة بتتسجل كمان.
     */
    async function recordConflicts(conflicts, skewed) {
        try {
            const prev = (await Repo.getSetting('syncConflicts', [])) || [];
            const now = new Date().toISOString();
            const fresh = conflicts.map((c) => ({
                at: now, type: c.type || 'unknown', entity: c.entity || null,
                entityId: c.entityId || c.orderId || c.paymentId || null, detail: c, seen: false
            }));
            if (skewed > 0) fresh.push({ at: now, type: 'clock_skew', entity: null, entityId: null, detail: { rows: skewed }, seen: false });
            if (!fresh.length) return;
            await Repo.setSetting('syncConflicts', fresh.concat(prev).slice(0, 50));
        } catch (e) { /* مش حرج */ }
    }

    async function pushOnce() {
        const c = await cfg();
        if (!c) return { pushed: 0 };
        const rows = await Repo.pendingOutbox(200);
        if (!rows.length) return { pushed: 0 };
        const changes = rows.map((r) => ({ entity: r.entity, entityId: r.entityId, payload: r.payload, updatedAt: r.at, op: r.op }));
        const res = await call('/push', { changes: changes });
        const conflicts = res.conflicts || [];
        // الرفض مايعديش في السكات: لو السجل رفض حركة، بتتسجل وتظهر لباتمان
        if (conflicts.length || Number(res.skewed) > 0) {
            await recordConflicts(conflicts, Number(res.skewed) || 0);
        }
        await Repo.markSynced(rows.map((r) => r.id));
        return { pushed: rows.length, conflicts: conflicts };
    }

    async function pullOnce(opts) {
        const c = await cfg();
        if (!c) return { pulled: 0 };
        const res = await call('/pull?since=' + (c.lastSeq || 0));
        let applied = 0;
        const conflicts = [];
        const pendingMerges = [];
        for (const ch of res.changes || []) {
            if (ch.device_id === c.deviceId) continue; // اللي جاي مننا إحنا موجود أصلاً
            let payload = null;
            try { payload = JSON.parse(ch.payload); } catch (e) { continue; }

            // دفعة مطابقة موجودة أصلاً (جهازين سجلوا نفس الدفع أوفلاين) → منعدّهاش تاني
            if (ch.entity === 'payments' && await Repo.hasEquivalentPayment(payload)) continue;

            // أوردر مفتوح على نفس الطاولة: بنسجّل المرشحين للدمج وننفّذ بعد ما كل التغييرات تتطبق
            if (ch.entity === 'orders' && payload && payload.tableId && payload.status === 'open') {
                pendingMerges.push({ tableId: payload.tableId, orderId: payload.id, openedAt: payload.openedAt });
            }

            const r = await Repo.applyRemote(ch.entity, payload, ch.op, opts);
            if (r && r.applied) applied += 1;
        }

        // الدمج بعد ما البنود كلها وصلت — عشان مفيش بند يضيع
        const merged = {};
        for (const cand of pendingMerges) {
            if (merged[cand.orderId]) continue;
            const local = await Repo.getOpenOrderForTable(cand.tableId);
            if (!local || local.id === cand.orderId) continue;
            const keepLocal = String(local.openedAt || '') <= String(cand.openedAt || '');
            const keepId = keepLocal ? local.id : cand.orderId;
            const dropId = keepLocal ? cand.orderId : local.id;
            const res = await Repo.mergeOrders(keepId, dropId);
            merged[cand.orderId] = true;
            merged[dropId] = true;
            if (res) conflicts.push({ type: 'table_merged', tableId: cand.tableId, kept: keepId, merged: dropId, moved: res.moved, total: res.total });
        }
        const received = res.changes || [];
        if (received.length) c.lastSeq = received[received.length - 1].seq;
        await saveCfg(c);
        return { pulled: applied, conflicts: conflicts };
    }

    /** باتمان: فهم جملة بالعامية عبر الـWorker (الموديل اللغوي). مفيش أي مفتاح هنا. */
    async function notifications() { return call('/batman?op=notifications'); }
    async function markNotificationRead(id) { return call('/batman?op=read', { id: id }); }
    async function subscribePush(subscription) { return call('/batman?op=subscribe', { subscription: subscription }); }

    async function ai(text, examples, context) {
        const body = { text: String(text || '').slice(0, 600), examples: Array.isArray(examples) ? examples.slice(0, 5) : [] };
        if (context && typeof context === 'object') {
            body.context = {
                query: context.query ? String(context.query).slice(0, 30) : null,
                period: context.period ? String(context.period).slice(0, 20) : null,
                text: context.text ? String(context.text).slice(0, 200) : null
            };
        }
        return call('/ai', body);
    }

    async function migrateOnce() {
        const c = await cfg();
        if (!c || c.migrated) return 0;
        const n = await Repo.enqueueAllForMigration();
        c.migrated = true;
        await saveCfg(c);
        return n;
    }

    async function syncNow(reason) {
        if (busy) return { skipped: true };
        let c = await cfg();
        if (!c || !navigator.onLine) return { offline: true };
        // اتنقلنا لسيرفر تاني؟ نبدأ من أول السجل تاني، وأول نزول إضافة بس.
        // الأرقام (seq) مش متطابقة بين السيرفرين، فمن غير ده الجهاز ممكن يفوّت صفوف.
        if (c.syncBase !== BASE) {
            c.syncBase = BASE;
            c.lastSeq = 0;
            c.firstPullDone = false;
            await saveCfg(c);
            c = await cfg();
        }
        busy = true;
        try {
            await migrateOnce();
            const p = await pushOnce();
            // اتجاهين أوتوماتيك: بنرفع وبعدين بننزّل.
            // أول نزول على جهاز فيه بيانات بيكون "إضافة بس" — مش بيستبدل أي صف محلي.
            const firstPull = !c.firstPullDone;
            const q = await pullOnce(firstPull ? { noOverwrite: true } : null);
            if (firstPull) {
                try { if (Repo.purgeSeedRows) await Repo.purgeSeedRows(); } catch (e) { /* مش حرج */ }
                const cc = await cfg();
                cc.firstPullDone = true;
                await saveCfg(cc);
            }
            const c2 = await cfg();
            c2.lastSyncAt = new Date().toISOString();
            await saveCfg(c2);
            lastError = null;
            updatePill('synced', c2.lastSyncAt);
            const allConflicts = (p.conflicts || []).concat(q.conflicts || []);
            if (allConflicts.length) await logConflicts(allConflicts);
            if (allConflicts.length && typeof global.LuccaApp !== 'undefined') {
                global.LuccaApp.onSyncConflict && global.LuccaApp.onSyncConflict(allConflicts);
            }
            if (q.pulled > 0 && global.LuccaApp?.onSyncApplied) {
                try { await global.LuccaApp.onSyncApplied(); } catch (e) { console.error('sync_view_refresh', e); }
            }
            return { pushed: p.pushed, pulled: q.pulled };
        } catch (e) {
            lastError = String(e.message || e);
            updatePill('error', lastError);
            return { error: lastError };
        } finally {
            busy = false;
        }
    }

    function updatePill(state, detail) {
        const pill = document.getElementById('syncPill');
        if (!pill) return;
        if (state === 'synced') {
            pill.textContent = 'متزامن ✓';
            pill.title = 'آخر مزامنة: ' + global.LuccaFormat.time(detail);
            pill.dataset.state = 'ok';
        } else if (state === 'error') {
            pill.textContent = 'مزامنة معلّقة';
            pill.title = detail || '';
            pill.dataset.state = 'err';
        } else if (state === 'offline') {
            pill.textContent = 'أوفلاين';
            pill.dataset.state = 'off';
        }
    }

    /**
     * استعادة كل البيانات من السحابة على الجهاز الحالي.
     * بتقرا من أول تغيير (since=0) وبتطبّق كل حاجة — مش بس الجديد.
     * بتتحل بيها حالة "البيانات مش موجودة" لما الداتا المحلية تضيع
     * (تنضيف المتصفح، جهاز جديد، تغيير اللينك) والسحابة فيها الأصل.
     */
    async function restoreAll() {
        const c = await cfg();
        if (!c) throw new Error('الجهاز مش مربوط بالسحابة');
        if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('مفيش نت');
        let since = 0;
        let applied = 0;
        let received = 0;
        for (let page = 0; page < 50; page += 1) {
            const res = await call('/pull?since=' + since);
            const rows = res.changes || [];
            for (const ch of rows) {
                let payload = null;
                try { payload = JSON.parse(ch.payload); } catch (e) { continue; }
                if (!payload || !payload.id) continue;
                if (ch.entity === 'payments' && Repo.hasEquivalentPayment && await Repo.hasEquivalentPayment(payload)) continue;
                const r = await Repo.applyRemote(ch.entity, payload, ch.op);
                if (r && r.applied) applied += 1;
            }
            received += rows.length;
            if (rows.length) since = rows[rows.length - 1].seq;
            if (rows.length < 1000) break;
        }
        // بعد استعادة كاملة، آخر seq بقى هو اللي السحابة وصلت له فعلاً
        c.lastSeq = since;
        await saveCfg(c);
        return { applied: applied, received: received };
    }

    // ---------- الربط الآمن (نسخة احتياطية ← ربط ← رفع بس) ----------
    async function logConflicts(rows) {
        try {
            const prev = (await Repo.getSetting('syncConflicts', [])) || [];
            const stamped = rows.map((r) => Object.assign({ at: new Date().toISOString() }, r));
            const next = stamped.concat(prev).slice(0, 50);
            await Repo.setSetting('syncConflicts', next);
        } catch (e) { /* السجل مش حرج */ }
    }

    async function conflictLog() { return (await Repo.getSetting('syncConflicts', [])) || []; }

    /** حالة المزامنة للعرض: مربوط ولا لأ، وكام صف مستني. */
    async function status() {
        const c = await cfg();
        let pending = 0;
        try { pending = (await Repo.pendingOutbox(100000)).length; } catch (e) { pending = 0; }
        return {
            connected: !!c,
            restaurantName: c ? c.restaurantName : '',
            restaurantCode: c ? c.restaurantCode : '',
            lastSyncAt: c ? c.lastSyncAt : null,
            pullEnabled: true,
            firstPullDone: c ? c.firstPullDone === true : false,
            pending: pending,
            lastError: lastError,
            busy: busy
        };
    }

    /**
     * ربط الجهاز بالسحابة. بيرجع بعد ما الجلسة تتفتح.
     * pullEnabled = false دايمًا هنا: أول مزامنة رفع بس.
     */
    async function connect(creds) {
        if (await cfg()) return { already: true };
        const data = await join(creds);
        const c = await cfg();
        c.pullEnabled = true;          // اتجاهين أوتوماتيك من أول لحظة
        c.firstPullDone = false;       // أول نزول = إضافة بس (حماية لبيانات الجهاز)
        // جهاز دخل على محل شغال: اللي عنده منيو افتراضي مش بيانات المحل،
        // فمش بيرفع حاجة. الرفع بيفضل للحاجات اللي بتتعمل عليه بعد كده.
        c.migrated = true;
        c.connectedAt = new Date().toISOString();
        await saveCfg(c);
        return data;
    }

    /** رفع كل اللي على الجهاز — دفعات لحد ما الطابور يفضى. */
    async function uploadAll() {
        if (!(await cfg())) throw new Error('الجهاز مش مربوط بالسحابة');
        await migrateOnce();
        let pushed = 0;
        for (let i = 0; i < 40; i += 1) {
            const r = await pushOnce();
            pushed += r.pushed || 0;
            if (!r.pushed) break;
        }
        const c = await cfg();
        c.lastSyncAt = new Date().toISOString();
        await saveCfg(c);
        return { pushed: pushed };
    }

    /** تفعيل نزول بيانات السحابة — خطوة منفصلة بيدوسها المدير. */
    /** متبقية للتوافق: النزول بقى أوتوماتيك، فدي مجرد مزامنة فورية. */
    async function enablePull() {
        if (!(await cfg())) throw new Error('الجهاز مش مربوط بالسحابة');
        return syncNow('manual');
    }

    function start() {
        if (timer) clearInterval(timer);
        syncNow('start');
        timer = setInterval(() => syncNow('timer'), 20000);
        global.addEventListener('online', () => syncNow('online'));
    }

    function stop() {
        if (timer) clearInterval(timer);
        timer = null;
    }

    async function devices() { return call('/devices'); }
    async function revoke(deviceId) { return call('/devices/revoke', { deviceId: deviceId }); }
    async function users() { return call('/users'); }

    global.LuccaSync = {
        setup, join, login, setManagerCredentials, syncNow, restoreAll, ai, notifications, markNotificationRead, subscribePush, start, stop, devices, revoke, users,
        connect, uploadAll, enablePull, status, conflictLog,
        config: cfg, updatePill,
        _sign: hmac,   // للاختبارات: نفس دالة التوقيع المستخدمة في كل طلب
        state: () => ({ busy: busy, lastError: lastError })
    };
})(window);
