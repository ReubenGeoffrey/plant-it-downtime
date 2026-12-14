// ============================================================================
// VERIFICATION SUITE: CLAUDE BUGHUNTER REMEDIATIONS (BH-01 THROUGH BH-12)
// Verifies static asset lockdown, DOM XSS escaping, SheetJS 0.20.3 + SRI,
// bulk import replace sync & RBAC, OPERATOR read boundary, lockout scoping
// & anti-IP-spoofing, master rename cloud sync, CSRF Referer/Content-Type,
// API filter validation, master-data error isolation, and Firebase hardening.
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');

const { getClientIp } = require('../api/utils');
const { verifyCsrfOrigin, withLockoutMutex } = require('../api/session');

const ROOT_DIR = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function startLocalServer(port) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT_DIR, 'server.js')], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(port),
        JWT_SECRET: process.env.JWT_SECRET || 'bughunter-test-ephemeral-jwt-secret-2026'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let started = false;
    const timer = setTimeout(() => {
      if (!started) {
        child.kill();
        reject(new Error('Timed out waiting for server.js'));
      }
    }, 8000);
    child.stdout.on('data', (chunk) => {
      if (!started && String(chunk).includes('running at http://localhost:')) {
        started = true;
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

(async () => {
  console.log('========================================================================');
  console.log('VERIFYING CLAUDE BUGHUNTER SECURITY & FUNCTIONAL FIXES (BH-01..BH-12)');
  console.log('========================================================================\n');

  const vercelIgnore = fs.readFileSync(path.join(ROOT_DIR, '.vercelignore'), 'utf8');
  const vercelJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const assetLoaderJs = fs.readFileSync(path.join(ROOT_DIR, 'asset-loader.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'app.js'), 'utf8');
  const firebaseClientJs = fs.readFileSync(path.join(ROOT_DIR, 'firebase-client.js'), 'utf8');
  const apiAuthJs = fs.readFileSync(path.join(ROOT_DIR, 'api/auth.js'), 'utf8');
  const apiIncidentsJs = fs.readFileSync(path.join(ROOT_DIR, 'api/incidents.js'), 'utf8');
  const apiKpiJs = fs.readFileSync(path.join(ROOT_DIR, 'api/kpi.js'), 'utf8');
  const apiMasterJs = fs.readFileSync(path.join(ROOT_DIR, 'api/master-data.js'), 'utf8');
  const plantDefaults = require('../api/_plant-defaults');

  // --------------------------------------------------------------------------
  // BH-01: Static Asset Exposure Lockdown & Server-Side Plant Defaults
  // --------------------------------------------------------------------------
  for (const entry of [
    'project-documentation',
    'sample-import.json',
    'template_import_2.json',
    'machines-master.json',
    'machines_data.json',
    'default_chart_assets.json'
  ]) {
    assert.ok(vercelIgnore.includes(entry), `.vercelignore must exclude ${entry}`);
  }
  assert.ok(Array.isArray(plantDefaults.DEFAULT_MACHINES) && plantDefaults.DEFAULT_MACHINES.length > 200, 'api/_plant-defaults.js must export DEFAULT_MACHINES');
  assert.ok(Array.isArray(plantDefaults.SAMPLE_IMPORT_RECORDS) && plantDefaults.SAMPLE_IMPORT_RECORDS.length > 0, 'api/_plant-defaults.js must export SAMPLE_IMPORT_RECORDS');

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const serverProc = await startLocalServer(port);
  try {
    for (const blockedPath of [
      '/project-documentation/Project_Documentation_Source.md',
      '/machines-master.json',
      '/machines_data.json',
      '/sample-import.json',
      '/template_import_2.json',
      '/default_chart_assets.json'
    ]) {
      const r = await fetch(`${baseUrl}${blockedPath}`);
      assert.strictEqual(r.status, 404, `server.js must return 404 for ${blockedPath}, got ${r.status}`);
    }
    console.log('▶ [BH-01] Static asset exposure blocked in .vercelignore & server.js (all 404)... ✅ PASSED');

    // ------------------------------------------------------------------------
    // BH-02: DOM XSS Escape in loadRecordForEdit + SheetJS 0.20.3 & SRI
    // ------------------------------------------------------------------------
    assert.ok(appJs.includes('Update Entry (${escapeHtml(id)})'), 'loadRecordForEdit must escape id in saveBtn.innerHTML');
    assert.ok(!appJs.includes('Update Entry (${id})'), 'Raw unescaped ${id} in loadRecordForEdit must be removed');
    assert.ok(
      appJs.includes('!/^[A-Za-z0-9_.:-]{1,64}$/.test(incId)'),
      'parseDowntimeExcelFile must sanitize imported Incident IDs'
    );
    assert.ok(!indexHtml.includes('xlsx@0.18.5') && !assetLoaderJs.includes('xlsx@0.18.5'), 'Vulnerable SheetJS 0.18.5 CDN script must be removed');
    assert.ok(
      indexHtml.includes('xlsx-0.20.3/package/dist/xlsx.full.min.js') ||
      assetLoaderJs.includes('xlsx-0.20.3/package/dist/xlsx.full.min.js'),
      'SheetJS 0.20.3 must be loaded'
    );
    assert.ok(!indexHtml.includes('document.write('), 'Unpinned document.write CDN fallbacks must be removed');
    const sriSurface = indexHtml + '\n' + assetLoaderJs;
    assert.ok(
      /firebase-app-compat\.js[\s\S]{0,120}sha384-/.test(sriSurface) &&
      /firebase-auth-compat\.js[\s\S]{0,120}sha384-/.test(sriSurface) &&
      /firebase-firestore-compat\.js[\s\S]{0,120}sha384-/.test(sriSurface),
      'All Firebase scripts must enforce SHA-384 SRI'
    );
    const cspValue = vercelJson.headers.find(h => h.source === '/(.*)').headers.find(x => x.key === 'Content-Security-Policy').value;
    assert.ok(cspValue.includes('https://cdn.sheetjs.com'), 'vercel.json CSP must allow https://cdn.sheetjs.com');
    console.log('▶ [BH-02] DOM XSS escaping, import ID validation, SheetJS 0.20.3 & SRI verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // BH-03: Bulk Import mode="replace" Cloud Sync & Admin Role Guard
    // ------------------------------------------------------------------------
    assert.ok(
      appJs.includes('const mode = modeRadio ? modeRadio.value : "append";'),
      'confirmDowntimeImport must default safely to append'
    );
    assert.ok(
      appJs.includes('if (mode === "replace" && user.role !== "ADMIN")'),
      'confirmDowntimeImport must enforce ADMIN role check on replace mode'
    );
    assert.ok(
      appJs.includes('window.bulkUpsertCloudIncidents(downtimeRecords, "replace")'),
      'confirmDowntimeImport must forward explicit "replace" mode to bulkUpsertCloudIncidents'
    );
    console.log('▶ [BH-03] Bulk import replace mode cloud sync & ADMIN role guard verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // BH-04: OPERATOR Read Boundary on GET /api/incidents
    // ------------------------------------------------------------------------
    assert.ok(
      apiIncidentsJs.includes("requireSessionAuth(req, res, ['supervisor', 'admin'])"),
      'GET /api/incidents must restrict read access to supervisor and admin only'
    );
    assert.ok(
      appJs.includes('if (user.role === "OPERATOR") {\n        downtimeRecords = [];') ||
      appJs.includes('if (user.role === "OPERATOR") {\r\n        downtimeRecords = [];'),
      'fetchAuthenticatedCloudData must isolate OPERATOR from historical logs'
    );
    console.log('▶ [BH-04] OPERATOR read boundary enforced on server & client... ✅ PASSED');

    // ------------------------------------------------------------------------
    // BH-05 & BH-06: IP Anti-Spoofing, Scoped Lockout & Concurrency Mutex
    // ------------------------------------------------------------------------
    const prevVercel = process.env.VERCEL;
    const prevTrust = process.env.TRUST_PROXY;
    delete process.env.VERCEL;
    delete process.env.TRUST_PROXY;
    assert.strictEqual(
      getClientIp({ headers: { 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '8.8.8.8' }, socket: { remoteAddress: '10.0.0.5' } }),
      '10.0.0.5',
      'Without VERCEL or TRUST_PROXY, spoofed X-Real-IP / X-Forwarded-For must be ignored'
    );
    process.env.VERCEL = '1';
    assert.strictEqual(
      getClientIp({ headers: { 'x-real-ip': '9.9.9.9', 'x-vercel-forwarded-for': '203.0.113.42, 10.0.0.1' }, socket: { remoteAddress: '10.0.0.5' } }),
      '203.0.113.42',
      'On Vercel, x-vercel-forwarded-for must take priority over spoofable x-real-ip'
    );
    if (prevVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = prevVercel;
    if (prevTrust === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = prevTrust;

    assert.ok(apiAuthJs.includes('acct:${cleanUser}:ip:${clientIp}'), 'Account lockout must be scoped to (account, IP) to prevent remote Admin DoS');
    assert.ok(apiAuthJs.includes('clearAccountLockoutPrefix'), 'PUT /api/auth must clear old & new username lockout prefixes');
    assert.ok(apiIncidentsJs.includes('allocateNextServerIncidentId'), 'POST /api/incidents must use collision-safe server ID allocation & PK retry');

    // Verify withLockoutMutex serializes concurrent executions cleanly
    const trace = [];
    await Promise.all([
      withLockoutMutex('k1', async () => { trace.push('start1'); await new Promise(r => setTimeout(r, 25)); trace.push('end1'); }),
      withLockoutMutex('k1', async () => { trace.push('start2'); trace.push('end2'); })
    ]);
    assert.deepStrictEqual(trace, ['start1', 'end1', 'start2', 'end2'], 'withLockoutMutex must serialize concurrent operations for same key');
    console.log('▶ [BH-05 & BH-06] Anti-spoof getClientIp, (account,IP) lockout, mutex & PK retry verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // BH-07: Master Entity Rename Cascade Sync
    // ------------------------------------------------------------------------
    assert.ok(appJs.includes('function syncModifiedRecordsToCloud(modifiedList)'), 'app.js must define syncModifiedRecordsToCloud');
    const syncCalls = (appJs.match(/syncModifiedRecordsToCloud\(modifiedRecords\)/g) || []).length;
    assert.strictEqual(syncCalls, 5, `All 5 master rename handlers must call syncModifiedRecordsToCloud (found ${syncCalls})`);
    console.log('▶ [BH-07] All 5 master rename handlers push modified incidents to cloud... ✅ PASSED');

    // ------------------------------------------------------------------------
    // BH-08: CSRF Referer Fallback & Form Content-Type Rejection
    // ------------------------------------------------------------------------
    const makeMockRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(d) { this.body = d; return this; } });
    const refRes = makeMockRes();
    assert.strictEqual(
      verifyCsrfOrigin({ method: 'POST', headers: { referer: 'https://evil.example/form', host: 'plant-it-downtime.vercel.app' } }, refRes),
      false,
      'Cross-origin Referer without Origin must be blocked with 403'
    );
    assert.strictEqual(refRes.statusCode, 403);

    const formRes = makeMockRes();
    assert.strictEqual(
      verifyCsrfOrigin({ method: 'POST', headers: { 'content-type': 'text/plain;charset=UTF-8', host: 'plant-it-downtime.vercel.app' } }, formRes),
      false,
      'text/plain POST to JSON endpoint must be blocked with 403'
    );
    assert.strictEqual(formRes.statusCode, 403);

    const liveFormCsrf = await fetch(`${baseUrl}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'username=admin&password=test'
    });
    assert.strictEqual(liveFormCsrf.status, 403, 'Live form-encoded POST to /api/auth must return 403');
    console.log('▶ [BH-08] CSRF Referer fallback & HTML form Content-Type rejection verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // BH-09: Documentation Checklist Present
    // ------------------------------------------------------------------------
    assert.ok(fs.existsSync(path.join(ROOT_DIR, 'docs/SECURITY_REMEDIATION_NOTES.md')), 'docs/SECURITY_REMEDIATION_NOTES.md must exist');
    console.log('▶ [BH-09] Security remediation & key-rotation checklist verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // BH-10: Query Parameter Validation & Row-Cap Headers
    // ------------------------------------------------------------------------
    assert.ok(apiIncidentsJs.includes('Invalid month filter') && apiIncidentsJs.includes("'Range': '0-4999'"), 'api/incidents.js must validate filters and set Range header');
    assert.ok(apiKpiJs.includes('Invalid month filter') && apiKpiJs.includes("'Range': '0-4999'"), 'api/kpi.js must validate filters and set Range header');
    console.log('▶ [BH-10] Strict query filter validation & 5,000-row PostgREST Range headers verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // BH-11: Master-Data Error Isolation & Timestamp-Aware Manual Sync
    // ------------------------------------------------------------------------
    assert.ok(apiMasterJs.includes('res.status(502).json('), 'GET /api/master-data must return 502 on Supabase failure instead of stale 200');
    assert.ok(apiMasterJs.includes('const nextMasterData ='), 'PUT /api/master-data must stage nextMasterData before mutating currentMasterData');
    assert.ok(appJs.includes('YOKOHAMA_MASTER_UPDATED_AT') && appJs.includes('localTs > cloudTs'), 'triggerManualCloudSync must compare updatedAt timestamps');
    console.log('▶ [BH-11] Master-data 502 isolation, atomic PUT state & timestamp-aware sync verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // BH-12: Firebase localStorage Config Override Removed
    // ------------------------------------------------------------------------
    assert.ok(!firebaseClientJs.includes('YOKOHAMA_FIREBASE_CONFIG'), 'firebase-client.js must not load untrusted config from localStorage');
    const fbSandbox = {
      window: { localStorage: { getItem: () => JSON.stringify({ projectId: 'attacker-project' }) } },
      localStorage: { getItem: () => JSON.stringify({ projectId: 'attacker-project' }) },
      console
    };
    vm.runInNewContext(firebaseClientJs, fbSandbox);
    assert.strictEqual(fbSandbox.window.getFirebaseStatus().configured, false, 'Untrusted localStorage must never configure Firebase');
    console.log('▶ [BH-12] Firebase localStorage override removed & verified... ✅ PASSED');

    console.log('\n========================================================================');
    console.log('SUMMARY: ALL 12 CLAUDE BUGHUNTER REMEDIATION CHECKS PASSED (100%)');
    console.log('========================================================================');
  } finally {
    serverProc.kill();
  }
})().catch((err) => {
  console.error('❌ BUGHUNTER VERIFICATION FAILED:', err);
  process.exit(1);
});
