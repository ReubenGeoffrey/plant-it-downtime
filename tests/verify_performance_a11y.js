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
  assert.ok(/onclick="togglePasswordVisibility\(\)"[^>]*w-9 h-9[^>]*aria-label="Toggle password visibility"/.test(indexHtml), 'Password toggle button must be >= 36x36px with aria-label');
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

  // 5. GitHub Actions CI workflow present
  const ciPath = path.join(ROOT, '.github', 'workflows', 'ci.yml');
  assert.ok(fs.existsSync(ciPath), '.github/workflows/ci.yml must exist');
  const ciYaml = fs.readFileSync(ciPath, 'utf8');
  assert.ok(ciYaml.includes('npm run test:all'), 'CI workflow must execute npm run test:all');
  assert.ok(ciYaml.includes('npm run build:css'), 'CI workflow must verify Tailwind CSS build');
  console.log('▶ [Test 5] GitHub Actions CI workflow verified... ✅ PASSED');

  // 6. Collapsible & responsive sidebar navigation checks
  const appJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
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

  console.log('\n========================================================================');
  console.log('SUMMARY: ALL 6 PERFORMANCE, A11Y, SEO, SIDEBAR & CI CHECKS PASSED (100%)');
  console.log('========================================================================');
}

main().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
