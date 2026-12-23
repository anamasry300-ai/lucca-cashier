(function (g) {
    'use strict';
    const numeric = new Intl.NumberFormat('en-EG-u-nu-latn', { maximumFractionDigits: 2, useGrouping: false });
    const localClock = new Intl.DateTimeFormat('en-US-u-nu-latn', {
        timeZone:'Africa/Cairo', year:'numeric', month:'2-digit', day:'2-digit', hour:'numeric', minute:'2-digit', hourCycle:'h12'
    });
    function digits(value) {
        return String(value ?? '').replace(/[\u0660-\u0669\u06f0-\u06f9]/g, c => String(c.charCodeAt(0) & 0xf));
    }
    function number(value) {
        const parsed = typeof value === 'string' ? Number(digits(value).replaceAll('٬','').replaceAll('٫','.')) : Number(value);
        return numeric.format(Number.isFinite(parsed) ? parsed : 0);
    }
    function money(value) { return number(value) + ' ج.م'; }
    function clockParts(value) {
        if (value == null || value === '') return null;
        const d = new Date(value);
        if (!Number.isFinite(d.getTime())) return null;
        return Object.fromEntries(localClock.formatToParts(d).map(x => [x.type,x.value]));
    }
    function reportDay(value) {
        const raw = digits(value);
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw.replaceAll('-', '/');
        const p = clockParts(value);
        return p ? `${p.year}/${p.month}/${p.day}` : '';
    }
    function time(value) {
        const p = clockParts(value);
        return p ? `${p.hour}:${p.minute} ${p.dayPeriod}` : '';
    }
    function dateTime(value) { return [reportDay(value),time(value)].filter(Boolean).join(' · '); }

    // Presentation fallback for mixed Arabic strings and dynamically built UI.
    // Never rewrite input values, stored data, URLs, data attributes or scripts.
    const skip = 'script,style,textarea,[contenteditable],[data-keep-digits]';
    const attrs = ['placeholder','title','aria-label','alt'];
    function normalizeText(node) {
        if (node.parentElement?.closest(skip)) return;
        const next = digits(node.nodeValue);
        if (node.nodeValue !== next) node.nodeValue = next;
    }
    function normalizeAttr(node, name) {
        if (node.closest(skip)) return;
        const before = node.getAttribute(name);
        if (before == null) return;
        const next = digits(before);
        if (before !== next) node.setAttribute(name,next);
    }
    function tree(node) {
        if (node.nodeType === 3) { normalizeText(node); return; }
        if (node.nodeType !== 1 || node.closest(skip)) return;
        const walker = g.document.createTreeWalker(node, 1 | 4);
        let cur = node;
        do {
            if (cur.nodeType === 3) normalizeText(cur);
            else for (const attr of attrs) normalizeAttr(cur,attr);
        } while ((cur = walker.nextNode()));
    }
    function attach() {
        const root = g.document.body;
        tree(root);
        new g.MutationObserver(records => {
            for (const r of records) {
                if (r.type === 'characterData') normalizeText(r.target);
                else if (r.type === 'attributes') normalizeAttr(r.target,r.attributeName);
                else for (const node of r.addedNodes) tree(node);
            }
        }).observe(root,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:attrs});
    }
    if (g.document && g.MutationObserver) {
        if (g.document.readyState === 'loading') g.document.addEventListener('DOMContentLoaded',attach,{once:true});
        else attach();
    }
    g.LuccaFormat = { digits, number, money, day:reportDay, time, dateTime };
})(typeof window === 'undefined' ? globalThis : window);
