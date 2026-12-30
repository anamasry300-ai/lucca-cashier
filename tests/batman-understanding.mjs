/**
 * Measure Batman's understanding against real Egyptian Arabic.
 *
 *   CF_ACCOUNT_ID=... CF_AI_TOKEN=... node tests/batman-understanding.mjs [--model @cf/openai/gpt-oss-20b]
 *
 * Each case is one sentence a manager might actually say, with the intent, query
 * and period a correct answer needs. The point is the score, not a green tick.
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { AI_SYSTEM_PROMPT, normalizeAI } = require('../lib/ai.js');

const ACC = process.env.CF_ACCOUNT_ID || '';
const TOK = process.env.CF_AI_TOKEN || '';
const MODEL = (process.argv.includes('--model') ? process.argv[process.argv.indexOf('--model') + 1] : '@cf/openai/gpt-oss-20b');
if (!ACC || !TOK) { console.error('CF_ACCOUNT_ID and CF_AI_TOKEN are required'); process.exit(2); }

const CASES = [
  // sales and money
  { t: 'النهاردة بعت كام؟', intent: 'query', query: 'sales', period: 'today' },
  { t: 'بقولك إيه شوفلي الدنيا ماشية ازاي النهاردة', intent: 'query', query: 'sales', period: 'today' },
  { t: 'امبارح عملنا كام', intent: 'query', query: 'sales', period: 'yesterday' },
  { t: 'الأسبوع ده إجمالي المبيعات قد ايه', intent: 'query', query: 'sales', period: 'week' },
  { t: 'الشهر ده دخلنا كام', intent: 'query', query: 'sales', period: 'this_month' },
  { t: 'عدد الفواتير النهاردة', intent: 'query', query: 'invoice_count', period: 'today' },
  { t: 'كام فاتورة اتقفلت امبارح', intent: 'query', query: 'invoice_count', period: 'yesterday' },
  // payments
  { t: 'كام كاش وكام فيزا النهاردة', intent: 'query', query: 'payment_mix', period: 'today' },
  { t: 'توزيع الدفع الأسبوع ده', intent: 'query', query: 'payment_mix', period: 'week' },
  { t: 'في انستا باي كتير الشهر ده؟', intent: 'query', query: 'payment_mix', period: 'this_month' },
  // products
  { t: 'مين أكتر صنف بيتبيع عندي', intent: 'query', query: 'top_products', period: 'today' },
  { t: 'أكثر ٥ أصناف الأسبوع ده', intent: 'query', query: 'top_products', period: 'week' },
  { t: 'متوسط الفاتورة كام', intent: 'query', query: 'avg_ticket', period: 'today' },
  { t: 'الفاتورة بتطلع بكام في المتوسط الشهر ده', intent: 'query', query: 'avg_ticket', period: 'this_month' },
  // cost, expenses, purchases
  { t: 'أنا كسبت كام بعد المصاريف', intent: 'query', query: 'cost', period: 'today' },
  { t: 'الربح الشهر ده', intent: 'query', query: 'cost', period: 'this_month' },
  { t: 'المصاريف الشهر ده كام', intent: 'query', query: 'expenses', period: 'this_month' },
  { t: 'مصاريف النهاردة', intent: 'query', query: 'expenses', period: 'today' },
  { t: 'المصاريف رايحة فين، فصّلها', intent: 'query', query: 'expense_breakdown' },
  { t: 'مشتريات الأسبوع بكام', intent: 'query', query: 'purchases', period: 'week' },
  { t: 'أكبر مورد بنشتري منه', intent: 'query', query: 'supplier_spend' },
  // refunds, voids, discounts, open tables
  { t: 'في مرتجعات الشهر ده؟', intent: 'query', query: 'refunds', period: 'this_month' },
  { t: 'كام فاتورة اتلغت النهاردة', intent: 'query', query: 'voids', period: 'today' },
  { t: 'الخصومات الأسبوع ده كام', intent: 'query', query: 'discounts', period: 'week' },
  { t: 'فيه طاولات مفتوحة؟', intent: 'query', query: 'open_tables' },
  { t: 'إيه الطاولات اللي لسه متدفعتش', intent: 'query', query: 'open_tables' },
  // patterns
  { t: 'أحسن يوم في الأسبوع ده', intent: 'query', query: 'best_day', period: 'week' },
  { t: 'إمتى بتبقى الزحمة', intent: 'query', query: 'busiest_hours' },
  { t: 'مين الكاشير اللي باع أكتر', intent: 'query', query: 'per_cashier', period: 'today' },
  { t: 'مبيعات محمود النهاردة', intent: 'query', query: 'per_cashier', period: 'today', cashier: 'محمود' },
  // comparison
  { t: 'قارن الأسبوع ده بالأسبوع اللي فات', intent: 'query', query: 'compare', compare: { a: 'week', b: 'last_week' } },
  { t: 'النهاردة أحسن من امبارح؟', intent: 'query', query: 'compare', compare: { a: 'today', b: 'yesterday' } },
  // stock
  { t: 'المخزون اللي قرب يخلص', intent: 'query', query: 'low_stock' },
  { t: 'البن خلص تقريباً', intent: 'query', query: 'low_stock' },
  { t: 'المخزون بكام', intent: 'query', query: 'stock_value' },
  { t: 'الأصناف اللي هامشها ضعيف', intent: 'query', query: 'weak_margins' },
  // follow-ups (context supplied)
  { t: 'وامبارح؟', ctx: { query: 'sales', period: 'today', text: 'النهاردة بعت كام؟' }, intent: 'query', query: 'sales', period: 'yesterday' },
  { t: 'طب الأسبوع؟', ctx: { query: 'sales', period: 'today', text: 'النهاردة بعت كام؟' }, intent: 'query', query: 'sales', period: 'week' },
  { t: 'قارن بالشهر اللي فات', ctx: { query: 'sales', period: 'this_month', text: 'مبيعات الشهر ده' }, intent: 'query', query: 'compare' },
  // orders
  { t: 'طاولة ٣ عايز ٢ كرك وواحد V60', intent: 'sale', order: { table: 3, action: 'add' }, noQuestion: true },
  { t: 'حاسب طاولة ٥', intent: 'sale', order: { table: 5, action: 'pay' } },
  { t: 'افتح طاولة ٧', intent: 'sale', order: { table: 7, action: 'open' } },
  // purchases
  { t: 'اشتريت ٥ كيلو بن من المورد بـ ١٥٠٠', intent: 'purchase', purchase: { items: 1 } },
  { t: 'فاتورة من مورد التلاجة: ١٠ لتر لبن بـ ٦٥٠', intent: 'purchase', purchase: { items: 1 } },
  // expenses
  { t: 'دفعت ٤٥٠ جنيه كهربا الشهر ده', intent: 'expense', category: 'كهربا', amount: 450 },
  { t: 'حسبت ٢٠٠ جنيه نت', intent: 'expense', category: 'نت', amount: 200 },
  { t: 'صرفت ٣٠٠٠ على المرتبات', intent: 'expense', category: 'مرتبات', amount: 3000 }
];

async function ask(text, ctx) {
  const msgs = [{ role: 'system', content: AI_SYSTEM_PROMPT }];
  if (ctx) msgs.push({ role: 'system', content: 'context: ' + JSON.stringify({ last_query: ctx.query, last_period: ctx.period, last_text: ctx.text }) });
  msgs.push({ role: 'user', content: text });
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACC}/ai/run/${MODEL}`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + TOK, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: msgs, temperature: 0.1, max_tokens: 700, reasoning_effort: 'low' })
  });
  const j = await r.json();
  const res = j && j.result;
  const raw = (res && res.response) || (res && res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content) || '';
  const m = String(raw).match(/\{[\s\S]*\}/);
  if (!m) return { obj: null, raw };
  try { return { obj: normalizeAI(JSON.parse(m[0])), raw }; } catch (e) { return { obj: null, raw }; }
}

function score(c, obj) {
  const bad = [];
  if (!obj) return ['no_json'];
  if (obj.intent !== c.intent) bad.push(`intent ${obj.intent}`);
  if (c.query && obj.query !== c.query) bad.push(`query ${obj.query}`);
  if (c.period !== undefined && obj.period !== c.period) bad.push(`period ${obj.period}`);
  if (c.compare && (!obj.compare || obj.compare.a !== c.compare.a || obj.compare.b !== c.compare.b)) bad.push('compare ' + JSON.stringify(obj.compare));
  if (c.cashier && obj.cashier !== c.cashier) bad.push('cashier ' + obj.cashier);
  if (c.order) {
    if (!obj.order) bad.push('no order');
    else {
      if (c.order.table != null && Number(obj.order.table) !== c.order.table) bad.push('table ' + obj.order.table);
      if (c.order.action && obj.order.action !== c.order.action) bad.push('action ' + obj.order.action);
    }
  }
  if (c.noQuestion && obj.question) bad.push('asked: ' + obj.question);
  if (c.purchase) {
    if (!obj.purchase || (obj.purchase.items || []).length !== c.purchase.items) bad.push('purchase items');
  }
  if (c.category && (!obj.expense || obj.expense.category !== c.category)) bad.push('category ' + (obj.expense && obj.expense.category));
  if (c.amount != null && (!obj.expense || Number(obj.expense.amount) !== c.amount)) bad.push('amount ' + (obj.expense && obj.expense.amount));
  return bad;
}

const results = [];
const queue = CASES.slice();
async function worker() {
  for (;;) {
    const c = queue.shift();
    if (!c) return;
    const { obj } = await ask(c.t, c.ctx);
    results.push({ text: c.t, bad: score(c, obj), got: obj });
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);
const fails = results.filter((r) => r.bad.length);
console.log(JSON.stringify({
  model: MODEL, total: results.length, passed: results.length - fails.length,
  accuracy: Math.round((results.length - fails.length) / results.length * 1000) / 10,
  failures: fails.map((f) => ({ text: f.text, wrong: f.bad }))
}, null, 1));
