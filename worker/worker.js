/**
 * لوكا — Worker الصوت والصور (Workers AI).
 * بياخد تسجيل صوتي أو صورة فاتورة ويرجّع نص/JSON. مفيش تخزين لأي حاجة هنا.
 */
const ALLOWED = ['https://lucca-cashier.pages.dev', 'https://anamasry300-ai.github.io'];

function cors(origin) {
  const ok = ALLOWED.indexOf(origin) !== -1;
  return {
    'Access-Control-Allow-Origin': ok ? origin : ALLOWED[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8' }, cors(origin))
  });
}

async function rateLimit(ip, limitPerMinute) {
  // عدّاد بسيط في Cache API (تقريبي، كافي لكافيه واحد)
  const key = 'https://rate.local/' + ip;
  const cache = caches.default;
  const hit = await cache.match(key);
  let n = hit ? Number(await hit.text()) : 0;
  n += 1;
  await cache.put(key, new Response(String(n), { headers: { 'cache-control': 'max-age=60' } }));
  return n <= limitPerMinute;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors(origin) });
    const url = new URL(request.url);

    if (url.pathname === '/health') return json({ ok: true }, 200, origin);

    if (url.pathname === '/voice' && request.method === 'POST') {
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const allowed = await rateLimit(ip, 12).catch(() => true);
      if (!allowed) return json({ error: 'محاولات كتير — استنى دقيقة', code: 'rate_limited' }, 429, origin);
      const len = Number(request.headers.get('content-length') || 0);
      if (len > 8 * 1024 * 1024) return json({ error: 'الملف كبير — أقصى حد ٨ ميجا' }, 413, origin);
      try {
        const buf = await request.arrayBuffer();
        if (!buf.byteLength) return json({ error: 'مفيش صوت مرفوع' }, 400, origin);
        const audio = [...new Uint8Array(buf)];
        const out = await env.AI.run('@cf/openai/whisper', { audio: audio, language: 'ar', task: 'transcribe' });
        const text = (out && out.text) ? String(out.text).trim() : '';
        if (!text) return json({ error: 'مفيش كلام واضح في التسجيل', code: 'empty' }, 200, origin);
        return json({ text: text }, 200, origin);
      } catch (e) {
        console.error('voice_failed', String(e && e.stack || e));
        return json({ error: 'تعذر تفريغ الصوت — جرّب تاني', code: 'ai_failed' }, 502, origin);
      }
    }

    return json({ error: 'not found' }, 404, origin);
  }
};
