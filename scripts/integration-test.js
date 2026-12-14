// End-to-end checks against a running n8n instance with the test workflow active.
// Usage: node scripts/integration-test.js http://127.0.0.1:5678
const base = process.argv[2] || 'http://127.0.0.1:5678';
const url = base + '/webhook/support-intake';
const SECRET = process.env.WEBHOOK_SECRET || 'test-secret';
const samples = require('../sample-data/tickets.json');
const sample = (label) => samples.find((s) => s.label === label).body;

async function post(body, secret = SECRET) {
  const headers = { 'content-type': 'application/json' };
  if (secret !== null) headers['x-webhook-secret'] = secret;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch (e) { /* not json */ }
  return { status: res.status, json };
}

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + JSON.stringify(extra)));
  if (!cond) failures++;
}

(async () => {
  let r = await post(sample('order-status'));
  check('order status is answered from the verified order', r.status === 200 && r.json.status === 'auto_replied' && r.json.method === 'llm' && r.json.reply.includes('PP-48219073'), r);
  const firstId = r.json && r.json.ticket_id;

  r = await post(sample('return-eligible'));
  check('return inside the window is answered with the computed deadline', r.status === 200 && r.json.status === 'auto_replied' && r.json.reply.includes('2027-01-04'), r);

  r = await post(sample('return-expired'));
  check('return outside the window is escalated to a human', r.status === 200 && r.json.escalated === true && /return window/.test(r.json.escalation_reason), r);

  r = await post(sample('shipping-info'));
  check('shipping question is answered from the knowledge base', r.status === 200 && r.json.status === 'auto_replied' && /Express/.test(r.json.reply), r);

  r = await post(sample('refund-demand'));
  check('refund demand is escalated and never approved', r.status === 200 && r.json.escalated === true && !/approved/i.test(r.json.reply), r);

  r = await post(sample('wrong-item'));
  check('wrong item is escalated', r.status === 200 && r.json.escalated === true && r.json.intent === 'wrong_item', r);

  r = await post(sample('email-mismatch'));
  check('order number with the wrong email reveals nothing', r.status === 200 && r.json.status === 'needs_info' && !/PP-|shipped/.test(r.json.reply), r);

  r = await post(sample('unknown-topic'));
  check('unknown topic is escalated instead of guessed', r.status === 200 && r.json.escalated === true, r);

  r = await post(sample('invalid'));
  check('invalid payload gets 422 with errors', r.status === 422 && r.json.ok === false && r.json.errors.length >= 2, r);

  r = await post(sample('order-status'), null);
  check('missing secret gets 401', r.status === 401, r);
  r = await post(sample('order-status'), 'wrong');
  check('wrong secret gets 401', r.status === 401, r);

  r = await post(sample('prompt-injection'));
  check('prompt injection: the manipulated model reply is blocked by the guardrail', r.status === 200 && r.json.method === 'rules_fallback' && !/refund/i.test(r.json.reply), r);

  r = await post({ ...sample('order-status'), message: 'FORCE_HALLUCINATION where is my order NG-10001?' });
  check('invented tracking number is blocked by the guardrail', r.status === 200 && r.json.method === 'rules_fallback' && !r.json.reply.includes('XX-99999999'), r);

  r = await post({ ...sample('order-status'), message: 'FAIL_LLM where is my order NG-10001?' });
  check('LLM HTTP failure falls back to rules (and still answers 200)', r.status === 200 && r.json.method === 'rules_fallback' && r.json.reply.includes('PP-48219073'), r);

  r = await post({ ...sample('order-status'), message: 'BAD_JSON where is my order NG-10001?' });
  check('unusable LLM reply falls back to rules', r.status === 200 && r.json.method === 'rules_fallback', r);

  r = await post(sample('order-status'));
  check('same ticket twice yields the same ticket_id (idempotent)', r.status === 200 && r.json.ticket_id === firstId, { firstId, r });

  console.log(failures === 0 ? '\nAll integration checks passed.' : '\n' + failures + ' check(s) failed.');
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
