// ============================================================================
// VERIFICATION SUITE: SUPABASE AUTH + HTTPONLY COOKIES + 8H SESSION + LOCKOUT
// ============================================================================

const assert = require('assert');
const fs = require('fs');

const {
  SESSION_TTL_SECONDS,
  MAX_FAILED_ATTEMPTS,
  PROD_COOKIE_NAME,
  DEV_COOKIE_NAME,
  setSessionCookie,
  clearSessionCookie,
  verifyCsrfOrigin,
  buildClientUserObject,
  requireSessionAuth
} = require('../api/session');

console.log('========================================================================');
console.log('VERIFYING SUPABASE AUTH + HTTPONLY SECURE COOKIE ARCHITECTURE');
console.log('========================================================================\n');

// 1. Session TTL = 8 hours & HttpOnly Secure cookie flags
assert.strictEqual(SESSION_TTL_SECONDS, 8 * 60 * 60, 'Session expiry must be exactly 8 hours (28800s)');
assert.strictEqual(MAX_FAILED_ATTEMPTS, 5, 'Account lockout threshold must be exactly 5 failed attempts');
assert.strictEqual(PROD_COOKIE_NAME, '__Host-plant_session', 'Production cookie must use __Host- prefix');

let capturedCookie = null;
const mockHttpsReq = { headers: { 'x-forwarded-proto': 'https' } };
const mockRes = {
  statusCode: 200,
  body: null,
  setHeader(k, v) { if (k.toLowerCase() === 'set-cookie') capturedCookie = v; },
  status(c) { this.statusCode = c; return this; },
  json(d) { this.body = d; return this; }
};

setSessionCookie(mockHttpsReq, mockRes, 'sample_opaque_token_123');
assert(capturedCookie.includes('__Host-plant_session=sample_opaque_token_123'), 'Must set __Host-plant_session cookie');
assert(capturedCookie.includes('HttpOnly'), 'Cookie must be HttpOnly');
assert(capturedCookie.includes('Secure'), 'HTTPS cookie must include Secure attribute');
assert(capturedCookie.includes('SameSite=Lax'), 'Cookie must set SameSite=Lax');
assert(capturedCookie.includes('Max-Age=28800'), 'Cookie Max-Age must be 28800 (8 hours)');
assert(capturedCookie.includes('Path=/'), 'Cookie Path must be /');
console.log('▶ [Test 1] HttpOnly + Secure + __Host- cookie with 8-hour Max-Age verified... ✅ PASSED');

// 2. Logout clears session cookie immediately
clearSessionCookie(mockHttpsReq, mockRes);
assert(Array.isArray(capturedCookie) && capturedCookie.some(c => c.includes('__Host-plant_session=') && c.includes('Max-Age=0')), 'clearSessionCookie must expire __Host-plant_session with Max-Age=0');
console.log('▶ [Test 2] Logout cookie expiration (Max-Age=0) verified... ✅ PASSED');

// 3. CSRF Origin & Sec-Fetch-Site protection
assert.strictEqual(verifyCsrfOrigin({ method: 'GET', headers: {} }, mockRes), true, 'GET requests pass CSRF check');
assert.strictEqual(
  verifyCsrfOrigin({ method: 'POST', headers: { origin: 'https://plant-it-downtime.vercel.app', host: 'plant-it-downtime.vercel.app', 'sec-fetch-site': 'same-origin' } }, mockRes),
  true,
  'Same-origin POST passes CSRF check'
);
assert.strictEqual(
  verifyCsrfOrigin({ method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } }, mockRes),
  false,
  'Cross-site POST must be blocked'
);
assert.strictEqual(mockRes.statusCode, 403, 'Blocked CSRF request must return 403');
assert.strictEqual(
  verifyCsrfOrigin({ method: 'DELETE', headers: { origin: 'https://evil.example', host: 'plant-it-downtime.vercel.app' } }, mockRes),
  false,
  'Mismatched Origin DELETE must be blocked'
);
console.log('▶ [Test 3] CSRF Origin & Sec-Fetch-Site verification blocks cross-site mutations... ✅ PASSED');

