#!/usr/bin/env bash
# Runs the whole flow offline: mock LLM + a local n8n with the test workflow active.
# Requires n8n on PATH (or N8N_BIN) and Node 24+ for n8n. No API keys or Google accounts needed.
set -euo pipefail
cd "$(dirname "$0")/.."
N8N_BIN="${N8N_BIN:-n8n}"
PORT="${N8N_PORT:-5678}"
WORK="$(mktemp -d)"

export N8N_USER_FOLDER="$WORK" N8N_PORT="$PORT" N8N_LISTEN_ADDRESS="${N8N_LISTEN_ADDRESS:-0.0.0.0}" N8N_DIAGNOSTICS_ENABLED=false \
  N8N_VERSION_NOTIFICATIONS_ENABLED=false N8N_BLOCK_ENV_ACCESS_IN_NODE=false \
  WEBHOOK_SECRET=test-secret SUPPORT_NOW=2026-12-14T12:00:00Z ANTHROPIC_API_KEY=dummy LLM_API_URL=http://127.0.0.1:4010/v1/messages

node scripts/build-workflow.js >/dev/null
node -e "
const w = require('./workflows/supportdesk.test.json');
w.id = 'supportdesk00001';
require('fs').writeFileSync('$WORK/wf.json', JSON.stringify(w));
"

node mock/llm-mock.js >"$WORK/mock.log" 2>&1 &
MOCK=$!
N8N=""
trap 'kill $MOCK $N8N 2>/dev/null || true' EXIT

"$N8N_BIN" import:workflow --input="$WORK/wf.json"
"$N8N_BIN" publish:workflow --id=supportdesk00001
"$N8N_BIN" start >"$WORK/n8n.log" 2>&1 &
N8N=$!

for i in $(seq 1 90); do
  if curl -fs "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then break; fi
  sleep 1
done
sleep 3
node scripts/integration-test.js "http://127.0.0.1:$PORT" || { echo '--- n8n log (tail) ---'; tail -40 "$WORK/n8n.log"; exit 1; }
