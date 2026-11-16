// Regression check for lib/forecast.ts buildSits (D3: an unknown Hunt Rating is never a 0% sit).
// Run: npm test. Transpiles the TS on the fly with the project's own typescript; no test deps.
const path = require('path');
const fs = require('fs');
const Module = require('module');
const APP = path.resolve(__dirname, '..');
const ts = require(path.join(APP, 'node_modules/typescript'));

function load(rel, deps) {
  const src = fs.readFileSync(path.join(APP, rel), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const m = new Module(rel);
  m.require = (id) => deps[id] ?? require(id);
  m._compile(js, rel);
  return m.exports;
}
const Colors = load('constants/Colors.ts', {});
const F = load('lib/forecast.ts', { '../constants/Colors': Colors, './huntData': {} });

const future = (h) => new Date(Date.now() + h * 3600_000).toISOString();
const row = (stand, p, h = 2) => ({ sit_id: '2099-01-01|dusk', stand_name: stand, target_hour: future(h), sit_p_any: p,
  expected_events: 0.1, p_buck: 0.3, wind_suitability: null, wind_dir_deg: 10, wind_mph: 5, generated_at: future(0) });

let fail = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fail++; };

// 1. A null-rated stand is excluded and reported, never ranked as 0.
let sits = F.buildSits([row('A', 0.22), row('B', null), row('B', null, 3), row('C', 0.05)]);
ok(sits.length === 1, 'one sit built');
ok(sits[0].stands.map((s) => s.stand_name).join() === 'A,C', 'ranked = A,C (B left out)');
ok(sits[0].unrated.join() === 'B', 'B reported as unrated');
ok(sits[0].best.stand_name === 'A' && sits[0].best.p === 0.22, 'best is A at 22%');

// 2. A genuine 0 is still a real rating and still ranks.
sits = F.buildSits([row('A', 0), row('B', 0.1)]);
ok(sits[0].stands.length === 2 && sits[0].stands[1].p === 0 && sits[0].unrated.length === 0, 'real 0% kept and ranked');

// 3. A stand with some null hours uses only its real ratings.
sits = F.buildSits([row('A', null), row('A', 0.3, 3)]);
ok(sits[0].best.p === 0.3 && sits[0].unrated.length === 0, 'mixed null/real hours -> real max');

// 4. All stands unrated -> no sit at all (Home shows "Forecast unavailable").
sits = F.buildSits([row('A', null), row('B', null)]);
ok(sits.length === 0, 'all-unrated sit produces no sit');

// 5. D1: a reason is only ever stated when the server stated one.
const ex = (status) => F.readinessExplanation(status && { status });
ok(/linked to a trail camera/.test(ex('no_linked_cameras') ?? ''), 'no_linked_cameras explained');
ok(/classified photos/.test(ex('no_photos') ?? ''), 'no_photos explained');
ok(/expired/.test(ex('stale') ?? ''), 'stale explained');
ok(ex('unavailable') === undefined, 'unavailable states no reason');
ok(ex('available') === undefined, 'available-but-empty states no reason');
ok(F.readinessExplanation(null) === undefined, 'missing readiness row states no reason');

process.exit(fail ? 1 : 0);