// 4. Role mapping for operator, supervisor, admin
const opUser = buildClientUserObject('u1', 'operator', 'operator', 'Plant Operator');
const supUser = buildClientUserObject('u2', 'supervisor', 'supervisor', 'Production Supervisor');
const admUser = buildClientUserObject('u3', 'admin', 'admin', 'Plant IT Admin');

assert.deepStrictEqual(opUser.allowedTabs, ['entry']);
assert.strictEqual(opUser.canExport, false);
assert.strictEqual(opUser.canManageSettings, false);

assert.deepStrictEqual(supUser.allowedTabs, ['entry', 'kpi', 'logs', 'all']);
assert.strictEqual(supUser.canExport, true);
assert.strictEqual(supUser.canManageSettings, false);

assert.deepStrictEqual(admUser.allowedTabs, ['entry', 'kpi', 'logs', 'all', 'settings']);
assert.strictEqual(admUser.canExport, true);
assert.strictEqual(admUser.canManageSettings, true);
console.log('▶ [Test 4] Role permissions (operator, supervisor, admin) mapped accurately... ✅ PASSED');

// 5. Static verification of server & client files
const apiAuthJs = fs.readFileSync('api/auth.js', 'utf8');
assert(apiAuthJs.includes('signInWithPassword'), 'api/auth.js must authenticate via Supabase Auth signInWithPassword');
assert(apiAuthJs.includes('revokeSessionByCookie'), 'api/auth.js DELETE must revoke session in DB');
assert(apiAuthJs.includes('checkAccountLockout'), 'api/auth.js must check persistent lockout');
assert(apiAuthJs.includes('recordFailedAttempt'), 'api/auth.js must record failed attempts');
assert(!/return res\.status\(200\)\.json\(\{\s*token/m.test(apiAuthJs), 'api/auth.js must not return raw session tokens in JSON');

const supabaseClientJs = fs.readFileSync('supabase-client.js', 'utf8');
const appJs = fs.readFileSync('app.js', 'utf8');
assert(supabaseClientJs.includes("credentials: 'same-origin'"), 'supabase-client.js must send same-origin credentials');
assert(!supabaseClientJs.includes("sessionStorage?.setItem('YOKOHAMA_SESSION_TOKEN'"), 'supabase-client.js must not store session tokens in sessionStorage');
assert(appJs.includes('credentials: "same-origin"'), 'app.js must send same-origin credentials');
assert(!appJs.includes('sessionStorage.setItem("YOKOHAMA_SESSION_TOKEN"'), 'app.js must not store session tokens in sessionStorage');

for (const routeFile of ['api/incidents.js', 'api/kpi.js', 'api/master-data.js', 'api/health.js']) {
  const src = fs.readFileSync(routeFile, 'utf8');
  assert(src.includes('requireSessionAuth'), `${routeFile} must enforce requireSessionAuth`);
}
console.log('▶ [Test 5] Server Supabase Auth + zero client-side token storage verified... ✅ PASSED');

// 6. Async requireSessionAuth rejects unauthenticated requests with 401
(async () => {
  const res401 = {
    statusCode: 200,
    body: null,
    setHeader() {},
    status(c) { this.statusCode = c; return this; },
    json(d) { this.body = d; return this; }
  };
  const out = await requireSessionAuth({ method: 'GET', headers: {} }, res401, ['admin']);
  assert.strictEqual(out, null, 'Unauthenticated request must return null');
  assert.strictEqual(res401.statusCode, 401, 'Unauthenticated request must return HTTP 401');
  assert(res401.body && String(res401.body.error).includes('Unauthenticated'), 'Error must contain Unauthenticated');
  console.log('▶ [Test 6] requireSessionAuth rejects missing cookie with HTTP 401... ✅ PASSED');

  console.log('\n========================================================================');
  console.log('SUMMARY: ALL 6 SUPABASE COOKIE AUTH TESTS PASSED (100%)');
  console.log('========================================================================');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
