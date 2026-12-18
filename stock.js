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
    async function renderCosts(root) {
        const rows = await S.cost.productCosts();
        const ingredients = await S.inventory.list();
        const card = el('div', 'list-card');
        card.appendChild(el('h2', null, 'تكلفة الأصناف وهامش الربح'));

        const withRecipe = rows.filter((r) => r.hasRecipe);
        const avgCost = withRecipe.length ? (withRecipe.reduce((s, r) => s + r.costPct, 0) / withRecipe.length) : 0;
        const summary = el('p', 'muted', withRecipe.length
            ? ('متوسط نسبة الكوست للأصناف المحددة: ' + avgCost.toFixed(1) + '% — المستهدف عادة ٢٨–٣٥% للكافيه.')
            : 'لسه مفيش مكوّنات محددة لأي صنف. اختار صنف واضبط مكوّناته عشان نحسب التكلفة والهامش.');
        card.appendChild(summary);

        rows.sort((a, b) => (b.price - b.cost) - (a.price - a.cost));
        rows.forEach((r) => {
            const row = el('div', 'list-row');
            const left = el('div');
            left.appendChild(el('div', null, r.name + (r.hasRecipe ? '' : ' — بدون مكوّنات')));
            left.appendChild(el('div', 'muted', 'سعر ' + money(r.price) + ' · تكلفة ' + money(r.cost) + (r.hasRecipe ? (' · هامش ' + r.marginPct + '% · كوست ' + r.costPct + '%') : '')));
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
            row.style.cssText = 'display:grid;grid-template-columns:1.4fr .7fr auto;gap:8px;align-items:center;';
            const sel = document.createElement('select');
            ingredients.forEach((i) => {
                const o = document.createElement('option');
                o.value = i.id;
                o.textContent = i.name + ' (' + i.unit + ' · ' + money(i.cost) + ')';
                sel.appendChild(o);
            });
            const qty = document.createElement('input');
            qty.type = 'number'; qty.min = '0'; qty.step = '0.001'; qty.placeholder = 'الكمية';
            if (line) { sel.value = line.ingredientId; qty.value = line.qty; }
            const del = el('button', 'btn small ghost', '✕');
            del.type = 'button';
            del.onclick = () => { linesBox.removeChild(row); };
            row.appendChild(sel); row.appendChild(qty); row.appendChild(del);
            row._fields = { sel, qty };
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
                    qty: Number(row._fields.qty.value || 0)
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
