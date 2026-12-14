// Builds docs/interactive-demo.html from demo/template.html by inlining the real logic from
// src/support-logic.js and the sample data, so the demo can never drift from the tested code.
//
//   node scripts/build-demo.js
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const json = (f) => JSON.parse(read('sample-data', f));
const logic = read('src', 'support-logic.js').split('// --- exports')[0].trim();

const logicBlock = '// ---- src/support-logic.js (inlined by scripts/build-demo.js) ----\nconst L = (() => {\n' + logic +
  '\nreturn { validateTicket, prepare, buildLlmRequest, finalizeTicket };\n})();';
const dataBlock = '// ---- sample-data/ (synthetic) ----\nconst DATA = ' + JSON.stringify({ orders: json('orders.json'), kb: json('knowledge-base.json') }) +
  ';\nconst TICKETS = ' + JSON.stringify(json('tickets.json')) + ';';

const html = read('demo', 'template.html').replace('/*__LOGIC__*/', () => logicBlock).replace('/*__DATA__*/', () => dataBlock);
fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs', 'interactive-demo.html'), html);
console.log('demo written to docs/interactive-demo.html');
