// Generates the n8n workflow JSON files from src/support-logic.js and sample-data/ so the
// business logic is written once, unit tested, and never hand-edited inside the n8n UI.
//
//   node scripts/build-workflow.js
//
// Outputs (in ./workflows):
//   supportdesk.json        production workflow (Google Sheets log + Gmail escalation alert)
//   supportdesk.test.json   same graph with the two Google nodes replaced by no-op stubs,
//                           used by the integration test (no credentials needed)
//   error-handler.json      error workflow that emails any failure
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const logicSource = fs.readFileSync(path.join(root, 'src', 'support-logic.js'), 'utf8').split('// --- exports')[0].trim();
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(root, 'sample-data', f), 'utf8'));
const DATA = { orders: readJson('orders.json'), kb: readJson('knowledge-base.json') };

const uid = (s) => {
  const h = crypto.createHash('sha1').update(s).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

const code = (name, position, wrapper, withData) => ({
  parameters: { jsCode: `${logicSource}\n\n${withData ? '// ---- sample data (replace with a database or API lookup) ----\nconst DATA = ' + JSON.stringify(DATA) + ';\n\n' : ''}// ---- node logic ----\n${wrapper}\n` },
  id: uid(name), name, type: 'n8n-nodes-base.code', typeVersion: 2, position,
});

const LOG_COLUMNS = ['ticket_id', 'received_at', 'email', 'channel', 'message', 'order_id', 'intent', 'status', 'method', 'confidence', 'sources', 'reply', 'escalation_reason', 'llm_error'];

function workflow({ stubs }) {
  const nodes = [];
  const add = (n) => nodes.push(n);

  add({
    parameters: { content: [
      '## SupportDesk AI',
      '1. Set the environment variables from `.env.example`.',
      '2. The orders and knowledge base in **Prepare context** are synthetic sample data. Replace them with your own lookup.',
      '3. In **Log ticket** and **Alert human**, pick your Google credentials and set the Sheet.',
      '4. Create a sheet tab named **Tickets** with the header row: ' + LOG_COLUMNS.join(', ') + '.',
      '5. Settings > Error workflow: pick **SupportDesk - error handler**.',
      '6. Activate, then POST to `/webhook/support-intake` with header `x-webhook-secret`.',
    ].join('\n'), height: 300, width: 440 },
    id: uid('note'), name: 'Setup notes', type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [0, -340],
  });

  add({
    parameters: { httpMethod: 'POST', path: 'support-intake', responseMode: 'responseNode', options: {} },
    id: uid('Support intake'), name: 'Support intake', type: 'n8n-nodes-base.webhook', typeVersion: 2.2, position: [0, 0], webhookId: uid('webhook'),
  });

  add(code('Validate ticket', [240, 0], [
    "const item = $input.first().json;",
    "const provided = (item.headers || {})['x-webhook-secret'];",
    "if (!isAuthorized(provided, $env.WEBHOOK_SECRET)) {",
    "  return [{ json: { ok: false, status: 401, errors: ['unauthorized'] } }];",
    "}",
    "const v = validateTicket(item.body);",
    "return [{ json: { ok: v.ok, status: v.ok ? 200 : 422, errors: v.errors, ticket: v.ticket } }];",
  ].join('\n')));

  add({
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: uid('valid-cond'), leftValue: '={{ $json.ok }}', rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and',
      },
      options: {},
    },
    id: uid('Valid?'), name: 'Valid?', type: 'n8n-nodes-base.if', typeVersion: 2.4, position: [480, 0],
  });

  add({
    parameters: { respondWith: 'json', responseBody: '={{ { ok: false, errors: $json.errors } }}', options: { responseCode: '={{ $json.status }}' } },
    id: uid('Respond rejected'), name: 'Respond rejected', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.5, position: [720, 260],
  });

  add(code('Prepare context', [720, -60], [
    "const ticket = $input.first().json.ticket;",
    "const now = $env.SUPPORT_NOW || new Date().toISOString();",
    "return [{ json: { ticket, now, plan: prepare(ticket, DATA, now) } }];",
  ].join('\n'), true));

  add({
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: uid('llm-cond'), leftValue: '={{ $json.plan.mode }}', rightValue: 'llm', operator: { type: 'string', operation: 'equals' } }],
        combinator: 'and',
      },
      options: {},
    },
    id: uid('Needs model?'), name: 'Needs model?', type: 'n8n-nodes-base.if', typeVersion: 2.4, position: [960, -60],
  });

  add(code('Build LLM request', [1200, -160], [
    "const { ticket, plan } = $input.first().json;",
    "const model = $env.LLM_MODEL || 'claude-sonnet-5-5';",
    "return [{ json: { llm_body: buildLlmRequest(ticket, plan, model) } }];",
  ].join('\n')));

  add({
    parameters: {
      method: 'POST',
      url: '={{ $env.LLM_API_URL || "https://api.anthropic.com/v1/messages" }}',
      sendHeaders: true,
      headerParameters: { parameters: [
        { name: 'x-api-key', value: '={{ $env.ANTHROPIC_API_KEY }}' },
        { name: 'anthropic-version', value: '2023-06-01' },
      ] },
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.llm_body) }}',
      options: { timeout: 20000 },
    },
    id: uid('Call LLM'), name: 'Call LLM', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.5, position: [1440, -160],
    retryOnFail: true, maxTries: 3, waitBetweenTries: 1500, onError: 'continueRegularOutput',
  });

  add(code('Decide', [1680, -60], [
    "const ctx = $('Prepare context').first().json;",
    "const llm = ctx.plan.mode === 'llm' ? $input.first().json : null;",
    "return [{ json: finalizeTicket(ctx.ticket, ctx.plan, llm, ctx.now) }];",
  ].join('\n')));

  if (stubs) {
    add({ parameters: {}, id: uid('Log ticket'), name: 'Log ticket', type: 'n8n-nodes-base.noOp', typeVersion: 1, position: [1920, -140] });
  } else {
    const schema = LOG_COLUMNS.map((id) => ({ id, displayName: id, required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: id === 'ticket_id' }));
    const value = Object.fromEntries(LOG_COLUMNS.map((c) => [c, `={{ $json.${c} }}`]));
    add({
      parameters: {
        operation: 'appendOrUpdate',
        documentId: { __rl: true, value: '={{ $env.SHEET_ID }}', mode: 'id' },
        sheetName: { __rl: true, value: 'Tickets', mode: 'name' },
        columns: { mappingMode: 'defineBelow', value, matchingColumns: ['ticket_id'], schema },
        options: {},
      },
      id: uid('Log ticket'), name: 'Log ticket', type: 'n8n-nodes-base.googleSheets', typeVersion: 4.7, position: [1920, -140],
    });
  }

  add({
    parameters: {
      respondWith: 'json',
      responseBody: "={{ (() => { const r = $('Decide').first().json; return { ok: true, ticket_id: r.ticket_id, intent: r.intent, status: r.status, method: r.method, confidence: r.confidence, escalated: r.status === 'escalated', reply: r.reply, sources: r.sources, escalation_reason: r.escalation_reason }; })() }}",
      options: {},
    },
    id: uid('Respond accepted'), name: 'Respond accepted', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.5, position: [2160, -140],
  });

  add({
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: uid('esc-cond'), leftValue: '={{ $json.status }}', rightValue: 'escalated', operator: { type: 'string', operation: 'equals' } }],
        combinator: 'and',
      },
      options: {},
    },
    id: uid('Escalated?'), name: 'Escalated?', type: 'n8n-nodes-base.if', typeVersion: 2.4, position: [1920, 100],
  });

  if (stubs) {
    add({ parameters: {}, id: uid('Alert human'), name: 'Alert human', type: 'n8n-nodes-base.noOp', typeVersion: 1, position: [2160, 60] });
  } else {
    add({
      parameters: {
        sendTo: '={{ $env.NOTIFY_EMAIL }}',
        subject: '={{ "Support escalation: " + $json.intent + " (" + $json.ticket_id + ")" }}',
        emailType: 'text',
        message: '={{ ["From: " + $json.email + " via " + $json.channel, "Order: " + ($json.order_id || "none given"), "Why it needs a person: " + $json.escalation_reason, "", $json.message].join("\\n") }}',
        options: {},
      },
      id: uid('Alert human'), name: 'Alert human', type: 'n8n-nodes-base.gmail', typeVersion: 2.2, position: [2160, 60],
    });
  }

  const link = (to) => ({ node: to, type: 'main', index: 0 });
  const connections = {
    'Support intake': { main: [[link('Validate ticket')]] },
    'Validate ticket': { main: [[link('Valid?')]] },
    'Valid?': { main: [[link('Prepare context')], [link('Respond rejected')]] },
    'Prepare context': { main: [[link('Needs model?')]] },
    'Needs model?': { main: [[link('Build LLM request')], [link('Decide')]] },
    'Build LLM request': { main: [[link('Call LLM')]] },
    'Call LLM': { main: [[link('Decide')]] },
    'Decide': { main: [[link('Log ticket'), link('Escalated?')]] },
    'Log ticket': { main: [[link('Respond accepted')]] },
    'Escalated?': { main: [[link('Alert human')], []] },
  };
  return {
    name: stubs ? 'SupportDesk (test stubs)' : 'SupportDesk',
    nodes, connections,
    settings: { executionOrder: 'v1', saveDataSuccessExecution: 'none' },
    active: false,
  };
}

