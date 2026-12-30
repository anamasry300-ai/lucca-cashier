'use strict';
/**
 * Batman's language model, served from Vercel.
 * The prompt and the output normaliser are copied unchanged from sync/worker.js;
 * only the call to Workers AI changed (REST instead of the env.AI binding).
 */
const AI_ACCOUNT = process.env.CF_ACCOUNT_ID || '';
const AI_TOKEN = process.env.CF_AI_TOKEN || '';
const AI_MODEL = '@cf/openai/gpt-oss-20b';
const AI_MODEL_STRONG = '@cf/openai/gpt-oss-120b';
const AI_DAILY_LIMIT = 300;
const AI_MAX_TEXT = 600;

const AI_SYSTEM_PROMPT = `أنت مساعد كاشير في كافيه مصري. بتفهم كلام المدير بالعامية المصرية وبترجّعه JSON بس، من غير أي كلام قبله أو بعده.

المخطط المسموح (ماتضيفش حقول غيره):
{
  "intent": "purchase" | "sale" | "expense" | "query" | "unknown",
  "query": "sales" | "payment_mix" | "top_products" | "avg_ticket" | "weak_margins" | "low_stock" | "cost" | null,
  "period": "today" | "yesterday" | "week" | "month" | null,
  "purchase": { "supplier": string|null, "items": [{"name": string, "qty": number|null, "unit": "كجم"|"جم"|"لتر"|"مل"|"حبة"|"علبة"|"كيس"|null, "lineTotal": number|null}], "invoiceTotal": number|null } | null,
  "order": { "table": number|null, "action": "open"|"add"|"pay"|null, "method": "cash"|"card"|"transfer"|null, "items": [{"name": string, "qty": number}] } | null,
  "expense": { "category": string|null, "amount": number|null } | null,
  "missing": [string],
  "question": string|null
}

قواعد صارمة:
1) كل الأرقام لاتينية 0-9. حوّل أي رقم عربي (٢، ٥) لرقم لاتيني.
2) "بـ ٨٠٠" أو "بـ ٤٥ جنيه" بعد اسم الصنف = إجمالي البند (lineTotal) مش سعر الوحدة.
3) سعر الوحدة بنحسبه إحنا من (lineTotal ÷ qty) — عمرك ما تحط "unitPrice" في missing ومتسألش عنه.
4) المورد مش شرط: لو مش مذكور سيبه null ومتحطوش في missing.
5) اسأل بس لو فيه نقص حقيقي يمنع التسجيل: اسم الصنف مش مفهوم، أو الكمية ناقصة، أو مفيش أي سعر خالص. سؤال واحد قصير بالعامية المصرية في "question" واسم الحقل في "missing". لو كل حاجة واضحة خلي "question": null و "missing": [].
6) لو الجملة فيها أكتر من صنف وسعر واحد بس في آخرها → ده invoiceTotal.
7) أرقام بالحروف: "اتنين"=2، "تلاتة"=3، "واحد"=1، "نص"=0.5.
8) "حاسب/احسب/ادفع/الحساب" = action "pay". "ضيف/زود/أضف" = "add". غير كده "open".
9) أي كلام فيه رقم طاولة أو طلب أصناف لعميل = intent "sale" وحط البيانات في order. كلمة "purchase" للحاجات اللي بتتشتري من مورد/سوق بس.
10) "intent" لازم يطابق الحقل اللي فيه بيانات: فيه order → sale، فيه purchase → purchase، فيه query → query.
11) لو مش فاهم أو الطلب غامض: intent="unknown" و question يسأل.
12) "كاش ولا فيزا" أو "طرق الدفع" = query "payment_mix" (مش سؤال للمستخدم).
12ب) "أشوف التكلفة" أو "الربح" أو "أنا كسبت كام بعد المصاريف" = query "cost".
13) مصاريف التشغيل زي الكهرباء والمايه والغاز والنت والإيجار والمرتبات والصيانة = intent "expense" وحط النوع في expense.category والمبلغ في expense.amount.
14) لو الجملة تحتمل الاتنين (مصروف ولا مشتريات) ومش واضح: intent "unknown" و "question": "ده مصروف ولا مشتريات؟"
15) ممنوع أي شرح أو نص خارج JSON.`;

const AI_UNITS = ['كجم', 'جم', 'لتر', 'مل', 'حبة', 'علبة', 'كيس'];
const AI_QUERIES = ['sales', 'payment_mix', 'top_products', 'avg_ticket', 'weak_margins', 'low_stock', 'cost'];
const AI_PERIODS = ['today', 'yesterday', 'week', 'month'];

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function strOrNull(v, max) {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t ? t.slice(0, max || 80) : null;
}

