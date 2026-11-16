// Headless regression checks of actual screen event handlers and presentation rules.
// Native controls/network are mocked: these are NOT layout or on-device tests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const React = require('react');
const APP = path.resolve(__dirname, '..');
global.requestAnimationFrame = (f) => { f(); return 0; };
let passed = 0;
function ok(condition, name) { assert.ok(condition, name); console.log(`PASS ${name}`); passed++; }
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
function nodes(tree, predicate) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap((t) => nodes(t, predicate));
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
}
const ofType = (tree, type) => nodes(tree, (n) => n.type === type);
const named = (tree, name) => nodes(tree, (n) => n.type?.name === name);

function harness(overrides = {}) {
  let hooks = [], cursor = 0, effects = [], dirty = true, component, props = {}, tree;
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const react = { ...React,
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial;
      return [hooks[i], (v) => { const next = typeof v === 'function' ? v(hooks[i]) : v; if (!Object.is(next, hooks[i])) { hooks[i] = next; dirty = true; } }];
    },
    useRef(initial) { const i = cursor++; return hooks[i] ??= { current: initial }; },
    useMemo(fn, deps) { const i = cursor++; if (!hooks[i] || !same(hooks[i].deps, deps)) hooks[i] = { value: fn(), deps }; return hooks[i].value; },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!hooks[i] || !same(hooks[i].deps, deps)) {
        const old = hooks[i]; hooks[i] = { deps };
        effects.push(() => { old?.cleanup?.(); hooks[i].cleanup = fn(); });
      }
    },
    useContext(context) { return context._currentValue; },
  };
  const chain = new Proxy({}, { get: () => () => chain });
  const native = new Proxy({
    StyleSheet: { create: (v) => v, hairlineWidth: 1 },
    Platform: { OS: 'ios', Version: 26 },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
    Alert: { alert() {} },
  }, { get: (o, k) => o[k] ?? String(k) });
  const base = {
    react, 'react-native': native,
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    'expo-haptics': { selectionAsync: async () => {}, notificationAsync: async () => {}, NotificationFeedbackType: { Success: 'success' } },
    'react-native-reanimated': { __esModule: true, default: { View: 'Animated.View' }, FadeIn: chain, FadeInDown: chain, useReducedMotion: () => true },
    'components/ui': { EmptyState: 'EmptyState', Loading: 'Loading', Tactile: 'Tactile', Segmented: 'Segmented', Shimmer: 'Shimmer', surface: {} },
    'components/Icon': { Icon: 'Icon' },
    'components/ChatHistory': { ChatHistory: 'ChatHistory' },
    'components/ChatMarkdown': { ChatMarkdown: 'ChatMarkdown' },
    'components/PhotoViewer': { PhotoViewer: 'PhotoViewer' },
    'expo-image': { Image: 'Image' },
    ...overrides,
  };
  const modules = new Map();
  function load(file) {
    const full = path.resolve(APP, file);
    if (modules.has(full)) return modules.get(full).exports;
    const m = new Module(full);
    modules.set(full, m);
    m.filename = full;
    m.require = (id) => {
      const resolved = id.startsWith('.') ? path.relative(APP, path.resolve(path.dirname(full), id)).replaceAll('\\', '/') : id;
      if (Object.hasOwn(base, resolved)) return base[resolved];
      if (id.startsWith('.')) {
        const next = ['.ts', '.tsx', ''].map((ext) => path.resolve(path.dirname(full), id + ext)).find((p) => fs.existsSync(p));
        return load(next);
      }
      return require(id);
    };
    m._compile(ts.transpileModule(fs.readFileSync(full, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText, full);
    return m.exports;
  }
  const h = {
    load,
    mount(fn, p = {}) { component = fn; props = p; h.flush(); return h; },
    flush(force = false) {
      dirty ||= force;
      let rounds = 0;
      while (dirty) {
        assert.ok(++rounds < 30, 'render settles');
        dirty = false; cursor = 0; tree = component(props);
        const pending = effects; effects = []; pending.forEach((run) => run());
      }
      return tree;
    },
    async settle() { for (let i = 0; i < 12; i++) { await Promise.resolve(); h.flush(); } return tree; },
    get tree() { return tree; },
    unmount() { hooks.forEach((v) => v?.cleanup?.()); },
  };
  return h;
}

const propertyA = { slug: 'a', display_name: 'Property A', timezone: 'America/New_York' };
const propertyB = { slug: 'b', display_name: 'Property B', timezone: 'America/New_York' };
const router = { push() {}, setParams() {}, back() {} };

async function checkChat() {
  let selected = propertyA;
  const asks = [], reads = [];
  const h = harness({
    'lib/propertyStore': { useProperty: () => ({ selected, loading: false }) },
    'expo-router': { useRouter: () => router, Stack: { Screen: 'Screen' } },
    'lib/chat': {
      askProperty(...args) { const d = deferred(); asks.push({ ...d, args }); return d.promise; },
      fetchMessages(id) { const d = deferred(); reads.push({ ...d, id }); return d.promise; },
      isRefusal: (r) => !!r.refusal,
    },
  });
  h.mount(h.load('app/chat.tsx').default);
  const draft = () => ofType(h.tree, 'TextInput')[0];
  const send = () => ofType(h.tree, 'TouchableOpacity')[0];
  draft().props.onChangeText('Where tomorrow?'); h.flush();
  const button = send(); button.props.onPress(); button.props.onPress(); h.flush();
  ok(asks.length === 1, 'chat: rapid double-send starts one request');
  asks[0].reject(new Error('Offline')); await h.settle();
  ok(draft().props.value === 'Where tomorrow?', 'chat: failed send restores the question for editing/retry');
  send().props.onPress(); h.flush();
  let scrolls = 0;
  const scroll = ofType(h.tree, 'ScrollView')[0];
  scroll.props.ref.current = { scrollToEnd() { scrolls++; } };
  scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 0 }, contentSize: { height: 1500 }, layoutMeasurement: { height: 400 } } });
  h.flush();
  asks[1].resolve({ thread_id: 't1', answer: 'A real answer', tools_used: [] }); await h.settle();
  ok(named(h.tree, 'Bubble').some((n) => n.props.text === 'A real answer'), 'chat: received answer appears before transcript refresh');
  ok(named(h.tree, 'Bubble').filter((n) => n.props.role === 'user').length === 1, 'chat: transcript refresh does not duplicate the pending question');
  reads[0].reject(new Error('Offline')); await h.settle();
  ok(named(h.tree, 'Bubble').some((n) => n.props.text === 'A real answer') && draft().props.value === '', 'chat: history failure retains the answer without preparing a duplicate send');
  ok(scrolls === 0, 'chat: answer arrival does not pull a reader away from older messages');
  const history = ofType(h.tree, 'ChatHistory')[0];
  history.props.onSelect({ id: 't2', property_slug: 'a' }); h.flush();
  draft().props.onSubmitEditing();
  ok(!draft().props.editable && asks.length === 2, 'chat: opening history disables and guards sending');
  reads[1].resolve([{ id: 5, role: 'user', content: { text: 'Earlier' } }]); await h.settle();
  draft().props.onChangeText('Stale answer'); h.flush(); send().props.onPress(); h.flush();
  selected = propertyB; h.flush(true);
  asks[2].resolve({ thread_id: 'wrong-property', answer: 'Old property answer' }); await h.settle();
  ok(named(h.tree, 'Bubble').length === 0 && draft().props.value === '', 'chat: property switch clears draft and drops a late reply');
  h.unmount();

  const md = harness({ 'react-native-markdown-display': { __esModule: true, default: 'Markdown' } });
  const render = md.load('components/ChatMarkdown.tsx').ChatMarkdown;
  const component = ofType(render({ text: '![private](https://untrusted.invalid/pixel)' }), 'Markdown')[0];
  const result = component.props.rules.image({ key: 'image', attributes: { src: 'https://untrusted.invalid/pixel', alt: 'private' } });
  ok(result.type === 'Text' && !result.props.source && component.props.onLinkPress() === false, 'chat: Markdown images become text and links cannot launch network content');
}

