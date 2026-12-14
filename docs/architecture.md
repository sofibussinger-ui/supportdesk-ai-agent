# Architecture

```mermaid
flowchart LR
  A[Webhook POST /support-intake] --> B[Validate ticket<br/>auth + schema + normalize]
  B -->|invalid| R1[Respond 401 / 422]
  B -->|valid| C[Prepare context<br/>intent, verified order, retrieval, routing]
  C --> D{Needs model?}
  D -->|yes| E[Build LLM request] --> F[HTTP Request: LLM<br/>3 retries, continue on error]
  D -->|no: escalate or needs info| G
  F --> G[Decide<br/>parse, guardrails, fallback]
  G --> H[Google Sheets log<br/>append or update by ticket_id]
  H --> R2[Respond 200 with reply and status]
  G --> I{Escalated?}
  I -->|yes| J[Gmail alert to a person]
  X[Any node fails] -.-> Y[Error workflow<br/>emails the failure]
```

## Routing rules

| Situation | Route | Model called? |
| --- | --- | --- |
| Legal, safety or payment-dispute wording | escalate | no |
| Wrong or damaged item | escalate | no |
| Customer demands a refund | escalate (refunds are never approved automatically) | no |
| Complaint, or no matching intent or article | escalate | no |
| Return request outside the 30-day window | escalate | no |
| Order question without an order number | needs_info | no |
| Order number that does not match the email | needs_info (reveals nothing) | no |
| Order status, return inside the window, shipping question | answer | yes, with only the verified facts |

## Design decisions

| Decision | Why |
| --- | --- |
| Logic lives in `src/support-logic.js` as pure functions | It is unit tested outside n8n, inlined into the Code nodes by `npm run build`, and inlined into the demo, so the workflow JSON and the demo are never edited by hand. |
| The model only sees facts that code selected and verified | An order is revealed only when the order number and the customer email both match. The prompt contains that order summary, the computed return check and at most two knowledge base passages. |
| Return eligibility is computed in code | The model never decides whether a return is allowed. The 30-day window is date arithmetic on the delivery date. |
| Guardrails check the model output before it is sent | A reply is rejected if it approves or promises a refund or replacement, cites a source that was not provided, or mentions an order number, tracking number, date, price or day count that is not in the facts. Then the deterministic template reply is used. |
| The model is optional, not a single point of failure | If the call fails after retries, returns something unusable or is blocked by a guardrail, a template built from the same facts answers, and the row records `rules_fallback` and why. |
| Anything sensitive or unresolved goes to a person | The customer gets a neutral holding message with no promise about timing or outcome. The person gets the reason. |
| Retrieval is plain keyword scoring | Transparent and testable on a small knowledge base. It is not vector search; swapping in embeddings is a change inside `retrieve()`. |
| `ticket_id` is a hash of the email and message | Replaying a webhook updates one row instead of creating duplicates. |
| Fail closed on authentication | With no `WEBHOOK_SECRET` configured, every request is rejected. |
