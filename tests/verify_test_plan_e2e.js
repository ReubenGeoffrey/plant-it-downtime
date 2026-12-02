// ============================================================================
// EXECUTABLE TEST PLAN RUNNER (TC-AUTH, TC-RBAC, TC-MOB, TC-SYN, TC-SEC)
// Spins up server.js on an ephemeral port to verify HTTP security headers,
// unauthenticated API gates, CSRF protection, static path blocklists, RBAC
// permissions, mobile responsive layout contracts, and offline sync queueing.
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const { buildClientUserObject } = require('../api/session');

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
        JWT_SECRET: process.env.JWT_SECRET || 'test-plan-ephemeral-jwt-secret-key-2026-secure'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let started = false;
    const timeout = setTimeout(() => {
      if (!started) {
        child.kill();
        reject(new Error('Timed out waiting for server.js to start'));
      }
    }, 8000);

    child.stdout.on('data', (chunk) => {
      if (!started && String(chunk).includes('running at http://localhost:')) {
        started = true;
        clearTimeout(timeout);
        resolve(child);
      }
    });

    child.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

(async () => {
  console.log('========================================================================');
  console.log('EXECUTING AUTOMATED QA TEST PLAN SUITE (E2E HTTP, RBAC, SYNC, MOBILE)');
  console.log('========================================================================\n');

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const serverProc = await startLocalServer(port);

  try {
    // ------------------------------------------------------------------------
    // 1. TC-SEC-01: Live HTTP Security Headers & Static File Blocklist
    // ------------------------------------------------------------------------
    const rootRes = await fetch(`${baseUrl}/`);
    assert.strictEqual(rootRes.status, 200, 'GET / must return 200 OK');
    for (const h of [
      'content-security-policy',
      'strict-transport-security',
      'x-frame-options',
      'x-content-type-options',
      'referrer-policy',
      'permissions-policy'
    ]) {
      const val = rootRes.headers.get(h);
      assert(val && val.length > 0, `Missing HTTP security header: ${h}`);
    }
    assert.strictEqual(rootRes.headers.get('x-frame-options'), 'DENY');
    assert.strictEqual(rootRes.headers.get('x-content-type-options'), 'nosniff');
    assert(rootRes.headers.get('strict-transport-security').includes('max-age=63072000'));

    for (const blockedPath of ['/vercel.json', '/server.js', '/.env.local', '/api/utils.js', '/docs/TEST_PLAN.md']) {
      const bRes = await fetch(`${baseUrl}${blockedPath}`);
      assert.strictEqual(bRes.status, 404, `Sensitive static path ${blockedPath} must return 404`);
    }
    console.log('▶ [TC-SEC-01] HTTP security headers & sensitive path blocklist verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // 2. TC-AUTH-01 & TC-RBAC-05: Probe Endpoint vs Unauthenticated API Gates
    // ------------------------------------------------------------------------
    const probeRes = await fetch(`${baseUrl}/api/auth?probe=1`);
    assert.strictEqual(probeRes.status, 200, 'GET /api/auth?probe=1 must return 200 without console 401 noise');
    assert.ok((probeRes.headers.get('cache-control') || '').includes('no-store'), '/api/* must enforce Cache-Control: no-store');
    const probeJson = await probeRes.json();
    assert.strictEqual(probeJson.authenticated, false);
    assert.strictEqual(probeJson.user, null);

    for (const [method, endpoint] of [
      ['GET', '/api/auth'],
      ['GET', '/api/incidents'],
      ['POST', '/api/incidents'],
      ['PUT', '/api/incidents?id=YOKO-DT-2026-001'],
      ['DELETE', '/api/incidents?id=YOKO-DT-2026-001'],
      ['GET', '/api/kpi'],
      ['GET', '/api/master-data'],
      ['PUT', '/api/master-data'],
      ['GET', '/api/health']
    ]) {
      const r = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Origin': baseUrl,
          'Host': `127.0.0.1:${port}`
        },
        body: (method === 'POST' || method === 'PUT') ? JSON.stringify({}) : undefined
      });
      assert.strictEqual(r.status, 401, `Unauthenticated ${method} ${endpoint} must return 401, got ${r.status}`);
    }
    console.log('▶ [TC-AUTH-01 / TC-RBAC-05] Clean boot probe (200) & unauthenticated API gates (401) verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // 3. TC-SEC-04: Cross-Site Request Forgery (CSRF) Protection
    // ------------------------------------------------------------------------
    const csrfCrossSite = await fetch(`${baseUrl}/api/incidents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'cross-site'
      },
      body: JSON.stringify({ issueDate: '2026-05-01' })
    });
    assert.strictEqual(csrfCrossSite.status, 403, 'Sec-Fetch-Site: cross-site POST must be rejected with 403');

    const csrfBadOrigin = await fetch(`${baseUrl}/api/auth`, {
      method: 'DELETE',
      headers: {
        'Origin': 'https://attacker.evil.example',
        'Host': `127.0.0.1:${port}`
      }
    });
    assert.strictEqual(csrfBadOrigin.status, 403, 'Mismatched Origin DELETE must be rejected with 403');
    console.log('▶ [TC-SEC-04] CSRF protection (Sec-Fetch-Site & Origin validation -> 403) verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // 4. TC-RBAC-01..04: Role Capability Matrix (Operator, Supervisor, Admin)
    // ------------------------------------------------------------------------
    const op = buildClientUserObject('u_op', 'operator', 'operator', 'Plant Operator');
    const sup = buildClientUserObject('u_sup', 'supervisor', 'supervisor', 'Production Supervisor');
    const adm = buildClientUserObject('u_adm', 'admin', 'admin', 'Plant IT Admin');

    assert.deepStrictEqual(op.allowedTabs, ['entry']);
    assert.strictEqual(op.canExport, false);
    assert.strictEqual(op.canManageSettings, false);

    assert.deepStrictEqual(sup.allowedTabs, ['entry', 'kpi', 'logs', 'all']);
    assert.strictEqual(sup.canExport, true);
    assert.strictEqual(sup.canManageSettings, false);

    assert.deepStrictEqual(adm.allowedTabs, ['entry', 'kpi', 'logs', 'all', 'settings']);
    assert.strictEqual(adm.canExport, true);
    assert.strictEqual(adm.canManageSettings, true);
    console.log('▶ [TC-RBAC-01..04] Operator, Supervisor, and Admin capability boundaries verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // 5. TC-SYN-01..05: Offline Queue, Reconnect Flush, 409 Eviction & 401 Expiry
    // ------------------------------------------------------------------------
    const supaSrc = fs.readFileSync(path.join(ROOT_DIR, 'supabase-client.js'), 'utf8');
    const storageMap = new Map();
    const dispatchedEvents = [];
    const badgeEl = {
      classes: new Set(['hidden']),
      innerHTML: '',
      classList: {
        remove(c) { badgeEl.classes.delete(c); },
        add(c) { badgeEl.classes.add(c); },
        contains(c) { return badgeEl.classes.has(c); }
      }
    };

    let mockOnline = false;
    let nextFetchHandler = async () => ({ ok: true, status: 201, json: async () => ({}) });

    const sandboxWindow = {
      location: { hostname: 'plant-it-downtime.vercel.app', protocol: 'https:', port: '' },
      localStorage: {
        getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: (k) => storageMap.delete(k)
      },
      sessionStorage: { removeItem: () => {} },
      addEventListener: () => {},
      dispatchEvent: (evt) => { dispatchedEvents.push(evt); return true; }
    };

    const sandbox = {
      window: sandboxWindow,
      localStorage: sandboxWindow.localStorage,
      sessionStorage: sandboxWindow.sessionStorage,
      navigator: { get onLine() { return mockOnline; } },
      document: { getElementById: (id) => (id === 'offlineSyncBadge' ? badgeEl : null) },
      CustomEvent: class CustomEvent {
        constructor(type, opts = {}) { this.type = type; this.detail = opts.detail || null; }
      },
      fetch: (...args) => nextFetchHandler(...args),
      console
    };
    vm.runInNewContext(supaSrc, sandbox);

    // Queue offline insert, update, delete
    sandboxWindow.queueMutation('INSERT_INCIDENT', { id: 'YOKO-DT-2026-901', downtimeMinutes: 20 });
    sandboxWindow.queueMutation('UPDATE_INCIDENT', { id: 'YOKO-DT-2026-901', downtimeMinutes: 35 });
    sandboxWindow.queueMutation('DELETE_INCIDENT', { id: 'YOKO-DT-2026-902' });
    assert.strictEqual(sandboxWindow.getPendingMutationQueue().length, 3, 'Must queue 3 offline mutations');
    assert.strictEqual(badgeEl.classList.contains('hidden'), false, 'Offline sync badge must be visible');

    // Reconnect & flush cleanly
    mockOnline = true;
    nextFetchHandler = async () => ({ ok: true, status: 200, json: async () => ({}) });
    await sandboxWindow.flushMutationQueue();
    assert.strictEqual(sandboxWindow.getPendingMutationQueue().length, 0, 'Online flush must drain all 3 mutations');
    assert.strictEqual(badgeEl.classList.contains('hidden'), true, 'Offline sync badge must hide when empty');

    // Poison-pill 409 duplicate eviction
    sandboxWindow.queueMutation('INSERT_INCIDENT', { id: 'YOKO-DT-2026-DUP', downtimeMinutes: 30 });
    nextFetchHandler = async () => ({
      ok: false,
      status: 409,
      json: async () => ({ error: 'Duplicate record detected', existingId: 'YOKO-DT-2026-001' })
    });
    await sandboxWindow.flushMutationQueue();
    assert.strictEqual(sandboxWindow.getPendingMutationQueue().length, 0, '409 duplicate must be evicted from queue');
    assert.ok(dispatchedEvents.some(e => e.type === 'yokohama:incident-rejected' && e.detail.status === 409), '409 must dispatch yokohama:incident-rejected');

    // Mid-shift 401 session expiry retains queued mutation
    sandboxWindow.queueMutation('INSERT_INCIDENT', { id: 'YOKO-DT-2026-EXP', downtimeMinutes: 45 });
    nextFetchHandler = async () => ({ ok: false, status: 401, json: async () => ({ error: 'Session expired' }) });
    await sandboxWindow.flushMutationQueue();
    assert.strictEqual(sandboxWindow.getPendingMutationQueue().length, 1, '401 session expiry must preserve queued mutation');
    assert.ok(dispatchedEvents.some(e => e.type === 'yokohama:session-expired'), '401 must dispatch yokohama:session-expired');
    console.log('▶ [TC-SYN-01..05] Offline queue, reconnect flush, 409 eviction & 401 preservation verified... ✅ PASSED');

    // ------------------------------------------------------------------------
    // 6. TC-MOB-01..05: Mobile & Responsive Layout Contracts
    // ------------------------------------------------------------------------
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
    const stylesCss = fs.readFileSync(path.join(ROOT_DIR, 'styles.css'), 'utf8');
    const appJs = fs.readFileSync(path.join(ROOT_DIR, 'app.js'), 'utf8');

    assert(indexHtml.includes('name="viewport" content="width=device-width, initial-scale=1.0"'), 'Responsive viewport meta tag required');
    assert(indexHtml.includes('id="recordsTableScrollWrap"') && indexHtml.includes('overflow-x-auto'), 'Mobile horizontal scroll wrapper required on Incident Log table');
    assert(indexHtml.includes('sticky-actions-col'), 'Sticky Actions column required for narrow viewports');
    assert(stylesCss.includes('@media'), 'styles.css must include responsive @media rules');
    assert(appJs.includes('new ResizeObserver'), 'Availability gauge must resize dynamically via ResizeObserver');
    console.log('▶ [TC-MOB-01..05] Mobile viewport, scroll container, sticky actions & ResizeObserver verified... ✅ PASSED');

    console.log('\n========================================================================');
    console.log('SUMMARY: ALL AUTOMATED QA TEST PLAN CHECKS PASSED (100%)');
    console.log('========================================================================');
  } finally {
    serverProc.kill();
  }
})().catch((err) => {
  console.error('Test Plan E2E Runner Failed:', err);
  process.exit(1);
});
