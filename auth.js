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

    // ================= كلمة سر المدير =================
    const WEAK_PASSWORDS = ['password', '12345678', '123456789', 'qwertyui', 'admin123', 'iloveyou', '11111111', '00000000', 'lucca123', 'lucca2024'];

    /** باسورد قوي: ٨ حروف على الأقل، فيه حرف وفيه رقم، ومش من الكلمات الشائعة. */
    function isWeakPassword(pw) {
        const p = String(pw || '');
        if (p.length < 8) return true;
        if (!/[A-Za-z\u0600-\u06FF]/.test(p)) return true;
        if (!/[0-9]/.test(p)) return true;
        if (/^(.)\1+$/.test(p)) return true;
        if (WEAK_PASSWORDS.indexOf(p.toLowerCase()) !== -1) return true;
        return false;
    }
    function assertStrongPassword(pw) {
        if (isWeakPassword(pw)) throw new Error('الباسورد ضعيف — ٨ حروف على الأقل وفيه حروف وأرقام (زي: Lucca2026)');
        return String(pw);
    }

    /** يوزر نيم: ٣ حروف على الأقل، حروف إنجليزي/أرقام ونقطة أو شرطة، من غير مسافات. */
    function normalizeUsername(u) { return String(u || '').trim().toLowerCase(); }
    function assertUsername(u) {
        const n = normalizeUsername(u);
        if (!/^[a-z0-9._-]{3,24}$/.test(n)) throw new Error('اليوزر نيم لازم ٣–٢٤ حرف إنجليزي أو أرقام (ممكن . أو -)');
        return n;
    }

    // ================= الدخول والخروج =================
    async function hasUsers() {
        return (await Repo.countUsers()) > 0;
    }

    /** أول تشغيل: إنشاء حساب المدير (يوزر نيم + باسورد). */
    async function createFirstManager({ name, username, password }) {
        if (await hasUsers()) throw new Error('فيه حساب مدير بالفعل');
        const n = String(name || '').trim();
        if (n.length < 2) throw new Error('اكتب اسم صحيح');
        const un = assertUsername(username);
        assertStrongPassword(password);
        const user = {
            id: 'u-' + Date.now().toString(36),
            name: n,
            username: un,
            role: 'manager',
            active: true,
            pin: await makePinRecord(password),
            credential: 'password',
            createdAt: new Date().toISOString()
        };
        await Repo.saveUser(user);
        startSession(user);
        return user;
    }

    /** دخول المدير بيوزر نيم وباسورد. */
    async function loginManager(username, password) {
        const un = normalizeUsername(username);
        const user = await Repo.findUserByUsername(un);
        if (!user) throw new Error('اليوزر أو الباسورد غلط');
        if (user.active === false) throw new Error('الحساب موقوف — كلم المدير');
        if (user.role !== 'manager') throw new Error('اليوزر أو الباسورد غلط');
        const ok = await verifyPin(password, user.pin);
        if (!ok) throw new Error('اليوزر أو الباسورد غلط');
        startSession(user);
        return user;
    }

    /**
     * ترحيل حساب المدير القديم (كود ٤–٨ أرقام) لكلمة سر مرة واحدة،
     * من غير ما يفقد أي بيانات: نفس سجل المستخدم بيتحدّث.
     */
    async function upgradeManagerToPassword({ userId, username, password }) {
        const user = await Repo.getUser(userId);
        if (!user) throw new Error('الحساب مش موجود');
        if (user.role !== 'manager') throw new Error('الحساب ده مش مدير');
        const un = assertUsername(username);
        const other = await Repo.findUserByUsername(un);
        if (other && other.id !== user.id) throw new Error('اليوزر نيم ده مستخدم بالفعل');
        assertStrongPassword(password);
        user.username = un;
        user.pin = await makePinRecord(password);
        user.credential = 'password';
        user.updatedAt = new Date().toISOString();
        await Repo.saveUser(user);
        if (current && current.userId === user.id) startSession(user);
        return user;
    }

    /** محتاج ترحيل؟ (مدير قديم من غير يوزر نيم) */
    async function managerNeedsUpgrade() {
        const users = await Repo.listUsers();
        // أي حساب مدير نشط لسه من غير يوزر نيم محتاج ترحيل
        return users.find((u) => u.role === 'manager' && u.active !== false && !u.username) || null;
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
        loginManager,
        upgradeManagerToPassword,
        managerNeedsUpgrade,
        assertStrongPassword,
        isWeakPassword,
        assertUsername,
        normalizeUsername,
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
