/**
 * لوكا كاشير — منطق الواجهة
 * قاعدة واحدة: مفيش رسالة نجاح قبل ما البيانات تتكتب فعلاً.
 */
(function () {
    'use strict';

    const DB = window.LuccaDB;      // المستودع (Repository) — للقراءة العامة والنسخ
    const S = window.LuccaServices;  // الخدمات — كل قواعد العمل والتحقق هنا
    const A = window.LuccaAuth;      // الدخول والصلاحيات
    const CURRENCY = 'ج.م';
    // نسخة البرنامج — لازم تتطابق مع VERSION في sw.js ومع ?v= في index.html
    const APP_VERSION = '2.23.6';

    const state = {
        tables: [],
        categories: [],
        products: [],
        order: null,
        activeCategory: null,
        search: '',
        pay: { method: null, received: null, orderId: null },
        lastReceipt: null,
        installPrompt: null
    };

    const $ = (sel) => document.querySelector(sel);
    const el = (tag, cls, text) => {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    };
    const F = window.LuccaFormat;
    const money = (n) => F.money(n);

    function displayStamp(value) {
        const outer = el('bdi');
        outer.dir = 'ltr';
        const day = F.day(value), time = F.time(value);
        if (day) outer.append(el('span', 'stamp-part', day));
        if (time) outer.append(day ? ' · ' : '', el('span', 'stamp-part', time));
        return outer;
    }

    /** الوقت اللي فات من فتح الطاولة — زي فوديكس. */
    function elapsed(iso) {
        if (!iso) return '—';
        const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
        if (mins < 60) return mins + ' د';
        return Math.floor(mins / 60) + ' س ' + (mins % 60) + ' د';
    }

    function toast(msg, kind) {
        const t = $('#toast');
        t.textContent = F.digits(msg);
        t.className = 'toast' + (kind ? ' ' + kind : '');
        t.hidden = false;
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { t.hidden = true; }, 3200);
    }

    function showScreen(id) {
        document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
        if (id !== 'screen-order') {
            document.body.classList.remove('order-open');
            const bar = $('#cartBar');
            if (bar) bar.classList.remove('show');
            const pane = document.querySelector('.cart-pane');
            if (pane) pane.classList.remove('mobile-open');
        }
        window.scrollTo({ top: 0 });
    }

    // ================== الطاولات ==================
    async function renderTables() {
        state.tables = await S.tables.list();
        const grid = $('#tablesGrid');
        grid.innerHTML = '';
        state.tables.filter((t) => t.active).forEach((t) => {
            const card = el('button', 'table-card ' + (t.order ? 'busy' : 'free'));
            card.type = 'button';
            card.appendChild(el('div', 'num', F.number(t.number)));
            card.appendChild(el('div', 'zone', t.zone));
            if (t.order) {
                const st = el('div', 'state');
                st.appendChild(el('span', 'dot'));
                st.appendChild(document.createTextNode('مشغولة'));
                card.appendChild(st);
                const totalView = t.order.rollupTotal != null ? t.order.rollupTotal : (t.order.total || 0);
                const paidView = t.order.rollupPaid != null ? t.order.rollupPaid : (t.order.paidTotal || 0);
                const remaining = Math.max(0, Math.round((totalView - paidView) * 100) / 100);
                card.appendChild(el('div', 'amount', money(remaining)));
                if (t.order.subCount) {
                    card.appendChild(el('div', 'partial-badge', F.number(t.order.subCount) + ' أوردر فرعي' + (t.order.subsOpen ? (' · ' + F.number(t.order.subsOpen) + ' مفتوح') : '')));
                }
                if (paidView > 0) {
                    card.appendChild(el('div', 'partial-badge', 'مدفوع ' + money(paidView) + ' · ' + F.number(t.order.paymentCount || 1) + ' دفعة'));
                }
                const tm = el('div', 'timer', 'من ' + elapsed(t.order.openedAt));
                tm.dataset.open = t.order.openedAt;
                card.appendChild(tm);
            } else {
                const st = el('div', 'state');
                st.appendChild(el('span', 'dot'));
                st.appendChild(document.createTextNode('متاحة'));
                card.appendChild(st);
            }
            card.onclick = () => openTable(t);
            grid.appendChild(card);
        });

        // مؤشرات سريعة فوق الشبكة
        try {
            const d = await S.order.dashboard();
            if ($('#kpiBusy')) $('#kpiBusy').textContent = String(d.busy);
            if ($('#kpiOpenTotal')) $('#kpiOpenTotal').textContent = money(d.openTotal);
            if ($('#kpiToday')) $('#kpiToday').textContent = String(d.todayInvoices);
        } catch (e) { /* مش مؤثر */ }

        const open = await S.order.recent(50);
        const floating = open.filter((o) => o.status === 'open' && o.tableId == null);
        const wrap = $('#openOrdersWrap');
        const list = $('#openOrders');
        list.innerHTML = '';
        if (!floating.length) {
            wrap.hidden = true;
        } else {
            wrap.hidden = false;
            floating.forEach((o) => {
                const c = el('button', 'open-order-card');
                c.type = 'button';
                c.appendChild(el('div', null, (o.type === 'delivery' ? '🛵 دليفري' : '🛵 تيك أواي') + ' — ' + o.orderNumber));
                c.appendChild(el('div', 'muted', money(o.total)));
                c.onclick = () => loadOrder(o.id);
                list.appendChild(c);
            });
        }
        await refreshPills();
    }

    async function openTable(t) {
        if (t.order) return loadOrder(t.order.id);
        const order = await S.order.openForTable(t.id);
        await loadOrder(order.id);
    }

    async function openType(type) {
        const order = await S.order.openForType(type);
        await loadOrder(order.id);
    }

    async function loadOrder(orderId) {
        const order = await S.order.get(orderId);
        if (!order) { toast('الطلب غير موجود', 'error'); return; }
        if (order.status !== 'open') { toast('الطلب مش مفتوح للتحصيل', 'error'); await renderTables(); return; }
        state.order = order;
        state.activeCategory = state.activeCategory || (state.categories[0] && state.categories[0].id);
        setTimeout(() => { renderLoyalty(); }, 0);
        const baseTitle = order.tableId != null ? ('طاولة ' + order.tableId) : (order.type === 'delivery' ? 'دليفري' : 'تيك أواي');
        $('#orderTitle').textContent = order.parentId ? (baseTitle + ' · ' + (order.label || 'فرعي')) : baseTitle;
        $('#cartTable').textContent = order.orderNumber;
        state.discountDirty = false;
        renderProducts();
        renderPopular();
        renderCart();
        await renderSubOrders(order);
        document.body.classList.add('order-open');
        const bar = $('#cartBar');
        if (bar) bar.classList.add('show');
        showScreen('screen-order');
    }


    /** صندوق الأوردرات الفرعية: كل فرعي بإجماليه وحالته، والطاولة بتتجمع منهم. */
    async function renderSubOrders(order) {
        const box = $('#subOrdersBox');
        if (!box) return;
        if (!order || (order.type !== 'dine-in' && order.tableId == null)) { box.hidden = true; return; }
        const masterId = order.parentId || order.id;
        let r;
        try { r = await S.order.rollup(masterId); } catch (e) { box.hidden = true; return; }
        if (!r) { box.hidden = true; return; }
        box.hidden = false;
        $('#subOrdersTotal').textContent = 'إجمالي الطاولة ' + money(r.grandTotal) + (r.openSubs ? (' · ' + F.number(r.openSubs) + ' مفتوح') : '');
        const list = $('#subOrdersList');
        list.textContent = '';
        const ownRow = el('div', 'sub-row' + (order.parentId ? '' : ' active'));
        ownRow.appendChild(el('span', 'strong', 'الأساسي ' + (r.parentNumber || '')));
        ownRow.appendChild(el('span', 'muted', money(r.ownTotal) + (r.ownPaid > 0 ? (' · مدفوع ' + money(r.ownPaid)) : '')));
        ownRow.onclick = () => loadOrder(masterId);
        list.appendChild(ownRow);
        (r.subs || []).forEach((sub) => {
            const row = el('div', 'sub-row' + (sub.id === order.id ? ' active' : ''));
            row.appendChild(el('span', 'strong', sub.label || sub.orderNumber));
            const state = sub.status === 'open'
                ? (sub.paidTotal > 0 ? ('مدفوع ' + money(sub.paidTotal) + ' · متبقي ' + money(sub.remaining)) : 'مفتوح')
                : (sub.status === 'settled' ? 'مدفوع' : sub.status === 'refunded' ? 'مسترجع' : sub.status);
            row.appendChild(el('span', sub.status === 'open' ? 'muted' : 'ok', money(sub.total) + ' · ' + state));
            row.onclick = () => loadOrder(sub.id);
            list.appendChild(row);
        });
        const addBtn = $('#btnAddSubOrder');
        if (addBtn) addBtn.hidden = !!order.parentId || order.status !== 'open';
    }

    // ================== المنيو ==================
    function renderCategories() {
        const wrap = $('#catTabs');
        wrap.innerHTML = '';
        state.categories.forEach((c) => {
            const b = el('button', 'cat-tab' + (state.activeCategory === c.id ? ' active' : ''));
            b.type = 'button';
            b.title = c.title;
            b.appendChild(el('span', 'cat-icon', c.icon || '•'));
            b.appendChild(el('span', 'cat-name', c.title));
            b.onclick = () => {
                state.activeCategory = c.id;
                state.search = '';
                const sb = $('#searchBox');
                if (sb) sb.value = '';
                renderCategories();
                renderProducts();
                const grid = $('#productsGrid');
                if (grid) grid.scrollTop = 0;
                window.scrollTo({ top: 0, behavior: 'smooth' });
            };
            wrap.appendChild(b);
        });
    }

    function renderProducts() {
        const grid = $('#productsGrid');
        grid.innerHTML = '';
        const q = state.search.trim();
        let list = state.products.filter((p) => p.active !== false);
        if (q) {
            const nq = S.text.normalize(q);
            list = list.filter((p) => S.text.normalize(p.name).indexOf(nq) !== -1 || (p.badge && S.text.normalize(p.badge) === nq));
        }
        else list = list.filter((p) => p.categoryId === state.activeCategory);

        if (!list.length) {
            grid.appendChild(el('p', 'muted', 'مفيش أصناف مطابقة'));
            return;
        }
        list.forEach((p) => {
            const b = el('button', 'product');
            b.type = 'button';
            b.dataset.pid = p.id;
            b.appendChild(el('div', 'pname', p.name));
            if (p.badge) b.appendChild(el('div', 'pbadge', p.badge === 'popular' ? 'مطلوب' : p.badge === 'new' ? 'جديد' : 'مميز'));
            b.appendChild(el('div', 'pprice', money(p.price)));
            b.onclick = () => addToCart(p);
            grid.appendChild(b);
        });
    }

    async function renderPopular() {
        const row = $('#popularRow');
        if (!row) return;
        row.innerHTML = '';
        let top = [];
        try { top = await S.order.popular(8); } catch (e) { top = []; }
        if (!top.length) { row.style.display = 'none'; return; }
        row.style.display = 'flex';
        const label = el('span', 'muted', 'الأكثر مبيعاً:');
        label.style.cssText = 'align-self:center;white-space:nowrap;font-weight:700;padding-left:4px;';
        row.appendChild(label);
        top.forEach((t) => {
            const product = state.products.find((p) => p.id === t.productId);
            if (!product || product.active === false) return;
            const chip = el('button', 'chip');
            chip.type = 'button';
            chip.appendChild(document.createTextNode(product.name));
            chip.appendChild(el('span', 'cprice', money(product.price)));
            chip.onclick = () => addToCart(product);
            row.appendChild(chip);
        });
    }

    async function addToCart(product) {
        if (!state.order) return;
        try {
            if (product.origins && product.origins.length) {
                // اختيار الحشوة/المصدر جوه الكارت نفسه — من غير نافذة زيادة
                showInlineOrigins(product);
                return;
            }
            state.order = await S.order.addProduct(state.order.id, product, null);
            renderCart();
        } catch (e) {
            toast(e.message || 'تعذر إضافة الصنف', 'error');
        }
    }

    /** بتفتح شرايط الاختيار جوه كارت الصنف نفسه (ضغطة واحدة زيادة، بدون مودال). */
    function showInlineOrigins(product) {
        const card = [...document.querySelectorAll('.product')].find((c) => c.dataset.pid === product.id);
        if (!card) return;
        const existing = card.querySelector('.origin-inline');
        if (existing) { existing.remove(); return; }
        document.querySelectorAll('.origin-inline').forEach((n) => n.remove());
        const box = el('div', 'origin-inline');
        (product.origins || []).forEach((o) => {
            const name = typeof o === 'string' ? o : o.name;
            const price = (typeof o === 'object' && o.price != null) ? o.price : product.price;
            const b = el('button', null, name + ' · ' + money(price));
            b.type = 'button';
            b.onclick = async (ev) => {
                ev.stopPropagation();
                try {
                    state.order = await S.order.addProduct(state.order.id, product, { name: name, price: price });
                    box.remove();
                    renderCart();
                } catch (e) { toast(e.message, 'error'); }
            };
            box.appendChild(b);
        });
        card.appendChild(box);
    }

    function pickOrigin(product) {
        return new Promise((resolve) => {
            const modal = el('div', 'modal');
            const card = el('div', 'modal-card');
            card.appendChild(el('h2', null, 'اختيار — ' + product.name));
            const grid = el('div', 'pay-methods');
            product.origins.forEach((o) => {
                const name = typeof o === 'string' ? o : o.name;
                const price = (typeof o === 'object' && o.price != null) ? o.price : product.price;
                const b = el('button', 'btn pay-method', name + ' · ' + money(price));
                b.type = 'button';
                b.onclick = () => { document.body.removeChild(modal); resolve({ name: name, price: price }); };
                grid.appendChild(b);
            });
            card.appendChild(grid);
            const cancel = el('button', 'btn ghost', 'رجوع');
            cancel.type = 'button';
            cancel.style.marginTop = '14px';
            cancel.onclick = () => { document.body.removeChild(modal); resolve(null); };
            card.appendChild(cancel);
            modal.appendChild(card);
            document.body.appendChild(modal);
        });
    }

    // ================== السلة ==================

    // ================= برنامج الولاء في شاشة الطلب =================
    async function renderLoyalty() {
        const box = $('#loyaltyBox');
        if (!box || !state.order) return;
        const phoneInput = $('#loyaltyPhone');
        const stateEl = $('#loyaltyState');
        const freeBox = $('#loyaltyFree');
        const order = state.order;
        if (document.activeElement !== phoneInput) phoneInput.value = order.customerPhone || '';
        if (!order.customerPhone) {
            stateEl.textContent = 'مفيش رقم';
            freeBox.hidden = true;
            return;
        }
        const st = await S.loyalty.status(order.customerPhone);
        if (!st.valid) { stateEl.textContent = 'رقم غلط'; freeBox.hidden = true; return; }
        stateEl.textContent = st.stamps + '/' + (st.target - 1) + ' ختم';
        if (st.free && !order.freeRedeemedAt) {
            freeBox.hidden = false;
            const sel = $('#loyaltyFreeItem');
            const items = order.items || [];
            sel.innerHTML = '';
            (items || []).forEach((it) => {
                const o = document.createElement('option');
                o.value = it.id;
                o.dataset.price = it.price;
                o.dataset.name = it.name;
                o.textContent = it.name + ' — ' + money(it.price);
                sel.appendChild(o);
            });
        } else {
            freeBox.hidden = true;
        }
    }

    async function applyLoyaltyFree() {
        try {
            if (!state.order) return;
            const sel = $('#loyaltyFreeItem');
            const opt = sel && sel.selectedOptions && sel.selectedOptions[0];
            if (!opt) { toast('اختار الصنف المجاني', 'error'); return; }
            const price = Number(opt.dataset.price || 0);
            await S.loyalty.redeem(state.order.id, opt.value);
            const di = $('#discountInput');
            if (di) {
                di.value = String(price);
                di.dispatchEvent(new Event('input', { bubbles: true }));
            }
            state.order = await DB.getOrder(state.order.id);
            toast('اتحسب "' + opt.dataset.name + '" مجانًا 🎁', 'ok');
            renderCart();
            await renderLoyalty();
        } catch (e) { toast(e.message || 'تعذر تطبيق المجاني', 'error'); }
    }

    function renderCart() {
        const wrap = $('#cartItems');
        wrap.innerHTML = '';
        const order = state.order;
        if (!order) return;
        const items = order.items || [];
        $('#cartCount').textContent = items.reduce((s, i) => s + i.qty, 0) + ' صنف';
        $('#cartSubtotal').textContent = money(order.subtotal);
        $('#cartTotal').textContent = money(order.total);
        renderDiscountControls(order);
        const barCount = $('#cartBarCount');
        const barTotal = $('#cartBarTotal');
        if (barCount) barCount.textContent = items.reduce((s2, i) => s2 + i.qty, 0) + ' صنف';
        if (barTotal) barTotal.textContent = money(Math.max(0, (order.total || 0) - (order.paidTotal || 0)));
        const paidBox = $('#cartPaidLine');
        if (paidBox) {
            if (order.paidTotal > 0) {
                paidBox.hidden = false;
                paidBox.textContent = 'مدفوع ' + money(order.paidTotal) + ' من ' + money(order.total) + ' · متبقي ' + money(Math.max(0, order.total - order.paidTotal));
            } else {
                paidBox.hidden = true;
            }
        }

        if (!items.length) {
            wrap.appendChild(el('div', 'cart-empty', 'لسه مفيش أصناف — دوس على صنف من المنيو.'));
            return;
        }
        items.forEach((it) => {
            const row = el('div', 'cart-item');
            const left = el('div');
            left.appendChild(el('div', 'name', it.name));
            const line = Math.round((Number(it.price) || 0) * (Number(it.qty) || 0) * 100) / 100;
            const itemDisc = Math.min(Number(it.discount) || 0, line);
            const priceText = money(it.price) + ' × ' + it.qty + (itemDisc > 0 ? (' − خصم ' + money(itemDisc)) : '');
            left.appendChild(el('div', 'price', priceText));
            const discBtn = el('button', 'item-discount', it.discountValue ? ('٪ ' + F.number(it.discountValue) + (it.discountType === 'percent' ? '٪' : '')) : '٪ خصم');
            discBtn.type = 'button';
            discBtn.onclick = () => openItemDiscount(it);
            left.appendChild(discBtn);
            const qty = el('div', 'qty');
            const minus = el('button', null, '−');
            minus.type = 'button';
            minus.onclick = async () => {
                try { state.order = await DB.getOrder(order.id); } catch (e) {}
                state.order = await S.order.changeQty(order.id, it.id, -1).then(() => DB.getOrder(order.id));
                renderCart();
            };
            const plus = el('button', null, '+');
            plus.type = 'button';
            plus.onclick = async () => {
                state.order = await S.order.changeQty(order.id, it.id, +1).then(() => DB.getOrder(order.id));
                renderCart();
            };
            qty.appendChild(minus);
            qty.appendChild(el('span', null, String(it.qty)));
            qty.appendChild(plus);
            row.appendChild(left);
            row.appendChild(qty);
            wrap.appendChild(row);
        });
    }

    // ================== الخصم ==================
    function discountUnitLabel(type) { return type === 'percent' ? '٪' : 'ج.م'; }

    function renderDiscountControls(order) {
        const input = $('#discountInput');
        const unit = $('#discountUnit');
        if (!input || !unit) return;
        const type = order.discountType === 'percent' ? 'percent' : 'amount';
        if (document.activeElement !== input) {
            input.value = String(order.discountValue != null ? order.discountValue : (order.discount || 0));
        }
        unit.textContent = discountUnitLabel(type);
        unit.classList.toggle('percent', type === 'percent');
        const hint = $('#discountHint');
        if (!hint) return;
        const parts = [];
        if (type === 'percent' && Number(order.discount) > 0) parts.push('الخصم = ' + money(order.discount));
        if (Number(order.itemDiscount) > 0) parts.push('خصم الأصناف ' + money(order.itemDiscount));
        if (Number(order.grossSubtotal || 0) > Number(order.subtotal || 0)) parts.push('قبل خصم الأصناف ' + money(order.grossSubtotal));
        hint.hidden = !parts.length;
        hint.textContent = parts.join(' · ');
    }

    let discountTimer = null;
    let discountChain = Promise.resolve();

    /** يطبّق الخصم المكتوب فورًا (مع تأخير بسيط) وبيرجع وعد يخلص لما الحفظ يخلص. */
    function applyDiscountNow() {
        if (!state.order) return Promise.resolve();
        const raw = S.num.parse($('#discountInput').value || 0) || 0;
        const type = state.order.discountType === 'percent' ? 'percent' : 'amount';
        discountChain = discountChain.then(async () => {
            try {
                await S.order.setDiscount(state.order.id, { type: type, value: raw });
                state.order = await DB.getOrder(state.order.id);
                renderCart();
            } catch (err) {
                toast(err.message || 'الخصم مش صالح', 'error');
                const fresh = await DB.getOrder(state.order.id);
                state.order = fresh;
                renderCart();
            }
        });
        return discountChain;
    }

    function scheduleDiscount() {
        clearTimeout(discountTimer);
        discountTimer = setTimeout(() => { applyDiscountNow(); }, 350);
    }

    async function flushDiscount() {
        clearTimeout(discountTimer);
        if (state.discountDirty) {
            state.discountDirty = false;
            await applyDiscountNow();
        }
        await discountChain;
    }

    function toggleDiscountUnit() {
        if (!state.order) return;
        const next = state.order.discountType === 'percent' ? 'amount' : 'percent';
        state.order = Object.assign({}, state.order, { discountType: next });
        renderDiscountControls(state.order);
        state.discountDirty = true;
        scheduleDiscount();
    }

    // ================== خصم الصنف ==================
    function openItemDiscount(item) {
        if (!state.order) return;
        state.itemDiscount = {
            itemId: item.id,
            type: item.discountType === 'percent' ? 'percent' : 'amount',
            value: Number(item.discountValue != null ? item.discountValue : (item.discount || 0)) || 0
        };
        const line = Math.round((Number(item.price) || 0) * (Number(item.qty) || 0) * 100) / 100;
        $('#itemDiscountName').textContent = item.name + ' · ' + money(line);
        $('#itemDiscountInput').value = String(state.itemDiscount.value);
        $('#itemDiscountUnit').textContent = discountUnitLabel(state.itemDiscount.type);
        $('#itemDiscountHint').textContent = '';
        $('#itemDiscountModal').hidden = false;
    }

    function itemDiscountHintText() {
        const st = state.itemDiscount;
        if (!st) return '';
        const order = state.order;
        const item = order && (order.items || []).find((x) => x.id === st.itemId);
        if (!item) return '';
        const line = Math.round((Number(item.price) || 0) * (Number(item.qty) || 0) * 100) / 100;
        const raw = st.type === 'percent' ? (line * Math.min(st.value, 100)) / 100 : st.value;
        const amount = Math.round(Math.min(Math.max(0, raw), line) * 100) / 100;
        return 'الخصم = ' + money(amount) + ' · بعد الخصم ' + money(Math.round((line - amount) * 100) / 100);
    }

    async function saveItemDiscount(value) {
        const st = state.itemDiscount;
        if (!st || !state.order) return;
        try {
            await S.order.setItemDiscount(state.order.id, st.itemId, { type: st.type, value: value });
            state.order = await DB.getOrder(state.order.id);
            renderCart();
            $('#itemDiscountModal').hidden = true;
            toast('تم تطبيق خصم الصنف', 'ok');
        } catch (err) { toast(err.message || 'الخصم مش صالح', 'error'); }
    }

    // ================== الدفع ==================
    function payRemaining() {
        const o = state.order;
        if (!o) return 0;
        return Math.max(0, Math.round(((o.total || 0) - (o.paidTotal || 0)) * 100) / 100);
    }

    async function openPay() {
        await flushDiscount();
        const order = state.order;
        if (!order) return;
        if (!(order.items || []).length) { toast('ضيف أصناف الأول', 'error'); return; }
        const remaining = payRemaining();
        state.pay = { method: null, received: null, orderId: order.id, amount: remaining, receivedTouched: false };
        $('#payTotal').textContent = money(order.total);
        const paidLine = $('#payPaidLine');
        if (order.paidTotal > 0) {
            paidLine.hidden = false;
            paidLine.textContent = 'مدفوع قبل كده: ' + money(order.paidTotal) + ' · المتبقي: ' + money(remaining);
        } else {
            paidLine.hidden = true;
        }
        $('#payAmount').value = String(remaining);
        $('#payAmount').disabled = !(remaining > 0);
        $('#payRemaining').textContent = remaining > 0
            ? ('المتبقي بعد الدفعة: ' + money(remaining))
            : 'الإجمالي صفر (خصم كامل) — هيتقفل من غير تحصيل';
        $('#cashRow').hidden = true;
        $('#cashReceived').value = '';
        $('#changeDue').textContent = 'الباقي: 0 ' + CURRENCY;
        $('#payConfirm').disabled = true;
        $('#payConfirm').textContent = 'تأكيد الدفع';
        $('#payHint').textContent = 'اختار طريقة الدفع الأول.';
        document.querySelectorAll('#payModal .pay-method').forEach((b) => b.classList.remove('active'));
        $('#payModal').hidden = false;
    }

    /** يعيد حساب المتبقي وزرار التأكيد حسب المبلغ المدفوع. */
    function updatePayAmount() {
        const remaining = payRemaining();
        const amount = S.num.parse($('#payAmount').value || 0);
        const applied = Math.min(Math.max(0, amount), remaining);
        const rest = Math.max(0, Math.round((remaining - applied) * 100) / 100);
        state.pay.amount = amount;
        $('#payRemaining').textContent = rest > 0
            ? ('دفعة جزئية — المتبقي على الطاولة: ' + money(rest))
            : ('الطلب هيتقفل — الإجمالي: ' + money(state.order.total));
        $('#payRemaining').className = 'pay-note';
        const btn = $('#payConfirm');
        if (state.pay.method) {
            const freeOrder = remaining <= 0 && Number(state.order.total || 0) <= 0;
            btn.textContent = freeOrder ? 'تقفيل الطلب (خصم كامل)' : (rest > 0 ? 'تسجيل دفعة جزئية' : 'تأكيد الدفع');
            btn.disabled = !(amount > 0) && !freeOrder;
        }
        if (state.pay.method === 'cash') {
            if (!state.pay.receivedTouched) {
                $('#cashReceived').value = String(amount);
            }
            updateChange();
        }
    }

    function chooseMethod(method) {
        state.pay.method = method;
        document.querySelectorAll('#payModal .pay-method').forEach((b) => b.classList.toggle('active', b.dataset.method === method));
        const cash = method === 'cash';
        $('#cashRow').hidden = !cash;
        $('#payConfirm').disabled = false;
        $('#payHint').textContent = cash ? 'اكتب المبلغ المستلم (أو سيب زي ما هو لو بالمظبوط).' : 'اضغط تأكيد الدفع لتسجيل الدفعة.';
        updatePayAmount();
        if (cash) {
            const amount = S.num.parse($('#payAmount').value || 0);
            $('#cashReceived').value = String(amount);
            state.pay.receivedTouched = false;
            updateChange();
            $('#cashReceived').focus();
        }
    }

    function updateChange() {
        const amount = state.pay && state.pay.amount != null ? state.pay.amount : payRemaining();
        const rec = S.num.parse($('#cashReceived').value || 0);
        const change = Math.max(0, rec - amount);
        $('#changeDue').textContent = 'الباقي: ' + money(change);
        state.pay.received = rec;
    }

    async function confirmPay() {
        if (!state.pay) return;
        const { method, orderId } = state.pay;
        if (!method || !orderId) return;
        const btn = $('#payConfirm');
        btn.disabled = true;
        btn.textContent = 'جاري التسجيل…';
        try {
            const freeOrder = payRemaining() <= 0 && Number(state.order && state.order.total || 0) <= 0;
            const amount = freeOrder ? 0 : S.num.parse($('#payAmount').value || 0);
            const received = (method === 'cash' && !freeOrder) ? S.num.parse($('#cashReceived').value || amount) : null;
            const result = await S.order.pay(orderId, method, amount, received);
            if (result.settled) { try { await S.loyalty.onSettled(orderId); } catch (e) { /* مش حرج */ } }
            if (!result.settled) {
                // دفعة جزئية: إيصال بالمدفوع والمتبقي، والطلب بيفضل مفتوح
                $('#payModal').hidden = true;
                state.order = await DB.getOrder(orderId);
                state.lastReceipt = result;
                showReceipt(result);
                renderCart();
                await renderTables();
                toast('تم تسجيل دفعة ' + money(result.payment.amount) + ' — المتبقي ' + money(result.remaining), 'ok');
                return;
            }
            // الفلوس مسجلة دلوقتي فعلاً (المعاملة خلصت) — بعد كده بس نعرض الفاتورة.
            $('#payModal').hidden = true;
            state.lastReceipt = result;
            showReceipt(result);
            state.order = null;
            state.printerWidth = await S.settings.get('printerWidth', 80);
            await initPrinter();

            await renderTables();
            const ch = Number(result.change || result.payment && result.payment.change || 0);
            toast(ch > 0 ? ('تم تسجيل الدفع ✓ — الباقي للعميل: ' + money(ch)) : 'تم تسجيل الدفع ✓', 'ok');
            // تنبيه لو مكوّن خلص أو قرب يخلص بعد خصم مكوّنات الأصناف
            try {
                const low = await S.inventory.lowStock();
                if (low.length) {
                    const names = low.slice(0, 3).map((i) => i.name + ' (' + i.stock + ' ' + i.unit + ')').join('، ');
                    setTimeout(() => toast('⚠️ مخزون قرب يخلص: ' + names, 'error'), 1600);
                }
            } catch (err) { /* التنبيه مش حرج */ }
        } catch (e) {
            toast('ما تمش تسجيل الدفع: ' + (e.message || e), 'error');
            btn.disabled = false;
        } finally {
            btn.textContent = 'تأكيد الدفع';
        }
    }

    // ================== الفاتورة ==================
    function receiptProfile() {
        const cfg = state.receiptProfile || {};
        return { address: state.cafeAddress, phone: cfg.phone ?? state.cafePhone, footer: state.cafeFooter,
            instagram: cfg.instagram, facebook: cfg.facebook };
    }

    function refreshReceipt() {
        if (!state.lastReceipt) return;
        $('#receiptPrint').innerHTML = window.LuccaReceipt.html(state.lastReceipt, receiptProfile(), $('#receiptLanguage').value);
    }

    async function previewOrderReceipt(id) {
        try {
            const [order, payments] = await Promise.all([S.order.get(id), S.order.payments(id)]);
            if (!order || !(order.items || []).length) { toast('مفيش أصناف للطباعة', 'error'); return; }
            toast('قصاصة الطلب = ورقة غير محاسبية فيها الأصناف بس، مش فاتورة', 'ok');
            showReceipt({ order, items: order.items, payments });
        } catch (e) { toast(e.message || 'تعذر فتح معاينة الطباعة', 'error'); }
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function showReceipt(result) {
        state.lastReceipt = result;
        refreshReceipt();
        const refundBtn = $('#btnRefund');
        if (refundBtn) {
            const supervisor = A.isSupervisor ? A.isSupervisor() : A.isManager();
            const canRefund = supervisor && result && result.order && ['open','settled'].includes(result.order.status) && (result.order.paidTotal || 0) > 0;
            refundBtn.hidden = !canRefund;
        }
        $('#receiptModal').hidden = false;
    }

    // ================== الاسترداد ==================
    function openRefund() {
        const result = state.lastReceipt;
        if (!result || !result.order) return;
        const paid = Math.max(0, result.order.paidTotal || 0);
        state.refund = { orderId: result.order.id, method: result.order.paymentMethod || 'cash' };
        $('#refundMax').textContent = 'المدفوع القابل للاسترداد: ' + money(paid);
        $('#refundAmount').value = String(paid);
        $('#refundReason').value = '';
        document.querySelectorAll('#refundMethods .pay-method').forEach((b) => {
            b.classList.toggle('active', b.dataset.method === state.refund.method);
        });
        $('#refundModal').hidden = false;
        $('#refundReason').focus();
    }

    async function confirmRefund() {
        const btn = $('#refundConfirm');
        btn.disabled = true;
        btn.textContent = 'جاري الاسترداد…';
        try {
            const amount = S.num.parse($('#refundAmount').value || 0);
            const res = await S.order.refund(state.refund.orderId, amount, state.refund.method, $('#refundReason').value);
            $('#refundModal').hidden = true;
            $('#receiptModal').hidden = true;
            await renderTables();
            toast(res.full ? ('تم استرداد ' + money(res.refunded) + ' وإرجاع المخزون ✓') : ('تم استرداد ' + money(res.refunded) + ' — المتبقي مدفوع ' + money(res.remainingPaid)), 'ok');
            if (document.querySelector('#screen-report.active')) { try { await renderReport(); } catch (e) { /* مش حرج */ } }
        } catch (e) {
            toast(e.message || 'تعذر الاسترداد', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'تأكيد الاسترداد';
        }
    }

    function clearPrintStage() {
        const stage = $('#luccaPrintStage');
        stage.replaceChildren();
        delete stage.dataset.paper;
        $('#luccaPageStyle')?.remove();
        document.body.classList.remove('lucca-printing');
    }

    function preparePrint(content, paper) {
        clearPrintStage();
        const stage = $('#luccaPrintStage');
        stage.dataset.paper = paper;
        stage.appendChild(content);
        document.body.classList.add('lucca-printing');
        const style = document.createElement('style');
        style.id = 'luccaPageStyle';
        if (paper === 'a4') style.textContent = '@page { size: A4; margin: 10mm; }';
        else {
            const mm = Math.ceil(stage.getBoundingClientRect().height * 25.4 / 96) + 7;
            const w = paper === '58' ? 58 : 80;
            style.textContent = '@page { size: ' + w + 'mm ' + Math.max(55, Math.min(mm, 900)) + 'mm; margin: 3mm 0; }';
        }
        document.head.appendChild(style);
    }

    async function launchPrint(content, paper) {
        try {
            // Let the self-hosted face settle before measuring the roll or opening the dialog.
            if (document.fonts) {
                const fonts = ['400','600','700'].map(w => document.fonts.load(w + ' 11pt "Lucca Plex"', 'الطباعة 0123456789'));
                await Promise.race([Promise.allSettled(fonts), new Promise(resolve => setTimeout(resolve, 700))]);
            }
            preparePrint(content, paper);
            window.print();
        } catch (e) {
            clearPrintStage();
            toast('تعذرت الطباعة. جرّب تاني من الفاتورة.', 'error');
        }
    }

    function printReceipt() {
        if (!$('#receiptPrint').firstElementChild) return;
        launchPrint($('#receiptPrint').firstElementChild.cloneNode(true), $('#receiptPaper').value);
    }

    async function printDailyReport() {
        try {
            await renderReport();
            const section = el('section', 'r-report');
            section.dir = 'rtl';
            section.appendChild(el('h1', null, 'LUCCA | تقرير اليوم'));
            const report = $('#reportBody').cloneNode(true);
            report.removeAttribute('id');
            report.querySelectorAll('button').forEach(b => b.remove());
            section.appendChild(report);
            launchPrint(section, 'a4');
        } catch (e) { toast('تعذرت طباعة التقرير: ' + e.message, 'error'); }
    }

    // ================== الطباعة الحرارية ==================
    function printerEl() { return $('#printerStatus'); }

    function setPrinterStatus(name, ok) {
        const e = printerEl();
        if (!e) return;
        e.textContent = ok ? ('الطابعة: متوصلة — ' + (name || 'طابعة')) : 'الطابعة: غير متوصلة';
        e.className = ok ? 'muted ok' : 'muted warn';
    }

    async function initPrinter() {
        if (!window.LuccaPrinter || !LuccaPrinter.supported()) {
            setPrinterStatus('', false);
            const e = printerEl();
            if (e) e.textContent = 'الطابعة الحرارية: المتصفح ده مش بيدعم USB (استخدم Chrome/Edge على الكمبيوتر)';
            return;
        }
        const re = await LuccaPrinter.usb.reconnect();
        if (re) setPrinterStatus(re.name, true);
    }

    async function connectPrinter() {
        try {
            const info = await LuccaPrinter.usb.connect();
            setPrinterStatus(info.name, true);
            toast('تم توصيل الطابعة: ' + info.name, 'ok');
        } catch (e) {
            if (e && e.name === 'NotFoundError') { toast('مفيش طابعة اتختارت', 'error'); return; }
            toast(e.message || 'تعذر توصيل الطابعة', 'error');
        }
    }

    /**
     * صفحة تجربة: بتطبع إيصال وهمي عشان نتأكد إن الطابعة بتستقبل وتطبع صح،
     * من غير ما نعمل أوردر حقيقي. مابتدخلش أي بيانات في التقارير.
     */
    async function testPrint() {
        const demo = {
            order: {
                orderNumber: 'TEST-' + Date.now().toString().slice(-6),
                tableId: null,
                type: 'takeaway',
                settledAt: new Date().toISOString(),
                subtotal: 100,
                discount: 0,
                total: 100,
                paymentMethod: 'cash',
                change: 0
            },
            items: [
                { name: 'صنف تجربة — قهوة', qty: 1, price: 60 },
                { name: 'صنف تجربة — حلو', qty: 2, price: 20 }
            ]
        };
        const btn = $('#btnTestPrint');
        if (btn) { btn.disabled = true; btn.textContent = 'جاري الطباعة…'; }
        try {
            await LuccaPrinter.printReceipt(receiptPayload(demo), { widthDots: Number(state.printerWidth || 80) === 58 ? 384 : 576 });
            setPrinterStatus('', true);
            toast('صفحة التجربة اتبعتت للطابعة ✓', 'ok');
        } catch (e) {
            toast('الطباعة فشلت: ' + (e.message || e), 'error');
            setPrinterStatus('', false);
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '🧪 طباعة صفحة تجربة'; }
        }
    }

    function receiptPayload(result) {
        return {
            order: result.order,
            items: result.items || [],
            widthMm: Number(state.printerWidth || 80),
            cafe: {
                name: 'LUCCA',
                sub: 'SPECIALTY COFFEE',
                address: state.cafeAddress || '',
                phone: state.cafePhone || '',
                footer: state.cafeFooter || ''
            }
        };
    }

    /**
     * الطباعة الحرارية. الفاتورة متسجلة قبلها أصلاً — أي فشل هنا مش بيضيّع
     * أي بيانات، وبيتم عرض رسالة واضحة وإمكانية إعادة الطباعة من التقرير.
     */
    async function thermalPrint(result) {
        const payload = receiptPayload(result || state.lastReceipt);
        if (!payload.order) { toast('مفيش فاتورة للطباعة', 'error'); return; }
        const btn = $('#btnThermalPrint');
        if (btn) { btn.disabled = true; btn.textContent = 'جاري الطباعة…'; }
        try {
            const res = await LuccaPrinter.printReceipt(payload, { widthDots: payload.widthMm === 58 ? 384 : 576 });
            await S.order.markPrinted(payload.order.id);
            toast('تمت الطباعة على الطابعة الحرارية ✓', 'ok');
            setPrinterStatus('', true);
            return res;
        } catch (e) {
            // مهم: مفيش نجاح كاذب. الفاتورة متسجلة، بس الطباعة فشلت.
            toast('الطباعة فشلت: ' + (e.message || e) + ' — الفاتورة متسجلة، تقدر تعيد الطباعة من التقرير', 'error');
            setPrinterStatus('', false);
            if (window.LuccaDiag && LuccaDiag.record) LuccaDiag.record('thermal-print-failed', e.message || String(e));
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '🖨️ طباعة حرارية'; }
        }
    }

    // ================== التقرير ==================

    // ================= تعديل دفع أوردر مقفول =================
    const METHOD_NAMES = { cash: 'كاش', card: 'فيزا', transfer: 'تحويل', instapay: 'إنستا باي' };
    let editPayOrder = null;

    async function openEditPay(orderId) {
        try {
            const order = await S.order.get(orderId);
            const pays = await S.order.payments(orderId);
            if (!pays.length) { toast('مفيش دفعات على الطلب ده', 'error'); return; }
            editPayOrder = order;
            $('#editPayTitle').textContent = 'تعديل دفع — ' + (order.orderNumber || order.id);
            $('#editPayMeta').textContent = 'إجمالي ' + money(order.total) + ' · ' + pays.length + ' دفعة';
            $('#editPayReason').value = '';
            const box = $('#editPayRows');
            box.innerHTML = '';
            pays.forEach((p) => {
                const row = document.createElement('div');
                row.className = 'edit-pay-row';
                const info = document.createElement('div');
                info.innerHTML = '<div class="amt">' + money(p.amount) + '</div><div class="old">' + (METHOD_NAMES[p.method] || p.method) + '</div>';
                const sel = document.createElement('select');
                sel.dataset.paymentId = p.id;
                sel.dataset.current = p.method;
                Object.keys(METHOD_NAMES).forEach((m) => {
                    const o = document.createElement('option');
                    o.value = m;
                    o.textContent = METHOD_NAMES[m];
                    if (m === p.method) o.selected = true;
                    sel.appendChild(o);
                });
                row.appendChild(info);
                row.appendChild(sel);
                box.appendChild(row);
            });
            $('#editPayModal').hidden = false;
        } catch (e) { toast(e.message || 'تعذر فتح التعديل', 'error'); }
    }

    async function saveEditPay() {
        try {
            if (!editPayOrder) return;
            const reason = $('#editPayReason').value || '';
            const selects = Array.from(document.querySelectorAll('#editPayRows select'));
            const changes = selects.filter((s2) => s2.value !== s2.dataset.current);
            if (!changes.length) { toast('مفيش تغيير', 'error'); return; }
            let done = 0;
            for (const s2 of changes) {
                await S.order.changePaymentMethod(s2.dataset.paymentId, s2.value, reason);
                done += 1;
            }
            $('#editPayModal').hidden = true;
            toast('اتعدّل ' + done + ' دفعة — اتسجل في تاريخ الطلب', 'ok');
            await renderReport();
        } catch (e) { toast(e.message || 'تعذر الحفظ', 'error'); }
    }


    /** استرداد من فاتورة مقفولة (مش بس بعد الدفع فورًا). */
    async function openRefundFor(orderId) {
        try {
            const order = await S.order.get(orderId);
            if (!order) { toast('الطلب غير موجود', 'error'); return; }
            const paid = Math.max(0, Number(order.paidTotal) || 0);
            if (!(paid > 0)) { toast('مفيش مبلغ مدفوع قابل للاسترداد', 'error'); return; }
            const pays = await S.order.payments(orderId);
            const last = pays.filter((p) => Number(p.amount) > 0).slice(-1)[0];
            state.refund = { orderId: orderId, method: (last && last.method) || order.paymentMethod || 'cash' };
            $('#refundMax').textContent = 'المدفوع القابل للاسترداد: ' + money(paid) + ' — ' + (order.orderNumber || order.id);
            $('#refundAmount').value = String(paid);
            $('#refundReason').value = '';
            document.querySelectorAll('#refundMethods .pay-method').forEach((b) => {
                b.classList.toggle('active', b.dataset.method === state.refund.method);
            });
            $('#refundModal').hidden = false;
        } catch (e) { toast(e.message || 'تعذر فتح الاسترداد', 'error'); }
    }


    /** سجل الطلب: كل تعديل دفع وكل استرداد بالوقت والاسم. */
    async function openOrderHistory(orderId) {
        try {
            const order = await S.order.get(orderId);
            const rows = await S.order.history(orderId);
            const host = $('#orderHistoryRows');
            host.textContent = '';
            $('#orderHistoryTitle').textContent = 'سجل الطلب ' + ((order && (order.orderNumber || order.id)) || '');
            const parts = [];
            if (order) {
                parts.push('الإجمالي ' + money(order.total));
                parts.push('مدفوع ' + money(order.paidTotal || 0));
                if ((Number(order.refundedTotal) || 0) > 0) parts.push('مسترجع ' + money(order.refundedTotal));
            }
            $('#orderHistoryMeta').textContent = parts.join(' · ');
            if (!rows.length) host.appendChild(el('p', 'muted', 'مفيش تعديلات على الطلب ده.'));
            rows.slice().reverse().forEach((h) => {
                const row = el('div', 'edit-pay-row');
                const when = F.dateTime(h.at);
                const what = h.action === 'refund'
                    ? ('استرداد ' + money(h.amount || 0) + ' — ' + (METHOD_NAMES[h.method] || h.method || ''))
                    : (h.action === 'payment.method'
                        ? ('تعديل طريقة الدفع من ' + (METHOD_NAMES[h.from] || h.from) + ' إلى ' + (METHOD_NAMES[h.to] || h.to))
                        : (h.action || 'تعديل'));
                row.appendChild(el('div', 'strong', what));
                row.appendChild(el('div', 'muted', when + (h.by ? (' · ' + h.by) : '') + (h.note ? (' · ' + h.note) : '')));
                host.appendChild(row);
            });
            $('#orderHistoryModal').hidden = false;
        } catch (e) { toast(e.message || 'تعذر فتح السجل', 'error'); }
    }

    async function renderSettledList(host) {
        try {
            const rows = await S.order.settled(15);
            const card = el('div', 'list-card');
            card.appendChild(el('h2', null, 'آخر الفواتير المقفولة — تعديل الدفع'));
            if (!rows.length) card.appendChild(el('p', 'muted', 'مفيش فواتير مقفولة النهاردة.'));
            rows.forEach((o) => {
                const row = el('div', 'settled-row');
                const left = el('div');
                left.appendChild(el('div', 'strong', o.orderNumber || o.id));
                left.appendChild(el('div', 'muted', money(o.total) + ' · ' + (o.tableId != null ? ('طاولة ' + o.tableId) : (o.type === 'delivery' ? 'دليفري' : 'تيك أواي'))));
                row.appendChild(left);
                const acts = el('div');
                acts.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';
                const b = el('button', 'btn small ghost', '✏️ تعديل الدفع');
                b.type = 'button';
                b.onclick = () => openEditPay(o.id);
                acts.appendChild(b);
                const rb = el('button', 'btn small ghost', '↩️ استرداد');
                rb.type = 'button';
                rb.onclick = () => openRefundFor(o.id);
                acts.appendChild(rb);
                const hb = el('button', 'btn small ghost', '📜 السجل');
                hb.type = 'button';
                hb.onclick = () => openOrderHistory(o.id);
                acts.appendChild(hb);
                row.appendChild(acts);
                card.appendChild(row);
            });
            host.appendChild(card);
        } catch (e) { /* المشرف بس */ }
    }

    async function renderReport() {
        const r = await S.report.today();
        const body = $('#reportBody');
        body.innerHTML = '';
        setTimeout(() => { renderSettledList(body); }, 0);

        const kpis = el('div', 'kpis');
        const kpi = (label, value, extra) => {
            const c = el('div', 'kpi');
            c.appendChild(el('div', 'label', label));
            c.appendChild(el('div', 'value', value));
            if (extra) c.appendChild(el('div', 'muted', extra));
            return c;
        };
        kpis.appendChild(kpi('إجمالي اليوم', money(r.total), businessDayLabel(r)));
        kpis.appendChild(kpi('كاش', money(r.byMethod.cash || 0)));
        kpis.appendChild(kpi('فيزا', money(r.byMethod.card || 0)));
        kpis.appendChild(kpi('تحويل', money(r.byMethod.transfer || 0)));
        kpis.appendChild(kpi('إنستا باي', money(r.byMethod.instapay || 0)));
        kpis.appendChild(kpi('الخصومات', money(r.discountTotal || 0), r.grossTotal ? ('قبل الخصم ' + money(r.grossTotal)) : ''));
        if (r.refundCount) {
            const rm = Object.keys(r.refundsByMethod || {}).map((m) => (METHOD_NAMES[m] || m) + ' ' + money(r.refundsByMethod[m])).join(' · ');
            kpis.appendChild(kpi('استردادات', money(r.refundTotal || 0), F.number(r.refundCount) + ' عملية' + (rm ? (' — ' + rm) : '')));
        }
        if (r.expensesCount) {
            const exm = Object.keys(r.expensesByCategory || {}).map((k) => k + ' ' + money(r.expensesByCategory[k])).join(' · ');
            kpis.appendChild(kpi('مصروفات اليوم', money(r.expensesTotal || 0), F.number(r.expensesCount) + ' مصروف' + (exm ? (' — ' + exm) : '')));
            kpis.appendChild(kpi('الصافي بعد المصروفات', money(r.net || 0)));
        }
        kpis.appendChild(kpi('عدد الفواتير', F.number(r.orderCount), F.number(r.paymentCount) + ' عملية دفع'));
        kpis.appendChild(kpi('طلبات لسه مفتوحة', F.number(r.openCount), r.voidCount ? (F.number(r.voidCount) + ' ملغي') : ''));
        body.appendChild(kpis);

        // الزيادة تحت المراجعة: دفعات فوق إجمالي الفاتورة
        if ((r.excessTotal || 0) > 0) {
            const ex = el('div', 'conflict-bar');
            ex.textContent = '⚠️ زيادة تحت المراجعة: ' + money(r.excessTotal) + ' | خارج إجمالي التحصيل';
            body.appendChild(ex);
            const exCard = el('div', 'list-card');
            exCard.appendChild(el('h2', null, 'زيادة تحت المراجعة'));
            (r.excess || []).forEach((e) => {
                const row = el('div', 'list-row');
                row.appendChild(el('span', 'strong', e.orderNumber));
                row.appendChild(el('span', 'muted', 'إجمالي الفاتورة ' + money(e.total) + ' · ' + e.payments + ' دفعة'));
                row.appendChild(el('span', 'danger', 'زيادة ' + money(e.excess)));
                exCard.appendChild(row);
            });
            body.appendChild(exCard);
        }
        if ((r.doubleOpened || []).length) {
            const db = el('div', 'conflict-bar');
            db.textContent = '⚠️ ' + r.doubleOpened.map((d) => 'طاولة ' + d.tableId + ' اتفتحت مرتين واتقفلت من أجهزة مختلفة').join(' · ');
            body.appendChild(db);
        }

        if (r.warning) {
            const w = el('p', 'danger strong', r.warning);
            body.insertBefore(w, body.firstChild);
        }

        const payCard = el('div', 'list-card');
        payCard.appendChild(el('h2', null, 'المدفوعات (' + r.payments.length + ')'));
        if (!r.payments.length) {
            payCard.appendChild(el('p', 'muted', 'مفيش مدفوعات النهاردة.'));
        } else {
            r.payments.forEach((p) => {
                const row = el('div', 'list-row');
                const label = { cash: 'كاش', card: 'فيزا', transfer: 'تحويل' }[p.method] || p.method;
                const t = el('bdi', 'stamp-part', F.time(p.paidAt));
                t.dir = 'ltr';
                const by = (p.receivedBy && p.receivedBy.name) ? (' · ' + p.receivedBy.name) : '';
                const meta = el('span');
                meta.append(t, ' | ', el('bdi', null, F.digits(p.orderNumber)), ' | ', label + by);
                row.appendChild(meta);
                row.appendChild(el('strong', null, money(p.amount)));
                payCard.appendChild(row);
            });
        }
        body.appendChild(payCard);

        const ordCard = el('div', 'list-card');
        ordCard.appendChild(el('h2', null, 'أوردرات اليوم (' + r.orders.length + ')'));
        if (!r.orders.length) {
            ordCard.appendChild(el('p', 'muted', 'مفيش أوردرات النهاردة.'));
        } else {
            r.orders.slice(0, 60).forEach((o) => {
                const row = el('div', 'list-row');
                const st = o.status === 'settled' ? 'مدفوع' : o.status === 'void' ? 'ملغي' : o.status === 'refunded' ? 'مسترجع' : 'مفتوح';
                const who = (o.settledBy && o.settledBy.name) ? (' · ' + o.settledBy.name) : ((o.openedBy && o.openedBy.name) ? (' · ' + o.openedBy.name) : '');
                row.appendChild(el('span', null, o.orderNumber + ' — ' + (o.tableId != null ? ('طاولة ' + o.tableId) : o.type) + ' — ' + st + who));
                const right = el('span');
                right.appendChild(el('strong', null, money(o.total)));
                if (o.status === 'settled') {
                    const rp = el('button', 'btn ghost small', '🖨️');
                    rp.type = 'button';
                    rp.title = 'إعادة طباعة';
                    rp.style.marginRight = '8px';
                    rp.setAttribute('aria-label', 'إعادة طباعة الفاتورة');
                    rp.onclick = () => previewOrderReceipt(o.id);
                    right.appendChild(rp);
                }
                row.appendChild(right);
                ordCard.appendChild(row);
            });
        }
        body.appendChild(ordCard);
    }

    function download(filename, text, mime) {
        const blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    }

    async function exportCsv() {
        const r = await S.report.today();
        download('lucca-report-' + r.day + '.csv', S.report.csv(r), 'text/csv;charset=utf-8');
    }

    async function exportJson() {
        const data = await S.backup.exportAll();
        download('lucca-backup-' + DB.dayKey() + '.json', JSON.stringify(data, null, 1));
        toast('تم تنزيل النسخة الاحتياطية', 'ok');
    }

    // ================== داشبورد المنيو ==================
    let menuEditingId = null;
    let menuEditingProduct = null;
    let menuTab = 'all';        // all = الأصناف المتاحة، paused = الموقوف
    let undoState = null;       // { id, name, timer }
    const UNDO_MS = 10000;

    async function renderMenuAdmin() {
        const cats = await S.menu.categories();
        const products = await S.menu.products();
        const q = ($('#menuSearch').value || '').trim();
        const catById = {};
        cats.forEach((c) => { catById[c.id] = c; });

        const paused = products.filter((p) => p.active === false);
        const selling = products.filter((p) => p.active !== false);
        $('#menuTabAllCount').textContent = F.number(selling.length);
        $('#menuTabPausedCount').textContent = F.number(paused.length);
        ['all', 'paused'].forEach((tab) => {
            const btn = $('#menuTab' + (tab === 'all' ? 'All' : 'Paused'));
            const on = menuTab === tab;
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-selected', on ? 'true' : 'false');
        });

        const list = $('#menuList');
        list.innerHTML = '';
        const rows = (menuTab === 'paused' ? paused : selling)
            .filter((p) => !q || p.name.indexOf(q) !== -1)
            .sort((a, b) => (a.categoryId || '').localeCompare(b.categoryId || '') || (a.sort || 0) - (b.sort || 0));

        if (!rows.length) {
            list.appendChild(el('p', 'muted', menuTab === 'paused' ? 'مفيش أصناف موقوفة.' : 'مفيش أصناف مطابقة.'));
            return;
        }
        rows.forEach((p) => {
            const row = el('div', 'menu-row' + (p.active === false ? ' off' : ''));
            const info = el('div', 'info');
            info.appendChild(el('div', 'nm', p.name));
            const cat = catById[p.categoryId];
            info.appendChild(el('div', 'meta', (cat ? cat.icon + ' ' + cat.title : p.categoryId) + (p.active === false ? ' — موقوف' : '')));
            row.appendChild(info);
            row.appendChild(el('div', 'pr', money(p.price)));
            const acts = el('div', 'acts');
            const edit = el('button', 'btn ghost small', '✏️');
            edit.type = 'button';
            edit.title = 'تعديل';
            edit.onclick = () => openProductModal(p);
            acts.appendChild(edit);

            if (menuTab === 'paused') {
                const back = el('button', 'btn ghost small', '↩️ إرجاع للبيع');
                back.type = 'button';
                back.title = 'إرجاع الصنف للبيع';
                back.onclick = async () => {
                    try {
                        await S.menu.setActive(p.id, true);
                        await reloadMenu();
                        await renderMenuAdmin();
                        toast('تم إرجاع الصنف للبيع', 'ok');
                    } catch (e) { toast(e.message, 'error'); }
                };
                const purge = el('button', 'btn danger ghost small', '🗑️ حذف نهائي');
                purge.type = 'button';
                purge.title = 'حذف الصنف نهائي';
                purge.onclick = async () => {
                    const ok = await askConfirm('حذف نهائي', 'حذف «' + p.name + '» نهائي؟ مفيش تراجع بعد كده. الأوردرات القديمة هتفضل زي ما هي.', 'احذف نهائي');
                    if (!ok) return;
                    try {
                        await S.menu.purge(p.id);
                        await reloadMenu();
                        await renderMenuAdmin();
                        toast('تم حذف «' + p.name + '» نهائي', 'ok');
                    } catch (e) { toast(e.message, 'error'); }
                };
                acts.appendChild(back);
                acts.appendChild(purge);
            } else {
                const toggle = el('button', 'btn ghost small', '⏸️');
                toggle.type = 'button';
                toggle.title = 'إيقاف البيع';
                toggle.onclick = async () => {
                    try {
                        await S.menu.setActive(p.id, false);
                        await reloadMenu();
                        await renderMenuAdmin();
                        toast('تم إيقاف الصنف', 'ok');
                    } catch (e) { toast(e.message, 'error'); }
                };
                acts.appendChild(toggle);
            }

            row.appendChild(acts);
            list.appendChild(row);
        });
    }

    /** تأكيد بسيط بنفس شكل باقي المودالات — بيرجّع Promise<boolean>. */
    function askConfirm(title, text, okLabel) {
        return new Promise((resolve) => {
            const modal = $('#confirmModal');
            $('#confirmTitle').textContent = title;
            $('#confirmText').textContent = text;
            const ok = $('#confirmOk');
            const cancel = $('#confirmCancel');
            ok.textContent = okLabel || 'تأكيد';
            const done = (v) => {
                modal.hidden = true;
                ok.onclick = null;
                cancel.onclick = null;
                modal.onclick = null;
                resolve(v);
            };
            ok.onclick = () => done(true);
            cancel.onclick = () => done(false);
            modal.onclick = (e) => { if (e.target === modal) done(false); };
            modal.hidden = false;
        });
    }

    /** شريط التراجع: بيظهر ١٠ ثواني بعد الحذف، والضغط على «تراجع» بيرجّع الصنف. */
    function showUndoBar(name, id) {
        hideUndoBar();
        const bar = $('#undoBar');
        $('#undoText').textContent = 'تم حذف «' + name + '»';
        bar.hidden = false;
        let left = Math.round(UNDO_MS / 1000);
        $('#undoCount').textContent = F.number(left) + ' ث';
        const tick = setInterval(() => {
            left -= 1;
            $('#undoCount').textContent = F.number(Math.max(left, 0)) + ' ث';
        }, 1000);
        const timer = setTimeout(() => { hideUndoBar(); }, UNDO_MS);
        undoState = { id: id, name: name, timer: timer, tick: tick };
    }

    function hideUndoBar() {
        if (undoState) {
            clearTimeout(undoState.timer);
            clearInterval(undoState.tick);
        }
        undoState = null;
        const bar = $('#undoBar');
        if (bar) bar.hidden = true;
    }

    async function undoDelete() {
        const st = undoState;
        if (!st) return;
        hideUndoBar();
        try {
            await S.menu.restore(st.id);
            await reloadMenu();
            await renderMenuAdmin();
            toast('تم إرجاع «' + st.name + '» ✓', 'ok');
        } catch (e) {
            toast(e.message || 'تعذر التراجع', 'error');
        }
    }

    /** حذف الصنف من نافذة التعديل — تأكيد بالاسم، وبعده شريط تراجع ١٠ ثواني. */
    async function deleteProductFromModal() {
        const p = menuEditingProduct;
        if (!p) return;
        const ok = await askConfirm(
            'حذف صنف',
            'متأكد إنك عايز تحذف «' + p.name + '»؟ هيختفي من الكاشير على كل الأجهزة. فيه 10 ثواني تراجع بعد الحذف.',
            'احذف'
        );
        if (!ok) return;
        try {
            const gone = await S.menu.remove(p.id);
            $('#productModal').hidden = true;
            menuEditingId = null;
            menuEditingProduct = null;
            await reloadMenu();
            await renderMenuAdmin();
            showUndoBar(gone.name, gone.id);
        } catch (e) {
            toast(e.message || 'تعذر الحذف', 'error');
        }
    }

    async function reloadMenu() {
        state.categories = await S.menu.categories();
        state.products = await S.menu.products();
        renderCategories();
        renderProducts();
    }

    function openProductModal(product) {
        menuEditingId = product ? product.id : null;
        menuEditingProduct = product || null;
        $('#productModalTitle').textContent = product ? 'تعديل صنف' : 'صنف جديد';
        $('#prodName').value = product ? product.name : '';
        $('#prodPrice').value = product ? product.price : '';
        $('#prodActive').checked = product ? product.active !== false : true;
        $('#prodDelete').hidden = !product;
        const sel = $('#prodCategory');
        sel.innerHTML = '';
        state.categories.forEach((c) => {
            const o = document.createElement('option');
            o.value = c.id;
            o.textContent = c.icon + ' ' + c.title;
            sel.appendChild(o);
        });
        if (product) sel.value = product.categoryId;
        $('#productModal').hidden = false;
        $('#prodName').focus();
    }

    async function saveProductFromModal() {
        const btn = $('#prodSave');
        btn.disabled = true;
        try {
            await S.menu.save({
                id: menuEditingId,
                name: $('#prodName').value,
                price: $('#prodPrice').value,
                categoryId: $('#prodCategory').value,
                active: $('#prodActive').checked
            });
            $('#productModal').hidden = true;
            await reloadMenu();
            await renderMenuAdmin();
            toast('تم حفظ الصنف ✓', 'ok');
        } catch (e) {
            toast(e.message || 'تعذر الحفظ', 'error');
        } finally {
            btn.disabled = false;
        }
    }

    // ================== حالة عامة ==================
    async function refreshPills() {
        const pending = await DB.pendingSync();
        const syncPill = $('#syncPill');
        syncPill.textContent = pending ? (pending + ' للمزامنة') : 'محفوظ محلياً';
        syncPill.classList.toggle('warn', pending > 0);
        const net = $('#netPill');
        net.textContent = navigator.onLine ? 'متصل' : 'أوفلاين';
        net.classList.toggle('warn', !navigator.onLine);
        net.classList.toggle('ok', navigator.onLine);
    }

    /** تحميل الشاشات والبيانات بعد الدخول. */
    // حماية: لو التطبيق ما اشتغلش في ١٠ ثواني (داتابيز تالفة أو متصفح قديم) نظهر رسالة بدل شاشة فاضية
    window.__luccaBooted = false;
    setTimeout(() => {
        if (window.__luccaBooted) return;
        // لو شاشة الدخول ظاهرة، التطبيق شغال — مفيش داعي للتحذير
        const authEl = document.getElementById('authScreen');
        if (authEl && !authEl.hidden) return;
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#0F172A;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;text-align:center;font-family:inherit';
        box.innerHTML = '<div style="font-size:1.2rem;font-weight:800">البرنامج ما فتحش صح</div><div style="opacity:.8;max-width:420px;line-height:1.7">جرّب إعادة التحميل الأول. لو المشكلة فضلت، ممكن تصفّر بيانات المتصفح — بيانات الأوردرات المحفوظة على السيرفر مش هتتأثر.</div>';
        const reload = document.createElement('button');
        reload.textContent = '🔄 إعادة تحميل';
        reload.style.cssText = 'padding:14px 22px;border-radius:14px;border:0;background:#1D4ED8;color:#fff;font-size:1rem;font-weight:800;cursor:pointer';
        reload.onclick = () => location.reload();
        box.appendChild(reload);
        const b = document.createElement('button');
        b.textContent = '🗑️ تصفير بيانات المتصفح';
        b.style.cssText = 'padding:10px 16px;border-radius:12px;border:1px solid rgba(255,255,255,.3);background:transparent;color:#fff;font-size:.85rem;cursor:pointer';
        b.onclick = async () => {
            if (!confirm('متأكد؟ ده بيمسح بيانات المتصفح المحلية بس (مش بيانات السيرفر).')) return;
            if (!confirm('تأكيد أخير: امسح بيانات المتصفح وأعد الفتح؟')) return;
            try {
                indexedDB.deleteDatabase('lucca_cashier');
                localStorage.clear();
                const regs = await navigator.serviceWorker.getRegistrations();
                for (const r of regs) await r.unregister();
                const keys = await caches.keys();
                for (const k of keys) await caches.delete(k);
            } catch (e) { /* تجاهل */ }
            location.reload();
        };
        box.appendChild(b);
        document.body.appendChild(box);
    }, 10000);

    async function startApp() {
        window.__luccaBooted = true;
        try {
            const [cats, prods] = await Promise.all([S.menu.categories(), S.menu.products()]);
            state.categories = cats;
            state.products = prods;
            state.activeCategory = state.activeCategory || (cats[0] && cats[0].id);
            renderCategories();

            state.cafeAddress = await S.settings.get('address', '');
            state.cafePhone = await S.settings.get('phone', '');
            state.cafeFooter = await S.settings.get('footer', '');
            state.receiptProfile = await S.settings.get('receiptProfile', {});
            const profile = receiptProfile();
            $('#receiptPhone').value = profile.phone || '';
            $('#receiptInstagram').value = profile.instagram || '';
            $('#receiptFacebook').value = profile.facebook || '';
            $('#receiptLanguage').value = document.documentElement.lang.startsWith('en') ? 'en' : 'ar';
            state.printerWidth = await S.settings.get('printerWidth', 80);
            $('#cashierName').value = await S.settings.get('cashierName', '');
            $('#printerWidth').value = String(state.printerWidth);
            $('#receiptPaper').value = Number(state.printerWidth) === 58 ? '58' : '80';
            $('#deviceInfo').textContent = 'معرّف الجهاز: ' + await S.settings.deviceId();
            await initPrinter();
            await renderTables();
            await S.backup.autoSnapshot();
            const snaps = await S.backup.snapshots();
            $('#snapshotInfo').replaceChildren(...(snaps.length ? ['آخر نسخة تلقائية: ', displayStamp(snaps[0].at || snaps[0].id)] : []));
            showScreen('screen-tables');
        } catch (e) {
            toast('مشكلة في التشغيل: ' + (e.message || e), 'error');
        }
    }

    // ================== الدخول والصلاحيات ==================
    let loginMode = 'employee';

    function setLoginMode(mode) {
        loginMode = mode === 'manager' ? 'manager' : 'employee';
        const emp = $('#loginEmployeeBox');
        const man = $('#loginManagerBox');
        const tEmp = $('#tabEmployee');
        const tMan = $('#tabManager');
        if (emp) emp.hidden = loginMode !== 'employee';
        if (man) man.hidden = loginMode !== 'manager';
        if (tEmp) tEmp.classList.toggle('active', loginMode === 'employee');
        if (tMan) tMan.classList.toggle('active', loginMode === 'manager');
        const target = loginMode === 'manager' ? $('#loginUsername') : $('#loginName');
        if (target) target.focus();
    }

    function showAuth(mode, hint) {
        const screen = $('#authScreen');
        if (!screen) return;
        screen.hidden = false;
        const setup = $('#authSetup');
        const login = $('#authLogin');
        const migrate = $('#authMigrate');
        if (setup) setup.hidden = mode !== 'setup';
        if (login) login.hidden = mode !== 'login';
        if (migrate) migrate.hidden = mode !== 'migrate';
        const hintEl = $('#authHint');
        if (hintEl) hintEl.textContent = hint || '';
        if (mode === 'setup') { const n = $('#setupName'); if (n) n.focus(); }
        if (mode === 'login') setLoginMode(loginMode);
        if (mode === 'migrate') { const u = $('#migUsername'); if (u) u.focus(); }
    }

    function hideAuth() {
        const screen = $('#authScreen');
        if (screen) screen.hidden = true;
    }

    function applyRole() {
        const isManager = A.isManager();
        const isSupervisor = A.isSupervisor ? A.isSupervisor() : isManager;
        ['#btnMenu', '#btnUsers', '#btnStock', '#btnBatman', '#btnSettings'].forEach((sel) => {
            const b = $(sel);
            if (b) b.classList.toggle('role-hide', !isManager);
        });
        // التقرير والإلغاء والاسترداد للمشرف والمدير
        ['#btnReport', '#btnVoidOrder', '#btnRefund'].forEach((sel) => {
            const b = $(sel);
            if (b) b.classList.toggle('role-hide', !isSupervisor);
        });
        const pill = $('#userPill');
        if (pill) {
            const u = A.currentUser();
            pill.textContent = u ? (u.name + ' · ' + roleLabel(u.role)) : '—';
        }
    }

    async function afterLogin(user) {
        if (window.LuccaSync) window.LuccaSync.start();
        // صيانة يومية: تنضيف الأوردرات الفاضية القديمة (المدير بس، ومرة في اليوم)
        try { await S.maintenance.cleanupEmptyOrders(); } catch (e) { /* مش حرج */ }
        hideAuth();
        applyRole();
        const idle = await S.settings.get('idleMinutes', A.DEFAULT_IDLE_MINUTES);
        await A.configureIdle(idle);
        A.onIdleLock(() => {
            showAuth('login', 'تم القفل تلقائياً بعد ' + A.idleMinutes() + ' دقيقة خمول — اكتب الكود عشان تكمل');
        });
        await startApp();
    }

    async function doSetup() {
        const name = ($('#setupName').value || '').trim();
        const restName = ($('#setupRestaurant').value || '').trim();
        const username = ($('#setupUsername').value || '').trim();
        const password = $('#setupPassword').value;
        const password2 = $('#setupPassword2').value;
        if (!restName) { toast('اكتب اسم الكافيه', 'error'); return; }
        if (password !== password2) { toast('الباسوردين مش زي بعض', 'error'); return; }
        const btn = $('#btnSetup');
        btn.disabled = true;
        try {
            // الحساب بيترفع على السيرفر الأول — عشان يبقى معروف من أي جهاز
            const res = await window.LuccaSync.setup({ restaurantName: restName, username: username, displayName: name, password: password });
            const user = await A.createFirstManager({ name: name, username: username, password: password });
            await S.settings.set('restaurantName', restName);
            await afterLogin(user);
            window.LuccaSync.start();
            toast('تم إنشاء الحساب ✓ كود المطعم: ' + res.restaurantCode, 'ok');
        } catch (e) {
            if (e.status === 0 || /fetch|network/i.test(String(e.message))) {
                toast('محتاج نت لإنشاء الحساب أول مرة — جرّب لما النت يرجع', 'error');
            } else {
                toast(e.message || 'تعذر إنشاء الحساب', 'error');
            }
        } finally {
            btn.disabled = false;
        }
    }

    /** ترحيل حساب المدير القديم (كود) لباسورد — مرة واحدة، من غير فقدان بيانات. */
    async function doMigrate() {
        const username = ($('#migUsername').value || '').trim();
        const password = $('#migPassword').value;
        const password2 = $('#migPassword2').value;
        if (password !== password2) { toast('الباسوردين مش زي بعض', 'error'); return; }
        const btn = $('#btnMigrate');
        btn.disabled = true;
        try {
            const pending = await A.managerNeedsUpgrade();
            if (!pending) { await bootAuth(); return; }
            const user = await A.upgradeManagerToPassword({ userId: pending.id, username: username, password: password });
            // بنبلّغ السيرفر باليوزر والباسورد الجديد (لو النت متاح)
            try {
                await window.LuccaSync.setManagerCredentials({ username: user.username, password: password });
            } catch (e) { /* أوفلاين — هيتزامن بعدين */ }
            toast('تم تحويل حسابك لباسورد ✓', 'ok');
            await afterLogin(user);
            window.LuccaSync.start();
        } catch (e) {
            toast(e.message || 'تعذر التحويل', 'error');
            btn.disabled = false;
        }
    }

    /**
     * جهاز جديد مفيهوش بيانات: بيسأل السيرفر يفتح جلسة.
     * المدير بيوزر نيم + باسورد، والموظف باسمه + كوده — من غير كود مطعم.
     */
    async function joinFromServer(creds) {
        const res = await window.LuccaSync.join(creds);
        const rec = await A.makePinRecord(creds.password || creds.pin);
        const existing = await window.LuccaDB.findUserByName(res.user.name || creds.name || creds.username);
        await window.LuccaDB.saveUser({
            id: existing ? existing.id : (res.user.id || ('u-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5))),
            name: res.user.name || creds.name || creds.username,
            username: res.user.username || (creds.username ? A.normalizeUsername(creds.username) : undefined),
            role: res.user.role || 'cashier',
            active: true,
            pin: rec,
            credential: creds.password ? 'password' : 'pin',
            createdAt: (existing && existing.createdAt) || new Date().toISOString()
        });
        return res;
    }

    // ================= قفل المحاولات الفاشلة (محفوظ مش في الذاكرة) =================
    async function failState() {
        return (await S.security.getFail()) || { count: 0, lockedUntil: 0, name: '' };
    }

    async function doLogin() {
        const name = ($('#loginName').value || '').trim();
        const fs = await failState();
        if (fs.lockedUntil && Date.now() < fs.lockedUntil) {
            const secs = Math.ceil((fs.lockedUntil - Date.now()) / 1000);
            toast('الدخول مقفول مؤقتاً — استنى ' + secs + ' ثانية', 'error');
            return;
        }
        try {
            let user;
            // جهاز جديد مفيهوش أي بيانات: بنفتح الجلسة من السيرفر
            if (!(await A.hasUsers())) {
                if (loginMode === 'manager') {
                    await joinFromServer({ username: ($('#loginUsername').value || '').trim(), password: $('#loginPassword').value });
                } else {
                    const rc = ($('#loginRestCode') && $('#loginRestCode').value || '').trim();
                    await joinFromServer({ name: name, pin: $('#loginPin').value, restaurantCode: rc || undefined });
                }
            }
            if (loginMode === 'manager') {
                const username = ($('#loginUsername').value || '').trim();
                const password = $('#loginPassword').value;
                user = await A.loginManager(username, password);
                $('#loginPassword').value = '';
                await S.security.setFail({ count: 0, lockedUntil: 0, name: username });
                await S.security.audit('auth.login.ok', { name: username, role: user.role });
                await afterLogin(user);
            } else {
                const pin = $('#loginPin').value;
                user = await A.login(name, pin);
                $('#loginPin').value = '';
                await S.security.setFail({ count: 0, lockedUntil: 0, name: name });
                await S.security.audit('auth.login.ok', { name: name, role: user.role });
                await afterLogin(user);
            }
        } catch (e) {
            const prev = await failState();
            const count = (prev.count || 0) + 1;
            let lockedUntil = 0;
            let msg = e.message || 'تعذر الدخول';
            if (count >= 10) { lockedUntil = Date.now() + 15 * 60 * 1000; msg = 'محاولات كتير غلط — الحساب مقفول ١٥ دقيقة'; }
            else if (count >= 5) { lockedUntil = Date.now() + 60 * 1000; msg = 'محاولات كتير غلط — استنى دقيقة وجرب تاني'; }
            await S.security.setFail({ count: count, lockedUntil: lockedUntil, name: name, at: new Date().toISOString() });
            await S.security.audit('auth.login.fail', { name: name, attempt: count, locked: lockedUntil > 0 });
            if (String(e && e.code) === 'ambiguous_restaurant' || /أكتر من محل/.test(String(msg))) {
                const box = $('#loginRestBox');
                if (box) box.hidden = false;
                msg = 'الاسم ده موجود في أكتر من محل — اكتب كود المحل تحت';
            }
            toast(msg, 'error');
        }
    }

    // ================== المستخدمين ==================
    function clockLabel(minutes) {
        const m = Number(minutes) || 0;
        const h24 = Math.floor(m / 60);
        const mm = m % 60;
        const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
        return h12 + (mm ? ':' + String(mm).padStart(2, '0') : '') + ' ' + (h24 < 12 ? 'ص' : 'م');
    }

    function businessDayLabel(report) {
        const start = Number(report.businessStart != null ? report.businessStart : 60);
        const end = start;
        return 'يوم عمل ' + F.day(report.day) + ' · ' + clockLabel(start) + ' – ' + clockLabel(end);
    }

    function roleLabel(role) {
        return role === 'manager' ? 'مدير' : role === 'supervisor' ? 'مشرف' : 'كاشير';
    }

    async function renderUsers() {
        const list = $('#usersList');
        if (!list) return;
        list.innerHTML = '';
        let users = [];
        try { users = await S.users.list(); } catch (e) { list.appendChild(el('p', 'muted', e.message)); return; }
        users.forEach((u) => {
            const row = el('div', 'menu-row' + (u.active ? '' : ' off'));
            const info = el('div', 'info');
            info.appendChild(el('div', 'nm', u.name));
            info.appendChild(el('div', 'meta', roleLabel(u.role) + (u.active ? '' : ' · موقوف')));
            row.appendChild(info);
            const acts = el('div', 'acts');
            const toggle = el('button', 'btn ghost small', u.active ? '⏸️ إيقاف' : '↩️ تنشيط');
            toggle.type = 'button';
            toggle.onclick = async () => {
                try { await S.users.setActive(u.id, !u.active); await renderUsers(); toast('تم التحديث', 'ok'); }
                catch (e) { toast(e.message, 'error'); }
            };
            const edit = el('button', 'btn ghost small', '✏️ تعديل');
            edit.type = 'button';
            edit.onclick = async () => {
                const name = prompt('اسم المستخدم:', u.name);
                if (name == null) return;
                const role = prompt('الدور: cashier أو supervisor أو manager', u.role);
                if (role == null) return;
                try { await S.users.update(u.id, { name: name, role: String(role).trim() }); await renderUsers(); toast('تم التعديل', 'ok'); }
                catch (e) { toast(e.message, 'error'); }
            };
            const pin = el('button', 'btn ghost small', '🔑 كود جديد');
            pin.type = 'button';
            pin.onclick = async () => {
                const value = prompt('كود جديد للمستخدم ' + u.name + ' (٤–٨ أرقام):');
                if (!value) return;
                try { await S.users.resetPin(u.id, value); toast('تم تغيير الكود', 'ok'); }
                catch (e) { toast(e.message, 'error'); }
            };
            const del = el('button', 'btn ghost small', '🗑️ حذف');
            del.type = 'button';
            del.onclick = async () => {
                if (!confirm('حذف حساب ' + u.name + ' نهائيًا؟')) return;
                try { await S.users.remove(u.id); await renderUsers(); toast('تم الحذف', 'ok'); }
                catch (e) { toast(e.message, 'error'); }
            };
            acts.appendChild(edit);
            acts.appendChild(pin);
            acts.appendChild(toggle);
            acts.appendChild(del);
            row.appendChild(acts);
            list.appendChild(row);
        });
    }

    async function createUserFromForm() {
        try {
            await S.users.create({
                name: $('#newUserName').value,
                pin: $('#newUserPin').value,
                role: $('#newUserRole').value
            });
            $('#newUserName').value = '';
            $('#newUserPin').value = '';
            await renderUsers();
            toast('تم إضافة المستخدم ✓', 'ok');
        } catch (e) { toast(e.message || 'تعذر الإضافة', 'error'); }
    }

    // تحديث مؤقتات الطاولات كل ٣٠ ثانية بدون إعادة رسم كاملة
    setInterval(() => {
        document.querySelectorAll('.timer[data-open]').forEach((n) => {
            n.textContent = 'من ' + elapsed(n.dataset.open);
        });
    }, 30000);

    // ================== القفل الفوري ==================
    async function activateLockdown(reason) {
        await S.security.setLockdown({ on: true, at: new Date().toISOString(), by: (A.currentUser() || {}).name || '', reason: reason || '' });
        await S.security.audit('security.lockdown.on', { reason: reason || '' });
        A.logout();
        showLockdown();
    }

    function showLockdown() {
        const el2 = $('#lockdownScreen');
        if (el2) el2.hidden = false;
    }

    async function tryUnlock() {
        const name = ($('#lockdownName').value || '').trim();
        const pin = $('#lockdownPin').value || '';
        try {
            const user = await A.login(name, pin);
            if (user.role !== 'manager') { A.logout(); throw new Error('القفل الفوري بيفتح بكود مدير بس'); }
            await S.security.setLockdown({ on: false, at: new Date().toISOString() });
            await S.security.audit('security.lockdown.off', { by: user.name });
            $('#lockdownScreen').hidden = true;
            $('#lockdownPin').value = '';
            await afterLogin(user);
        } catch (e) {
            toast(e.message || 'كود غلط', 'error');
        }
    }

    // ================== التشغيل ==================
    async function boot() {
        try {
            await DB.openDb();
            await DB.repairPaymentOrdersOnce();
            await DB.seedIfEmpty(window.LUCCA_MENU || []);

            // بوابة الدخول: أول تشغيل = إنشاء مدير، بعدها جلسة محفوظة أو كود
            // جهاز جديد: بيبدأ بشاشة دخول واحدة (البيانات بتيجي من السيرفر)
            if (!(await A.hasUsers())) { showAuth('login', 'ادخل باسمك وكودك — أو يوزر المدير وباسورده'); return; }
            if (await S.security.isLockdown()) { showLockdown(); return; }
            const needsUpgrade = await A.managerNeedsUpgrade();
            if (needsUpgrade) { showAuth('migrate'); return; }
            const resumed = A.resumeVerified ? await A.resumeVerified() : A.resume();
            if (!resumed) { showAuth('login'); return; }
            hideAuth();
            applyRole();
            const idleSetting = await S.settings.get('idleMinutes', A.DEFAULT_IDLE_MINUTES);
            await A.configureIdle(idleSetting);
            A.onIdleLock(() => {
                showAuth('login', 'تم القفل تلقائياً بعد ' + A.idleMinutes() + ' دقيقة خمول — اكتب الكود عشان تكمل');
            });

            if ('serviceWorker' in navigator) {
                navigator.serviceWorker.register('sw.js').catch(() => {});
            }
            window.addEventListener('online', () => { flushVoiceQueue(); });
            await startApp();
            // نسخة تلقائية مرة كل يوم عمل (لو لسه مفيش نسخة النهاردة)
            try { await S.backup.autoSnapshot(); } catch (e) { /* مش حرج */ }
            if (window.LuccaSync) window.LuccaSync.start();
            startWatchdog();
            // نسخة أمان لو الداتابيز اتحدّثت من إصدار قديم + إفراغ طابور الصوت
            try {
                const from = DB.upgradeFrom ? DB.upgradeFrom() : 0;
                if (from > 0) {
                    await S.backup.autoSnapshot();
                    await S.security.audit('db.upgrade', { from: from });
                }
            } catch (e) { /* مش حرج */ }
            flushVoiceQueue();
        } catch (e) {
            toast('مشكلة في التشغيل: ' + (e.message || e), 'error');
        }
    }

    // ================== الأحداث ==================
    document.addEventListener('DOMContentLoaded', () => {
        boot();

        $('#btnSetup').onclick = doSetup;
        const goSetup = $('#btnGoSetup');
        if (goSetup) goSetup.onclick = () => showAuth('setup');
        const btnMig = $('#btnMigrate');
        if (btnMig) btnMig.onclick = doMigrate;
        const tEmp = $('#tabEmployee');
        const tMan = $('#tabManager');
        if (tEmp) tEmp.onclick = () => setLoginMode('employee');
        if (tMan) tMan.onclick = () => setLoginMode('manager');
        $('#btnLogin').onclick = doLogin;
        $('#loginPin').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
        $('#btnLogout').onclick = () => { A.logout(); state.order = null; $('#navManager').classList.remove('open'); showAuth('login', 'تم الخروج'); };
        const moreBtn = $('#btnMore');
        if (moreBtn) moreBtn.onclick = (e) => { e.stopPropagation(); $('#navManager').classList.toggle('open'); };
        // أي اختيار من القائمة بيقفلها فورًا عشان ما تغطّيش الشاشة
        document.querySelectorAll('#navManager .btn').forEach((b) => {
            b.addEventListener('click', () => { const nm = $('#navManager'); if (nm) nm.classList.remove('open'); });
        });
        document.addEventListener('click', (e) => {
            const nm = $('#navManager');
            if (nm && nm.classList.contains('open') && !nm.contains(e.target) && e.target.id !== 'btnMore') nm.classList.remove('open');
        });
        $('#btnUsers').onclick = async () => { await renderUsers(); showScreen('screen-users'); };
        $('#btnStock').onclick = async () => {
            const body = $('#stockBody');
            if (window.LuccaStock) await window.LuccaStock.render(body);
            showScreen('screen-stock');
        };
        $('#btnStockBack').onclick = () => showScreen('screen-tables');
        $('#btnBatman').onclick = () => openBatmanDrawer();
        $('#batmanFab').onclick = () => openBatmanDrawer();
        $('#btnBatmanTop').onclick = () => openBatmanDrawer();
        $('#batmanClose').onclick = () => closeBatmanDrawer();
        $('#batmanMic').onclick = toggleMic;
        document.addEventListener('keydown', (e) => {
            if (e.altKey && (e.key === 'b' || e.key === 'B')) { e.preventDefault(); toggleBatmanDrawer(); }
            if (e.key === 'Escape' && !$('#batmanDrawer').hidden) closeBatmanDrawer();
        });
        $('#batmanSend').onclick = () => askBatman();
        $('#batmanQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') askBatman(); });
        $('#btnUsersBack').onclick = () => showScreen('screen-tables');
        $('#btnCreateUser').onclick = createUserFromForm;
        $('#btnReport').onclick = async () => { await renderReport(); showScreen('screen-report'); };
        const epc = $('#editPayCancel'); if (epc) epc.onclick = () => { $('#editPayModal').hidden = true; };
        const eps = $('#editPaySave'); if (eps) eps.onclick = saveEditPay;
        $('#btnReportBack').onclick = () => showScreen('screen-tables');
        $('#btnSettings').onclick = async () => { showScreen('screen-settings'); await renderStatus(); await renderUpdate(); await renderSyncCard(); await renderDevices(); };
        $('#btnCheckUpdate').onclick = async () => {
            const latest = await latestVersion();
            if (!latest) { toast('مش قادر أتحقق من التحديث دلوقتي — اتأكد من النت', 'error'); return; }
            $('#upLatest').textContent = latest;
            if (latest === APP_VERSION) toast('إنت على آخر نسخة (' + APP_VERSION + ')', 'ok');
            else toast('فيه نسخة أحدث (' + latest + ') — اضغط «تحديث الآن»', 'ok');
        };
        $('#btnForceUpdate').onclick = async () => { await forceUpdate(); };
        $('#btnCloudRestore').onclick = async () => {
            if (!confirm('هنسحب كل البيانات من السحابة ونضيفها للجهاز. البيانات الموجودة مش هتتمسح. نكمل؟')) return;
            try {
                const r = await window.LuccaSync.restoreAll();
                toast('تم سحب ' + (r.received || 0) + ' تغيير — اتطبق ' + (r.applied || 0), 'ok');
                await renderUpdate();
                setTimeout(() => location.reload(), 1500);
            } catch (e) { toast('الاستعادة فشلت: ' + (e.message || e), 'error'); }
        };
        $('#btnSyncNow').onclick = async () => { const r = await window.LuccaSync.syncNow('manual'); toast(r.error ? ('المزامنة فشلت: ' + r.error) : ('تمت المزامنة — رفع ' + (r.pushed || 0) + ' واستقبل ' + (r.pulled || 0)), r.error ? 'error' : 'ok'); await renderDevices(); };
        $('#btnSettingsBack').onclick = () => showScreen('screen-tables');
        const dailyBtn = $('#btnBackupDaily');
        if (dailyBtn) dailyBtn.onclick = async () => {
            try {
                const snap = await S.backup.latest();
                if (!snap) { toast('مفيش نسخة تلقائية لسه — هتتعمل أول ما البرنامج يفتح', 'error'); return; }
                download('lucca-backup-daily-' + snap.id + '.json', JSON.stringify(snap.data, null, 1));
                toast('تم تنزيل نسخة ' + snap.id, 'ok');
            } catch (e) { toast(e.message || 'تعذر التنزيل', 'error'); }
        };
        $('#btnBackTables').onclick = async () => { await renderTables(); showScreen('screen-tables'); };
        $('#btnTakeaway').onclick = () => openType('takeaway');
        $('#btnDelivery').onclick = () => openType('delivery');

        $('#searchBox').oninput = (e) => { state.search = e.target.value; renderProducts(); };
        $('#btnPay').onclick = openPay;
        const addSub = $('#btnAddSubOrder');
        if (addSub) {
            addSub.onclick = async () => {
                try {
                    const parentId = state.order && (state.order.parentId || state.order.id);
                    if (!parentId) return;
                    const sub = await S.order.createSubOrder(parentId, null);
                    toast('اتعمل ' + (sub.label || 'أوردر فرعي') + ' — ضيف أصنافه واقفله لوحده', 'ok');
                    await loadOrder(sub.id);
                } catch (e) { toast(e.message || 'تعذر إنشاء أوردر فرعي', 'error'); }
            };
        }
        const lp = $('#loyaltyPhone');
        if (lp) lp.onchange = async () => {
            try {
                if (!state.order) return;
                await S.loyalty.link(state.order.id, lp.value);
                state.order = await DB.getOrder(state.order.id);
                await renderLoyalty();
                const st = await S.loyalty.status(lp.value);
                if (st.valid) toast(st.free ? 'العميل استحق طلب مجاني 🎁' : ('العميل عليه ' + st.stamps + ' ختم من ' + (st.target - 1)), 'ok');
            } catch (e) { toast(e.message || 'رقم غير صالح', 'error'); }
        };
        const la = $('#btnLoyaltyApply');
        if (la) la.onclick = applyLoyaltyFree;
        const payBar = $('#btnPayBar');
        if (payBar) payBar.onclick = openPay;
        const cartInfo = $('#cartBarInfo');
        if (cartInfo) cartInfo.onclick = () => {
            const pane = document.querySelector('.cart-pane');
            if (pane) { pane.classList.add('mobile-open'); const di = $('#discountInput'); if (di) di.focus(); }
        };
        const cartClose = $('#btnCartClose');
        if (cartClose) cartClose.onclick = () => { const pane = document.querySelector('.cart-pane'); if (pane) pane.classList.remove('mobile-open'); };
        const cartSheet = $('#btnCartSheet');
        if (cartSheet) cartSheet.onclick = () => {
            const pane = document.querySelector('.cart-pane');
            if (pane) pane.classList.toggle('mobile-open');
        };
        $('#payCancel').onclick = () => { $('#payModal').hidden = true; };
        document.querySelectorAll('#payModal .pay-method').forEach((b) => {
            b.onclick = () => chooseMethod(b.dataset.method);
        });
        $('#cashReceived').oninput = () => { if (state.pay) state.pay.receivedTouched = true; updateChange(); };
        $('#payAmount').oninput = updatePayAmount;
        $('#payConfirm').onclick = confirmPay;
        $('#btnThermalPrint').onclick = () => thermalPrint(state.lastReceipt);
        $('#btnConnectPrinter').onclick = connectPrinter;
        $('#btnTestPrint').onclick = testPrint;
        $('#btnPrintReceipt').onclick = printReceipt;
        $('#btnPrintReport').onclick = printDailyReport;
        $('#btnOrderReceipt').onclick = () => { if (state.order) previewOrderReceipt(state.order.id); };
        $('#receiptLanguage').onchange = refreshReceipt;
        window.addEventListener('afterprint', clearPrintStage);
        $('#btnSaveReceiptProfile').onclick = async () => {
            try {
                const profile = { phone: $('#receiptPhone').value.trim(), instagram: $('#receiptInstagram').value.trim(), facebook: $('#receiptFacebook').value.trim() };
                await S.settings.set('receiptProfile', profile);
                state.receiptProfile = profile;
                toast('تم حفظ بيانات الفاتورة', 'ok');
            } catch (e) { toast(e.message || 'تعذر الحفظ', 'error'); }
        };
        $('#btnRefund').onclick = openRefund;
        $('#refundCancel').onclick = () => { $('#refundModal').hidden = true; };
        const ohClose = $('#orderHistoryClose');
        if (ohClose) ohClose.onclick = () => { $('#orderHistoryModal').hidden = true; };
        $('#refundConfirm').onclick = confirmRefund;
        document.querySelectorAll('#refundMethods .pay-method').forEach((b) => {
            b.onclick = () => {
                state.refund.method = b.dataset.method;
                document.querySelectorAll('#refundMethods .pay-method').forEach((x) => x.classList.toggle('active', x === b));
            };
        });
        $('#btnCloseReceipt').onclick = async () => {
            $('#receiptModal').hidden = true;
            await renderTables();
            showScreen('screen-tables');
        };

        const discountInput = $('#discountInput');
        if (discountInput) {
            discountInput.oninput = () => { state.discountDirty = true; scheduleDiscount(); };
            discountInput.onchange = () => { state.discountDirty = true; applyDiscountNow(); };
            discountInput.onblur = () => { if (state.discountDirty) { state.discountDirty = false; applyDiscountNow(); } };
            discountInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); discountInput.blur(); } };
        }
        const discountUnit = $('#discountUnit');
        if (discountUnit) discountUnit.onclick = toggleDiscountUnit;
        const itemDiscUnit = $('#itemDiscountUnit');
        if (itemDiscUnit) itemDiscUnit.onclick = () => {
            if (!state.itemDiscount) return;
            state.itemDiscount.type = state.itemDiscount.type === 'percent' ? 'amount' : 'percent';
            itemDiscUnit.textContent = discountUnitLabel(state.itemDiscount.type);
            $('#itemDiscountHint').textContent = itemDiscountHintText();
        };
        const itemDiscInput = $('#itemDiscountInput');
        if (itemDiscInput) itemDiscInput.oninput = () => {
            if (!state.itemDiscount) return;
            state.itemDiscount.value = S.num.parse(itemDiscInput.value || 0) || 0;
            $('#itemDiscountHint').textContent = itemDiscountHintText();
        };
        const itemDiscSave = $('#itemDiscountSave');
        if (itemDiscSave) itemDiscSave.onclick = () => saveItemDiscount(state.itemDiscount ? state.itemDiscount.value : 0);
        const itemDiscClear = $('#itemDiscountClear');
        if (itemDiscClear) itemDiscClear.onclick = () => saveItemDiscount(0);
        const itemDiscCancel = $('#itemDiscountCancel');
        if (itemDiscCancel) itemDiscCancel.onclick = () => { $('#itemDiscountModal').hidden = true; state.itemDiscount = null; };

        $('#btnVoidOrder').onclick = async () => {
            if (!state.order) return;
            if (!confirm('إلغاء الطلب بالكامل؟')) return;
            try {
                await S.order.void(state.order.id, 'إلغاء من الكاشير');
                state.order = null;
                await renderTables();
                showScreen('screen-tables');
                toast('تم إلغاء الطلب', 'ok');
            } catch (e) { toast(e.message, 'error'); }
        };

        $('#btnMenu').onclick = async () => { await renderMenuAdmin(); showScreen('screen-menu'); };
        $('#btnMenuBack').onclick = () => showScreen('screen-tables');
        $('#btnAddProduct').onclick = () => openProductModal(null);
        $('#menuSearch').oninput = () => renderMenuAdmin();
        $('#menuTabAll').onclick = () => { menuTab = 'all'; renderMenuAdmin(); };
        $('#menuTabPaused').onclick = () => { menuTab = 'paused'; renderMenuAdmin(); };
        $('#prodCancel').onclick = () => { $('#productModal').hidden = true; menuEditingProduct = null; };
        $('#prodDelete').onclick = deleteProductFromModal;
        $('#undoBtn').onclick = undoDelete;
        $('#undoClose').onclick = hideUndoBar;
        $('#prodSave').onclick = saveProductFromModal;
        $('#btnExportCsv').onclick = exportCsv;
        $('#btnExportJson').onclick = exportJson;
        $('#btnBackup').onclick = exportJson;
        const syncConnectBtn = $('#btnSyncConnect');
        if (syncConnectBtn) syncConnectBtn.onclick = doSyncConnect;
        const syncUploadBtn = $('#btnSyncUpload');
        if (syncUploadBtn) syncUploadBtn.onclick = async () => {
            try {
                syncUploadBtn.disabled = true;
                const up = await window.LuccaSync.syncNow('manual');
                toast(up.error ? ('المزامنة فشلت: ' + up.error) : ('تمت المزامنة — رفع ' + F.number(up.pushed || 0) + ' ونزّل ' + F.number(up.pulled || 0)), up.error ? 'error' : 'ok');
            } catch (e) { toast(e.message || 'تعذر الرفع', 'error'); }
            finally { syncUploadBtn.disabled = false; await renderSyncCard(); }
        };
        const syncRefreshBtn = $('#btnSyncRefresh');
        if (syncRefreshBtn) syncRefreshBtn.onclick = () => renderSyncCard();
        $('#btnLockdown').onclick = async () => {
            if (!confirm('قفل البرنامج فوراً؟ كل الشاشات هتتقفل والفتح بكود مدير بس.')) return;
            await activateLockdown('من قائمة المدير');
        };
        $('#btnUnlock').onclick = tryUnlock;
        $('#btnRestore').onclick = () => $('#restoreFile').click();
        $('#restoreFile').onchange = async (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            if (!confirm('استعادة النسخة هتضيف/تستبدل البيانات الحالية. نكمل؟')) return;
            // نسخة أمان تلقائية قبل أي عملية مدمّرة
            try { await S.backup.autoSnapshot(); await S.security.audit('backup.before_restore', { file: e.target.files[0] ? e.target.files[0].name : '' }); } catch (err) { /* مش حرج */ }
            try {
                const text = await file.text();
                await S.backup.restore(JSON.parse(text));
                toast('تم الاستعادة', 'ok');
                location.reload();
            } catch (err) { toast('فشل الاستعادة: ' + err.message, 'error'); }
        };
        $('#cashierName').onchange = (e) => S.settings.set('cashierName', e.target.value);
        $('#printerWidth').onchange = async (e) => { state.printerWidth = e.target.value; await S.settings.set('printerWidth', e.target.value); };
        const bds = $('#businessDayStart');
        const bdsInfo = $('#businessDayInfo');
        const showBusinessDay = async () => {
            if (!bds) return;
            const mins = await S.settings.get('businessDayStart', 60);
            const m = Number(mins) || 0;
            bds.value = String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
            if (bdsInfo) bdsInfo.textContent = 'حاليًا: من ' + clockLabel(m) + ' لـ ' + clockLabel(m) + ' من اليوم اللي بعده';
        };
        showBusinessDay();
        const saveBusinessDay = $('#btnSaveBusinessDay');
        if (saveBusinessDay) saveBusinessDay.onclick = async () => {
            try {
                const v = String(bds.value || '01:00').split(':');
                const mins = Math.max(0, Math.min(1439, (Number(v[0]) || 0) * 60 + (Number(v[1]) || 0)));
                await S.settings.set('businessDayStart', mins);
                await showBusinessDay();
                toast('تم حفظ بداية يوم العمل', 'ok');
            } catch (e) { toast(e.message || 'تعذر الحفظ', 'error'); }
        };

        window.addEventListener('online', refreshPills);
        window.addEventListener('offline', refreshPills);
        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            state.installPrompt = e;
            $('#btnInstall').hidden = false;
        });
        $('#btnInstall').onclick = async () => {
            if (!state.installPrompt) return;
            state.installPrompt.prompt();
            await state.installPrompt.userChoice;
            state.installPrompt = null;
            $('#btnInstall').hidden = true;
        };
        const verEl = document.querySelector('script[src*="app.js"]');
        const verMatch = verEl && verEl.src.match(/v=([\d.]+)/);
        $('#appVersion').textContent = 'الإصدار ' + (verMatch ? verMatch[1] : '—') + ' — محلي أولاً';
        setInterval(refreshPills, 20000);
    });

    window.LuccaApp = {
        renderNotifications: () => renderNotifications(),
        openBatman: () => openBatmanDrawer(),
        watch: () => window.LuccaWatch,
        async onSyncApplied() {
            if (!A.currentUser() || !$('#authScreen').hidden) return;
            if (state.order && $('#screen-order').classList.contains('active')) {
                const previous = state.order;
                const fresh = await S.order.get(previous.id);
                if (!state.order || state.order.id !== previous.id) return;
                if (!fresh || fresh.status !== 'open') {
                    $('#payModal').hidden = true;
                    state.pay = null;
                    state.order = null;
                    showScreen('screen-tables');
                    toast(fresh && fresh.status === 'settled' ? 'الطلب اتحصّل بالكامل على الأجهزة' : 'حالة الطلب اتغيرت على جهاز تاني', 'ok');
                } else {
                    if (fresh.paidTotal !== previous.paidTotal || fresh.total !== previous.total) {
                        $('#payModal').hidden = true;
                        state.pay = null;
                    }
                    state.order = fresh;
                    renderCart();
                }
            }
            if ($('#screen-tables').classList.contains('active')) {
                await renderTables();
                const notice = $('#toast');
                const last = state.lastReceipt;
                if (!notice.hidden && notice.textContent.startsWith('تم تسجيل دفعة ') && last && !last.settled && last.order) {
                    const synced = await S.order.get(last.order.id);
                    if (synced && synced.status === 'settled') {
                        toast('الطلب اتحصّل بالكامل بعد المزامنة: ' + money(synced.paidTotal) + ' · المتبقي صفر', 'ok');
                    }
                }
            }
            if ($('#screen-report').classList.contains('active') && A.isManager()) await renderReport();
        },
        onSyncConflict: (conflicts) => {
            if (!conflicts || !conflicts.length) return;
            const c = conflicts[0];
            const me = (window.LuccaAuth && window.LuccaAuth.currentUser && window.LuccaAuth.currentUser()) || state.user || null;
            const role = me && (me.role || (me.user && me.user.role));
            const msg = c.type === 'table_merged'
                ? 'طاولة ' + c.tableId + ': اتفتحت من جهازين — البنود اتدمجت في أوردر واحد'
                : 'طاولة ' + c.tableId + ': اتفتحت من جهازين — راجعها';
            if (role === 'manager') {
                toast(msg, 'error');
                // تنبيه ثابت في شاشة الطاولات لحد ما المدير يراجع
                const bar = document.getElementById('conflictBar');
                if (bar) {
                    bar.hidden = false;
                    bar.textContent = '⚠️ ' + msg + ' — اضغط للمراجعة';
                    bar.onclick = () => { renderTables(); bar.hidden = true; };
                }
            }
        }, state, renderTables, renderReport, openPay, confirmPay, printReceipt };

    // ================= باتمان =================


    // ================= الأجهزة والمزامنة =================
    /** حالة الربط بالسحابة + الربط الآمن (نسخة احتياطية ← ربط ← رفع بس). */
    async function renderSyncCard() {
        const text = $('#syncStateText');
        const form = $('#syncConnectForm');
        const connected = $('#syncConnected');
        if (!text || !form || !connected) return;
        let st;
        try { st = await window.LuccaSync.status(); } catch (e) { st = { connected: false }; }
        if (!st.connected) {
            form.hidden = false;
            connected.hidden = true;
            text.textContent = 'الجهاز مش مربوط بالسحابة — البيانات محلية على الجهاز بس.';
            return;
        }
        form.hidden = true;
        connected.hidden = false;
        const bits = [];
        bits.push('مربوط' + (st.restaurantName ? (' — ' + st.restaurantName) : ''));
        if (st.restaurantCode) bits.push('كود المطعم ' + st.restaurantCode);
        bits.push(st.lastSyncAt ? ('آخر مزامنة ' + displayStamp(st.lastSyncAt)) : 'لسه مزامنة أولى');
        bits.push(st.pending ? (F.number(st.pending) + ' صف مستني الرفع') : 'مفيش صفوف مستنية');
        bits.push('اتجاهين أوتوماتيك');
        if (st.lastError) bits.push('آخر خطأ: ' + st.lastError);
        text.textContent = bits.join(' · ');

        const list = $('#syncConflictsList');
        if (list) {
            list.textContent = '';
            let log = [];
            try { log = await window.LuccaSync.conflictLog(); } catch (e) { log = []; }
            if (log.length) {
                list.appendChild(el('p', 'muted', 'آخر تعارضات المزامنة:'));
                log.slice(0, 10).forEach((c) => {
                    const row = el('div', 'list-row');
                    row.appendChild(el('span', 'muted', displayStamp(c.at)));
                    row.appendChild(el('span', null, c.type === 'table_merged'
                        ? ('طاولة ' + c.tableId + ': اتدمجت في أوردر واحد (' + F.number(c.moved || 0) + ' بند)')
                        : ('طاولة ' + c.tableId + ': تعارض')));
                    list.appendChild(row);
                });
            }
        }
    }

    async function doSyncConnect() {
        const btn = $('#btnSyncConnect');
        const username = ($('#syncUsername').value || '').trim();
        const password = $('#syncPassword').value;
        if (!username || !password) { toast('اكتب يوزر وباسورد المدير', 'error'); return; }
        btn.disabled = true;
        try {
            // 1) نسخة احتياطية إجبارية الأول — مفيش ربط من غيرها
            toast('بننزّل نسخة احتياطية كاملة قبل الربط…', 'ok');
            await exportJson();
            // 2) الربط
            const res = await window.LuccaSync.connect({ username: username, password: password, deviceName: (await S.settings.get('cashierName', '')) || 'كاشير المحل' });
            $('#syncPassword').value = '';
            // 3) رفع بس (من غير نزول)
            toast('اتربط ✓ — بنرفع بيانات الجهاز…', 'ok');
            const up = await window.LuccaSync.uploadAll();
            window.LuccaSync.start();
            toast('تم الربط ✓ — اترفع ' + F.number(up.pushed || 0) + ' صف للسحابة. مفيش أي حاجة نزلت على الجهاز', 'ok');
            await renderSyncCard();
            await renderDevices();
        } catch (e) {
            toast(e.message || 'تعذر الربط بالسحابة', 'error');
            await renderSyncCard();
        } finally {
            btn.disabled = false;
        }
    }


    async function renderDevices() {
        const info = $('#syncInfo');
        const list = $('#devicesList');
        if (!info || !list) return;
        const c = await window.LuccaSync.config();
        if (!c) {
            info.textContent = 'الجهاز مش متزامن مع سيرفر — البيانات محلية بس.';
            list.innerHTML = '';
            return;
        }
        info.replaceChildren('المطعم: ' + (c.restaurantName || 'غير محدد') + ' • كود المطعم: ', el('bdi',null,c.restaurantCode),
            ' • آخر مزامنة: ', c.lastSyncAt ? displayStamp(c.lastSyncAt) : 'لسه');
        try {
            const res = await window.LuccaSync.devices();
            list.innerHTML = '';
            (res.devices || []).forEach((d) => {
                const row = document.createElement('div');
                row.className = 'device-row';
                const nm = document.createElement('div');
                const detail = el('span');
                detail.append(d.last_seen ? displayStamp(d.last_seen) : 'لسه', d.id === res.current ? ' • الجهاز ده' : '');
                nm.append(el('strong',null,d.name || 'جهاز'),detail);
                row.appendChild(nm);
                if (d.revoked) {
                    const badge = document.createElement('span');
                    badge.className = 'device-badge';
                    badge.textContent = 'مفصول';
                    row.appendChild(badge);
                } else if (d.id !== res.current && state.user && state.user.role === 'manager') {
                    const b = document.createElement('button');
                    b.className = 'btn small ghost';
                    b.type = 'button';
                    b.textContent = 'فصل الجهاز';
                    b.onclick = async () => {
                        if (!confirm('فصل الجهاز ده؟ مش هيقدر يزامن تاني.')) return;
                        try { await window.LuccaSync.revoke(d.id); toast('اتفصل ✓', 'ok'); await renderDevices(); }
                        catch (e) { toast(e.message || 'تعذر الفصل', 'error'); }
                    };
                    row.appendChild(b);
                }
                list.appendChild(row);
            });
        } catch (e) {
            info.textContent = 'تعذر تحميل الأجهزة: ' + (e.message || e);
        }
    }

    // ================= صفحة الحالة =================
    /** أحدث نسخة منشورة — بتتقرأ من sw.js نفسه (مش من الكاش). */
    async function latestVersion() {
        try {
            const res = await fetch('sw.js?t=' + Date.now(), { cache: 'no-store' });
            const text = await res.text();
            const m = text.match(/VERSION\s*=\s*'lucca-cashier-v([\d.]+)'/);
            return m ? m[1] : null;
        } catch (e) { return null; }
    }

    /** تحديث قوي: يفصل الـService Worker ويمسح الكاش ويعيد التحميل — البيانات مش بتتأثر. */
    async function forceUpdate() {
        try {
            if ('serviceWorker' in navigator) {
                const regs = await navigator.serviceWorker.getRegistrations();
                await Promise.all(regs.map((r) => r.unregister()));
            }
            if (window.caches && caches.keys) {
                const keys = await caches.keys();
                await Promise.all(keys.map((k) => caches.delete(k)));
            }
        } catch (e) { /* مش حرج */ }
        location.reload();
    }

    async function renderUpdate() {
        const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
        set('#upCurrent', APP_VERSION);
        try {
            const c = await window.LuccaSync.config();
            set('#upSync', !c ? 'مش مربوط بالسحابة' : (navigator.onLine ? 'متزامن' : 'أوفلاين — هيزامن لما النت يرجع'));
            set('#upLast', c && c.lastSyncAt ? window.LuccaFormat.dateTime(c.lastSyncAt) : '—');
            const pending = c ? (await DB.pendingOutbox(1000)).length : 0;
            set('#upPending', c ? window.LuccaFormat.digits(pending) : '—');
        } catch (e) {
            set('#upSync', 'تعذر القراءة');
        }
    }

    async function renderStatus() {
        const set = (id, v) => { const el2 = $(id); if (el2) el2.textContent = v; };
        try {
            const ver = (document.querySelector('script[src*="app.js"]') || {}).src || '';
            const m = ver.match(/v=([\d.]+)/);
            set('#stVersion', m ? m[1] : '—');

            const snaps = await S.backup.snapshots();
            const last = snaps && snaps.length ? snaps[snaps.length - 1] : null;
            $('#stBackup').replaceChildren(last ? displayStamp(last.at || last.id) : 'مفيش');

            const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
            set('#stSize', est && est.usage ? (Math.round((est.usage / 1048576) * 10) / 10) + ' ميجا' : '—');

            const counts = await new Promise((res) => {
                const rq = indexedDB.open('lucca_cashier');
                rq.onsuccess = () => {
                    const db = rq.result;
                    const tx = db.transaction(['orders', 'payments'], 'readonly');
                    const o = tx.objectStore('orders').count();
                    const p = tx.objectStore('payments').count();
                    let a = null; let b = null;
                    o.onsuccess = () => { a = o.result; if (b != null) res({ o: a, p: b }); };
                    p.onsuccess = () => { b = p.result; if (a != null) res({ o: a, p: b }); };
                };
                rq.onerror = () => res({ o: 0, p: 0 });
            });
            set('#stOrders', String(counts.o));
            set('#stPayments', String(counts.p));
            set('#stOnline', navigator.onLine ? 'متصل' : 'بدون إنترنت (شغال عادي)');
            set('#stHint', 'البيانات محفوظة على الجهاز — النسخة الاحتياطية اليومية بتتعمل تلقائياً أول ما تفتح البرنامج كل يوم.');
        } catch (e) {
            set('#stHint', 'تعذر قراءة الحالة: ' + (e.message || e));
        }
    }

    // ================= درج باتمان =================
    const BM_STORE = 'bm_chat_v1';

    function bmSaved() {
        try { return JSON.parse(localStorage.getItem(BM_STORE) || '[]'); } catch (e) { return []; }
    }

    function bmPersist(role, text) {
        try {
            const rows = bmSaved();
            rows.push({ role: role, text: String(text || '').slice(0, 500) });
            localStorage.setItem(BM_STORE, JSON.stringify(rows.slice(-50)));
        } catch (e) { /* التخزين ممتلئ أو مقفول */ }
    }

    function bmRestore() {
        const log = $('#batmanLog');
        const rows = bmSaved();
        if (!rows.length || log.dataset.restored) return;
        log.dataset.restored = '1';
        rows.forEach((r) => {
            const w = document.createElement('div');
            w.className = 'bm-msg ' + (r.role === 'user' ? 'bm-user' : 'bm-bot');
            const h = document.createElement('div');
            h.className = 'bm-head';
            h.textContent = r.text;
            w.appendChild(h);
            log.appendChild(w);
        });
    }

    // ================= حارس باتمان: تنبيهات من غير ما تسأل =================
    let watchTimer = null;
    async function startWatchdog() {
        if (!window.LuccaWatch) return;
        try { await window.LuccaWatch.init(); } catch (e) { /* الحارس ميفشلش التشغيل */ }
        if (watchTimer) clearInterval(watchTimer);
        watchTimer = setInterval(() => { window.LuccaWatch.run(); }, 15 * 60 * 1000);
    }

    function renderNotifications() {
        const box = $('#batmanNotifs');
        if (!box || !window.LuccaWatch) return;
        const rows = window.LuccaWatch.list();
        box.innerHTML = '';
        if (!rows.length) { box.hidden = true; return; }
        box.hidden = false;
        const head = document.createElement('div');
        head.className = 'bm-notifs-head';
        head.textContent = 'تنبيهات باتمان';
        box.appendChild(head);
        rows.slice(0, 12).forEach((n) => {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'bm-notif sev-' + (n.severity || 'info') + (n.read ? ' is-read' : '');
            const t = document.createElement('div');
            t.className = 'bm-notif-title';
            t.textContent = n.title;
            const b = document.createElement('div');
            b.className = 'bm-notif-body';
            b.textContent = n.body || '';
            const when = document.createElement('div');
            when.className = 'bm-notif-time';
            when.textContent = new Date(n.at).toLocaleString('ar-EG', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
            row.appendChild(t);
            if (n.body) row.appendChild(b);
            row.appendChild(when);
            row.onclick = async () => {
                await window.LuccaWatch.markRead(n.id);
                renderNotifications();
                const SCREENS = { tables: 'screen-tables', inventory: 'screen-stock', stock: 'screen-stock', reports: 'screen-report', report: 'screen-report', settings: 'screen-settings', menu: 'screen-menu', users: 'screen-users' };
                const target = n.action && SCREENS[n.action.screen];
                if (target) { try { showScreen(target); closeBatmanDrawer(); } catch (e) { /* الشاشة مش متاحة */ } }
            };
            box.appendChild(row);
        });
        if (rows.some((n) => !n.read)) {
            const mark = document.createElement('button');
            mark.type = 'button';
            mark.className = 'bm-notifs-clear';
            mark.textContent = 'علّم الكل مقروء';
            mark.onclick = async () => { await window.LuccaWatch.markAllRead(); renderNotifications(); };
            box.appendChild(mark);
        }
    }

    function openBatmanDrawer() {
        renderNotifications();
        bmRestore();
        renderBatmanChips();
        $('#batmanDrawer').hidden = false;
        document.body.classList.add('bm-open');
        setTimeout(() => $('#batmanQ').focus(), 120);
    }

    function closeBatmanDrawer() {
        $('#batmanDrawer').hidden = true;
        document.body.classList.remove('bm-open');
    }

    function toggleBatmanDrawer() {
        if ($('#batmanDrawer').hidden) openBatmanDrawer(); else closeBatmanDrawer();
    }


    // ================= التسجيل الصوتي (باتمان) =================
    const VOICE_MAX_MS = 60000;
    let recorder = null;
    let recChunks = [];
    let recTimer = null;
    let recStartedAt = 0;

    async function voiceUrl() {
        const saved = await S.settings.get('voiceUrl', '');
        return saved || 'https://lucca-voice.lucca-academy.workers.dev/voice';
    }

    async function toggleMic() {
        const btn = $('#batmanMic');
        if (recorder && recorder.state === 'recording') {
            recorder.stop();
            return;
        }
        if (!navigator.mediaDevices || !window.MediaRecorder) {
            toast('المتصفح ده مش بيدعم التسجيل', 'error');
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            recChunks = [];
            recorder = new MediaRecorder(stream);
            recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
            recorder.onstop = async () => {
                clearTimeout(recTimer);
                btn.classList.remove('recording');
                btn.textContent = '🎤';
                stream.getTracks().forEach((t) => t.stop());
                const blob = new Blob(recChunks, { type: recChunks[0] ? recChunks[0].type : 'audio/webm' });
                const ms = Date.now() - (recStartedAt || 0);
                if (ms < 800) { toast('التسجيل قصير جداً — اضغط واتكلم', 'error'); return; }
                if (blob.size > 8 * 1024 * 1024) { toast('التسجيل كبير — خليه أقصر', 'error'); return; }
                await sendVoice(blob);
            };
            recorder.start();
            recStartedAt = Date.now();
            btn.classList.add('recording');
            btn.textContent = '⏹';
            toast('بسجل… اضغط تاني عشان توقف (أقصى ٦٠ ثانية)', 'ok');
            recTimer = setTimeout(() => { if (recorder && recorder.state === 'recording') recorder.stop(); }, VOICE_MAX_MS);
        } catch (e) {
            toast('محتاج إذن المايك من المتصفح', 'error');
        }
    }

    async function uploadVoice(blob) {
        const url = await voiceUrl();
        const res = await fetch(url, { method: 'POST', headers: { 'content-type': blob.type || 'audio/webm' }, body: blob });
        if (!res.ok) throw new Error('server ' + res.status);
        const data = await res.json();
        if (data && data.error) throw new Error(data.error);
        return ((data && data.text) || '').trim();
    }

    async function sendVoice(blob) {
        const btn = $('#batmanMic');
        btn.disabled = true;
        try {
            const text = await uploadVoice(blob);
            const letters = (text || '').replace(/[^\p{L}\p{N}]/gu, '');
            const hasArabic = /[\u0600-\u06FF]/.test(text || '');
            if (letters.length < 3 || !hasArabic) {
                // Whisper بيرجّع جُمل إنجليزي مالهاش معنى على صوت مش كلام
                toast('مسمعتش كلام واضح — جرّب تاني', 'error');
                return;
            }
            $('#batmanQ').value = text;
            await askBatman();
        } catch (e) {
            // مفيش تسجيل بيضيع: بنحفظه على الجهاز ونعيد تلقائي
            try {
                const buf = await blob.arrayBuffer();
                await S.security.queueVoice({
                    id: 'vq-' + Date.now().toString(36),
                    at: new Date().toISOString(),
                    type: blob.type || 'audio/webm',
                    data: buf,
                    tries: 1,
                    lastError: String(e.message || e)
                });
                toast('الرفع فشل — التسجيل اتحفظ على الجهاز وهيتعاد لوحده', 'error');
            } catch (e2) {
                toast('مفيش نت — اكتب أو جرّب تاني', 'error');
            }
        } finally {
            btn.disabled = false;
        }
    }

    /** إعادة محاولة رفع التسجيلات المعلّقة (عند الفتح أو رجوع النت). */
    async function flushVoiceQueue() {
        let rows = [];
        try { rows = await S.security.listVoiceQueue(); } catch (e) { return; }
        if (!rows.length) return;
        for (const r of rows) {
            try {
                const blob = new Blob([r.data], { type: r.type });
                const text = await uploadVoice(blob);
                if (text) {
                    await S.security.deleteVoice(r.id);
                    $('#batmanQ').value = text;
                    toast('اترفع تسجيل كان معلّق: ' + text.slice(0, 40), 'ok');
                }
            } catch (e) {
                // لسه مفيش نت — نسيبها
                break;
            }
        }
    }

    // ================= بطاقة تأكيد الأوردر بالكلام =================
    function renderOrderCard(payload) {
        const d = payload.order;
        const log = $('#batmanLog');
        const wrap = document.createElement('div');
        wrap.className = 'bm-msg bm-bot bm-purchase';

        const head = document.createElement('div');
        head.className = 'bm-head';
        const tableLabel = 'طاولة ' + d.tableId;
        if (d.action === 'pay') head.textContent = 'فتح شاشة الدفع — ' + tableLabel;
        else if (d.action === 'add') head.textContent = 'إضافة على ' + tableLabel;
        else head.textContent = 'فتح أوردر — ' + tableLabel;
        wrap.appendChild(head);

        if (d.action !== 'pay') {
            const box = document.createElement('div');
            box.className = 'bm-items';
            d.items.forEach((it) => {
                const row = document.createElement('div');
                row.className = 'bm-item-row';
                row.style.gridTemplateColumns = 'minmax(0,2fr) 70px 90px';
                const nm = document.createElement('span');
                nm.textContent = it.name;
                nm.style.fontWeight = '700';
                const q = document.createElement('span');
                q.textContent = '× ' + it.qty;
                const tot = document.createElement('span');
                tot.className = 'bm-line-total';
                tot.textContent = money(it.price * it.qty);
                row.appendChild(nm); row.appendChild(q); row.appendChild(tot);
                box.appendChild(row);
            });
            wrap.appendChild(box);
            const sum = document.createElement('div');
            sum.className = 'bm-sum';
            sum.textContent = 'الإجمالي: ' + money(d.total);
            wrap.appendChild(sum);
        } else {
            const note = document.createElement('div');
            note.className = 'bm-detail';
            note.textContent = 'الدفع نفسه بيتأكد من شاشة الدفع — مش هسجل أي مبلغ من هنا.';
            wrap.appendChild(note);
        }

        const actions = document.createElement('div');
        actions.className = 'batman-chips';
        const go = document.createElement('button');
        go.type = 'button';
        go.className = 'btn small';
        go.textContent = d.action === 'pay' ? 'افتح شاشة الدفع' : '✅ نفّذ الطلب';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn small ghost';
        cancel.textContent = 'إلغاء';
        cancel.onclick = () => {
            actions.remove();
            const done = document.createElement('div');
            done.className = 'bm-detail';
            done.textContent = 'تمام، اتلغى — مفيش حاجة اتعملت.';
            wrap.appendChild(done);
            bmPersist('bot', 'اتلغى — مفيش حاجة اتعملت');
        };

        go.onclick = async () => {
            go.disabled = true;
            try {
                if (d.action === 'pay') {
                    const order = await S.order.openForTable(d.tableId);
                    closeBatmanDrawer();
                    await loadOrder(order.id);
                    state.pay = null;
                    openPay();
                    if (d.method) chooseMethod(d.method);
                    bmPersist('bot', 'فتحت شاشة الدفع للطاولة ' + d.tableId);
                    return;
                }
                const order = await S.order.openForTable(d.tableId);
                const products = await S.menu.products();
                for (const it of d.items) {
                    const prod = products.find((p) => p.id === it.productId);
                    for (let i = 0; i < it.qty; i++) {
                        await S.order.addProduct(order.id, prod, null);
                    }
                }
                await renderTables();
                actions.remove();
                const done = document.createElement('div');
                done.className = 'bm-sum bm-ok';
                done.textContent = 'تم — الطاولة ' + d.tableId + ' عليها أوردر بـ' + money(d.total) + ' ✓';
                wrap.appendChild(done);
                bmPersist('bot', 'تم تنفيذ طلب على طاولة ' + d.tableId + ' بـ' + money(d.total));
                toast('تم تنفيذ الطلب ✓', 'ok');
            } catch (e) {
                toast(e.message || 'تعذر التنفيذ', 'error');
                go.disabled = false;
            }
        };
        actions.appendChild(go); actions.appendChild(cancel);
        wrap.appendChild(actions);
        log.appendChild(wrap);
        wrap.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    function renderBatmanChips() {
        const box = $('#batmanChips');
        if (!box || box.dataset.ready) return;
        box.dataset.ready = '1';
        (window.LuccaBatman ? window.LuccaBatman.suggestions : []).forEach((q) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'chip';
            b.textContent = q;
            b.onclick = () => { $('#batmanQ').value = q; askBatman(); };
            box.appendChild(b);
        });
    }

    function addBatmanMessage(role, payload) {
        const log = $('#batmanLog');
        const wrap = document.createElement('div');
        wrap.className = 'bm-msg ' + (role === 'user' ? 'bm-user' : 'bm-bot');
        const head = document.createElement('div');
        head.className = 'bm-head';
        head.textContent = payload.headline;
        wrap.appendChild(head);
        if (payload.numbers && payload.numbers.length) {
            const list = document.createElement('div');
            list.className = 'bm-nums';
            payload.numbers.forEach((n) => {
                const row = document.createElement('div');
                row.className = 'bm-num-row';
                const l = document.createElement('span');
                l.textContent = n.label;
                const v = document.createElement('strong');
                v.textContent = n.value;
                row.appendChild(l); row.appendChild(v);
                list.appendChild(row);
            });
            wrap.appendChild(list);
        }
        if (payload.detail) {
            const d = document.createElement('div');
            d.className = 'bm-detail';
            d.textContent = payload.detail;
            wrap.appendChild(d);
        }
        if (payload.suggestions && payload.suggestions.length) {
            const box = document.createElement('div');
            box.className = 'batman-chips';
            payload.suggestions.forEach((q) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'chip';
                b.textContent = q;
                b.onclick = () => { $('#batmanQ').value = q; askBatman(); };
                box.appendChild(b);
            });
            wrap.appendChild(box);
        }
        log.appendChild(wrap);
        wrap.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }


    // ================= بطاقة مراجعة فاتورة المشتريات (باتمان) =================

    // ================= بطاقة تأكيد مصروف (باتمان) =================
    function renderExpenseCard(payload) {
        const e = payload.expense;
        const log = $('#batmanLog');
        const wrap = document.createElement('div');
        wrap.className = 'bm-msg bm-bot bm-purchase';
        const head = document.createElement('div');
        head.className = 'bm-head';
        head.textContent = 'مصروف: ' + e.category + ' — ' + money(e.amount);
        wrap.appendChild(head);
        const note = document.createElement('div');
        note.className = 'bm-detail';
        note.textContent = 'مش هسجله غير لما تأكد.';
        wrap.appendChild(note);

        const actions = document.createElement('div');
        actions.className = 'batman-chips';
        const go = document.createElement('button');
        go.type = 'button';
        go.className = 'btn small';
        go.textContent = '✅ سجّل المصروف';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn small ghost';
        cancel.textContent = 'إلغاء';
        cancel.onclick = () => {
            actions.remove();
            const done = document.createElement('div');
            done.className = 'bm-detail';
            done.textContent = 'تمام، اتلغى — مفيش حاجة اتسجلت.';
            wrap.appendChild(done);
        };
        go.onclick = async () => {
            go.disabled = true;
            try {
                await S.expenses.create({ category: e.category, amount: e.amount, note: 'من باتمان' });
                actions.remove();
                const done = document.createElement('div');
                done.className = 'bm-sum bm-ok';
                done.textContent = 'اتسجل: ' + e.category + ' بـ' + money(e.amount) + ' ✓';
                wrap.appendChild(done);
                bmPersist('bot', 'اتسجل مصروف ' + e.category + ' بـ' + money(e.amount));
                toast('اتسجل المصروف ✓', 'ok');
            } catch (err) {
                toast(err.message || 'تعذر التسجيل', 'error');
                go.disabled = false;
            }
        };
        actions.appendChild(go); actions.appendChild(cancel);
        wrap.appendChild(actions);
        log.appendChild(wrap);
        wrap.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    async function renderPurchaseCard(payload) {
        const draft = payload.purchase;
        const log = $('#batmanLog');
        const wrap = document.createElement('div');
        wrap.className = 'bm-msg bm-bot bm-purchase';
        const head = document.createElement('div');
        head.className = 'bm-head';
        head.textContent = payload.headline || 'راجع الفاتورة قبل الحفظ';
        wrap.appendChild(head);

        const ingredients = await S.inventory.list();
        const rows = [];
        const box = document.createElement('div');
        box.className = 'bm-items';

        draft.items.forEach((it) => {
            const row = document.createElement('div');
            row.className = 'bm-item-row';

            const sel = document.createElement('select');
            ingredients.forEach((g) => {
                const o = document.createElement('option');
                o.value = g.id;
                o.textContent = g.name + ' (' + g.unit + ')';
                if (it.ingredientId === g.id) o.selected = true;
                sel.appendChild(o);
            });
            const newOpt = document.createElement('option');
            newOpt.value = '__new__';
            newOpt.textContent = '➕ إضافة "' + it.nameText + '" كمكوّن جديد';
            if (!it.ingredientId) newOpt.selected = true;
            sel.appendChild(newOpt);

            const qty = document.createElement('input');
            qty.type = 'number'; qty.min = '0'; qty.step = '0.01';
            qty.value = it.qty != null ? String(it.qty) : '';
            qty.placeholder = 'كمية';
            if (!it.qty) qty.classList.add('need');

            const unit = document.createElement('input');
            unit.type = 'text';
            unit.value = it.unit || 'كجم';
            unit.style.maxWidth = '78px';

            const price = document.createElement('input');
            price.type = 'number'; price.min = '0'; price.step = '0.01';
            price.value = it.unitPrice != null ? String(it.unitPrice) : '';
            price.placeholder = 'سعر الوحدة';
            if (it.unitPrice == null) price.classList.add('need');

            const totalEl = document.createElement('span');
            totalEl.className = 'bm-line-total';

            row.appendChild(sel); row.appendChild(qty); row.appendChild(unit); row.appendChild(price); row.appendChild(totalEl);
            box.appendChild(row);

            const recalc = () => {
                const q = S.num.parse(qty.value || 0);
                const pr = S.num.parse(price.value || 0);
                totalEl.textContent = (q > 0 && pr > 0) ? money(q * pr) : '—';
                const sum = rows.reduce((acc, r) => acc + (S.num.parse(r.qty.value || 0) * S.num.parse(r.price.value || 0)), 0);
                sumEl.textContent = 'إجمالي الفاتورة: ' + money(sum);
            };
            qty.oninput = recalc;
            price.oninput = recalc;
            rows.push({ sel, qty, unit, price, nameText: it.nameText });
        });
        wrap.appendChild(box);

        const sumEl = document.createElement('div');
        sumEl.className = 'bm-sum';
        wrap.appendChild(sumEl);

        if (draft.invoiceTotal) {
            const note = document.createElement('div');
            note.className = 'bm-detail';
            note.textContent = 'الإجمالي اللي قلته: ' + money(draft.invoiceTotal) + ' — محتاج سعر كل بند عشان أحسب صح (مش هخمّن).';
            wrap.appendChild(note);
        }

        const actions = document.createElement('div');
        actions.className = 'batman-chips';
        const save = document.createElement('button');
        save.type = 'button'; save.className = 'btn small'; save.textContent = '✅ حفظ الفاتورة';
        const cancel = document.createElement('button');
        cancel.type = 'button'; cancel.className = 'btn small ghost'; cancel.textContent = 'إلغاء';
        cancel.onclick = () => {
            wrap.classList.add('bm-cancelled');
            actions.remove();
            const done = document.createElement('div');
            done.className = 'bm-detail';
            done.textContent = 'تمام، ملغيت — مفيش حاجة اتسجلت.';
            wrap.appendChild(done);
        };
        save.onclick = async () => {
            save.disabled = true;
            try {
                const lines = [];
                for (const r of rows) {
                    const q = S.num.parse(r.qty.value || 0);
                    const pr = S.num.parse(r.price.value || 0);
                    if (!(q > 0)) throw new Error('فيه بند من غير كمية');
                    if (!(pr > 0)) throw new Error('فيه بند من غير سعر');
                    let id = r.sel.value;
                    if (id === '__new__') {
                        const created = await S.inventory.save({
                            name: r.nameText, unit: r.unit.value || 'كجم', cost: pr, minStock: 0
                        });
                        id = created.id;
                    }
                    lines.push({ ingredientId: id, qty: q, unitCost: pr });
                }
                await S.purchases.create({ invoiceNo: '', items: lines });
                actions.remove();
                box.remove();
                sumEl.textContent = 'تم تسجيل الفاتورة — المخزون اتحدّث ✓';
                sumEl.classList.add('bm-ok');
            } catch (e) {
                toast(e.message || 'تعذر الحفظ', 'error');
                save.disabled = false;
            }
        };
        actions.appendChild(save); actions.appendChild(cancel);
        wrap.appendChild(actions);

        log.appendChild(wrap);
        rows.forEach((r) => r.price.oninput());
        wrap.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    async function askBatman() {
        const input = $('#batmanQ');
        const q = (input.value || '').trim();
        if (!q) return;
        addBatmanMessage('user', { headline: q });
        bmPersist('user', q);
        input.value = '';
        const btn = $('#batmanSend');
        btn.disabled = true;
        try {
            const res = await window.LuccaBatman.ask(q);
            if (res && res.purchase) {
                await renderPurchaseCard(res);
            } else if (res && res.order) {
                renderOrderCard(res);
            } else if (res && res.expense) {
                renderExpenseCard(res);
            } else {
                addBatmanMessage('bot', res);
            }
        } catch (e) {
            addBatmanMessage('bot', { headline: 'حصلت مشكلة.', detail: e.message || '' });
        } finally {
            btn.disabled = false;
            input.focus();
        }
    }

})();
