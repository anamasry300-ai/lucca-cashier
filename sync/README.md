# Lucca Sync Worker (Cloudflare Worker + D1)

حسابات على السيرفر + مزامنة أوفلاين-أولاً.

## النشر
```
cd sync
npx wrangler d1 create lucca-sync     # مرة واحدة، وحط الـ id في wrangler.toml
npx wrangler d1 execute lucca-sync --remote --file=schema.sql
npx wrangler deploy
```

## المسارات
- `POST /setup` — أول جهاز: بيcreate المطعم + حساب مدير + جهاز. بيرجّع كود المطعم.
- `POST /join` — جهاز تاني: كود المطعم + اسم المستخدم + الكود → جهاز جديد بتوقيعه.
- `POST /login` — تحقق من كود المستخدم على السيرفر.
- `POST /push` — دفعة تغييرات (بعد التوقيع).
- `GET /pull?since=seq` — التغييرات الجديدة.
- `GET /devices` / `POST /devices/revoke` — إدارة الأجهزة.
- `GET|POST /users` — المستخدمين (الإضافة للمدير بس).

## الأمان
- **HMAC-SHA256** لكل طلب على `ts.nonce.body` بمفتاح سري خاص بكل جهاز.
- **منع إعادة:** كل nonce بيتسجل، ونفس الطلب تاني بيترفض (`replay`).
- **نافذة ٥ دقائق** على ختم الوقت.
- **Rate limit** لكل IP على `/setup` و`/join`.
- **PIN:** PBKDF2-SHA256 (١٠٠ ألف دورة) + salt على السيرفر — مفيش كود نصي.
- الأجهزة المفصولة بتترفض فوراً.