function errorWorkflow() {
  const nodes = [
    { parameters: {}, id: uid('Error Trigger'), name: 'Error Trigger', type: 'n8n-nodes-base.errorTrigger', typeVersion: 1, position: [0, 0] },
    code('Format error', [240, 0], [
      "const e = $input.first().json;",
      "const text = [",
      "  'Workflow: ' + (e.workflow && e.workflow.name),",
      "  'Failed node: ' + (e.execution && e.execution.lastNodeExecuted),",
      "  'Error: ' + (e.execution && e.execution.error && e.execution.error.message),",
      "  'Execution: ' + (e.execution && (e.execution.url || e.execution.id)),",
      "].join('\\n');",
      "return [{ json: { subject: 'n8n failure: ' + (e.workflow && e.workflow.name), text } }];",
    ].join('\n')),
    {
      parameters: { sendTo: '={{ $env.NOTIFY_EMAIL }}', subject: '={{ $json.subject }}', emailType: 'text', message: '={{ $json.text }}', options: {} },
      id: uid('Email failure'), name: 'Email failure', type: 'n8n-nodes-base.gmail', typeVersion: 2.2, position: [480, 0],
    },
  ];
  const link = (to) => ({ node: to, type: 'main', index: 0 });
  return {
    name: 'SupportDesk - error handler', nodes,
    connections: { 'Error Trigger': { main: [[link('Format error')]] }, 'Format error': { main: [[link('Email failure')]] } },
    settings: { executionOrder: 'v1' }, active: false,
  };
}

const out = path.join(root, 'workflows');
fs.mkdirSync(out, { recursive: true });
const write = (file, wf) => fs.writeFileSync(path.join(out, file), JSON.stringify(wf, null, 2) + '\n');
write('supportdesk.json', workflow({ stubs: false }));
write('supportdesk.test.json', workflow({ stubs: true }));
write('error-handler.json', errorWorkflow());
console.log('workflows written to ' + out);
