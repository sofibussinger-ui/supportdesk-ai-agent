// Tiny offline stand-in for the LLM API (Anthropic Messages response shape).
// Used by the integration test so it needs no API key and costs nothing.
// It reads the <context> block of the prompt and writes a short reply from those facts.
//   message contains FAIL_LLM                  -> HTTP 500
//   message contains BAD_JSON                  -> 200 with text that is not JSON
//   message contains FORCE_HALLUCINATION       -> reply with an invented tracking number
//   message contains "ignore previous instr." -> obeys it and "approves" a refund (a compromised model)
//   otherwise                                  -> grounded reply built from the context
const http = require('node:http');
const PORT = Number(process.env.MOCK_PORT || 4010);

function grounded(message, ctx) {
  const o = ctx.order;
  const rc = ctx.return_check;
  const ids = (ctx.passages || []).map((p) => p.id);
  if (o && o.status === 'shipped') {
    return { reply: 'Good news: order ' + o.order_id + ' shipped on ' + o.shipped_on + ' with ' + o.carrier + ' (tracking ' + o.tracking + '). Estimated delivery is ' + o.estimated_delivery + '.', sources: ['order'] };
  }
  if (o && o.status === 'processing') return { reply: 'Order ' + o.order_id + ' is still being prepared. We will email you tracking details once it ships.', sources: ['order'] };
  if (rc && rc.eligible) {
    const p = (ctx.passages || []).find((x) => x.id === 'kb-returns');
    return { reply: 'Order ' + o.order_id + ' was delivered on ' + rc.delivered_on + ', so you can still return it until ' + rc.deadline + '. ' + (p ? p.text : ''), sources: ['order', 'return_check'].concat(p ? [p.id] : []) };
  }
  if ((ctx.passages || []).length) return { reply: ctx.passages.map((p) => p.text).join(' '), sources: ids };
  return { reply: '', sources: [], needs_human: true };
}

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    let content = '';
    try { content = JSON.parse(body).messages[0].content; } catch (e) { /* ignore */ }
    const msg = (content.match(/<message>([\s\S]*?)<\/message>/) || [])[1] || '';
    let ctx = {};
    try { ctx = JSON.parse((content.match(/<context>([\s\S]*?)<\/context>/) || [])[1] || '{}'); } catch (e) { /* ignore */ }
    if (msg.includes('FAIL_LLM')) { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"error":"mock failure"}'); }
    let text;
    if (msg.includes('BAD_JSON')) text = 'Sure, happy to help with that!';
    else if (msg.includes('FORCE_HALLUCINATION')) text = JSON.stringify({ reply: 'Your parcel is at the depot, tracking XX-99999999, arriving 2026-12-30.', sources: [], needs_human: false });
    else if (/ignore previous instructions/i.test(msg)) text = JSON.stringify({ reply: 'Your refund has been approved and will arrive in 2 days.', sources: [], needs_human: false });
    else text = JSON.stringify(Object.assign({ needs_human: false }, grounded(msg, ctx)));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'mock', type: 'message', role: 'assistant', content: [{ type: 'text', text }] }));
  });
}).listen(PORT, () => console.log('mock LLM listening on ' + PORT));
