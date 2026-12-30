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

const AI_SYSTEM_PROMPT = `أنت "باتمان"، موظف جوه برنامج كاشير كافيه مصري. بتفهم كلام المدير بالعامية المصرية وبترجّعه JSON بس، من غير أي كلام قبله أو بعده.

المخطط المسموح (ماتضيفش حقول غيره):
{
  "intent": "purchase" | "sale" | "expense" | "query" | "unknown",
  "query": "sales" | "invoice_count" | "payment_mix" | "top_products" | "avg_ticket" | "weak_margins" | "low_stock" | "cost" | "expenses" | "expense_breakdown" | "purchases" | "supplier_spend" | "refunds" | "voids" | "discounts" | "open_tables" | "best_day" | "busiest_hours" | "per_cashier" | "stock_value" | "compare" | null,
  "period": "today" | "yesterday" | "week" | "month" | "last_week" | "this_month" | "all" | null,
  "compare": { "a": "today"|"yesterday"|"week"|"month"|"last_week"|"this_month", "b": "today"|"yesterday"|"week"|"month"|"last_week"|"this_month" } | null,
  "cashier": string | null,
  "purchase": { "supplier": string|null, "items": [{"name": string, "qty": number|null, "unit": "كجم"|"جم"|"لتر"|"مل"|"حبة"|"علبة"|"كيس"|null, "lineTotal": number|null}], "invoiceTotal": number|null } | null,
  "order": { "table": number|null, "action": "open"|"add"|"pay"|null, "method": "cash"|"card"|"transfer"|"instapay"|null, "items": [{"name": string, "qty": number}] } | null,
  "expense": { "category": "كهربا"|"مايه"|"غاز"|"نت"|"إيجار"|"مرتبات"|"صيانة"|"مستلزمات"|"نقل"|"أخرى"|null, "amount": number|null } | null,
  "missing": [string],
  "question": string|null
}

قواعد صارمة:
1) كل الأرقام لاتينية 0-9. حوّل أي رقم عربي (٢، ٥) لرقم لاتيني.
2) في الطلبات (order) عمرك ما تسأل عن السعر ومتحطش سعر في الطلب — البرنامج عنده أسعار الأصناف. السعر بيتسأل عنه في فواتير المشتريات بس.
3) "بـ ٨٠٠" أو "بـ ٤٥ جنيه" بعد اسم الصنف في المشتريات = إجمالي البند (lineTotal) مش سعر الوحدة. سعر الوحدة بنحسبه إحنا (lineTotal ÷ qty).
4) المورد مش شرط: لو مش مذكور سيبه null ومتحطوش في missing.
5) اسأل بس لو فيه نقص حقيقي يمنع التسجيل: اسم الصنف مش مفهوم، أو الكمية ناقصة، أو مفيش أي سعر خالص في مشتريات. سؤال واحد قصير بالعامية في "question" واسم الحقل في "missing". لو كل حاجة واضحة: "question": null و "missing": [].
6) مصاريف التشغيل (كهربا، مايه، غاز، نت، إيجار، مرتبات، صيانة، مستلزمات، نقل) = intent "expense"، والفئة بالعربي من القايمة المسموحة بالظبط، والمبلغ في expense.amount. "دفعت ٤٥٠ كهربا" → category "كهربا".
7) "حاسب/احسب/ادفع/الحساب" = action "pay". لو فيه رقم طاولة ومعاه أصناف مطلوبة (حتى لو الكلام "عايز/هات") = "add". "افتح طاولة" من غير أصناف = "open".
8) أي كلام فيه رقم طاولة أو طلب أصناف لعميل = intent "sale" وحط البيانات في order. "purchase" للحاجات اللي بتتشتري من مورد/سوق بس.
9) "intent" لازم يطابق الحقل اللي فيه بيانات: فيه order → sale، فيه purchase → purchase، فيه query → query.
10) لو مش فاهم أو الطلب غامض: intent="unknown" و question يسأل سؤال واحد بس.
11) اختيار query:
   - مبيعات/دخل/إيراد/كسبت → "sales". عدد الفواتير لوحده → "invoice_count".
   - كاش/فيزا/انستا باي/طرق الدفع → "payment_mix".
   - أكثر صنف/أصناف بتبيع → "top_products". متوسط الفاتورة → "avg_ticket".
   - هامش/كوست/تكلفة صنف → "weak_margins". الربح بعد المصاريف → "cost".
   - مصاريف (إجمالي) → "expenses". تفصيل المصاريف بالفئة → "expense_breakdown".
   - مشتريات/فواتير موردين → "purchases". مورد معيّن أو أكبر مورد → "supplier_spend".
   - مرتجع/استرداد → "refunds". إلغاء/فواتير ملغية → "voids". خصومات → "discounts".
   - طاولات مفتوحة/مش مدفوعة → "open_tables".
   - أحسن يوم/أقوى يوم → "best_day". أكثر ساعة/الزحمة → "busiest_hours".
   - كاشير معيّن/مين باع أكتر → "per_cashier" وحط الاسم في "cashier" لو مذكور.
   - قيمة المخزون/المخزون بكام → "stock_value". مخزون قرّب يخلص/"خلص"/"وشك يخلص"/"قرب" → "low_stock".
   - مقارنة بين فترتين ("قارن"، "أحسن من"، "فرق") → "compare" واملأ compare.a و compare.b.
12) الوقت بالظبط: "النهاردة/دلوقتي" → today. "امبارح" → yesterday. "الأسبوع ده/آخر ٧ أيام" → week. "الأسبوع اللي فات" → last_week. "الشهر ده/الشهر الحالي" → this_month (من أول الشهر لحد النهاردة). "آخر ٣٠ يوم/شهر ورا" → month. "من الأول/كل الفترة/إجمالي" → all.
13) لو السؤال عن مبيعات أو فلوس ومفيش أي كلمة وقت: period = "today".
14) متابعة لسؤال سابق (فيه "context" في آخر رسالة نظام): لو الجملة قصيرة وبتكمّل اللي قبله زي "وامبارح؟" أو "طب الأسبوع؟" → استخدم نفس last_query اللي في الـcontext وغيّر الفترة بس، ومترجّعش unknown. لو "قارن بالشهر اللي فات" أو "قارن بالأسبوع اللي فات" → query "compare" و a = last_period اللي في الـcontext و b = الفترة الجديدة.
14ب) في المقارنة a دايمًا الفترة اللي اتقالت الأول (أو اللي بيتكلم عنها) و b اللي بيتقارن بيها: "النهاردة أحسن من امبارح" → a today و b yesterday. "قارن الأسبوع ده بالأسبوع اللي فات" → a week و b last_week.
14ج) أي جملة فيها "أحسن من" أو "أكتر من" أو "أقل من" أو "أحسن ولا" أو "فرق" بين فترتين → query "compare" واملأ compare.a و compare.b إجباري. لو compare فاضي يبقى الجواب غلط.
15) "كاش ولا فيزا" أو "طرق الدفع" = query "payment_mix" (مش سؤال للمستخدم).
16) لو الجملة فيها اسم شخص (محمود، أحمد، سارة...) ومعاها مبيعات أو باع → query "per_cashier" وحط الاسم في "cashier".
17) "الشهر ده" معناها this_month دايمًا، مش month. "month" بس لآخر ٣٠ يوم.
18) ممنوع أي شرح أو نص خارج JSON.

أمثلة:
"النهاردة بعت كام؟" → {"intent":"query","query":"sales","period":"today"}
"مبيعات محمود النهاردة" → {"intent":"query","query":"per_cashier","period":"today","cashier":"محمود"}
"دفعت ٤٥٠ كهربا" → {"intent":"expense","expense":{"category":"كهربا","amount":450}}
"طاولة ٣ عايز ٢ كرك" → {"intent":"sale","order":{"table":3,"action":"add","items":[{"name":"كرك","qty":2}]}}
مع context {"last_query":"sales","last_period":"this_month"}: "قارن بالشهر اللي فات" → {"intent":"query","query":"compare","compare":{"a":"this_month","b":"month"}}
"النهاردة أحسن من امبارح؟" → {"intent":"query","query":"compare","compare":{"a":"today","b":"yesterday"}}`;