async function checkPhotos() {
  let selected = propertyA;
  const requests = [];
  const h = harness({
    'expo-router': { useRouter: () => router, useLocalSearchParams: () => ({}), Stack: { Screen: 'Screen' } },
    'lib/propertyStore': { useProperty: () => ({ selected, properties: [propertyA, propertyB], select() {}, loading: false }) },
    'lib/datasets': { useDataset: () => ({ data: [] }) },
    'lib/cache': { cacheKey: (slug, key) => `${slug}:${key}`, peek: () => undefined, cachedFetch: (_k, fn) => fn() },
    'lib/huntData': {
      GALLERY_SPECIES: ['deer', 'bear'],
      fetchDetections(options) { const d = deferred(); requests.push({ ...d, options }); return d.promise; },
      photoUrls: async (rows) => new Map(rows.map((r) => [r.id, `photo-${r.id}`])),
    },
  });
  const photosModule = h.load('app/(tabs)/photos/index.tsx');
  const unavailable = photosModule.photoUnavailable;
  ok(unavailable(undefined, false, 'a/2026/x.jpg') === false, 'photos: a tile still waiting for its signed URL does not say unavailable');
  ok(unavailable('https://signed', true, 'a/2026/x.jpg') === true, 'photos: a tile whose image failed to load says unavailable');
  ok(unavailable(undefined, false, null) === true, 'photos: a row with no stored photo says unavailable');
  ok(unavailable('https://signed', false, 'a/2026/x.jpg') === false, 'photos: a loaded photo is just a photo');
  h.mount(photosModule.default);
  const grid = () => ofType(h.tree, 'FlatList')[0];
  const rows = (start, n = 60) => Array.from({ length: n }, (_, i) => ({ id: start + i }));
  requests[0].resolve(rows(1)); await h.settle();
  ok(grid().props.data.length === 60, 'photos: first page appears');
  const pagination = grid().props.onEndReached; pagination(); pagination(); h.flush();
  ok(requests.length === 2, 'photos: duplicate end events start one page request');
  // Header is supplied as a prop to FlatList, not as a child.
  ofType(grid().props.ListHeaderComponent, 'Segmented')[0].props.onChange('bear'); h.flush();
  ok(grid().props.data.length === 0 && ofType(h.tree, 'PhotoViewer')[0].props.index === null, 'photos: changing filter immediately hides the prior grid and viewer');
  requests[2].resolve(rows(500, 2)); await h.settle();
  requests[1].resolve(rows(61)); await h.settle();
  ok(grid().props.data.length === 2 && grid().props.data[0].id === 500, 'photos: late pagination cannot append to a different filter');
  selected = propertyB; h.flush(true);
  ok(grid().props.data.length === 0, 'photos: changing property does not display the previous property’s photos');
  requests[3].reject(new Error('Offline')); await h.settle();
  ok(grid().props.ListEmptyComponent.props.action === 'Try again', 'photos: failed first load has an explicit retry action');
  h.unmount();
}

