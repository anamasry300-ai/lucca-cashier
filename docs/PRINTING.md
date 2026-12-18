# Lucca browser printing

- Open an order and choose طباعة الطلب to preview it. An unpaid order is marked as such and has no payment QR. A partially paid receipt shows the recorded payment, total paid, and amount due.
- The receipt dialog can print or save PDF using 80 mm (72 mm content), 58 mm, or A4. Use the matching paper size in the printer driver and turn off the browser's headers/footers if its print dialog adds them.
- The report screen can reprint settled receipts and print the current report on A4. Printing from the browser does not mark an order printed: the browser cannot confirm a print completed. The existing direct USB ESC/POS path remains separate and unchanged.
- Arabic and English receipt labels are selectable. Original item names are retained when an English name is unavailable. Phone, Instagram and Facebook on the browser receipt come from Settings, or the existing phone setting when no receipt override is saved. Social profiles are optional, not assumed.
- The QR contains only the invoice number, issuance time, total and currency as text. It does not open a site, prove authenticity, or act as a tax QR.
- Self-hosted QR dependency: `vendor/qrcode.js`; version and MIT license in `vendor/NOTICE.txt`. Both `receipt.js` and `vendor/qrcode.js` must be copied to a Pages deployment, preserving the vendor directory. The service worker caches them for offline printing.
- `format.js` is the shared display formatter. Include it in production uploads and service-worker caches. Printed receipts, cash payment rows and CSV display Latin digits and use Cairo time in `YYYY/MM/DD · h:mm AM/PM` format. Stored data, numeric input handling and JSON backup serialization are unchanged.
