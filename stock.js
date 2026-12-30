/**
 * لوكا كاشير — شاشة المخزون والمشتريات والكوست
 * واجهة بس: كل القواعد والتحقق في LuccaServices (inventory / purchases / cost).
 */
(function (global) {
    'use strict';

    const S = window.LuccaServices;
    const F = window.LuccaFormat;
    const $ = (sel, root) => (root || document).querySelector(sel);
    const el = (tag, cls, text) => {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    };
    const money = F.money;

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
        if (!rows.length) {
            const seedBtn = el('button', 'btn small ghost', '⬇️ خامات أساسية');
            seedBtn.type = 'button';
            seedBtn.title = 'تحميل ١٣ خامة أساسية بأسعار مبدئية تعدّلها';
            seedBtn.onclick = async () => {
                try {
                    const r = await S.inventory.seedDefaults();
                    toast('اتضاف ' + r.added + ' خامة بأسعار مبدئية — عدّل الأسعار على مزاجك', 'ok');
                    await renderStock(root);
                } catch (e) { toast(e.message, 'error'); }
            };
            head.appendChild(seedBtn);
        }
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
                const q = prompt(F.digits('إضافة كمية ' + r.name + ' (' + r.unit + '):'), '1');
                if (!q) return;
                try { await S.inventory.adjust(r.id, Number(q), 'adjust'); await renderStock(root); }
                catch (e) { toast(e.message, 'error'); }
            };
            const minus = el('button', 'btn small ghost', '−');
            minus.type = 'button';
            minus.onclick = async () => {
                const q = prompt(F.digits('خصم كمية ' + r.name + ' (' + r.unit + '):'), '1');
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
    // ================== الجرد ==================
    let countDraft = {};   // ingredientId -> القيمة المكتوبة

    async function renderCount(root) {
        const rows = await S.inventory.list();
        const card = el('div', 'list-card');
        const head = el('div');
        head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;';
        head.appendChild(el('h2', null, 'جرد فعلي (' + rows.length + ' مكوّن)'));
        card.appendChild(head);
        card.appendChild(el('p', 'muted', 'اكتب الكمية اللي عدّيتها فعليًا جنب كل مكوّن. اللي تسيبه فاضي مش هيتغير. عند الحفظ المخزون بيظبط على المعدود، وكل فرق بيتسجل حركة "جرد" باسمك.'));
        if (!rows.length) {
            card.appendChild(el('p', 'muted', 'مفيش مكوّنات لسه — ضيفها من تبويب المخزون الأول.'));
            root.appendChild(card);
            return;
        }

        const list = el('div', 'count-list');
        rows.forEach((r) => {
            const line = el('div', 'count-row');
            const info = el('div', 'count-info');
            info.appendChild(el('div', 'count-name', r.name));
            info.appendChild(el('div', 'count-expected', 'المتوقع: ' + F.number(r.stock || 0) + ' ' + r.unit));
            line.appendChild(info);

            const input = document.createElement('input');
            input.type = 'number';
            input.step = '0.001';
            input.inputMode = 'decimal';
            input.className = 'count-input';
            input.placeholder = 'المعدود';
            input.value = countDraft[r.id] != null ? countDraft[r.id] : '';
            const diffEl = el('div', 'count-diff');
            const paint = () => {
                const raw = input.value;
                if (raw === '') { diffEl.textContent = ''; diffEl.className = 'count-diff'; return; }
                const diff = Math.round((Number(raw) - Number(r.stock || 0)) * 1000) / 1000;
                diffEl.textContent = (diff > 0 ? '+' : '') + F.number(diff) + ' ' + r.unit;
                diffEl.className = 'count-diff' + (diff > 0 ? ' up' : diff < 0 ? ' down' : ' zero');
            };
            input.oninput = () => { countDraft[r.id] = input.value; paint(); };
            paint();
            line.appendChild(input);
            line.appendChild(diffEl);
            list.appendChild(line);
        });
        card.appendChild(list);

        const note = document.createElement('input');
        note.type = 'text';
        note.id = 'stocktakeNote';
        note.placeholder = 'ملاحظة (اختياري) — مثال: جرد آخر اليوم';
        note.className = 'count-note';
        card.appendChild(note);

        const actions = el('div', 'row-actions');
        const save = el('button', 'btn', '✅ حفظ الجرد');
        save.type = 'button';
        save.onclick = async () => {
            const payload = Object.keys(countDraft).filter((k) => countDraft[k] !== '').map((k) => ({ ingredientId: k, counted: countDraft[k] }));
            if (!payload.length) { toast('اكتب كمية معدودة لصنف واحد على الأقل', 'error'); return; }
            if (!confirm('حفظ الجرد وتظبيط المخزون على ' + payload.length + ' صنف؟')) return;
            try {
                const rec = await S.inventory.stocktake({ note: note.value, rows: payload });
                countDraft = {};
                toast('تم حفظ الجرد ' + rec.id + ' — فرق ' + money(rec.totals.diffValue), 'ok');
                await renderStock(root);
            } catch (e) { toast(e.message || 'تعذر الحفظ', 'error'); }
        };
        const clear = el('button', 'btn ghost', 'مسح المكتوب');
        clear.type = 'button';
        clear.onclick = () => { countDraft = {}; renderStock(root); };
        actions.appendChild(save); actions.appendChild(clear);
        card.appendChild(actions);
        root.appendChild(card);

        // سجل الجردات
        const history = await S.inventory.stocktakes(20);
        const histCard = el('div', 'list-card');
        histCard.appendChild(el('h2', null, 'جردات محفوظة (' + history.length + ')'));
        if (!history.length) histCard.appendChild(el('p', 'muted', 'لسه مفيش جرد محفوظ.'));
        history.forEach((h) => {
            const row = el('div', 'list-row');
            const left = el('div');
            left.appendChild(el('div', 'strong', h.id));
            left.appendChild(el('div', 'muted', F.day(h.day) + ' · ' + F.number(h.totals.items) + ' صنف · ' + (h.totals.withDiff ? F.number(h.totals.withDiff) + ' بفروق' : 'مطابق')));
            row.appendChild(left);
            const right = el('div');
            right.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap';
            const val = el('b', null, (h.totals.diffValue > 0 ? '+' : '') + money(h.totals.diffValue));
            val.className = h.totals.diffValue < 0 ? 'danger' : '';
            right.appendChild(val);
            const open = el('button', 'btn small ghost', 'تفاصيل');
            open.type = 'button';
            open.onclick = () => showStocktake(h);
            right.appendChild(open);
            const csv = el('button', 'btn small ghost', 'CSV');
            csv.type = 'button';
            csv.onclick = () => downloadStocktakeCsv(h);
            right.appendChild(csv);
            row.appendChild(right);
            histCard.appendChild(row);
        });
        root.appendChild(histCard);
    }

    function showStocktake(h) {
        const modal = el('div', 'modal');
        const card = el('div', 'modal-card');
        card.appendChild(el('h2', null, 'جرد ' + h.id));
        card.appendChild(el('p', 'muted', F.day(h.day) + (h.note ? ' · ' + h.note : '')));
        const table = el('div', 'count-list');
        (h.rows || []).forEach((r) => {
            const line = el('div', 'count-row');
            const info = el('div', 'count-info');
            info.appendChild(el('div', 'count-name', r.name));
            info.appendChild(el('div', 'count-expected', 'متوقع ' + F.number(r.expected) + ' · معدود ' + F.number(r.counted) + ' ' + r.unit));
            line.appendChild(info);
            const diff = el('div', 'count-diff' + (r.diff > 0 ? ' up' : r.diff < 0 ? ' down' : ' zero'), (r.diff > 0 ? '+' : '') + F.number(r.diff));
            line.appendChild(diff);
            table.appendChild(line);
        });
        card.appendChild(table);
        card.appendChild(el('p', 'muted', 'قيمة الفرق: ' + money(h.totals.diffValue)));
        const actions = el('div', 'modal-actions');
        const close = el('button', 'btn', 'رجوع');
        close.type = 'button';
        close.onclick = () => modal.remove();
        actions.appendChild(close);
        card.appendChild(actions);
        modal.appendChild(card);
        document.body.appendChild(modal);
    }

    function downloadStocktakeCsv(h) {
        const lines = [['الصنف', 'الوحدة', 'المتوقع', 'المعدود', 'الفرق', 'التكلفة/وحدة', 'قيمة الفرق']];
        (h.rows || []).forEach((r) => lines.push([r.name, r.unit, r.expected, r.counted, r.diff, r.cost || 0, Math.round(r.diff * (r.cost || 0) * 100) / 100]));
        lines.push(['', '', '', '', '', 'الإجمالي', h.totals.diffValue]);
        const csv = '\uFEFF' + lines.map((row) => row.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'lucca-stocktake-' + h.id + '.csv';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }

    async function renderPurchases(root) {
        const [items, purchases, suppliers, balances] = await Promise.all([
            S.inventory.list(), S.purchases.list(30), S.suppliers.list(), S.suppliers.balances()
        ]);

        // ---------- تنبيهات الأسعار ----------
        const alertsCard = await alertsSection(root);
        if (alertsCard) root.appendChild(alertsCard);

        // ---------- الموردين والأرصدة ----------
        const supCard = el('div', 'list-card');
        const supHead = el('div');
        supHead.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;';
        supHead.appendChild(el('h2', null, 'الموردين'));
        const addSup = el('button', 'btn small ghost', '➕ مورد جديد');
        addSup.type = 'button';
        addSup.onclick = () => supplierModal(null, () => renderStock(root));
        supHead.appendChild(addSup);
        supCard.appendChild(supHead);

        if (!balances.length) {
            supCard.appendChild(el('p', 'muted', 'مفيش موردين لسه. ضيف مورد الأول عشان تقدر تسجل فاتورة آجلة.'));
        } else {
            balances.forEach((b) => {
                const row = el('div', 'list-row');
                const left = el('div');
                left.appendChild(el('div', null, b.name));
                const invLabel = b.invoices === 1 ? 'فاتورة واحدة' : (b.invoices === 2 ? 'فاتورتين' : b.invoices + ' فواتير');
                const meta = (b.phone ? b.phone + ' · ' : '') + invLabel;
                left.appendChild(el('div', 'muted', meta));
                row.appendChild(left);
                const right = el('div');
                right.style.cssText = 'text-align:left;display:flex;flex-direction:column;gap:2px;';
                const dueEl = el('strong', null, 'متبقي ' + money(b.due));
                dueEl.style.color = b.due > 0 ? 'var(--danger, #b00020)' : 'inherit';
                dueEl.style.whiteSpace = 'nowrap';
                right.appendChild(dueEl);
                if (b.oldestDue) {
                    const od = el('span', 'muted', 'أقدم استحقاق ' + F.day(b.oldestDue));
                    od.style.whiteSpace = 'nowrap';
                    right.appendChild(od);
                }
                row.appendChild(right);
                row.onclick = () => supplierModal(b, () => renderStock(root));
                supCard.appendChild(row);
            });
        }
        root.appendChild(supCard);

        // ---------- الفواتير ----------
        const card = el('div', 'list-card');
        const head = el('div');
        head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;';
        head.appendChild(el('h2', null, 'آخر المشتريات'));
        const addBtn = el('button', 'btn small', '🧾 تسجيل فاتورة مشتريات');
        addBtn.type = 'button';
        addBtn.onclick = () => purchaseModal(items, suppliers, () => renderStock(root));
        head.appendChild(addBtn);
        card.appendChild(head);

        const supName = {};
        suppliers.forEach((x) => { supName[x.id] = x.name; });
        if (!purchases.length) card.appendChild(el('p', 'muted', 'مفيش مشتريات مسجلة.'));
        purchases.forEach((p) => {
            const total = Math.round((Number(p.total) || 0) * 100) / 100;
            const paid = Math.round((Number(p.paid) || 0) * 100) / 100;
            const due = Math.round((total - paid) * 100) / 100;
            const row = el('div', 'list-row');
            const left = el('div');
            const title = (p.invoiceNo ? ('فاتورة ' + p.invoiceNo) : 'فاتورة مشتريات') + ' — ' + F.day(p.at);
            left.appendChild(el('div', null, title));
            const bits = [];
            if (p.supplierId && supName[p.supplierId]) bits.push(supName[p.supplierId]);
            bits.push((p.items || []).length + ' بند');
            bits.push(p.payType === 'credit' ? 'آجل' : 'نقدي');
            if (p.dueDate && p.payType === 'credit') bits.push('استحقاق ' + F.day(p.dueDate));
            left.appendChild(el('div', 'muted', bits.join(' · ')));
            row.appendChild(left);
            const right = el('div');
            right.style.cssText = 'text-align:left;display:flex;flex-direction:column;gap:2px;';
            const totalEl = el('strong', null, money(total));
            totalEl.style.whiteSpace = 'nowrap';
            right.appendChild(totalEl);
            if (due > 0.009) {
                const d = el('span', null, 'متبقي ' + money(due));
                d.style.color = 'var(--danger, #b00020)';
                d.style.whiteSpace = 'nowrap';
                right.appendChild(d);
                const pay = el('button', 'btn small ghost', '💵 دفعة');
                pay.type = 'button';
                pay.onclick = () => paymentModal(p, () => renderStock(root));
                right.appendChild(pay);
            } else if (p.payType === 'credit') {
                right.appendChild(el('span', 'muted', 'مسددة ✓'));
            }
            row.appendChild(right);
            card.appendChild(row);
        });
        root.appendChild(card);
    }

    function supplierModal(existing, done) {
        const modal = el('div', 'modal');
        const card = el('div', 'modal-card');
        card.appendChild(el('h2', null, existing ? 'تعديل مورد' : 'مورد جديد'));

        const name = document.createElement('input');
        name.type = 'text';
        name.placeholder = 'اسم المورد';
        name.value = existing ? existing.name : '';
        const ln = el('label', null, 'الاسم'); ln.appendChild(name); card.appendChild(ln);

        const phone = document.createElement('input');
        phone.type = 'tel';
        phone.inputMode = 'tel';
        phone.placeholder = 'رقم التليفون (اختياري)';
        phone.value = existing ? (existing.phone || '') : '';
        const lp = el('label', null, 'التليفون'); lp.appendChild(phone); card.appendChild(lp);

        const notes = document.createElement('input');
        notes.type = 'text';
        notes.placeholder = 'ملاحظات (اختياري)';
        notes.value = existing ? (existing.notes || '') : '';
        const lno = el('label', null, 'ملاحظات'); lno.appendChild(notes); card.appendChild(lno);

        if (existing && existing.invoices > 0) {
            const info = el('p', 'muted', 'إجمالي فواتيره ' + money(existing.total) + ' · مدفوع ' + money(existing.paid) + ' · متبقي ' + money(existing.due) + (existing.oldestDue ? (' · أقدم استحقاق ' + F.day(existing.oldestDue)) : ''));
            card.appendChild(info);
            const stmt = el('button', 'btn small ghost', '📄 كشف حساب');
            stmt.type = 'button';
            stmt.onclick = () => supplierStatement(existing);
            card.appendChild(stmt);
        }

        const actions = el('div', 'modal-actions');
        const cancel = el('button', 'btn ghost', 'رجوع');
        cancel.type = 'button';
        cancel.onclick = () => document.body.removeChild(modal);
        const save = el('button', 'btn', 'حفظ');
        save.type = 'button';
        save.onclick = async () => {
            save.disabled = true;
            try {
                await S.suppliers.save({ id: existing ? existing.id : null, name: name.value, phone: phone.value, notes: notes.value });
                document.body.removeChild(modal);
                toast('تم حفظ المورد ✓', 'ok');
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
        setTimeout(() => name.focus(), 50);
    }

    /** كشف حساب مورد: كل فواتيره ودفعاته وترتيبها بالتاريخ. */
    async function supplierStatement(supplier) {
        let purchases = [];
        try { purchases = await S.purchases.list(200); } catch (e) { toast(e.message || 'تعذر التحميل', 'error'); return; }
        const mine = purchases.filter((p) => p.supplierId === supplier.id)
            .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));

        const modal = el('div', 'modal');
        const card = el('div', 'modal-card');
        card.appendChild(el('h2', null, 'كشف حساب — ' + supplier.name));
        card.appendChild(el('p', 'muted', 'إجمالي ' + money(supplier.total) + ' · مدفوع ' + money(supplier.paid) + ' · متبقي ' + money(supplier.due)));

        if (!mine.length) {
            card.appendChild(el('p', 'muted', 'مفيش فواتير مسجلة للمورد ده.'));
        } else {
            let running = 0;
            mine.forEach((p) => {
                const total = Math.round((Number(p.total) || 0) * 100) / 100;
                const paid = Math.round((Number(p.paid) || 0) * 100) / 100;
                running = Math.round((running + (total - paid)) * 100) / 100;
                const row = el('div', 'list-row');
                const left = el('div');
                left.appendChild(el('div', null, F.day(p.at) + (p.invoiceNo ? (' · فاتورة ' + p.invoiceNo) : '') + (p.payType === 'credit' ? ' · آجل' : ' · نقدي')));
                const parts = ['إجمالي ' + money(total), 'مدفوع ' + money(paid)];
                if (total - paid > 0.009) parts.push('متبقي ' + money(total - paid));
                if (p.dueDate && p.payType === 'credit') parts.push('استحقاق ' + F.day(p.dueDate));
                left.appendChild(el('div', 'muted', parts.join(' · ')));
                row.appendChild(left);
                const right = el('div');
                right.style.cssText = 'text-align:left;';
                const bal = el('strong', null, 'الرصيد ' + money(running));
                bal.style.whiteSpace = 'nowrap';
                right.appendChild(bal);
                row.appendChild(right);
                card.appendChild(row);
            });
        }

        const actions = el('div', 'modal-actions');
        const close = el('button', 'btn ghost', 'رجوع');
        close.type = 'button';
        close.onclick = () => document.body.removeChild(modal);
        actions.appendChild(close);
        card.appendChild(actions);
        modal.appendChild(card);
        document.body.appendChild(modal);
    }

    function paymentModal(purchase, done) {
        const total = Math.round((Number(purchase.total) || 0) * 100) / 100;
        const paid = Math.round((Number(purchase.paid) || 0) * 100) / 100;
        const due = Math.round((total - paid) * 100) / 100;
        const modal = el('div', 'modal');
        const card = el('div', 'modal-card');
        card.appendChild(el('h2', null, 'دفعة على فاتورة'));
        card.appendChild(el('p', 'muted', 'المتبقي على الفاتورة: ' + money(due)));

        const amount = document.createElement('input');
        amount.type = 'number';
        amount.min = '0';
        amount.step = '0.01';
        amount.value = String(due);
        const la = el('label', null, 'المبلغ'); la.appendChild(amount); card.appendChild(la);

        const note = document.createElement('input');
        note.type = 'text';
        note.placeholder = 'ملاحظة (اختياري)';
        const ln = el('label', null, 'ملاحظة'); ln.appendChild(note); card.appendChild(ln);

        const actions = el('div', 'modal-actions');
        const cancel = el('button', 'btn ghost', 'رجوع');
        cancel.type = 'button';
        cancel.onclick = () => document.body.removeChild(modal);
        const save = el('button', 'btn', 'تسجيل الدفعة');
        save.type = 'button';
        save.onclick = async () => {
            save.disabled = true;
            try {
                await S.purchases.pay(purchase.id, amount.value, 'cash', note.value);
                document.body.removeChild(modal);
                toast('تم تسجيل الدفعة ✓', 'ok');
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

    function purchaseModal(ingredients, suppliers, done) {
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

        // المورد
        const supplier = document.createElement('select');
        const optNone = document.createElement('option');
        optNone.value = '';
        optNone.textContent = 'بدون مورد';
        supplier.appendChild(optNone);
        (suppliers || []).forEach((sp) => {
            const o = document.createElement('option');
            o.value = sp.id;
            o.textContent = sp.name;
            supplier.appendChild(o);
        });
        const lsup = el('label', null, 'المورد'); lsup.appendChild(supplier); card.appendChild(lsup);

        // نقدي / آجل
        const payType = document.createElement('select');
        [['cash', 'نقدي — اتدفعت بالكامل'], ['credit', 'آجل — على الحساب']].forEach(([v, t]) => {
            const o = document.createElement('option');
            o.value = v;
            o.textContent = t;
            payType.appendChild(o);
        });
        const lpt = el('label', null, 'نوع الدفع'); lpt.appendChild(payType); card.appendChild(lpt);

        const creditBox = el('div');
        creditBox.style.cssText = 'display:none;gap:10px;grid-template-columns:1fr 1fr;';
        const dueDate = document.createElement('input');
        dueDate.type = 'date';
        const ldue = el('label', null, 'تاريخ الاستحقاق'); ldue.appendChild(dueDate);
        const paidNow = document.createElement('input');
        paidNow.type = 'number'; paidNow.min = '0'; paidNow.step = '0.01'; paidNow.placeholder = 'دفعة أولى (اختياري)';
        const lpaid = el('label', null, 'دفعة أولى'); lpaid.appendChild(paidNow);
        creditBox.appendChild(ldue); creditBox.appendChild(lpaid);
        card.appendChild(creditBox);

        payType.onchange = () => {
            const credit = payType.value === 'credit';
            creditBox.style.display = credit ? 'grid' : 'none';
            if (credit && !supplier.value) {
                const first = (suppliers || [])[0];
                if (first) supplier.value = first.id;
            }
        };

        const linesBox = el('div');
        linesBox.style.cssText = 'display:grid;gap:10px;margin-top:12px;';
        card.appendChild(linesBox);

        const totalEl = el('div');
        totalEl.style.cssText = 'font-weight:800;font-size:1.15rem;margin-top:12px;';
        card.appendChild(totalEl);

        function addLine() {
            const row = el('div');
            row.style.cssText = 'display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,.7fr) minmax(0,.8fr) auto;gap:8px;align-items:center;';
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
            [sel, qty, unitCost].forEach((n) => { n.style.minWidth = '0'; n.style.width = '100%'; });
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
                const res = await S.purchases.create({
                    invoiceNo: invoiceNo.value,
                    supplierId: supplier.value || null,
                    payType: payType.value,
                    dueDate: dueDate.value || null,
                    paid: paidNow.value,
                    items: collect()
                });
                document.body.removeChild(modal);
                toast('تم تسجيل المشتريات وتحديث المخزون ✓', 'ok');
                if (res && res.alerts && res.alerts.length) {
                    alertsModal(res.alerts, () => { done && done(); });
                } else {
                    done && done();
                }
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

    // ---------- تنبيهات الأسعار (باتمان) ----------
    const ALERT_REASONS = ['غلاوة السوق', 'مورد تاني', 'جودة أعلى', 'كمية أقل', 'سعر غلط', 'تجربة صنف جديد'];

    async function alertsSection(root) {
        let list = [];
        try { list = await S.prices.pending(); } catch (e) { return null; }
        if (!list.length) return null;
        const card = el('div', 'list-card');
        const head = el('div');
        head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;';
        head.appendChild(el('h2', null, 'تنبيهات الأسعار (' + list.length + ')'));
        card.appendChild(head);
        card.appendChild(el('p', 'muted', 'باتمان لاحظ فروق في أسعار الشراء — اكتب السبب عشان ميسألش تاني على نفس الحالة.'));
        list.slice(0, 12).forEach((a) => {
            const row = el('div', 'list-row');
            const left = el('div');
            const msg = el('div', null, a.message);
            msg.style.fontWeight = '700';
            left.appendChild(msg);
            left.appendChild(el('div', 'muted', a.ingredientName + (a.unit ? ' (' + a.unit + ')' : '') + ' · ' + F.day(a.at)));
            row.appendChild(left);
            const btn = el('button', 'btn small ghost', '✍️ السبب');
            btn.type = 'button';
            btn.style.whiteSpace = 'nowrap';
            btn.onclick = () => alertReasonModal(a, () => renderStock(root));
            row.appendChild(btn);
            card.appendChild(row);
        });
        return card;
    }

    function alertReasonModal(alert, done) {
        const modal = el('div', 'modal');
        const card = el('div', 'modal-card');
        card.appendChild(el('h2', null, 'باتمان بيسأل'));
        const q = el('p', null, alert.message);
        q.style.cssText = 'font-weight:700;font-size:1.02rem;line-height:1.5;';
        card.appendChild(q);

        const note = document.createElement('input');
        note.type = 'text';
        note.placeholder = 'اكتب السبب بكلامك';
        const ln = el('label', null, 'السبب');
        ln.appendChild(note);
        card.appendChild(ln);

        const chips = el('div');
        chips.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;';
        ALERT_REASONS.forEach((r) => {
            const c = el('button', 'btn small ghost', r);
            c.type = 'button';
            c.onclick = () => { note.value = r; note.focus(); };
            chips.appendChild(c);
        });
        card.appendChild(chips);

        const actions = el('div', 'modal-actions');
        const skip = el('button', 'btn ghost', 'بعدين');
        skip.type = 'button';
        skip.onclick = () => { document.body.removeChild(modal); done && done(); };
        const save = el('button', 'btn', 'سجّل السبب');
        save.type = 'button';
        save.onclick = async () => {
            save.disabled = true;
            try {
                await S.prices.resolve(alert.id, 'noted', note.value || 'بدون سبب');
                document.body.removeChild(modal);
                toast('اتسجل ✓ مش هيسأل تاني على الحالة دي', 'ok');
                done && done();
            } catch (e) {
                toast(e.message || 'تعذر التسجيل', 'error');
                save.disabled = false;
            }
        };
        actions.appendChild(skip);
        actions.appendChild(save);
        card.appendChild(actions);
        modal.appendChild(card);
        document.body.appendChild(modal);
        setTimeout(() => note.focus(), 50);
    }

    /** بعد تسجيل فاتورة فيها تنبيهات: بيسأل سؤال واحد ورا التاني. */
    function alertsModal(alerts, done) {
        let i = 0;
        const next = () => {
            if (i >= alerts.length) { done && done(); return; }
            const a = alerts[i++];
            alertReasonModal(a, next);
        };
        next();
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

    /** المصروفات: إضافة سريعة بتصنيفات جاهزة (ضغطة واحدة) + قائمة الشهر + إجمالي النهاردة. */
    async function renderExpenses(root) {
        const from = DB.dayKey(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
        const to = DB.dayKey();
        const sum = await S.expenses.summary(from, to);
        const today = await S.expenses.summary(to, to);
        const card = el('div', 'list-card');
        card.appendChild(el('h2', null, 'مصروفات الشهر (' + money(sum.total) + ')'));
        card.appendChild(el('p', 'muted', 'النهاردة: ' + money(today.total) + (today.count ? (' — ' + F.number(today.count) + ' مصروف') : '')));

        // تصنيفات جاهزة: ضغطة واحدة تختار التصنيف
        let picked = lastExpenseCategory() || S.expenses.categories[0];
        const chips = el('div', 'expense-chips');
        const paint = () => {
            chips.querySelectorAll('.expense-chip').forEach((b) => b.classList.toggle('active', b.dataset.cat === picked));
        };
        S.expenses.categories.forEach((c) => {
            const b = el('button', 'expense-chip', c);
            b.type = 'button';
            b.dataset.cat = c;
            b.onclick = () => { picked = c; rememberExpenseCategory(c); paint(); };
            chips.appendChild(b);
        });
        card.appendChild(chips);

        const form = el('div');
        form.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:10px 0;';
        const amount = el('input');
        amount.type = 'number';
        amount.min = '0';
        amount.inputMode = 'decimal';
        amount.placeholder = 'المبلغ (ج.م)';
        const note = el('input');
        note.type = 'text';
        note.placeholder = 'ملاحظة (اختياري)';
        const addBtn = el('button', 'btn small', '➕ سجّل المصروف');
        addBtn.type = 'button';
        addBtn.onclick = async () => {
            try {
                await S.expenses.create({ category: picked, amount: amount.value, note: note.value });
                rememberExpenseCategory(picked);
                toast('اتسجل ' + picked + ' ' + money(amount.value) + ' ✓', 'ok');
                await renderStock(root);
            } catch (e) { toast(e.message, 'error'); }
        };
        amount.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') addBtn.click(); });
        form.appendChild(amount); form.appendChild(addBtn); form.appendChild(note);
        note.style.gridColumn = '1 / -1';
        card.appendChild(form);
        paint();

        if (!sum.rows.length) {
            card.appendChild(el('p', 'muted', 'مفيش مصروفات متسجلة الشهر ده. اختار تصنيف، اكتب المبلغ، واضغط سجّل — وباتمان كمان بيسجلها بالكلام.'));
        }
        sum.rows.slice(0, 30).forEach((r) => {
            const row = el('div', 'list-row');
            const left = el('div');
            const t = el('div');
            t.style.cssText = 'font-weight:700;';
            t.textContent = r.category + ' — ' + money(r.amount);
            left.appendChild(t);
            left.appendChild(el('div', 'muted', r.day + (r.note ? ' · ' + r.note : '')));
            row.appendChild(left);
            card.appendChild(row);
        });
        const byCat = Object.keys(sum.byCategory).map((k) => k + ': ' + money(sum.byCategory[k])).join(' · ');
        if (byCat) card.appendChild(el('p', 'muted', byCat));
        root.appendChild(card);
    }

    /** آخر تصنيف مستخدم — عشان التسجيل السريع يبقى ضغطة واحدة. */
    function lastExpenseCategory() {
        try { return localStorage.getItem('lucca.expenseCat') || ''; } catch (e) { return ''; }
    }
    function rememberExpenseCategory(cat) {
        try { localStorage.setItem('lucca.expenseCat', cat); } catch (e) { /* مش حرج */ }
    }

    async function renderStock(root) {
        root.innerHTML = '';
        const tabs = el('div', 'cat-tabs');
        [['inv', '📦 المخزون'], ['count', '📋 الجرد'], ['pur', '🧾 المشتريات'], ['exp', '💸 المصروفات'], ['cost', '🧮 الكوست']].forEach(([id, label]) => {
            const b = el('button', 'cat-tab' + (currentTab === id ? ' active' : ''), label);
            b.type = 'button';
            b.onclick = () => { currentTab = id; renderStock(root); };
            tabs.appendChild(b);
        });
        root.appendChild(tabs);

        try {
            if (currentTab === 'inv') await renderInventory(root);
            else if (currentTab === 'count') await renderCount(root);
            else if (currentTab === 'pur') await renderPurchases(root);
            else if (currentTab === 'exp') await renderExpenses(root);
            else await renderCosts(root);
        } catch (e) {
            root.appendChild(el('p', 'muted', e.message || 'تعذر تحميل البيانات'));
        }
    }

    global.LuccaStock = { render: renderStock, setTab: (t) => { currentTab = t; } };
})(window);