/** تحويل مخرجات الموديل لمخطط ثابت — أي حقل برّه المخطط بيتشال. */
function normalizeAI(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const intent = ['purchase', 'sale', 'expense', 'query', 'unknown'].indexOf(obj.intent) !== -1 ? obj.intent : 'unknown';
  const out = {
    intent: intent,
    query: AI_QUERIES.indexOf(obj.query) !== -1 ? obj.query : null,
    period: AI_PERIODS.indexOf(obj.period) !== -1 ? obj.period : null,
    purchase: null,
    order: null,
    expense: null,
    missing: Array.isArray(obj.missing) ? obj.missing.filter((m) => typeof m === 'string').slice(0, 6) : [],
    question: strOrNull(obj.question, 160)
  };
  if (obj.purchase && typeof obj.purchase === 'object') {
    const items = Array.isArray(obj.purchase.items) ? obj.purchase.items.slice(0, 20).map((it) => ({
      name: strOrNull(it && it.name, 60) || '',
      qty: numOrNull(it && it.qty),
      unit: it && AI_UNITS.indexOf(it.unit) !== -1 ? it.unit : null,
      lineTotal: numOrNull(it && it.lineTotal)
    })).filter((it) => it.name) : [];
    out.purchase = {
      supplier: strOrNull(obj.purchase.supplier, 60),
      items: items,
      invoiceTotal: numOrNull(obj.purchase.invoiceTotal)
    };
  }
  if (obj.order && typeof obj.order === 'object') {
    const items = Array.isArray(obj.order.items) ? obj.order.items.slice(0, 30).map((it) => ({
      name: strOrNull(it && it.name, 60) || '',
      qty: numOrNull(it && it.qty) || 1
    })).filter((it) => it.name) : [];
    out.order = {
      table: numOrNull(obj.order.table),
      action: ['open', 'add', 'pay'].indexOf(obj.order.action) !== -1 ? obj.order.action : null,
      method: ['cash', 'card', 'transfer'].indexOf(obj.order.method) !== -1 ? obj.order.method : null,
      items: items
    };
  }
  if (obj.expense && typeof obj.expense === 'object') {
    out.expense = {
      category: strOrNull(obj.expense.category, 40),
      amount: numOrNull(obj.expense.amount)
    };
  }
  return out;
}

function extractJson(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  const t = String(raw);
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { return null; }
}

async function runAI(model, userText, examples) {
  const msgs = [{ role: 'system', content: AI_SYSTEM_PROMPT }];
  (examples || []).slice(0, 5).forEach((ex) => {
    const t = strOrNull(ex && ex.text, 160);
    const a = strOrNull(ex && ex.answer, 40);
    if (!t || !a) return;
    msgs.push({ role: 'user', content: t });
    msgs.push({ role: 'assistant', content: JSON.stringify({ intent: a }) });
  });
  msgs.push({ role: 'user', content: userText });
  const r = await fetch('https://api.cloudflare.com/client/v4/accounts/' + AI_ACCOUNT + '/ai/run/' + model, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + AI_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: msgs, temperature: 0.1, max_tokens: 700, reasoning_effort: 'low' })
  });
  const payload = await r.json();
  const res = payload && payload.result;
  const raw = (res && res.response) || (res && res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content) || null;
  return { obj: normalizeAI(extractJson(raw)), raw: typeof raw === 'string' ? raw : JSON.stringify(raw) };
}

async function handleAI(req, res, body, auth, json, origin) {
  if (!AI_TOKEN || !AI_ACCOUNT) return json(res, 503, { error: 'ai_unavailable' }, origin);
  const q = String(body.text || '').slice(0, AI_MAX_TEXT).trim();
  if (!q) return json(res, 400, { error: 'empty' }, origin);
  const day = new Date().toISOString().slice(0, 10);
  const { rpc } = require('./core');
  const quota = await rpc('ai_take', { p_device_id: auth.device.id, p_day: day, p_limit: AI_DAILY_LIMIT });
  if (!quota || !quota.ok) return json(res, 429, { error: 'quota', limit: AI_DAILY_LIMIT }, origin);
  const t0 = Date.now();
  let model = AI_MODEL;
  const examples = Array.isArray(body.examples) ? body.examples.slice(0, 5) : [];
  let out;
  try {
    out = await runAI(AI_MODEL, q, examples);
  } catch (e) {
    return json(res, 502, { error: 'ai_failed', detail: String(e && e.message || e).slice(0, 120) }, origin);
  }
  if (!out.obj || out.obj.intent === 'unknown') {
    try {
      const strong = await runAI(AI_MODEL_STRONG, q, examples);
      if (strong.obj && (!out.obj || strong.obj.intent !== 'unknown')) { out = strong; model = AI_MODEL_STRONG; }
    } catch (e) { /* the primary model is enough */ }
  }
  return json(res, 200, {
    ok: true, model: model, ms: Date.now() - t0, used: quota.used, limit: AI_DAILY_LIMIT,
    result: out.obj, raw: out.obj ? null : String(out.raw || '').slice(0, 200)
  }, origin);
}

module.exports = { handleAI };