async function checkPlanner() {
  let save = deferred();
  let saves = 0, invalidations = 0;
  const settings = [{ stand_name: 'North', available: true, condition: 'ok', visibility: 'open', facing_lanes: null }];
  const bundle = { trip: { id: 'trip', property_slug: 'a', name: 'Trip' }, hunters: [], events: [] };
  const properties = [propertyA];
  const h = harness({
    'expo-router': { useRouter: () => ({ back() {}, push() {} }), useLocalSearchParams: () => ({ id: 'trip', tab: 'setup' }), Stack: { Screen: 'Screen' } },
    'lib/propertyStore': { useProperty: () => ({ properties }) },
    'lib/datasets': { refreshPlannerInputs: () => { invalidations++; } },
    'lib/planner': { buildPlan: () => ({ sits: [], changes: [], saved: {} }) },
    'lib/plannerData': {
      fetchTripBundle: async () => bundle,
      loadPlanInput: async () => ({ input: { settings, stands: [{ stand_name: 'North' }] }, freshness: {} }),
      saveStandSetting: () => { saves++; return save.promise; },
    },
  });
  const wrapper = h.load('app/(tabs)/(home)/planner/[id].tsx').default();
  h.mount(wrapper.type, wrapper.props); await h.settle();
  let setup = named(h.tree, 'SetupTab')[0];
  const originalKey = setup.key;
  setup.props.onStandChange({ ...settings[0], available: false });
  setup.props.onStandChange({ ...settings[0], condition: 'unsafe' });
  h.flush();
  ok(saves === 1, 'planner: overlapping stand edits cannot race');
  ok(named(h.tree, 'SetupTab')[0].props.settings.get('North').available === true, 'planner: pending save does not claim the stand setting was stored');
  save.reject(new Error('Offline')); await h.settle();
  setup = named(h.tree, 'SetupTab')[0];
  ok(setup.props.settings.get('North').available === true && setup.key !== originalKey, 'planner: failed save retains stored settings and resets edited text fields');
  ok(invalidations === 0, 'planner: failed save does not publish new outlook settings');
  save = deferred();
  setup.props.onStandChange({ ...settings[0], available: false }); h.flush();
  save.resolve(); await h.settle();
  ok(named(h.tree, 'SetupTab')[0].props.settings.get('North').available === false && invalidations === 1, 'planner: successful save updates the screen and invalidates outlook exactly once');
  h.unmount();
}

