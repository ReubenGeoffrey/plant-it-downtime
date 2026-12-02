// ============================================================================
// VERIFICATION SUITE: OWASP TOP 10 SECURITY HARDENING
// Verifies bcrypt-only auth, JWT integrity, input validation, zero leaked keys,
// removal of client-side auth bypasses, XSS helpers, and CSP configuration.
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const bcrypt = require('bcryptjs');

const authHandler = require('../api/auth');
const { generateToken, verifyToken, validateIncident } = require('../api/utils');

console.log('========================================================================');
console.log('VERIFYING OWASP TOP 10 SECURITY HARDENING CONTROLS');
console.log('========================================================================\n');

// 1. Bcrypt-only password verification
const { verifyPassword } = authHandler;
assert.strictEqual(typeof verifyPassword, 'function', 'api/auth.js must export verifyPassword');

const sampleHash = bcrypt.hashSync('CorrectHorse!2026', 10);
assert.strictEqual(verifyPassword('CorrectHorse!2026', sampleHash), true, 'Valid bcrypt password must be accepted');
assert.strictEqual(verifyPassword(sampleHash, sampleHash), false, 'Hash string itself must be rejected as password');
assert.strictEqual(verifyPassword('admin123', 'admin123'), false, 'Plaintext stored value must be rejected');
assert.strictEqual(
  verifyPassword('admin123', '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9'),
  false,
  'Legacy SHA-256 hash must be rejected'
);
console.log('▶ [Test 1] Bcrypt-only password verification rejects plaintext, SHA-256, and hash-as-password... ✅ PASSED');

// 2. JWT generateToken / verifyToken round-trip and tamper resistance
const token = generateToken({ id: 'usr_admin_001', username: 'admin', role: 'ADMIN', displayName: 'Plant IT Admin' });
const decoded = verifyToken(token);
assert(decoded && decoded.username === 'admin' && decoded.role === 'ADMIN', 'Valid token must verify cleanly');

const parts = token.split('.');
assert.strictEqual(parts.length, 3, 'Token must have 3 dot-separated segments');

// Tampered body
const tamperedPayload = Buffer.from(JSON.stringify({ ...decoded, role: 'OPERATOR' })).toString('base64url');
assert.strictEqual(verifyToken(`${parts[0]}.${tamperedPayload}.${parts[2]}`), null, 'Tampered token body must return null');

// Tampered signature
const flippedChar = parts[2][0] === 'A' ? 'B' : 'A';
const tamperedSig = flippedChar + parts[2].slice(1);
assert.strictEqual(verifyToken(`${parts[0]}.${parts[1]}.${tamperedSig}`), null, 'Tampered signature must return null');
console.log('▶ [Test 2] JWT round-trip and tamper resistance verified... ✅ PASSED');

// 3. Incident ID validation blocks reserved ID and injection characters
const baseValidIncident = {
  issueDate: '2026-04-01',
  area: 'Plant 1',
  machineNo: 'BLD_A01',
  nature: 'MES',
  category: 'IPC',
  status: 'Open',
  solvedBy: 'Pardhu',
  downtimeMinutes: 30,
  affectedMachines: 1
};
const reservedRes = validateIncident({ ...baseValidIncident, id: 'SYS_CONFIG_MASTER_DATA' });
assert.strictEqual(reservedRes.isValid, false, 'validateIncident must reject SYS_CONFIG_MASTER_DATA');

const xssIdRes = validateIncident({ ...baseValidIncident, id: "x');alert(1);('" });
assert.strictEqual(xssIdRes.isValid, false, 'validateIncident must reject XSS payload in ID');
console.log('▶ [Test 3] validateIncident rejects reserved ID and injection characters... ✅ PASSED');

// 4. supabase-client.js has zero direct Supabase keys or PostgREST URLs
const supabaseClientJs = fs.readFileSync('supabase-client.js', 'utf8');
assert(!supabaseClientJs.includes('SUPABASE_ANON_KEY'), 'supabase-client.js must not contain SUPABASE_ANON_KEY');
assert(!supabaseClientJs.includes('REST_BASE'), 'supabase-client.js must not contain REST_BASE');
assert(!supabaseClientJs.includes('eyJhbGci'), 'supabase-client.js must not contain embedded JWT keys');
console.log('▶ [Test 4] supabase-client.js contains zero embedded Supabase keys or direct PostgREST URLs... ✅ PASSED');

// 5. app.js removed client-side auth bypasses and added jsArg helper
const appJs = fs.readFileSync('app.js', 'utf8');
assert(!appJs.includes('quickLoginRole'), 'app.js must not contain quickLoginRole');
assert(!appJs.includes('localStorage.setItem("YOKOHAMA_CURRENT_USER"'), 'app.js must not write YOKOHAMA_CURRENT_USER to localStorage');
assert(!appJs.includes('passwordHash: "'), 'app.js must not contain hardcoded passwordHash entries');
assert(appJs.includes('function jsArg'), 'app.js must define function jsArg for inline handler escaping');
console.log('▶ [Test 5] app.js client-side auth bypasses removed and jsArg XSS helper present... ✅ PASSED');

// 6. api/utils.js has zero hard-coded JWT secrets, Supabase keys, or project URLs
const apiUtilsJs = fs.readFileSync('api/utils.js', 'utf8');
assert(!apiUtilsJs.includes('eyJhbGci'), 'api/utils.js must not contain hard-coded JWT/anon key');
assert(!apiUtilsJs.includes('yokohama-plant-it-secure-token-2026'), 'api/utils.js must not contain hard-coded fallback JWT secret');
assert(!apiUtilsJs.includes('supabase.co'), 'api/utils.js must read SUPABASE_URL strictly from process.env');
console.log('▶ [Test 6] api/utils.js has zero hard-coded secrets, anon keys, or project URLs... ✅ PASSED');

// 7. api/auth.js has zero hard-coded default passwords or seedUsers fallback
const apiAuthJs = fs.readFileSync('api/auth.js', 'utf8');
assert(!apiAuthJs.includes('admin123'), 'api/auth.js must not contain admin123');
assert(!apiAuthJs.includes('seedUsers'), 'api/auth.js must not contain seedUsers fallback');
console.log('▶ [Test 7] api/auth.js has zero hard-coded credentials or seedUsers fallback... ✅ PASSED');

// 8. vercel.json defines all 6 mandatory security headers
const vercelConfig = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
const globalHeaderRule = (vercelConfig.headers || []).find(r => r.source === '/(.*)');
assert(globalHeaderRule && Array.isArray(globalHeaderRule.headers), 'vercel.json must define global /(.*) headers rule');
const headerMap = new Map(globalHeaderRule.headers.map(h => [h.key, h.value]));
for (const requiredHeader of [
  'Content-Security-Policy',
  'Strict-Transport-Security',
  'X-Frame-Options',
  'X-Content-Type-Options',
  'Referrer-Policy',
  'Permissions-Policy'
]) {
  assert(headerMap.has(requiredHeader) && headerMap.get(requiredHeader).length > 0, `vercel.json missing ${requiredHeader}`);
}
console.log('▶ [Test 8] vercel.json enforces all 6 security headers (CSP, HSTS, XFO, XCTO, Referrer, Permissions)... ✅ PASSED');

console.log('\n========================================================================');
console.log('SUMMARY: ALL 8 SECURITY HARDENING TESTS PASSED (100%)');
console.log('========================================================================');
