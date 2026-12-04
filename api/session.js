const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const {
  SUPABASE_URL,
  SUPABASE_KEY,
  getClientIp
} = require('./utils');

const SESSION_TTL_SECONDS = 8 * 60 * 60; // 8 hours (28,800 seconds)
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const INTERNAL_EMAIL_DOMAIN = 'yokohama-plant-it.com';

const PROD_COOKIE_NAME = '__Host-plant_session';
const DEV_COOKIE_NAME = 'plant_session';
const VALID_ROLES = new Set(['operator', 'supervisor', 'admin']);

// Custom fetch ensures sb_secret_ keys are sent via apikey without invalid JWS Bearer headers
function supabaseServerFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  const auth = headers.get('authorization') || '';
  if (auth.startsWith('Bearer sb_')) {
    headers.delete('authorization');
  }
  return fetch(url, { ...options, headers });
}

const supabaseAdmin = (SUPABASE_URL && SUPABASE_KEY)
  ? createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      global: { fetch: supabaseServerFetch }
    })
  : null;

// Stateless client per password-verification call so warm serverless instances never share auth state
function createStatelessAuthClient() {
  return createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: supabaseServerFetch }
  });
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function toAuthEmail(usernameOrEmail) {
  const clean = String(usernameOrEmail || '').trim().toLowerCase();
  if (!clean) return '';
  return clean.includes('@') ? clean : `${clean}@${INTERNAL_EMAIL_DOMAIN}`;
}

function isSecureRequest(req) {
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https' || Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';
}

function getCookieName(req) {
  return isSecureRequest(req) ? PROD_COOKIE_NAME : DEV_COOKIE_NAME;
}

function parseCookies(req) {
  const raw = req?.headers?.cookie || '';
  const out = {};
  if (!raw) return out;
  raw.split(';').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (!k) return;
    try {
      out[k] = decodeURIComponent(v);
    } catch (e) {
      out[k] = v;
    }
  });
  return out;
}

function getRawSessionCookie(req) {
  const cookies = parseCookies(req);
  return cookies[PROD_COOKIE_NAME] || cookies[DEV_COOKIE_NAME] || '';
}

