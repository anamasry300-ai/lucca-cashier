/**
 * لوكا كاشير — الطباعة الحرارية (ESC/POS عبر WebUSB)
 * ---------------------------------------------------------------
 * ليه صورة مش نص؟ لأن أغلب طابعات الإيصالات (Xprinter / Epson TM / generic 58-80mm)
 * مش بتدعم تشكيل الحروف العربية في أوضاع النص، فالنتيجة بتطلع رموز. بنرسم الفاتورة
 * على canvas (المتصفح بيشكّل العربي صح) وبعدين بنبعتها كـ raster bitmap — ده يشتغل
 * على أي طابعة ESC/POS بنفس الشكل، وبنفس سرعة الطباعة.
 *
 * الأمان في التعامل: أي فشل طباعة مابيأثرش على الفاتورة — الفاتورة متسجلة قبل
 * الطباعة أصلاً، والطبع بيتعاد من تقرير اليوم.
 */
(function (global) {
    'use strict';

    const ESC = 0x1b;
    const GS = 0x1d;

    // ================= بناء أوامر ESC/POS =================
    const Cmd = {
        init: () => [ESC, 0x40],
        align: (n) => [ESC, 0x61, n],           // 0 يسار / 1 وسط / 2 يمين
        feed: (n) => [ESC, 0x64, n || 1],
        cut: () => [GS, 0x56, 66, 0],           // قص جزئي
        raster: (widthBytes, height, data) => {
            const xL = widthBytes & 0xff;
            const xH = (widthBytes >> 8) & 0xff;
            const yL = height & 0xff;
            const yH = (height >> 8) & 0xff;
            return [GS, 0x76, 0x30, 0x00, xL, xH, yL, yH].concat(Array.from(data));
        }
    };

    /**
     * يحوّل ImageData إلى bitmap أحادي اللون (1 bit/dot) بترتيب ESC/POS:
     * كل صف = widthBytes بايت، البت الأعلى أولاً، 1 = نقطة مطبوعة.
     */
    function toMonochrome(imageData, width, height, threshold) {
        const widthBytes = Math.ceil(width / 8);
        const out = new Uint8Array(widthBytes * height);
        const data = imageData.data;
        const t = threshold || 160;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4;
                const a = data[i + 3] / 255;
                // نعتبر الخلفية بيضاء: لو فيه شفافية، بنمزجها مع الأبيض
                const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) * a + 255 * (1 - a);
                if (lum < t) {
                    out[y * widthBytes + (x >> 3)] |= (0x80 >> (x & 7));
                }
            }
        }
        return { widthBytes: widthBytes, height: height, data: out };
    }

    // ================= رسم الفاتورة على canvas =================
    /**
     * بيرسم إيصال بعرض الطابعة (384 نقطة = 58مم، 576 = 80مم).
     * receipt: {order, items, cafe:{name, sub, address, phone, footer}, currency}
     */
    function renderReceiptCanvas(receipt, widthDots) {
        const W = widthDots || 384;
        const PAD = Math.round(W * 0.04);
        const F = Math.round(W / 22);              // حجم خط أساسي متناسب مع العرض
        const canvas = document.createElement('canvas');
        canvas.width = W;
        const ctx = canvas.getContext('2d');
        ctx.direction = 'rtl';
        ctx.textBaseline = 'top';

        const lines = [];
        const push = (text, opts) => lines.push(Object.assign({ text: text, size: F, align: 'right', bold: false, gap: 4 }, opts || {}));

        const cafe = receipt.cafe || {};
        const o = receipt.order || {};
        const items = receipt.items || [];

        push(cafe.name || 'LUCCA', { size: Math.round(F * 1.7), align: 'center', bold: true, gap: 2 });
        if (cafe.sub) push(cafe.sub, { size: Math.round(F * 0.85), align: 'center', gap: 2 });
        if (cafe.address) push(cafe.address, { size: Math.round(F * 0.8), align: 'center', gap: 1 });
        if (cafe.phone) push(cafe.phone, { size: Math.round(F * 0.8), align: 'center', gap: 8 });

        push('فاتورة ' + (o.orderNumber || ''), { bold: true, gap: 2 });
        push((o.tableId != null ? 'طاولة ' + o.tableId : (o.type === 'delivery' ? 'دليفري' : 'تيك أواي')), { gap: 2 });
        push(formatDate(o.settledAt || o.openedAt), { gap: 8 });

        // البنود: اسم + كمية + مبلغ
        items.forEach((it) => {
            push(it.name, { gap: 1 });
            push(it.qty + ' × ' + money(it.price) + ' = ' + money(it.price * it.qty), { size: Math.round(F * 0.85), gap: 5 });
        });

        push('—', { align: 'center', gap: 6 });
        if (o.discount) push('خصم: ' + money(o.discount), { gap: 2 });
        push('الإجمالي: ' + money(o.total), { bold: true, size: Math.round(F * 1.15), gap: 4 });
        push('الدفع: ' + ({ cash: 'كاش', card: 'فيزا', transfer: 'تحويل' }[o.paymentMethod] || o.paymentMethod || ''), { gap: 2 });
        if (o.change) push('الباقي: ' + money(o.change), { gap: 6 });
        if (cafe.footer) push(cafe.footer, { size: Math.round(F * 0.85), align: 'center', gap: 4 });

        // حساب الارتفاع
        let y = PAD;
        lines.forEach((l) => { y += l.size + l.gap; });
        const H = Math.ceil(y + PAD);
        canvas.height = H;

        // رسم فعلي
        const c2 = canvas.getContext('2d');
        c2.direction = 'rtl';
        c2.textBaseline = 'top';
        c2.fillStyle = '#fff';
        c2.fillRect(0, 0, W, H);
        c2.fillStyle = '#000';

        let cursor = PAD;
        lines.forEach((l) => {
            c2.font = (l.bold ? 'bold ' : '') + l.size + 'px "Tahoma","Segoe UI",sans-serif';
            c2.textAlign = l.align === 'center' ? 'center' : (l.align === 'left' ? 'left' : 'right');
            const x = l.align === 'center' ? W / 2 : (l.align === 'left' ? PAD : W - PAD);
            c2.fillText(l.text, x, cursor);
            cursor += l.size + l.gap;
        });

        return canvas;
    }

    function money(n) {
        return (Number(n) || 0).toFixed(0) + ' ج.م';
    }

    function formatDate(iso) {
        if (!iso) return '';
        try {
            const d = new Date(iso);
            return d.toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' });
        } catch (e) { return String(iso); }
    }

    // ================= النقل عبر WebUSB =================
    const Usb = {
        device: null,

        supported() {
            return typeof navigator !== 'undefined' && !!navigator.usb;
        },

        async connect() {
            if (!this.supported()) throw new Error('المتصفح ده مش بيدعم USB (استخدم Chrome أو Edge على الكمبيوتر)');
            const device = await navigator.usb.requestDevice({ filters: [{ classCode: 7 }] });
            await this._open(device);
            return { vendorId: device.vendorId, productId: device.productId, name: (device.productName || 'طابعة') };
        },

        /** إعادة توصيل تلقائي لطابعة اتسمح لها قبل كده (من غير نافذة اختيار). */
        async reconnect() {
            if (!this.supported()) return null;
            try {
                const devices = await navigator.usb.getDevices();
                if (!devices || !devices.length) return null;
                await this._open(devices[0]);
                return { vendorId: devices[0].vendorId, productId: devices[0].productId, name: devices[0].productName || 'طابعة' };
            } catch (e) { return null; }
        },

        async _open(device) {
            if (device.opened) { this.device = device; return; }
            await device.open();
            if (device.configuration === null) await device.selectConfiguration(1);
            this.device = device;
        },

        _endpoint() {
            const d = this.device;
            if (!d || !d.configuration) return null;
            for (const iface of d.configuration.interfaces) {
                const alt = iface.alternate;
                for (const ep of alt.endpoints) {
                    if (ep.direction === 'out' && (ep.type === 'bulk' || ep.type === 'interrupt')) {
                        return { interfaceNumber: iface.interfaceNumber, endpointNumber: ep.endpointNumber };
                    }
                }
            }
            return null;
        },

        async write(bytes) {
            if (!this.device) throw new Error('مفيش طابعة متوصلة');
            const target = this._endpoint();
            if (!target) throw new Error('الطابعة مش بتقبل أوامر طباعة (endpoint مش موجود)');
            try { await this.device.claimInterface(target.interfaceNumber); } catch (e) { /* ممكن تكون متحجزة بالفعل */ }
            const CHUNK = 4096;
            for (let i = 0; i < bytes.length; i += CHUNK) {
                const slice = bytes.slice(i, i + CHUNK);
                await this.device.transferOut(target.endpointNumber, slice);
            }
        },

        isConnected() { return !!(this.device && this.device.opened); }
    };

    // ================= الطباعة =================
    /**
     * يطبع إيصال. بيرمي خطأ لو فشل — واللي بينادي بيقرر يعرض إيه.
     * بترجع {ok, bytes, widthDots} لو نجحت.
     */
    async function printReceipt(receipt, opts) {
        const widthDots = (opts && opts.widthDots) || (receipt.widthMm === 58 ? 384 : 576);
        if (!Usb.isConnected()) {
            const re = await Usb.reconnect();
            if (!re) throw new Error('الطابعة مش متوصلة');
        }
        const canvas = renderReceiptCanvas(receipt, widthDots);
        const ctx = canvas.getContext('2d');
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const mono = toMonochrome(img, canvas.width, canvas.height, 160);

        const head = Cmd.init().concat(Cmd.align(0));
        const raster = Cmd.raster(mono.widthBytes, mono.height, mono.data);
        const tail = Cmd.feed(4).concat(Cmd.cut());
        const all = head.concat(raster, tail);

        await Usb.write(new Uint8Array(all));
        return { ok: true, bytes: all.length, widthDots: widthDots, heightDots: mono.height };
    }

    global.LuccaPrinter = {
        Cmd,
        toMonochrome,
        renderReceiptCanvas,
        printReceipt,
        usb: Usb,
        supported: () => Usb.supported()
    };
})(window);
