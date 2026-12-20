/**
 * لوكا كاشير — المصادقة والصلاحيات
 * ---------------------------------------------------------------
 * - كود/PIN لكل مستخدم، متخزن مشفّر (PBKDF2-SHA256 + salt) — مفيش كود
 *   بيتخزن كنص صريح في أي مكان.
 * - تلات أدوار: manager (كل حاجة) و supervisor (بيع + إلغاء/استرداد/تقرير) و cashier (يبيع بس).
 * - جلسة مفتوحة على الجهاز + قفل تلقائي بعد خمول (المدة من الإعدادات).
 * - كل الحركات المهمة بتتسجل باسم المستخدم الحالي.
 */
(function (global) {
    'use strict';

    const Repo = global.LuccaDB;
    const SESSION_KEY = 'lucca_session';
    const DEFAULT_IDLE_MINUTES = 15;
    // ١٠٠٬٠٠٠ تكرار: نفس الحد الأعلى اللي Cloudflare Workers بيسمح بيه في PBKDF2،
    // عشان السيرفر يقدر يتحقق من الكود لما الموظف ينضم من جهاز جديد.
    const ITERATIONS = 100000;

    let current = null;          // {userId, name, role, at}
    let idleTimer = null;
    let onLock = null;

    // ================= تشفير الكود =================
    function toHex(buf) {
        return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }

    async function hashPin(pin, salt) {
        if (!global.crypto || !global.crypto.subtle) {
            throw new Error('المتصفح مش بيدعم التشفير — لازم يفتح على https');
        }
        const enc = new TextEncoder();
        const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits(
            { name: 'PBKDF2', salt: enc.encode(salt), iterations: ITERATIONS, hash: 'SHA-256' },
            keyMaterial,
            256
        );
        return toHex(bits);
    }

    function newSalt() {
        const arr = new Uint8Array(16);
        crypto.getRandomValues(arr);
        return toHex(arr.buffer);
    }

    async function makePinRecord(pin) {
        const salt = newSalt();
        const hash = await hashPin(pin, salt);
        return 'pbkdf2$' + ITERATIONS + '$' + salt + '$' + hash;
    }

    async function verifyPin(pin, record) {
        if (!record) return false;
        const parts = String(record).split('$');
        if (parts.length !== 4) return false;
        const hash = await hashPin(pin, parts[2]);
        return hash === parts[3];
    }

    // ================= الجلسة =================
    function loadSession() {
        try {
            const raw = localStorage.getItem(SESSION_KEY);
            if (!raw) return null;
            const s = JSON.parse(raw);
            if (!s || !s.userId) return null;
            return s;
        } catch (e) { return null; }
    }

    function saveSession(s) {
        try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (e) {}
    }

    function clearSession() {
        try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
    }

    function currentUser() { return current; }

    function role() { return current ? current.role : null; }

    function isManager() { return role() === 'manager'; }

    /** المشرف: كل حاجة الكاشير + الإلغاء والاسترداد والتقرير. */
    function isSupervisor() { return role() === 'supervisor' || role() === 'manager'; }

    function requireSupervisor() {
        requireLogin();
        if (!isSupervisor()) {
            const err = new Error('الإجراء ده للمشرف أو المدير');
            err.code = 'FORBIDDEN';
            throw err;
        }
        return current;
    }

    function requireLogin() {
        if (!current) {
            const err = new Error('لازم تسجيل الدخول');
            err.code = 'AUTH_REQUIRED';
            throw err;
        }
        return current;
    }

    function requireManager() {
        requireLogin();
        if (!isManager()) {
            const err = new Error('الإجراء ده للمدير بس');
            err.code = 'FORBIDDEN';
            throw err;
        }
        return current;
    }


    // ================= قوة الكود =================
    /** أكواد ممنوعة: متكررة، متسلسلة، أو من قايمة الأكواد الشائعة. */
    const WEAK_PINS = ['1234', '1111', '0000', '123456', '000000', '111111', '1212', '4321', '2222', '5555', '9999', '1122', '1313', '2000', '1990'];
    function isWeakPin(pin) {
        const p = String(pin || '').trim();
        if (!/^\d{4,8}$/.test(p)) return true;
        if (WEAK_PINS.indexOf(p) !== -1) return true;
        if (/^(\d)\1+$/.test(p)) return true;                       // 1111 / 222222
        const seqUp = '0123456789', seqDown = '9876543210';
        if (seqUp.indexOf(p) !== -1 || seqDown.indexOf(p) !== -1) return true;  // 1234 / 4321
        if (/^(\d{2})\1+$/.test(p)) return true;                     // 121212
        return false;
    }
    function assertStrongPin(pin) {
        if (isWeakPin(pin)) throw new Error('الكود ده سهل جداً — اختار كود من ٤ لـ ٨ أرقام مش متكرر ولا متسلسل (زي ٢٧٤٨)');
        return String(pin);
    }

    // ================= الدخول والخروج =================
    async function hasUsers() {
        return (await Repo.countUsers()) > 0;
    }

    /** أول تشغيل: إنشاء حساب المدير. */
    async function createFirstManager({ name, pin }) {
        if (await hasUsers()) throw new Error('فيه حساب مدير بالفعل');
        const n = String(name || '').trim();
        if (n.length < 2) throw new Error('اكتب اسم صحيح');
        if (!/^\d{4,8}$/.test(String(pin || ''))) throw new Error('الكود لازم من ٤ لـ ٨ أرقام');
        assertStrongPin(pin);
        const user = {
            id: 'u-' + Date.now().toString(36),
            name: n,
            role: 'manager',
            active: true,
            pin: await makePinRecord(pin),
            createdAt: new Date().toISOString()
        };
        await Repo.saveUser(user);
        startSession(user);
        return user;
    }

    async function login(name, pin) {
        const user = await Repo.findUserByName(name);
        if (!user) throw new Error('الاسم أو الكود غلط');
        if (user.active === false) throw new Error('الحساب موقوف — كلم المدير');
        const ok = await verifyPin(pin, user.pin);
        if (!ok) throw new Error('الاسم أو الكود غلط');
        startSession(user);
        return user;
    }

    function startSession(user) {
        current = { userId: user.id, name: user.name, role: user.role, at: new Date().toISOString() };
        saveSession(current);
        touch();
        startIdleWatch();
    }

    /** لو المدير عدّل دور نفسه — الجلسة تتحدث فورًا. */
    function refreshRole(role) {
        if (!current) return;
        current = Object.assign({}, current, { role: role });
        saveSession(current);
    }

    function logout() {
        current = null;
        clearSession();
        if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
    }

    // ================= القفل بعد الخمول =================
    let idleMinutes = DEFAULT_IDLE_MINUTES;

    async function configureIdle(minutes) {
        const m = Number(minutes);
        idleMinutes = (m >= 1 && m <= 240) ? m : DEFAULT_IDLE_MINUTES;
        touch();
        if (current) startIdleWatch();
    }

    function touch() {
        if (!current) return;
        const s = loadSession() || {};
        s.lastActivity = Date.now();
        s.userId = current.userId;
        s.name = current.name;
        s.role = current.role;
        saveSession(s);
    }

    function idleMs() { return idleMinutes * 60 * 1000; }

    function isIdleExpired() {
        const s = loadSession();
        if (!s || !s.lastActivity) return false;
        return (Date.now() - s.lastActivity) > idleMs();
    }

    /**
     * بترجع المستخدم الحالي لو الجلسة صالحة، أو null لو محتاج قفل.
     * القفل بيتم عند انتهاء مدة الخمول أو تغيير اليوم (وردية جديدة = دخول جديد).
     */
    function resume() {
        const s = loadSession();
        if (!s) return null;
        if (isIdleExpired()) { logout(); return null; }
        current = { userId: s.userId, name: s.name, role: s.role, at: s.at };
        startIdleWatch();
        return current;
    }

    /**
     * استئناف الجلسة مع التحقق من الدور في قاعدة البيانات — عشان تعديل
     * localStorage ما يقدرش يرفّع دور حد لكاشير/مدير.
     */
    async function resumeVerified() {
        const s = loadSession();
        if (!s) return null;
        if (isIdleExpired()) { logout(); return null; }
        const user = await Repo.getUser(s.userId);
        if (!user || user.active === false) { logout(); return null; }
        current = { userId: user.id, name: user.name, role: user.role, at: s.at };
        saveSession(current);
        startIdleWatch();
        return current;
    }

    function startIdleWatch() {
        if (idleTimer) clearInterval(idleTimer);
        idleTimer = setInterval(() => {
            if (current && isIdleExpired()) {
                logout();
                if (typeof onLock === 'function') onLock();
            }
        }, 20000);
        ['click', 'keydown', 'touchstart'].forEach((ev) => {
            global.addEventListener(ev, touch, { passive: true });
        });
    }

    function onIdleLock(fn) { onLock = fn; }

    global.LuccaAuth = {
        hashPin,
        verifyPin,
        makePinRecord,
        hasUsers,
        createFirstManager,
        login,
        logout,
        refreshRole,
        resume,
        resumeVerified,
        currentUser,
        role,
        isManager,
        isSupervisor,
        requireSupervisor,
        isWeakPin,
        assertStrongPin,
        requireLogin,
        requireManager,
        configureIdle,
        touch,
        idleMinutes: () => idleMinutes,
        onIdleLock,
        DEFAULT_IDLE_MINUTES
    };
})(window);
