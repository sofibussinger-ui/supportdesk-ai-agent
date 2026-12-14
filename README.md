# SupportDesk AI (n8n)

![SupportDesk AI overview](docs/cover.png)

An n8n workflow that answers customer support requests for a fictional online store. It detects what the customer wants, looks up their order only when the order number and email match, answers from a small knowledge base, and hands anything sensitive or uncertain to a person. If the language model is down, or its reply breaks a rule, a template built from the same facts answers instead.

Built to be reviewed: the business logic is plain JavaScript with unit tests, the workflow JSON and the demo are generated from it, and the whole flow runs offline against a mock LLM in a real n8n instance.

Open `docs/interactive-demo.html` in a browser to play with it: pick a message, break the model on purpose (it can go down, invent a tracking number or obey an injected instruction) and watch the guardrails decide. The demo runs the real functions from `src/support-logic.js`; the model, the orders and the knowledge base are simulated.

![Demo walkthrough](docs/demo.gif)

## What it does

```
POST /webhook/support-intake
  -> authenticate (shared secret) and validate the payload
  -> detect the intent, verify the order (number + email), retrieve knowledge base passages
  -> sensitive, unclear or out-of-policy?  escalate to a person, no model call
  -> missing or unverifiable order?         ask the customer for details, no model call
  -> otherwise ask the LLM to write a reply using ONLY the facts it is given
  -> guardrails check the reply; if the model failed or broke a rule, use the template reply
  -> log the ticket to Google Sheets (one row per ticket, updated if replayed)
  -> respond with { ticket_id, intent, status, method, confidence, reply, ... }
  -> escalated? email a person with the reason
```

See [docs/architecture.md](docs/architecture.md) for the diagram, the routing table and the design decisions.

## Example

```bash
curl -X POST http://localhost:5678/webhook/support-intake \
  -H "content-type: application/json" \
  -H "x-webhook-secret: $WEBHOOK_SECRET" \
  -d '{"email":"ana.torres@example.com","channel":"email","message":"Hi, where is my order NG-10001? It was supposed to arrive soon."}'
```

```json
{
  "ok": true,
  "ticket_id": "T-etv8pg",
  "intent": "order_status",
  "status": "auto_replied",
  "method": "llm",
  "confidence": "high",
  "escalated": false,
  "reply": "Good news: order NG-10001 shipped on 2026-12-10 with ParcelPost (tracking PP-48219073). Estimated delivery is 2026-12-17.",
  "sources": "order",
  "escalation_reason": ""
}
```

| Status | Meaning |
| --- | --- |
| `auto_replied` | Answered from verified facts (`method` is `llm`, or `rules_fallback` if the model failed or was blocked) |
| `needs_info` | The customer is asked for an order number or for details that match their order |
| `escalated` | A person must handle it; the customer gets a neutral holding message and the reason goes to the team |

`confidence` comes from explicit rules (intent matched, order verified, knowledge base hit), not from the model's own opinion.

## What it will not do

- It never approves or promises a refund, a replacement or an exception. Refund demands, wrong or damaged items, complaints and legal or safety wording always go to a person.
- It never reveals order data unless the order number and the customer email both match.
- It never lets the model decide eligibility. The 30-day return window is date arithmetic in code.
- It never sends a model reply that mentions an order number, tracking number, date, price or day count that is not in the facts it was given.

## Setup

1. Requirements: n8n 2.x (Node 24+). Copy `.env.example` to `.env`, fill it in, and load it into the environment where n8n runs.
2. Import `workflows/supportdesk.json` and `workflows/error-handler.json` into n8n.
3. The orders and the knowledge base inside the **Prepare context** node are synthetic sample data. Replace them with a lookup to your own system (a database query or an API call) that returns the same shape (see `sample-data/`).
4. In **Log ticket** and **Alert human**, choose your Google credentials. Create a sheet with a tab named `Tickets` and this header row: `ticket_id, received_at, email, channel, message, order_id, intent, status, method, confidence, sources, reply, escalation_reason, llm_error`.
5. In the workflow settings, set **Error workflow** to *SupportDesk - error handler*.
6. Activate the workflow and point your helpdesk or form at `/webhook/support-intake` with the `x-webhook-secret` header.

## Tests

```bash
npm test                 # 26 unit tests, no dependencies
npm run test:integration # starts a mock LLM and a local n8n, runs 16 end-to-end checks
```

The integration test needs `n8n` on your PATH (or `N8N_BIN=/path/to/n8n`). It uses `workflows/supportdesk.test.json`, the same graph with the two Google nodes replaced by no-op stubs, so it needs no credentials or API keys. It covers: an order status answer, a return inside and outside the window, a shipping question, a refund demand, a wrong item, an order number with the wrong email, an unknown topic, invalid payloads (422), missing and wrong secret (401), a prompt-injection attempt, an invented tracking number, an LLM HTTP failure, an unusable LLM reply, and idempotency.

## What was verified, and what was not

- Verified on n8n 2.50.11: the unit tests (26) and the 16 end-to-end checks above, including retry, guardrail and fallback behavior; both production workflow files import cleanly.
- Not executed in this repository: the Google Sheets and Gmail nodes (they need your credentials) and a call to the real LLM API (it needs your key). Their parameters follow the node definitions shipped with n8n 2.50.11. Do a first run with a test sheet and a test inbox.
- The order data, customers and knowledge base are fictional and synthetic. This is a technical demonstration, not a client project and not a measured result.
- The grounding guardrail is a heuristic. It catches approvals and invented identifiers, dates, prices and day counts. It does not prove that every sentence is true, which is why anything sensitive never reaches the model and why a person should review a sample of replies before going live.
- Retrieval is keyword scoring over five short articles. It is not vector search and it would need replacing for a large knowledge base.

## Security notes

- Authentication fails closed: with no `WEBHOOK_SECRET`, every request is rejected.
- The customer message is untrusted. It is JSON-escaped, delimited in the prompt, and the model is told to treat it as data. The model output is also checked in code before it is used, and anything sensitive skips the model entirely.
- n8n blocks `$env` access in nodes by default. This project reads its settings from environment variables, so `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` is required. If you prefer, move the API key and secret to n8n credentials instead.
- Successful executions are not stored (`saveDataSuccessExecution: none`) so customer messages do not pile up in n8n's execution history. The sample data in this repo is synthetic.
- Support messages contain personal data. Make sure customers are told how it is used and that you can delete a ticket on request.

## Project layout

```
src/support-logic.js  pure functions: validation, intent, order check, retrieval, prompt, guardrails
test/                 unit tests (node:test)
mock/llm-mock.js      offline stand-in for the LLM API
scripts/              workflow and demo generators, integration test runner
workflows/            generated n8n workflows (committed so you can import them directly)
sample-data/          synthetic orders, knowledge base and sample tickets
demo/template.html    source of the interactive demo
docs/                 architecture, interactive demo (generated), cover and GIF
```

After changing `src/support-logic.js` or `sample-data/`, run `npm run build` to regenerate the workflows and the demo. CI fails if they are out of date.

## License

MIT
