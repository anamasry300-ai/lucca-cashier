/**
 * لوكا كاشير — شاشة المخزون والمشتريات والكوست
 * واجهة بس: كل القواعد والتحقق في LuccaServices (inventory / purchases / cost).
 */
(function (global) {
    'use strict';

    const S = window.LuccaServices;
    const $ = (sel, root) => (root || document).querySelector(sel);
    const el = (tag, cls, text) => {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    };
    const money = (n) => (Number(n) || 0).toFixed(2).replace(/\.00$/, '') + ' ج.م';

    function toast(msg, kind) {
        const t = document.getElementById('toast');
        if (!t) return;
        t.textContent = msg;
        t.className = 'toast' + (kind ? ' ' + kind : '');
        t.hidden = false;
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { t.hidden = true; }, 3200);
    }

    let currentTab = 'inv';

    // ================= المخزون =================
    async function renderInventory(root) {
        const rows = await S.inventory.list();
        const card = el('div', 'list-card');
        const head = el('div');
        head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;';
        head.appendChild(el('h2', null, 'المكوّنات (' + rows.length + ')'));
        const addBtn = el('button', 'btn small', '➕ مكوّن جديد');
        addBtn.type = 'button';
        addBtn.onclick = () => ingredientModal(null, () => renderStock(root));
        head.appendChild(addBtn);
        card.appendChild(head);

        if (!rows.length) {
            card.appendChild(el('p', 'muted', 'مفيش مكوّنات لسه. ابدأ بإضافة المكوّنات اللي بتشتريها (بن، لبن، سكر…).'));
        }

        rows.forEach((r) => {
            const row = el('div', 'list-row');
            const left = el('div');
            const title = el('div');
            title.style.cssText = 'font-weight:700;';
            title.textContent = r.name + (r.low ? ' ⚠️' : '');
            left.appendChild(title);
            left.appendChild(el('div', 'muted', 'المخزون: ' + Number(r.stock || 0) + ' ' + r.unit + ' · التكلفة: ' + money(r.cost) + ' / ' + r.unit + (r.minStock ? ' · حد التنبيه: ' + r.minStock : '')));
            row.appendChild(left);

            const acts = el('div');
            acts.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';
            const plus = el('button', 'btn small ghost', '+');
            plus.type = 'button';
            plus.onclick = async () => {
                const q = prompt('إضافة كمية ' + r.name + ' (' + r.unit + '):', '1');
                if (!q) return;
                try { await S.inventory.adjust(r.id, Number(q), 'adjust'); await renderStock(root); }
                catch (e) { toast(e.message, 'error'); }
            };
            const minus = el('button', 'btn small ghost', '−');
            minus.type = 'button';
            minus.onclick = async () => {
                const q = prompt('خصم كمية ' + r.name + ' (' + r.unit + '):', '1');
                if (!q) return;
                try { await S.inventory.adjust(r.id, -Math.abs(Number(q)), 'waste'); await renderStock(root); }
                catch (e) { toast(e.message, 'error'); }
            };
            const edit = el('button', 'btn small ghost', '✏️');
            edit.type = 'button';
            edit.onclick = () => ingredientModal(r, () => renderStock(root));
            acts.appendChild(plus); acts.appendChild(minus); acts.appendChild(edit);
            row.appendChild(acts);
            card.appendChild(row);
        });
        root.appendChild(card);
    }

    function ingredientModal(existing, done) {
        const modal = el('div', 'modal');
        const card = el('div', 'modal-card');
        card.appendChild(el('h2', null, existing ? 'تعديل مكوّن' : 'مكوّن جديد'));

        const name = document.createElement('input');
        name.type = 'text'; name.placeholder = 'مثال: حبوب بن';
        name.value = existing ? existing.name : '';
        const unit = document.createElement('select');
        S.inventory.units.forEach((u) => {
            const o = document.createElement('option');
            o.value = u; o.textContent = u;
            if (existing && existing.unit === u) o.selected = true;
            unit.appendChild(o);
        });
        const cost = document.createElement('input');
        cost.type = 'number'; cost.min = '0'; cost.step = '0.01'; cost.placeholder = 'تكلفة الوحدة';
        cost.value = existing ? existing.cost : '';
        const minStock = document.createElement('input');
        minStock.type = 'number'; minStock.min = '0'; minStock.step = '0.01'; minStock.placeholder = 'حد التنبيه (اختياري)';
        minStock.value = existing ? (existing.minStock || '') : '';

        [['اسم المكوّن', name], ['الوحدة', unit], ['تكلفة الوحدة (ج.م)', cost], ['حد التنبيه', minStock]].forEach(([label, input]) => {
            const l = el('label', null, label);
            l.appendChild(input);
            card.appendChild(l);
        });

        const actions = el('div', 'modal-actions');
        const cancel = el('button', 'btn ghost', 'رجوع');
        cancel.type = 'button';
        cancel.onclick = () => document.body.removeChild(modal);
        const save = el('button', 'btn', 'حفظ');
        save.type = 'button';
        save.onclick = async () => {
            save.disabled = true;
            try {
                await S.inventory.save({
                    id: existing ? existing.id : null,
                    name: name.value,
                    unit: unit.value,
                    cost: cost.value,
                    minStock: minStock.value || 0
                });
                document.body.removeChild(modal);
                toast('تم حفظ المكوّن ✓', 'ok');
                done && done();
            } catch (e) {
                toast(e.message || 'تعذر الحفظ', 'error');
                save.disabled = false;
            }
        };
        actions.appendChild(cancel); actions.appendChild(save);
        card.appendChild(actions);
        modal.appendChild(card);
        document.body.appendChild(modal);
        name.focus();
    }

    // ================= المشتريات =================
    async function renderPurchases(root) {
        const [items, purchases] = await Promise.all([S.inventory.list(), S.purchases.list(30)]);

        const card = el('div', 'list-card');
        const head = el('div');
        head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;';
        head.appendChild(el('h2', null, 'آخر المشتريات'));
        const addBtn = el('button', 'btn small', '🧾 تسجيل فاتورة مشتريات');
        addBtn.type = 'button';
        addBtn.onclick = () => purchaseModal(items, () => renderStock(root));
        head.appendChild(addBtn);
        card.appendChild(head);

        if (!purchases.length) card.appendChild(el('p', 'muted', 'مفيش مشتريات مسجلة.'));
        purchases.forEach((p) => {
            const row = el('div', 'list-row');
            const left = el('div');
            left.appendChild(el('div', null, (p.invoiceNo ? ('فاتورة ' + p.invoiceNo) : 'فاتورة مشتريات') + ' — ' + new Date(p.at).toLocaleDateString('ar-EG')));
            left.appendChild(el('div', 'muted', (p.items || []).length + ' بند · ' + (p.by && p.by.name ? ('سجلها ' + p.by.name) : '')));
            row.appendChild(left);
            row.appendChild(el('strong', null, money(p.total)));
            card.appendChild(row);
        });
        root.appendChild(card);
    }

    function purchaseModal(ingredients, done) {
        if (!ingredients.length) { toast('ضيف مكوّنات الأول في تبويب المخزون', 'error'); return; }
        const modal = el('div', 'modal');
        const card = el('div', 'modal-card');
        card.appendChild(el('h2', null, 'فاتورة مشتريات'));

        const invoiceNo = document.createElement('input');
        invoiceNo.type = 'text';
        invoiceNo.placeholder = 'رقم الفاتورة (اختياري)';
        const l0 = el('label', null, 'رقم الفاتورة');
        l0.appendChild(invoiceNo);
        card.appendChild(l0);

        const linesBox = el('div');
        linesBox.style.cssText = 'display:grid;gap:10px;margin-top:12px;';
        card.appendChild(linesBox);

        const totalEl = el('div');
        totalEl.style.cssText = 'font-weight:800;font-size:1.15rem;margin-top:12px;';
        card.appendChild(totalEl);

        function addLine() {
            const row = el('div');
            row.style.cssText = 'display:grid;grid-template-columns:1.4fr .7fr .8fr auto;gap:8px;align-items:center;';
            const sel = document.createElement('select');
            ingredients.forEach((i) => {
                const o = document.createElement('option');
                o.value = i.id;
                o.textContent = i.name + ' (' + i.unit + ')';
                sel.appendChild(o);
            });
            const qty = document.createElement('input');
            qty.type = 'number'; qty.min = '0'; qty.step = '0.01'; qty.placeholder = 'كمية';
            const unitCost = document.createElement('input');
            unitCost.type = 'number'; unitCost.min = '0'; unitCost.step = '0.01'; unitCost.placeholder = 'سعر الوحدة';
            const ing = ingredients.find((i) => i.id === sel.value);
            if (ing) unitCost.value = ing.lastCost || ing.cost || '';
            sel.onchange = () => {
                const i2 = ingredients.find((i) => i.id === sel.value);
                if (i2) unitCost.value = i2.lastCost || i2.cost || '';
                recalc();
            };
            qty.oninput = recalc;
            unitCost.oninput = recalc;
            const del = el('button', 'btn small ghost', '✕');
            del.type = 'button';
            del.onclick = () => { linesBox.removeChild(row); recalc(); };
            row.appendChild(sel); row.appendChild(qty); row.appendChild(unitCost); row.appendChild(del);
            row._fields = { sel, qty, unitCost };
            linesBox.appendChild(row);
            recalc();
        }

        function collect() {
            return [...linesBox.children].map((row) => ({
                ingredientId: row._fields.sel.value,
                qty: Number(row._fields.qty.value || 0),
                unitCost: Number(row._fields.unitCost.value || 0)
            })).filter((l) => l.qty > 0);
        }

        function recalc() {
            const total = collect().reduce((s, l) => s + l.qty * l.unitCost, 0);
            totalEl.textContent = 'إجمالي الفاتورة: ' + money(total);
        }

        addLine();
        const addLineBtn = el('button', 'btn small ghost', '➕ بند تاني');
        addLineBtn.type = 'button';
        addLineBtn.style.marginTop = '10px';
        addLineBtn.onclick = addLine;
        card.appendChild(addLineBtn);

        const actions = el('div', 'modal-actions');
        const cancel = el('button', 'btn ghost', 'رجوع');
        cancel.type = 'button';
        cancel.onclick = () => document.body.removeChild(modal);
        const save = el('button', 'btn', 'تسجيل الفاتورة');
        save.type = 'button';
        save.onclick = async () => {
            save.disabled = true;
            try {
                await S.purchases.create({ invoiceNo: invoiceNo.value, items: collect() });
                document.body.removeChild(modal);
                toast('تم تسجيل المشتريات وتحديث المخزون ✓', 'ok');
                done && done();
            } catch (e) {
                toast(e.message || 'تعذر التسجيل', 'error');
                save.disabled = false;
            }
        };
        actions.appendChild(cancel); actions.appendChild(save);
        card.appendChild(actions);
        modal.appendChild(card);
        document.body.appendChild(modal);
    }

    // ================= الكوست =================
    let costFilter = 'all';

    async function renderCosts(root) {
        const rows = await S.cost.productCosts();
        const ingredients = await S.inventory.list();
        const cfg = await S.cost.settings();

        // ---------- إعدادات التكلفة ----------
        const setCard = el('div', 'list-card');
        setCard.appendChild(el('h2', null, 'إعدادات حساب التكلفة'));

        const setRow = el('div', 'cost-settings');
        const targetIn = document.createElement('input');
        targetIn.type = 'number'; targetIn.min = '1'; targetIn.max = '99'; targetIn.step = '1';
        targetIn.value = cfg.targetMarginPct;
        const taxIn = document.createElement('input');
        taxIn.type = 'number'; taxIn.min = '0'; taxIn.max = '99'; taxIn.step = '0.5';
        taxIn.value = cfg.taxRate;
        const incBox = document.createElement('input');
        incBox.type = 'checkbox';
        incBox.checked = Boolean(cfg.taxIncluded);

        const mk = (label, input) => {
            const w = el('label', 'cost-field');
            w.appendChild(el('span', null, label));
            w.appendChild(input);
            return w;
        };
        setRow.appendChild(mk('مستهدف نسبة الكوست %', targetIn));
        setRow.appendChild(mk('نسبة الضريبة %', taxIn));
        const chkWrap = el('label', 'cost-field');
        chkWrap.appendChild(el('span', null, 'الأسعار شاملة الضريبة'));
        chkWrap.appendChild(incBox);
        setRow.appendChild(chkWrap);

        const saveCfg = el('button', 'btn small', 'حفظ الإعدادات');
        saveCfg.type = 'button';
        saveCfg.onclick = async () => {
            try {
                await S.cost.saveSettings({ targetMarginPct: targetIn.value, taxRate: taxIn.value, taxIncluded: incBox.checked });
                toast('تم حفظ إعدادات التكلفة ✓', 'ok');
                renderStock(root);
            } catch (e) { toast(e.message || 'تعذر الحفظ', 'error'); }
        };
        setRow.appendChild(saveCfg);
        setCard.appendChild(setRow);
        setCard.appendChild(el('p', 'muted', cfg.taxIncluded
            ? 'الضريبة محسوبة: الصافي = السعر ÷ (1 + ' + cfg.taxRate + '%)'
            : 'الأسعار من غير ضريبة — الصافي = السعر زي ما هو'));
        root.appendChild(setCard);

        // ---------- الفلاتر ----------
        const withRecipe = rows.filter((r) => r.hasRecipe);
        const above = withRecipe.filter((r) => r.aboveTarget);
        const losing = withRecipe.filter((r) => r.losing);
        const avgCost = withRecipe.length ? (withRecipe.reduce((s2, r) => s2 + r.costPct, 0) / withRecipe.length) : 0;

        const card = el('div', 'list-card');
        card.appendChild(el('h2', null, 'تكلفة الأصناف والهامش'));
        card.appendChild(el('p', 'muted', withRecipe.length
            ? ('متوسط نسبة الكوست: ' + avgCost.toFixed(1) + '% · المستهدف ' + cfg.targetMarginPct + '% · فوق المستهدف: ' + above.length + ' · خسرانة: ' + losing.length)
            : 'لسه مفيش مكوّنات محددة لأي صنف. اختار صنف واضبط مكوّناته عشان نحسب التكلفة والهامش.'));

        const tabs = el('div', 'cat-tabs');
        [['all', 'الكل'], ['above', 'فوق المستهدف (' + above.length + ')'], ['losing', 'خسرانة (' + losing.length + ')'], ['cat', 'متوسط الأقسام']].forEach(([id, label]) => {
            const b = el('button', 'cat-tab' + (costFilter === id ? ' active' : ''), label);
            b.type = 'button';
            b.onclick = () => { costFilter = id; renderStock(root); };
            tabs.appendChild(b);
        });
        card.appendChild(tabs);

        if (costFilter === 'cat') {
            const cats = await S.menu.categories();
            const catName = {};
            cats.forEach((c) => { catName[c.id] = c.icon + ' ' + c.title; });
            const groups = {};
            withRecipe.forEach((r) => {
                const k = r.categoryId || 'other';
                groups[k] = groups[k] || { sum: 0, n: 0, above: 0 };
                groups[k].sum += r.costPct;
                groups[k].n += 1;
                if (r.aboveTarget) groups[k].above += 1;
            });
            Object.keys(groups).sort().forEach((k) => {
                const g = groups[k];
                const row = el('div', 'list-row');
                row.appendChild(el('div', null, catName[k] || k));
                row.appendChild(el('div', 'muted', 'متوسط ' + (g.sum / g.n).toFixed(1) + '% · ' + g.n + ' صنف · ' + g.above + ' فوق المستهدف'));
                card.appendChild(row);
            });
            root.appendChild(card);
            return;
        }

        let list = rows;
        if (costFilter === 'above') list = above;
        else if (costFilter === 'losing') list = losing;
        list = list.slice().sort((a, b) => {
            if (a.hasRecipe !== b.hasRecipe) return a.hasRecipe ? -1 : 1;
            return b.costPct - a.costPct;
        });

        list.forEach((r) => {
            const row = el('div', 'list-row' + (r.aboveTarget ? ' warn-row' : ''));
            const left = el('div');
            left.appendChild(el('div', null, r.name + (r.hasRecipe ? '' : ' — بدون مكوّنات')));
            if (r.hasRecipe) {
                const parts = ['سعر ' + money(r.price)];
                if (r.netPrice !== r.price) parts.push('صافي ' + money(r.netPrice));
                parts.push('تكلفة ' + money(r.cost));
                parts.push('كوست ' + r.costPct + '%');
                parts.push('هامش ' + r.marginPct + '%');
                if (r.wastePct) parts.push('فاقد ' + r.wastePct + '%');
                left.appendChild(el('div', 'muted', parts.join(' · ')));
                const diff = Math.round((r.suggested - r.price) * 100) / 100;
                left.appendChild(el('div', diff > 0 ? 'danger' : 'ok-line',
                    diff > 0 ? ('السعر المقترح للمستهدف: ' + money(r.suggested) + ' (+' + money(diff) + ')') : 'السعر الحالي بيحقق المستهدف ✓'));
            } else {
                left.appendChild(el('div', 'muted', 'سعر ' + money(r.price) + ' — مفيش مكوّنات'));
            }
            row.appendChild(left);
            const btn = el('button', 'btn small ghost', '🧮 المكوّنات');
            btn.type = 'button';
            btn.onclick = () => recipeModal(r, ingredients, () => renderStock(root));
            row.appendChild(btn);
            card.appendChild(row);
        });
        root.appendChild(card);
    }

    async function recipeModal(product, ingredients, done) {
        if (!ingredients.length) { toast('ضيف مكوّنات الأول', 'error'); return; }
        const existing = await S.cost.getRecipe(product.id);
        const modal = el('div', 'modal');
        const card = el('div', 'modal-card');
        card.appendChild(el('h2', null, 'مكوّنات: ' + product.name));

        const linesBox = el('div');
        linesBox.style.cssText = 'display:grid;gap:10px;margin-top:10px;';
        card.appendChild(linesBox);

        function addLine(line) {
            const row = el('div');
            row.className = 'recipe-line';
            const sel = document.createElement('select');
            ingredients.forEach((i) => {
                const o = document.createElement('option');
                o.value = i.id;
                o.textContent = i.name + ' (' + money(i.cost) + ' / ' + i.unit + ')';
                sel.appendChild(o);
            });
            const qty = document.createElement('input');
            qty.type = 'number'; qty.min = '0'; qty.step = '0.01'; qty.placeholder = 'الكمية';
            const unit = document.createElement('select');
            const waste = document.createElement('input');
            waste.type = 'number'; waste.min = '0'; waste.max = '90'; waste.step = '1'; waste.placeholder = 'فاقد %';

            function fillUnits() {
                const ing = ingredients.find((i) => i.id === sel.value);
                const base = ing ? ing.unit : 'كجم';
                const opts = base === 'كجم' ? ['جم', 'كجم'] : base === 'لتر' ? ['مل', 'لتر'] : [base];
                unit.innerHTML = '';
                opts.forEach((u) => {
                    const o = document.createElement('option');
                    o.value = u;
                    o.textContent = u;
                    unit.appendChild(o);
                });
                unit.value = opts[0];
            }
            sel.onchange = fillUnits;
            fillUnits();

            if (line) {
                sel.value = line.ingredientId;
                fillUnits();
                qty.value = line.inputQty != null ? line.inputQty : line.qty;
                unit.value = line.inputUnit || line.unit || unit.value;
                waste.value = line.waste || 0;
            }

            const del = el('button', 'btn small ghost', '✕');
            del.type = 'button';
            del.onclick = () => { linesBox.removeChild(row); };
            row.appendChild(sel); row.appendChild(qty); row.appendChild(unit); row.appendChild(waste); row.appendChild(del);
            row._fields = { sel, qty, unit, waste };
            linesBox.appendChild(row);
        }

        if (existing && (existing.lines || []).length) existing.lines.forEach(addLine);
        else addLine();

        const addBtn = el('button', 'btn small ghost', '➕ مكوّن تاني');
        addBtn.type = 'button';
        addBtn.style.marginTop = '10px';
        addBtn.onclick = () => addLine();
        card.appendChild(addBtn);

        const actions = el('div', 'modal-actions');
        const cancel = el('button', 'btn ghost', 'رجوع');
        cancel.type = 'button';
        cancel.onclick = () => document.body.removeChild(modal);
        const save = el('button', 'btn', 'حفظ');
        save.type = 'button';
        save.onclick = async () => {
            save.disabled = true;
            try {
                const lines = [...linesBox.children].map((row) => ({
                    ingredientId: row._fields.sel.value,
                    qty: Number(row._fields.qty.value || 0),
                    unit: row._fields.unit.value,
                    waste: Number(row._fields.waste.value || 0)
                })).filter((l) => l.qty > 0);
                await S.cost.setRecipe(product.id, lines);
                document.body.removeChild(modal);
                toast('تم حفظ مكوّنات الصنف ✓', 'ok');
                done && done();
            } catch (e) {
                toast(e.message || 'تعذر الحفظ', 'error');
                save.disabled = false;
            }
        };
        actions.appendChild(cancel); actions.appendChild(save);
        card.appendChild(actions);
        modal.appendChild(card);
        document.body.appendChild(modal);
    }

    // ================= الغلاف =================
    async function renderStock(root) {
        root.innerHTML = '';
        const tabs = el('div', 'cat-tabs');
        [['inv', '📦 المخزون'], ['pur', '🧾 المشتريات'], ['cost', '🧮 الكوست']].forEach(([id, label]) => {
            const b = el('button', 'cat-tab' + (currentTab === id ? ' active' : ''), label);
            b.type = 'button';
            b.onclick = () => { currentTab = id; renderStock(root); };
            tabs.appendChild(b);
        });
        root.appendChild(tabs);

        try {
            if (currentTab === 'inv') await renderInventory(root);
            else if (currentTab === 'pur') await renderPurchases(root);
            else await renderCosts(root);
        } catch (e) {
            root.appendChild(el('p', 'muted', e.message || 'تعذر تحميل البيانات'));
        }
    }

    global.LuccaStock = { render: renderStock, setTab: (t) => { currentTab = t; } };
})(window);