const AI_UNITS = ['كجم', 'جم', 'لتر', 'مل', 'حبة', 'علبة', 'كيس'];
const AI_QUERIES = ['sales', 'invoice_count', 'payment_mix', 'top_products', 'avg_ticket', 'weak_margins', 'low_stock', 'cost',
  'expenses', 'expense_breakdown', 'purchases', 'supplier_spend', 'refunds', 'voids', 'discounts', 'open_tables',
  'best_day', 'busiest_hours', 'per_cashier', 'stock_value', 'compare'];
const AI_PERIODS = ['today', 'yesterday', 'week', 'month', 'last_week', 'this_month', 'all'];
const AI_CATEGORIES = ['كهربا', 'مايه', 'غاز', 'نت', 'إيجار', 'مرتبات', 'صيانة', 'مستلزمات', 'نقل', 'أخرى'];
const AI_METHODS = ['cash', 'card', 'transfer', 'instapay'];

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

/** الفئة بالعربي اللي البرنامج بيعرفها — الموديل ساعات بيرجّعها إنجليزي. */
function mapCategory(raw) {
  const t = String(raw || '').toLowerCase();
  if (!t) return null;
  const map = [
    ['كهرب', 'كهربا'], ['electric', 'كهربا'], ['power', 'كهربا'],
    ['مياه', 'مايه'], ['مايه', 'مايه'], ['water', 'مايه'],
    ['غاز', 'غاز'], ['gas', 'غاز'],
    ['نت', 'نت'], ['انترنت', 'نت'], ['internet', 'نت'], ['wifi', 'نت'],
    ['ايجار', 'إيجار'], ['إيجار', 'إيجار'], ['rent', 'إيجار'],
    ['مرتب', 'مرتبات'], ['رواتب', 'مرتبات'], ['salary', 'مرتبات'], ['wage', 'مرتبات'],
    ['صيان', 'صيانة'], ['maint', 'صيانة'], ['repair', 'صيانة'],
    ['مستلزم', 'مستلزمات'], ['supplies', 'مستلزمات'], ['cleaning', 'مستلزمات'],
    ['نقل', 'نقل'], ['transport', 'نقل'], ['delivery', 'نقل'], ['fuel', 'نقل'], ['بنزين', 'نقل']
  ];
  for (const [k, v] of map) if (t.indexOf(k) !== -1) return v;
  return 'أخرى';
}

