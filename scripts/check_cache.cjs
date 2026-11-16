// Regression check for lib/cache.ts account isolation: one account's cached rows
// must never reach another account, on disk or in memory.
// Run: npm test. Transpiles the TS on the fly; AsyncStorage is an in-memory stub.
const path = require('path');
const fs = require('fs');
const Module = require('module');
const APP = path.resolve(__dirname, '..');
const ts = require(path.join(APP, 'node_modules/typescript'));

function freshCache(disk) {
  const AsyncStorage = {
    getItem: async (k) => (k in disk ? disk[k] : null),
    setItem: async (k, v) => { disk[k] = v; },
    removeItem: async (k) => { delete disk[k]; },
    multiRemove: async (ks) => { ks.forEach((k) => delete disk[k]); },
  };
  const src = fs.readFileSync(path.join(APP, 'lib/cache.ts'), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const m = new Module('cache.ts');
  m.require = (id) => (id === '@react-native-async-storage/async-storage' ? { __esModule: true, default: AsyncStorage } : require(path.join(APP, 'node_modules', id)));
  m._compile(js, 'cache.ts');
  return m.exports;
}

const persisted = (owner) => JSON.stringify({ owner, entries: { 'Roxobel:forecasts': { value: ['secret'], at: Date.now() } } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fail++; };

(async () => {
  // 1. Same account relaunching gets its own rows back (the instant first paint).
  let disk = { '@huntwiz_cache_v3': persisted('user-a') };
  let C = freshCache(disk);
  await C.hydrateCache('user-a');
  ok(JSON.stringify(C.peek('Roxobel:forecasts')) === '["secret"]', 'same account: persisted rows hydrate');
  ok(C.setCacheOwner('user-a') === false && C.peek('Roxobel:forecasts') !== undefined, 'same account: INITIAL_SESSION keeps them');

  // 2. A different account never sees them, and they are wiped from disk.
  disk = { '@huntwiz_cache_v3': persisted('user-a') };
  C = freshCache(disk);
  await C.hydrateCache('user-b');
  ok(C.peek('Roxobel:forecasts') === undefined, 'other account: nothing hydrates');
  await sleep(0);
  ok(!('@huntwiz_cache_v3' in disk), 'other account: persisted rows removed');

  // 3. Expired session (no session at launch), then someone signs in.
  disk = { '@huntwiz_cache_v3': persisted('user-a') };
  C = freshCache(disk);
  await C.hydrateCache(null);
  ok(C.peek('Roxobel:forecasts') === undefined, 'no session: nothing hydrates');
  ok(C.setCacheOwner('user-b') === true, 'nobody -> someone counts as an account change');

  // 4. The old untagged v2 cache is discarded, never trusted.
  disk = { '@huntwiz_cache_v2': JSON.stringify({ 'Roxobel:forecasts': { value: ['old'], at: Date.now() } }) };
  C = freshCache(disk);
  await C.hydrateCache('user-a');
  await sleep(0);
  ok(C.peek('Roxobel:forecasts') === undefined && !('@huntwiz_cache_v2' in disk), 'legacy untagged cache dropped');

  // 5. A request in flight at sign-out lands afterwards: caller gets it, store and disk do not.
  disk = {};
  C = freshCache(disk);
  await C.hydrateCache('user-a');
  let resolve;
  const p = C.cachedFetch('Roxobel:feed', () => new Promise((r) => { resolve = r; }));
  ok(C.setCacheOwner(null) === true, 'sign-out clears');
  resolve(['photo-of-user-a']);
  const got = await p;
  ok(JSON.stringify(got) === '["photo-of-user-a"]', 'late result still returned to its caller');
  ok(C.peek('Roxobel:feed') === undefined, 'late result NOT stored after sign-out');
  await sleep(1700);
  ok(!('@huntwiz_cache_v3' in disk), 'nothing persisted with no owner');

  // 6. What is persisted carries its owner.
  disk = {};
  C = freshCache(disk);
  await C.hydrateCache('user-a');
  await C.cachedFetch('Roxobel:species', async () => ['deer']);
  await sleep(1700);
  ok(JSON.parse(disk['@huntwiz_cache_v3'] ?? '{}').owner === 'user-a', 'persisted payload tagged with owner');

  // 7. Invalidating a key: an older request landing late must NOT put the old answer back.
  disk = {};
  C = freshCache(disk);
  await C.hydrateCache('user-a');
  let resolveOld;
  const oldReq = C.cachedFetch('Roxobel:outlook', () => new Promise((r) => { resolveOld = r; }));
  C.invalidateKeys(['Roxobel:outlook']);
  const fresh = await C.cachedFetch('Roxobel:outlook', async () => ['after-the-change']);
  resolveOld(['before-the-change']);
  const late = await oldReq;
  ok(JSON.stringify(late) === '["before-the-change"]', 'invalidate: the late caller still gets its own answer');
  ok(JSON.stringify(C.peek('Roxobel:outlook')) === '["after-the-change"]' && JSON.stringify(fresh) === '["after-the-change"]',
    'invalidate: the late old result never overwrites the newer one');
  // ...even when nothing newer has landed yet.
  let resolveOld2;
  const old2 = C.cachedFetch('Roxobel:settings', () => new Promise((r) => { resolveOld2 = r; }), { force: true });
  C.invalidateKeys(['Roxobel:settings']);
  resolveOld2(['unsafe-stand-still-listed']);
  await old2;
  ok(C.peek('Roxobel:settings') === undefined, 'invalidate: a pre-change request landing alone stores nothing');
  ok(typeof C.cacheGeneration() === 'number', 'cache generation is readable');
  const g0 = C.cacheGeneration();
  C.setCacheOwner('user-b');
  ok(C.cacheGeneration() === g0 + 1, 'an account change bumps the generation');

  process.exit(fail ? 1 : 0);
})();
