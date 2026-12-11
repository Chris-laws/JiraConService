// Nur Tests, deren Name den Filter enthält: node dev/run-ov-only.js "Ranking-Lauf" [./test-rat-a]
// Ohne zweite Angabe: dev/test-ov.js. Die Dateien exportieren function (test) { test(name, fn) ... }.
'use strict';
const f = process.argv[2] || '';
const file = process.argv[3] || './test-ov';
let bad = 0;
require(file.startsWith('.') ? file : './' + file)((name, fn) => {
  if (name.indexOf(f) < 0) return;
  const t = Date.now();
  try { fn(); console.log('ok   ' + name + ' (' + (Date.now() - t) + ' ms)'); } catch (e) { bad += 1; console.log('FAIL ' + name + '\n' + (e.stack || e).toString().slice(0, 3000)); }
});
process.exit(bad ? 1 : 0);