/** تحويل مخرجات الموديل لمخطط ثابت — أي حقل برّه المخطط بيتشال. */
function normalizeAI(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const intent = ['purchase', 'sale', 'expense', 'query', 'unknown'].indexOf(obj.intent) !== -1 ? obj.intent : 'unknown';
  const out = {
    intent: intent,
    query: AI_QUERIES.indexOf(obj.query) !== -1 ? obj.query : null,
    period: AI_PERIODS.indexOf(obj.period) !== -1 ? obj.period : null,
    compare: null,
    cashier: strOrNull(obj.cashier, 40),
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
      method: AI_METHODS.indexOf(obj.order.method) !== -1 ? obj.order.method : null,
      items: items
    };
  }
  if (obj.compare && typeof obj.compare === 'object') {
    const a = AI_PERIODS.indexOf(obj.compare.a) !== -1 ? obj.compare.a : null;
    const b = AI_PERIODS.indexOf(obj.compare.b) !== -1 ? obj.compare.b : null;
    if (a && b) out.compare = { a: a, b: b };
  }
  if (obj.expense && typeof obj.expense === 'object') {
    const raw = strOrNull(obj.expense.category, 40);
    out.expense = {
      category: AI_CATEGORIES.indexOf(raw) !== -1 ? raw : mapCategory(raw),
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

async function runAI(model, userText, examples, context) {
  const msgs = [{ role: 'system', content: AI_SYSTEM_PROMPT }];
  (examples || []).slice(0, 5).forEach((ex) => {
    const t = strOrNull(ex && ex.text, 160);
    const a = strOrNull(ex && ex.answer, 40);
    if (!t || !a) return;
    msgs.push({ role: 'user', content: t });
    msgs.push({ role: 'assistant', content: JSON.stringify({ intent: a }) });
  });
  const ctx = context && typeof context === 'object' ? context : null;
  if (ctx && (ctx.query || ctx.period || ctx.text)) {
    msgs.push({
      role: 'system',
      content: 'context: ' + JSON.stringify({
        last_query: strOrNull(ctx.query, 30), last_period: strOrNull(ctx.period, 20),
        last_text: strOrNull(ctx.text, 200)
      })
    });
  }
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
  const context = body.context && typeof body.context === 'object' ? body.context : null;
  let out;
  try {
    out = await runAI(AI_MODEL, q, examples, context);
  } catch (e) {
    return json(res, 502, { error: 'ai_failed', detail: String(e && e.message || e).slice(0, 120) }, origin);
  }
  if (!out.obj || out.obj.intent === 'unknown') {
    try {
      const strong = await runAI(AI_MODEL_STRONG, q, examples, context);
      if (strong.obj && (!out.obj || strong.obj.intent !== 'unknown')) { out = strong; model = AI_MODEL_STRONG; }
    } catch (e) { /* the primary model is enough */ }
  }
  return json(res, 200, {
    ok: true, model: model, ms: Date.now() - t0, used: quota.used, limit: AI_DAILY_LIMIT,
    result: out.obj, raw: out.obj ? null : String(out.raw || '').slice(0, 200)
  }, origin);
}

module.exports = { handleAI, AI_SYSTEM_PROMPT, normalizeAI };
