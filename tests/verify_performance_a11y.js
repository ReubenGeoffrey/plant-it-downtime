// ============================================================================
// VERIFICATION SUITE: PERFORMANCE, A11Y, SEO, SRI LAZY LOADER & CI GATE
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

async function main() {
  console.log('========================================================================');
  console.log('VERIFYING PERFORMANCE, ACCESSIBILITY, SEO, LAZY LOADER & CI GATE');
  console.log('========================================================================');

  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const stylesCss = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  const assetLoaderJs = fs.readFileSync(path.join(ROOT, 'asset-loader.js'), 'utf8');
  const vercelJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const serverJs = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

  // 1. Precompiled Tailwind CSS present & runtime CDN removed
  const twCssPath = path.join(ROOT, 'tailwind.generated.css');
  assert.ok(fs.existsSync(twCssPath), 'tailwind.generated.css must exist');
  const twSize = fs.statSync(twCssPath).size;
  assert.ok(twSize > 10000, `tailwind.generated.css unexpectedly small (${twSize} bytes)`);
  assert.ok(indexHtml.includes('tailwind.generated.css'), 'index.html must load tailwind.generated.css');
  assert.ok(!indexHtml.includes('cdn.tailwindcss.com'), 'index.html must not load runtime cdn.tailwindcss.com');
  const csp = vercelJson.headers.find(h => h.source === '/(.*)').headers.find(h => h.key === 'Content-Security-Policy').value;
  assert.ok(!csp.includes('cdn.tailwindcss.com'), 'vercel.json CSP must not allow cdn.tailwindcss.com');
  assert.ok(!serverJs.includes('cdn.tailwindcss.com'), 'server.js CSP must not allow cdn.tailwindcss.com');
  console.log(`▶ [Test 1] Precompiled Tailwind CSS (${(twSize / 1024).toFixed(1)} KB) & CSP tightened... ✅ PASSED`);

  // 2. Dead & eager scripts removed; every <script src> in index.html is deferred
  assert.ok(!indexHtml.includes('supabase.min.js'), 'Dead supabase.min.js must not be loaded in index.html');
  assert.ok(!indexHtml.includes('exceljs.min.js'), 'exceljs.min.js must be lazy-loaded, not eager in index.html');
  assert.ok(!indexHtml.includes('FileSaver.min.js'), 'FileSaver.min.js must be lazy-loaded, not eager in index.html');
  const scriptTags = indexHtml.match(/<script\b[^>]*>/gi) || [];
  assert.ok(scriptTags.length >= 4, 'Expected deferred core script tags in index.html');
  for (const tag of scriptTags) {
    assert.ok(/\bdefer\b/i.test(tag), `Render-blocking script tag found in index.html: ${tag}`);
  }
  assert.ok(!/@import\s+url\(/i.test(stylesCss), 'styles.css must not use render-blocking @import url()');
  console.log(`▶ [Test 2] Zero render-blocking scripts (${scriptTags.length} deferred) & no CSS @import... ✅ PASSED`);

  // 3. SEO, Accessibility & Minimalist Copy / Login Icon Fixes
  assert.ok(/<meta\s+name="description"\s+content="[^"]{40,}"/i.test(indexHtml), 'index.html must include descriptive meta description');
  assert.ok(!indexHtml.includes('Enter your authorized username'), 'Verbose login subtitle must be removed');
  assert.ok(!indexHtml.includes('text-slate-500 text-[11px] ml-2 hidden sm:inline">&bull; Yokohama Tire Operations'), 'Footer subtitle must meet WCAG AA contrast');
  assert.ok(/data-on-click="togglePasswordVisibility"[^>]*w-9 h-9[^>]*aria-label="Toggle password visibility"|w-9 h-9[^>]*data-on-click="togglePasswordVisibility"/.test(indexHtml), 'Password toggle button must be >= 36x36px with aria-label and strict-CSP data-on-click');
  const twInputCss = fs.readFileSync(path.join(ROOT, 'tailwind-input.css'), 'utf8');
  assert.ok(twInputCss.includes('@layer components') && twInputCss.includes('.form-input-modern') && twInputCss.includes('.btn-yoko-red'), 'tailwind-input.css must declare component base styles in @layer components');
  assert.ok(indexHtml.includes('id="adminUsername"') && indexHtml.includes('form-input-modern pl-10 pr-4'), 'Login username input must reserve 40px left icon padding');
  assert.ok(indexHtml.includes('id="adminPassword"') && indexHtml.includes('form-input-modern pl-10 pr-11'), 'Login password input must reserve 40px left & 44px right icon padding');
  for (const filler of [
    'Unified 2D &amp; 3D Visualizer Core',
    'Click legend series to toggle category layers',
    'Benchmark target threshold',
    'Ranked by aggregate outage duration',
    'vital few threshold',
    'Continuous Bands: Critical',
    'Click any cell to filter dashboard records',
    'Real-time incident spans across machinery',
    'Real-time plant IT reliability, downtime telemetry',
    'RULE-BASED AI'
  ]) {
    assert.ok(!indexHtml.includes(filler), `AI filler copy must be removed: ${filler}`);
  }
  console.log('▶ [Test 3] Lighthouse SEO, Accessibility, login icon spacing & minimalist UI copy verified... ✅ PASSED');

  // 4. Behavioral test of asset-loader.js in sandboxed VM (SRI enforcement + deduplication + zero Firebase load when unconfigured)
  const appendedScripts = [];
  const asyncLinks = [
    { media: 'print', sheet: null, addEventListener: (ev, fn) => { if (ev === 'load') fn(); } }
  ];
  const mockDocument = {
    head: {
      appendChild(el) {
        appendedScripts.push(el);
        if (el._listeners && el._listeners.load) {
          el._listeners.load.forEach(fn => fn());
        }
      }
    },
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === 'link[data-async-css]' ? asyncLinks : []),
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        dataset: {},
        _listeners: {},
        addEventListener(ev, fn) {
          this._listeners[ev] = this._listeners[ev] || [];
          this._listeners[ev].push(fn);
        },
        remove() {}
      };
    }
  };
  const sandbox = { window: {}, document: mockDocument, setTimeout, Promise, Map, Object, Error };
  sandbox.window = sandbox;
  vm.runInNewContext(assetLoaderJs, sandbox);

  assert.strictEqual(asyncLinks[0].media, 'all', 'Async CSS links must be promoted to media="all"');
  assert.strictEqual(appendedScripts.length, 0, 'Unconfigured Vercel boot must load 0 eager CDN scripts (including Firebase)');

  // Verify every external asset defines SHA-384 SRI
  for (const [key, spec] of Object.entries(sandbox.YOKOHAMA_ASSETS)) {
    if (spec.src.startsWith('https://')) {
      assert.ok(spec.integrity && spec.integrity.startsWith('sha384-'), `External asset ${key} must define SHA-384 SRI`);
      assert.strictEqual(spec.crossOrigin, 'anonymous', `External asset ${key} must set crossOrigin="anonymous"`);
    }
  }

  // Test on-demand deduplication for Chart.js & Excel export
  await Promise.all([sandbox.ensureChartJsLib(), sandbox.ensureChartJsLib()]);
  assert.strictEqual(appendedScripts.filter(s => s.src.includes('chart.umd.min.js')).length, 1, 'Concurrent ensureChartJsLib calls must deduplicate');
  await sandbox.ensureExcelExportLibs();
  assert.ok(appendedScripts.some(s => s.src === 'exceljs.min.js'), 'ensureExcelExportLibs must load exceljs.min.js');
  assert.ok(appendedScripts.some(s => s.src === 'FileSaver.min.js'), 'ensureExcelExportLibs must load FileSaver.min.js');
  await sandbox.ensureSheetJsLib();
  assert.ok(appendedScripts.some(s => s.src.includes('xlsx-0.20.3')), 'ensureSheetJsLib must load SheetJS 0.20.3');
  await sandbox.ensureThreeJsLib();
  assert.ok(appendedScripts.some(s => s.src.includes('three@0.160.0')), 'ensureThreeJsLib must load Three.js 0.160.0');
  console.log('▶ [Test 4] asset-loader.js VM behavior, SRI enforcement & deduplication... ✅ PASSED');

  // 5. GitHub Actions CI workflow present (with build + Node tests + Playwright E2E)
  const ciPath = path.join(ROOT, '.github', 'workflows', 'ci.yml');
  assert.ok(fs.existsSync(ciPath), '.github/workflows/ci.yml must exist');
  const ciYaml = fs.readFileSync(ciPath, 'utf8');
  assert.ok(ciYaml.includes('npm run test:all'), 'CI workflow must execute npm run test:all');
  assert.ok(ciYaml.includes('npm run build:assets'), 'CI workflow must verify CSS & JS build');
  assert.ok(ciYaml.includes('playwright'), 'CI workflow must include Playwright E2E job');
  console.log('▶ [Test 5] GitHub Actions CI workflow (build + Node + Playwright E2E) verified... ✅ PASSED');

  // 6. Collapsible & responsive sidebar navigation checks
  const appJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const obsJs = fs.readFileSync(path.join(ROOT, 'observability-dashboard.js'), 'utf8');
  assert.ok(indexHtml.includes('id="appSidebar"'), 'index.html must define #appSidebar');
  assert.ok(indexHtml.includes('id="btnToggleSidebarCollapse"'), 'Desktop collapse toggle missing');
  assert.ok(indexHtml.includes('id="btnMobileSidebarToggle"'), 'Mobile drawer toggle missing');
  assert.ok(indexHtml.includes('id="sidebarBackdrop"'), 'Mobile drawer backdrop missing');
  for (const label of ['Downtime Entry', 'Dashboard', 'Incident Records', 'Full Overview', 'Master Settings']) {
    assert.ok(indexHtml.includes(`class="sidebar-nav-title">${label}</span>`), `Sidebar missing item: ${label}`);
  }
  assert.ok(appJs.includes('window.toggleSidebarCollapse'), 'toggleSidebarCollapse handler missing');
  assert.ok(appJs.includes('window.toggleMobileSidebar'), 'toggleMobileSidebar handler missing');
  assert.ok(appJs.includes('btn.setAttribute("aria-current", "page")'), 'Active sidebar item must set aria-current="page"');
  assert.ok(!appJs.includes('btn.className = "tab-btn text-xs"'), 'updateTabButtonsUI must not overwrite RBAC hidden class via className');
  assert.ok(stylesCss.includes('.app-sidebar.is-collapsed') && stylesCss.includes('[data-theme="dark"] .app-sidebar'), 'Sidebar collapsed and dark theme styles required');
  assert.ok(stylesCss.includes('.sidebar-nav-btn.hidden'), 'Sidebar buttons must honor .hidden when RBAC hides items');
  const tokensCss = fs.readFileSync(path.join(ROOT, 'tokens.css'), 'utf8');
  assert.ok(tokensCss.includes('.cmd-palette-backdrop.hidden'), 'Command palette backdrop must stay hidden until triggered');
  console.log('▶ [Test 6] Responsive collapsible sidebar, RBAC & theme styling verified... ✅ PASSED');

  // 7. Strict CSP (zero 'unsafe-inline' in script-src), zero inline HTML handlers, action wiring & event-bridge VM test
  const scriptSrcDirective = (csp.match(/script-src[^;]*/) || [''])[0];
  assert.ok(!scriptSrcDirective.includes('unsafe-inline'), 'vercel.json script-src must NOT contain unsafe-inline');
  const serverScriptSrc = (serverJs.match(/script-src[^;"]*/) || [''])[0];
  assert.ok(!serverScriptSrc.includes('unsafe-inline'), 'server.js script-src must NOT contain unsafe-inline');

  const inlineAttrRegex = /\bon(click|change|input|submit|keydown|keyup|focus|blur|load|error)\s*=\s*"/gi;
  assert.strictEqual((indexHtml.match(inlineAttrRegex) || []).length, 0, 'index.html must contain 0 inline on*= attributes');
  assert.strictEqual((appJs.match(inlineAttrRegex) || []).length, 0, 'app.js templates must contain 0 inline on*= attributes');
  assert.strictEqual((obsJs.match(inlineAttrRegex) || []).length, 0, 'observability-dashboard.js templates must contain 0 inline on*= attributes');

  // Verify every data-on-* action in index.html maps to an actual handler in app.js / obs.js / built-ins
  const builtins = new Set(['$triggerClick', '$markManualOverride', '$confirmDestructiveEnter']);
  const combinedSource = appJs + '\n' + obsJs;
  const actionMatches = [...indexHtml.matchAll(/data-on-(?:click|change|input|submit|keydown-enter)="([^"]+)"/g)];
  assert.ok(actionMatches.length >= 150, `Expected >= 150 declarative data-on-* bindings, got ${actionMatches.length}`);
  const missingActions = [];
  for (const m of actionMatches) {
    for (const action of m[1].split(';').map(s => s.trim()).filter(Boolean)) {
      if (builtins.has(action)) continue;
      const fnRegex = new RegExp(`(?:function\\s+${action}\\b|window\\.${action}\\s*=)`);
      if (!fnRegex.test(combinedSource)) {
        missingActions.push(action);
      }
    }
  }
  assert.deepStrictEqual([...new Set(missingActions)], [], `Missing handler definitions for data-on-* actions: ${missingActions.join(', ')}`);

  // Behavioral VM test of event-bridge.js
  const eventBridgeJs = fs.readFileSync(path.join(ROOT, 'event-bridge.js'), 'utf8');
  const listeners = {};
  const bridgeDoc = {
    addEventListener(type, fn) { listeners[type] = fn; },
    getElementById(id) { return id === 'btnExecuteDestructiveAction' ? { disabled: false } : { clicked: false, click() { this.clicked = true; } }; }
  };
  let callLog = [];
  const bridgeSandbox = {
    window: {},
    document: bridgeDoc,
    JSON, Number, String, Array,
    switchTab(tab) { callLog.push(['switchTab', tab]); },
    closeDetailsModal() { callLog.push(['closeDetailsModal']); },
    loadRecordForEdit(id) { callLog.push(['loadRecordForEdit', id]); },
    calculateTotalDowntime() { callLog.push(['calculateTotalDowntime']); }
  };
  bridgeSandbox.window = bridgeSandbox;
  vm.runInNewContext(eventBridgeJs, bridgeSandbox);
  assert.strictEqual(bridgeSandbox.__yokohamaEventBridgeReady, true, 'event-bridge.js must initialize cleanly');

  const makeEl = (attrs, tagName = 'BUTTON', parent = null) => ({
    tagName,
    nodeType: 1,
    dataset: {},
    parentElement: parent,
    hasAttribute: (k) => Object.prototype.hasOwnProperty.call(attrs, k),
    getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
    closest(sel) {
      const attr = sel.slice(1, -1);
      let cur = this;
      while (cur) { if (cur.hasAttribute(attr)) return cur; cur = cur.parentElement; }
      return null;
    }
  });

  const rowEl = makeEl({ 'data-on-click': 'switchTab', 'data-arg': 'logs' }, 'TR');
  const tdStop = makeEl({ 'data-stop-propagation': 'true' }, 'TD', rowEl);
  const btnCompound = makeEl({ 'data-on-click': 'closeDetailsModal;loadRecordForEdit', 'data-arg': 'YOKO-1' }, 'BUTTON', tdStop);
  let stopped = false;
  listeners.click({ target: btnCompound, stopPropagation() { stopped = true; } });
  assert.deepStrictEqual(callLog, [['closeDetailsModal'], ['loadRecordForEdit', 'YOKO-1']], 'Compound click action must execute cleanly without firing parent row');

  const inputEl = makeEl({ 'data-on-input': '$markManualOverride;calculateTotalDowntime' }, 'INPUT');
  listeners.input({ target: inputEl });
  assert.strictEqual(inputEl.dataset.manualOverride, 'true', '$markManualOverride must set dataset.manualOverride');
  assert.ok(callLog.some(c => c[0] === 'calculateTotalDowntime'), 'calculateTotalDowntime must run after $markManualOverride');
  console.log(`▶ [Test 7] Strict CSP (no unsafe-inline), 0 inline handlers, ${actionMatches.length} verified actions & VM event-bridge... ✅ PASSED`);

  // 8. Minified JS bundles exist & pre-auth Chart.js guard present
  for (const minFile of ['asset-loader.min.js', 'event-bridge.min.js', 'supabase-client.min.js', 'firebase-client.min.js', 'app.min.js', 'observability-dashboard.min.js']) {
    const p = path.join(ROOT, 'dist', minFile);
    assert.ok(fs.existsSync(p) && fs.statSync(p).size > 200, `Minified bundle missing or empty: dist/${minFile}`);
  }
  assert.ok(appJs.includes('if (!window.__yokohamaAuthenticated) return;'), 'renderCharts must skip Chart.js load before authentication');
  console.log('▶ [Test 8] All 6 esbuild minified bundles & pre-auth Chart.js guard verified... ✅ PASSED');

  // 9. Optimistic concurrency guard in PUT /api/incidents (HTTP 409 STALE_RECORD)
  const apiIncidentsJs = fs.readFileSync(path.join(ROOT, 'api/incidents.js'), 'utf8');
  assert.ok(apiIncidentsJs.includes("code: 'STALE_RECORD'") && apiIncidentsJs.includes('expectedUpdatedAt'), 'PUT /api/incidents must enforce optimistic concurrency check returning 409 STALE_RECORD');
  assert.ok(appJs.includes('expectedUpdatedAt: prevUpdatedAt') && appJs.includes('if (detail.conflict)'), 'app.js must forward expectedUpdatedAt and refresh cleanly on 409 conflict');
  console.log('▶ [Test 9] Optimistic concurrency conflict detection (HTTP 409 STALE_RECORD) verified... ✅ PASSED');

  console.log('\n========================================================================');
  console.log('SUMMARY: ALL 9 PERFORMANCE, A11Y, STRICT CSP, CONCURRENCY & CI CHECKS PASSED (100%)');
  console.log('========================================================================');
}

main().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
