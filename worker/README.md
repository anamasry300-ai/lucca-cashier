# Lucca Voice Worker

Worker صغير بيحوّل التسجيل الصوتي لنص باستخدام Workers AI (Whisper) — المفتاح كله جوه Cloudflare، مفيش أي مفتاح في الواجهة.

## النشر
```
cd worker
npx wrangler deploy
```
محتاج توكن فيه **Workers Scripts: Edit** + **Workers AI: Read**.

## العقد
- `POST /voice` — body: صوت خام (webm/wav/mp3)، أقصى ٨ ميجا. بيرجّع `{text}` أو `{error, code}`.
- `GET /health` — `{ok:true}`.
- CORS مقفول على `https://lucca-cashier.pages.dev` و GitHub Pages بس.
- حد ١٢ طلب/دقيقة لكل IP (تقريبي، Cache API).

## الأمان
- مفيش تخزين لأي تسجيل — بيتحول لنص وخلاص.
- النص الراجع **بيتعامل كبيانات**: الواجهة بتفهم منه أمر أوردر/فاتورة بس، وأي حاجة تانية بتترد بـ"مش فاهم" — مفيش تنفيذ لأي تعليمات جوه الكلام.
- أي نص مش عربي واضح بيترفض في الواجهة (Whisper بيهلس على صوت مش كلام).