function checkHomeTrust() {
  const outlookApi = {};
  const h = harness({ 'lib/outlook': outlookApi });
  Object.assign(outlookApi, h.load('lib/outlookRank.ts'));
  const { HomeForecast, HomeOutlook } = h.load('components/HomeForecast.tsx');
  const fc = { stand_name: 'Camera stand', p: 0.9, windDirDeg: 90, windMph: 12 };
  const sit = { id: '2026-10-22|dawn', date: '2026-10-22', kind: 'dawn', start: '2026-10-22T11:00:00Z', end: '2026-10-22T13:00:00Z', stands: [fc], best: fc };
  const score = { stand_name: 'No-camera stand', score: 6, coverage: 30, components: [], warnings: ['No camera history'] };
  const so = { ...sit, sit_id: sit.id, daypart: 'dawn', wind: null, stands: [score], excluded: [] };
  const props = { sit, weekBest: 0.9, issuedAt: null, onPress() {}, onMap() {} };
  const scored = HomeForecast({ ...props, outlook: { eligibility: 'verified', sits: { [sit.id]: so }, computedAt: new Date().toISOString(), missing: [] } });
  ok(named(scored, 'ScoreHero')[0]?.props.s === score && JSON.stringify(scored).includes('Wind speed unknown'), 'home: verified no-camera stand keeps its score and does not borrow another stand’s wind');
  const unknown = HomeForecast({ ...props, outlook: { eligibility: 'unknown', sits: { [sit.id]: so } } });
  ok(named(unknown, 'ScoreHero').length === 0 && JSON.stringify(unknown).includes('raw forecast data'), 'home: unreadable setup shows raw camera data without suitability');
  const unusable = HomeForecast({ ...props, outlook: { eligibility: 'verified', sits: { [sit.id]: { ...so, stands: [] } } } });
  ok(named(unusable, 'ScoreHero').length === 0 && JSON.stringify(unusable).includes('No usable stands'), 'home: all excluded stands never become a raw-camera recommendation');
  const noForecast = HomeOutlook({ sit: so, computedAt: new Date().toISOString(), timezone: 'America/New_York', onMap() {} });
  ok(named(noForecast, 'ScoreHero')[0]?.props.s === score && JSON.stringify(noForecast).includes('Camera forecast unavailable'), 'home: verified outlook remains useful when camera forecasts are unavailable');
}

