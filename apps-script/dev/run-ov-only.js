// Nur die Nachtlauf-Tests, deren Name den Filter enthält: node dev/run-ov-only.js "Ranking-Lauf"
'use strict';
const f = process.argv[2] || '';
let bad = 0;
require('./test-ov')((name, fn) => {
  if (name.indexOf(f) < 0) return;
  const t = Date.now();
  try { fn(); console.log('ok   ' + name + ' (' + (Date.now() - t) + ' ms)'); } catch (e) { bad += 1; console.log('FAIL ' + name + '\n' + (e.stack || e).toString().slice(0, 3000)); }
});
process.exit(bad ? 1 : 0);