function buildCookieHeader(name, value, maxAgeSeconds, secure) {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (maxAgeSeconds === 0) {
    attrs.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  }
  if (secure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

function setSessionCookie(req, res, rawToken) {
  const secure = isSecureRequest(req);
  const name = secure ? PROD_COOKIE_NAME : DEV_COOKIE_NAME;
  res.setHeader('Set-Cookie', buildCookieHeader(name, rawToken, SESSION_TTL_SECONDS, secure));
}

function clearSessionCookie(req, res) {
  const secure = isSecureRequest(req);
  const cookiesToClear = [buildCookieHeader(DEV_COOKIE_NAME, '', 0, false)];
  if (secure) {
    cookiesToClear.push(buildCookieHeader(PROD_COOKIE_NAME, '', 0, true));
  }
  res.setHeader('Set-Cookie', cookiesToClear);
}

// CSRF protection for cookie-authenticated state-changing requests
function verifyCsrfOrigin(req, res) {
  const method = String(req?.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  const secFetchSite = String(req?.headers?.['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    res.status(403).json({ error: 'Cross-site request blocked' });
    return false;
  }

  const origin = req?.headers?.origin;
  const referer = req?.headers?.referer;
  const host = req?.headers?.['x-forwarded-host'] || req?.headers?.host;
  const targetHost = host ? String(host).split(',')[0].trim().toLowerCase() : '';

  if (origin && targetHost) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost !== targetHost) {
        res.status(403).json({ error: 'Cross-origin request blocked' });
        return false;
      }
    } catch (e) {
      res.status(403).json({ error: 'Invalid Origin header' });
      return false;
    }
  } else if (!origin && referer && targetHost) {
    try {
      const refHost = new URL(referer).host.toLowerCase();
      if (refHost !== targetHost) {
        res.status(403).json({ error: 'Cross-origin Referer blocked' });
        return false;
      }
    } catch (e) {
      res.status(403).json({ error: 'Invalid Referer header' });
      return false;
    }
  }

  if (method === 'POST' || method === 'PUT') {
    const ct = String(req?.headers?.['content-type'] || '').toLowerCase();
    if (
      ct.startsWith('application/x-www-form-urlencoded') ||
      ct.startsWith('multipart/form-data') ||
      ct.startsWith('text/plain')
    ) {
      res.status(403).json({ error: 'Unsupported Content-Type for JSON endpoint' });
      return false;
    }
  }

  return true;
}

function buildClientUserObject(userId, username, roleSlug, displayName) {
  const cleanRole = VALID_ROLES.has(String(roleSlug || '').toLowerCase())
    ? String(roleSlug).toLowerCase()
    : 'operator';
  const roleUpper = cleanRole.toUpperCase();
  const dName = displayName || (cleanRole === 'operator'
    ? 'Plant Operator'
    : (cleanRole === 'supervisor' ? 'Production Supervisor' : 'Plant IT Admin'));

  return {
    id: userId,
    username,
    role: roleUpper,
    roleSlug: cleanRole,
    displayName: dName,
    display_name: dName,
    canExport: cleanRole === 'admin' || cleanRole === 'supervisor',
    canManageSettings: cleanRole === 'admin',
    themeColor: cleanRole === 'operator' ? 'emerald' : (cleanRole === 'supervisor' ? 'blue' : 'red'),
    allowedTabs: cleanRole === 'operator'
      ? ['entry']
      : (cleanRole === 'supervisor' ? ['entry', 'kpi', 'logs', 'all'] : ['entry', 'kpi', 'logs', 'all', 'settings'])
  };
}

// In-process per-key async mutex to prevent concurrent TOCTOU races on warm instances
const lockoutMutexChains = new Map();
function withLockoutMutex(key, fn) {
  const prev = lockoutMutexChains.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.finally(() => {
    if (lockoutMutexChains.get(key) === cleanup) {
      lockoutMutexChains.delete(key);
    }
  });
  lockoutMutexChains.set(key, cleanup);
  return next;
}

// Persistent 5-attempt lockout in public.auth_lockouts
async function checkAccountLockout(identifier) {
  if (!supabaseAdmin) return { locked: false };
  return withLockoutMutex(identifier, async () => {
    const { data, error } = await supabaseAdmin
      .from('auth_lockouts')
      .select('identifier, failed_attempts, first_failed_at, locked_until')
      .eq('identifier', identifier)
      .maybeSingle();

    if (error || !data) return { locked: false };

    const now = Date.now();
    if (data.locked_until) {
      const lockedUntilMs = new Date(data.locked_until).getTime();
      if (lockedUntilMs > now) {
        return {
          locked: true,
          retryAfter: Math.max(1, Math.ceil((lockedUntilMs - now) / 1000)),
          failedAttempts: data.failed_attempts
        };
      }
    }

    const firstFailedMs = data.first_failed_at ? new Date(data.first_failed_at).getTime() : 0;
    if (!firstFailedMs || (now - firstFailedMs > LOCKOUT_WINDOW_MS)) {
      await supabaseAdmin.from('auth_lockouts').delete().eq('identifier', identifier);
    }
    return { locked: false };
  });
}

async function recordFailedAttempt(identifier, maxAttempts = MAX_FAILED_ATTEMPTS) {
  if (!supabaseAdmin) return { failedAttempts: 1, locked: false, retryAfter: 0 };

  return withLockoutMutex(identifier, async () => {
    // Prefer atomic Postgres RPC when available
    try {
      const rpcRes = await supabaseAdmin.rpc('increment_auth_lockout', {
        p_identifier: identifier,
        p_window_ms: LOCKOUT_WINDOW_MS,
        p_max_attempts: maxAttempts
      });
      if (!rpcRes.error && rpcRes.data) {
        const row = Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data;
        if (row && typeof row.failed_attempts === 'number') {
          const lockedUntilMs = row.locked_until ? new Date(row.locked_until).getTime() : 0;
          const isLocked = lockedUntilMs > Date.now();
          const retryAfter = isLocked ? Math.max(1, Math.ceil((lockedUntilMs - Date.now()) / 1000)) : 0;
          return { failedAttempts: row.failed_attempts, locked: isLocked, retryAfter };
        }
      }
    } catch (rpcErr) {}

    const now = new Date();
    const { data } = await supabaseAdmin
      .from('auth_lockouts')
      .select('identifier, failed_attempts, first_failed_at, locked_until')
      .eq('identifier', identifier)
      .maybeSingle();

    const firstMs = data?.first_failed_at ? new Date(data.first_failed_at).getTime() : 0;
    const windowExpired = !data || !firstMs || (now.getTime() - firstMs > LOCKOUT_WINDOW_MS);

    const nextCount = windowExpired ? 1 : ((Number(data.failed_attempts) || 0) + 1);
    const firstFailedAt = windowExpired ? now.toISOString() : data.first_failed_at;
    const isLocked = nextCount >= maxAttempts;
    const lockedUntil = isLocked ? new Date(now.getTime() + LOCKOUT_WINDOW_MS).toISOString() : null;
    const retryAfter = isLocked ? Math.ceil(LOCKOUT_WINDOW_MS / 1000) : 0;

    await supabaseAdmin.from('auth_lockouts').upsert({
      identifier,
      failed_attempts: nextCount,
      first_failed_at: firstFailedAt,
      locked_until: lockedUntil
    });

    return { failedAttempts: nextCount, locked: isLocked, retryAfter };
  });
}

async function clearAccountLockout(identifier) {
  if (!supabaseAdmin) return;
  return withLockoutMutex(identifier, async () => {
    await supabaseAdmin.from('auth_lockouts').delete().eq('identifier', identifier);
  });
}

async function clearAccountLockoutPrefix(prefix) {
  if (!supabaseAdmin || !prefix) return;
  const escaped = String(prefix).replace(/[%_]/g, '\\$&');
  await supabaseAdmin.from('auth_lockouts').delete().ilike('identifier', `${escaped}%`);
}

// Create an 8-hour server-side revocable session in public.auth_sessions + set HttpOnly cookie
async function createServerSession(req, res, supaUser) {
  const roleSlug = String(supaUser.app_metadata?.role || 'operator').toLowerCase();
  if (!VALID_ROLES.has(roleSlug)) {
    throw new Error(`Invalid role '${roleSlug}' on Supabase Auth user`);
  }
  const username = String(supaUser.app_metadata?.username || (supaUser.email || '').split('@')[0] || roleSlug).toLowerCase();
  const displayName = supaUser.user_metadata?.display_name || (roleSlug === 'operator'
    ? 'Plant Operator'
    : (roleSlug === 'supervisor' ? 'Production Supervisor' : 'Plant IT Admin'));

  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

  const { error } = await supabaseAdmin.from('auth_sessions').insert({
    token_hash: tokenHash,
    user_id: supaUser.id,
    username,
    role: roleSlug,
    display_name: displayName,
    ip_address: getClientIp(req),
    user_agent: String(req?.headers?.['user-agent'] || '').slice(0, 255),
    expires_at: expiresAt
  });
  if (error) {
    throw error;
  }

  setSessionCookie(req, res, rawToken);
  return buildClientUserObject(supaUser.id, username, roleSlug, displayName);
}

// Revoke a session by raw cookie token
async function revokeSessionByCookie(req, res) {
  const rawToken = getRawSessionCookie(req);
  if (rawToken && supabaseAdmin) {
    const tokenHash = sha256Hex(rawToken);
    await supabaseAdmin
      .from('auth_sessions')
      .update({ revoked_at: new Date().toISOString() })
      .eq('token_hash', tokenHash)
      .is('revoked_at', null);
  }
  clearSessionCookie(req, res);
}

// Optional session probe helper (returns user or null without 401; clears dead cookies)
async function getOptionalSessionUser(req, res) {
  const rawToken = getRawSessionCookie(req);
  if (!rawToken || !supabaseAdmin) return null;

  const tokenHash = sha256Hex(rawToken);
  const { data: session, error } = await supabaseAdmin
    .from('auth_sessions')
    .select('id, user_id, username, role, display_name, expires_at, revoked_at')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (error || !session || session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) {
    clearSessionCookie(req, res);
    return null;
  }

  const roleSlug = String(session.role || '').toLowerCase();
  if (!VALID_ROLES.has(roleSlug)) {
    clearSessionCookie(req, res);
    return null;
  }

  const clientUser = buildClientUserObject(session.user_id, session.username, roleSlug, session.display_name);
  clientUser.sessionId = session.id;
  return clientUser;
}

// Authoritative async cookie session + RBAC verifier for all API endpoints
async function requireSessionAuth(req, res, allowedRoles = null) {
  if (!verifyCsrfOrigin(req, res)) return null;

  const rawToken = getRawSessionCookie(req);
  if (!rawToken) {
    res.status(401).json({ error: 'Unauthenticated: Valid session cookie required' });
    return null;
  }

  if (!supabaseAdmin) {
    res.status(503).json({ error: 'Server database credentials are not configured' });
    return null;
  }

  const tokenHash = sha256Hex(rawToken);
  const { data: session, error } = await supabaseAdmin
    .from('auth_sessions')
    .select('id, user_id, username, role, display_name, expires_at, revoked_at')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (error || !session || session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) {
    clearSessionCookie(req, res);
    res.status(401).json({ error: 'Unauthenticated: Session expired or invalidated' });
    return null;
  }

  const roleSlug = String(session.role || '').toLowerCase();
  if (!VALID_ROLES.has(roleSlug)) {
    clearSessionCookie(req, res);
    res.status(401).json({ error: 'Unauthenticated: Invalid session role' });
    return null;
  }

  if (Array.isArray(allowedRoles) && allowedRoles.length > 0) {
    const allowedLower = allowedRoles.map(r => String(r).toLowerCase());
    if (!allowedLower.includes(roleSlug)) {
      res.status(403).json({ error: `Unauthorized: Role '${roleSlug.toUpperCase()}' lacks permission for this operation` });
      return null;
    }
  }

  const clientUser = buildClientUserObject(session.user_id, session.username, roleSlug, session.display_name);
  clientUser.sessionId = session.id;
  return clientUser;
}

module.exports = {
  SESSION_TTL_SECONDS,
  MAX_FAILED_ATTEMPTS,
  LOCKOUT_WINDOW_MS,
  INTERNAL_EMAIL_DOMAIN,
  PROD_COOKIE_NAME,
  DEV_COOKIE_NAME,
  VALID_ROLES,
  supabaseAdmin,
  createStatelessAuthClient,
  sha256Hex,
  toAuthEmail,
  isSecureRequest,
  getCookieName,
  parseCookies,
  getRawSessionCookie,
  buildCookieHeader,
  setSessionCookie,
  clearSessionCookie,
  verifyCsrfOrigin,
  buildClientUserObject,
  checkAccountLockout,
  recordFailedAttempt,
  clearAccountLockout,
  clearAccountLockoutPrefix,
  withLockoutMutex,
  createServerSession,
  revokeSessionByCookie,
  getOptionalSessionUser,
  requireSessionAuth
};