function checkDataTrust() {
  const h = harness({
    'expo-router': { useRouter: () => router, Stack: { Screen: 'Screen' } },
    'lib/propertyStore': { useProperty: () => ({ selected: propertyA, properties: [propertyA] }) },
    'lib/datasets': { useDataset: () => ({ data: [], loading: false, error: null }) },
    'lib/huntData': {},
    'lib/forecast': { buildSits: () => [{ best: { stand_name: 'Unchecked stand', p: 0.9 } }], pct: () => '90%', sitTitle: () => 'Tomorrow morning' },
    'components/AreaChart': { AreaChart: 'AreaChart' },
    'components/headerItems': { propertyMenuItem: () => [] },
  });
  h.mount(h.load('app/data/index.tsx').default);
  const text = JSON.stringify(h.tree);
  ok(text.includes('Highest camera forecast') && text.includes('not a stand recommendation') && !text.includes('Best sit ahead'), 'data: an unchecked camera forecast never claims to be a stand recommendation');
  h.unmount();
}

function checkMapAndScores() {
  const h = harness();
  const m = h.load('lib/mapPresentation.ts');
  const { suitabilityText } = h.load('lib/scorePresentation.ts');
  ok(suitabilityText(74) === '7/10' && suitabilityText(0) === '0/10' && suitabilityText(null) === '—' && suitabilityText(NaN) === '—', 'scores: display converts the existing scale and preserves unknown versus zero');
  for (const [from, toward] of [[0, 180], [90, 270], [180, 0], [270, 90], [-90, 90]]) assert.equal(m.windToward(from), toward);
  const arrow = m.windArrow(36, -77, 0);
  ok(arrow.shaft[1].latitude < 36 && arrow.head[0].latitude > arrow.shaft[1].latitude, 'map: north wind flows south, with arrowhead behind the tip');
  const east = m.windArrow(36, -77, 90);
  ok(east.shaft[1].longitude < -77, 'map: east wind flows west');
  const spread = [{ lat: 36, lon: -77 }, { lat: 36.01, lon: -77 }, { lat: 36, lon: -76.99 }, { lat: 36.01, lon: -76.99 }];
  const across = m.propertyWindArrows(spread, 0);
  const lenM = (a) => (a.shaft[0].latitude - a.shaft[1].latitude) * 111000;
  ok(across.length === 5 && across.every((a) => a.shaft[1].latitude < a.shaft[0].latitude) && Math.abs(lenM(across[0]) - 240) < 15,
    'map: property wind arrows spread across the stands, all flowing downwind, sized to the property');
  ok(m.propertyWindArrows([], 0).length === 0 && m.propertyWindArrows([{ lat: 36, lon: -77 }], 0).length === 1 && Math.abs(lenM(m.propertyWindArrows([{ lat: 36, lon: -77 }], 0)[0]) - 120) < 5,
    'map: no stands, no arrows; one stand, one minimum-size arrow');
  const sit = { id: '2026-10-22|dawn', date: '2026-10-22', kind: 'dawn', end: '2026-10-22T13:00:00Z', best: { windDirDeg: 0, windMph: 0 } };
  const unknown = { eligibility: 'unknown', sits: {} };
  ok(m.mapSessions([sit], unknown, Date.parse('2026-10-22T13:30:00Z'))[0].wind.mph === 0, 'map: fallback wind preserves zero speed and north bearing');
  ok(m.mapSessions([sit], unknown, Date.parse('2026-10-22T14:01:00Z')).length === 0, 'map: ended camera sessions are removed');
  const verified = { eligibility: 'verified', sits: { [sit.id]: { excluded: [{ stand_name: 'North', why: 'marked unsafe' }] } } };
  ok(m.standStatus(verified, sit.id, 'North', false).includes('marked unsafe'), 'map: excluded stand shows its actual reason');
  ok(!m.standStatus(verified, sit.id, 'Other', false).includes('Not recommended'), 'map: missing score alone never claims a stand is excluded');
  ok(m.standStatus(unknown, sit.id, 'North', false).includes('unverified'), 'map: unreadable setup stays explicitly unverified');
}

(async () => {
  checkMapAndScores();
  checkHomeTrust();
  checkDataTrust();
  await checkChat();
  await checkPhotos();
  await checkPlanner();
  console.log(`${passed} client regression checks passed (headless; native layout not tested).`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
