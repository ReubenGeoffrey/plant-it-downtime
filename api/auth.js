const bcrypt = require('bcryptjs');
const {
  SUPABASE_URL,
  dbHeaders,
  requireDb,
  setCorsHeaders,
  getClientIp
} = require('./utils');
const {
  MAX_FAILED_ATTEMPTS,
  supabaseAdmin,
  createStatelessAuthClient,
  toAuthEmail,
  verifyCsrfOrigin,
  checkAccountLockout,
  recordFailedAttempt,
  clearAccountLockout,
  clearAccountLockoutPrefix,
  createServerSession,
  revokeSessionByCookie,
  getOptionalSessionUser,
  requireSessionAuth
} = require('./session');

// Bcrypt-only password verification helper (used for legacy migration & unit tests)
function verifyPassword(raw, stored) {
  if (!raw || !stored || !/^\$2[aby]\$\d{2}\$/.test(String(stored))) return false;
  try {
    return bcrypt.compareSync(String(raw), String(stored));
  } catch (e) {
    return false;
  }
}

const DUMMY_HASH = bcrypt.hashSync('timing-equalizer-not-a-password', 10);

async function listAllSupabaseAuthUsers() {
  if (!supabaseAdmin) return [];
  const allUsers = [];
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: 200 });
    if (error || !data || !Array.isArray(data.users) || data.users.length === 0) break;
    allUsers.push(...data.users);
    if (data.users.length < 200) break;
  }
  return allUsers;
}

async function findSupabaseAuthUser({ email, username, role }) {
  const users = await listAllSupabaseAuthUsers();
  const cleanEmail = email ? String(email).toLowerCase() : '';
  const cleanUser = username ? String(username).toLowerCase() : '';
  const cleanRole = role ? String(role).toLowerCase() : '';

  return users.find((u) => {
    if (cleanEmail && String(u.email || '').toLowerCase() === cleanEmail) return true;
    if (cleanUser && String(u.app_metadata?.username || '').toLowerCase() === cleanUser) return true;
    if (cleanRole && String(u.app_metadata?.role || '').toLowerCase() === cleanRole) return true;
    return false;
  }) || null;
}

// One-time seamless migration from public.user_accounts (bcrypt) into Supabase Auth (auth.users)
async function tryBootstrapSupabaseAuthUser(cleanUser, rawPassword) {
  const queryUrl = `${SUPABASE_URL}/rest/v1/user_accounts?select=id,username,role,display_name,password_hash&username=eq.${encodeURIComponent(cleanUser)}&limit=1`;
  const sRes = await fetch(queryUrl, { method: 'GET', headers: dbHeaders() });
  if (!sRes.ok) return null;

  const rows = await sRes.json().catch(() => []);
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const row = rows[0];
  if (!verifyPassword(rawPassword, row.password_hash)) return null;

  const roleSlug = String(row.role || 'operator').toLowerCase();
  const authEmail = toAuthEmail(row.username);
  const existing = await findSupabaseAuthUser({ email: authEmail, role: roleSlug });
  if (existing) {
    // User already migrated into Supabase Auth; do not override Supabase Auth password
    return null;
  }

  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email: authEmail,
    password: rawPassword,
    email_confirm: true,
    app_metadata: {
      role: roleSlug,
      username: String(row.username).toLowerCase()
    },
    user_metadata: {
      display_name: row.display_name || row.username
    }
  });

  if (error || !data?.user) {
    console.error('[Auth] Failed to bootstrap user into Supabase Auth:', error);
    return null;
  }
  return data.user;
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // 1. POST /api/auth — Server-side Supabase Auth login + 5-attempt lockout + HttpOnly Secure Cookie
  if (req.method === 'POST') {
    if (!verifyCsrfOrigin(req, res)) return;
    if (!requireDb(res) || !supabaseAdmin) return;

    try {
      const { username, email, password } = req.body || {};
      const identifier = String(email || username || '').trim().toLowerCase();
      const rawPassword = password !== undefined && password !== null ? String(password) : '';

      if (!identifier || !rawPassword) {
        return res.status(400).json({ error: 'Username and password are required' });
      }

      const cleanUser = identifier.includes('@') ? identifier.split('@')[0] : identifier;
      const clientIp = getClientIp(req);
      // Scope account lockout to (account, IP) pair to prevent remote lockout DoS of plant admins
      const acctKey = `acct:${cleanUser}:ip:${clientIp}`;
      const ipKey = `ip:${clientIp}`;

      const [acctLock, ipLock] = await Promise.all([
        checkAccountLockout(acctKey),
        checkAccountLockout(ipKey)
      ]);

      if (acctLock.locked || ipLock.locked) {
        const retryAfter = Math.max(acctLock.retryAfter || 0, ipLock.retryAfter || 0) || 900;
        res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({
          error: `Account locked due to too many failed attempts. Please wait ${Math.ceil(retryAfter / 60)} minute(s) before trying again.`,
          retryAfter
        });
      }

      // Resolve target email if user signed in by custom username
      let authEmail = toAuthEmail(identifier);
      const matchedAuthUser = await findSupabaseAuthUser({
        email: identifier.includes('@') ? identifier : '',
        username: cleanUser
      });
      if (matchedAuthUser?.email) {
        authEmail = matchedAuthUser.email;
      }

      // Verify password strictly on the server via Supabase Auth (GoTrue hashed passwords)
      const authClient = createStatelessAuthClient();
      let { data: signInData, error: signInError } = await authClient.auth.signInWithPassword({
        email: authEmail,
        password: rawPassword
      });

      // First-login transparent migration into auth.users if not yet in Supabase Auth
      if ((signInError || !signInData?.user) && !matchedAuthUser) {
        const bootstrapped = await tryBootstrapSupabaseAuthUser(cleanUser, rawPassword);
        if (bootstrapped) {
          const retryClient = createStatelessAuthClient();
          const retryRes = await retryClient.auth.signInWithPassword({
            email: bootstrapped.email,
            password: rawPassword
          });
          signInData = retryRes.data;
          signInError = retryRes.error;
        } else {
          try { bcrypt.compareSync(rawPassword, DUMMY_HASH); } catch (e) {}
        }
      }

      if (signInError || !signInData?.user) {
        const [acctState] = await Promise.all([
          recordFailedAttempt(acctKey, MAX_FAILED_ATTEMPTS),
          recordFailedAttempt(ipKey, 20)
        ]);

        if (acctState.locked) {
          const retryAfter = acctState.retryAfter || 900;
          res.setHeader('Retry-After', String(retryAfter));
          return res.status(429).json({
            error: 'Account locked for 15 minutes after 5 failed login attempts.',
            retryAfter
          });
        }

        return res.status(401).json({ error: 'Invalid username or password' });
      }

      // Revoke ephemeral GoTrue JWT; session lifecycle is controlled by our 8h revocable HttpOnly cookie
      if (signInData.session?.access_token) {
        await supabaseAdmin.auth.admin.signOut(signInData.session.access_token, 'local').catch(() => {});
      }

      await clearAccountLockout(acctKey);
      const safeUser = await createServerSession(req, res, signInData.user);

      return res.status(200).json({
        authenticated: true,
        user: safeUser
      });
    } catch (err) {
      console.error('[Auth] POST internal error:', err);
      return res.status(500).json({ error: 'Authentication internal error' });
    }
  }

  // 2. GET /api/auth — Verify HttpOnly session cookie & return current user
  if (req.method === 'GET') {
    if (String(req.query?.probe || '') === '1') {
      const optionalUser = await getOptionalSessionUser(req, res);
      return res.status(200).json({
        authenticated: Boolean(optionalUser),
        user: optionalUser || null
      });
    }
    const user = await requireSessionAuth(req, res);
    if (!user) return;
    return res.status(200).json({
      authenticated: true,
      user
    });
  }

  // 3. PUT /api/auth — Admin-only role/username/password update in Supabase Auth
  if (req.method === 'PUT') {
    const adminUser = await requireSessionAuth(req, res, ['admin']);
    if (!adminUser) return;
    if (!requireDb(res) || !supabaseAdmin) return;

    try {
      const pwRateKey = `pw:${adminUser.id}`;
      const pwLock = await checkAccountLockout(pwRateKey);
      if (pwLock.locked) {
        const retryAfter = pwLock.retryAfter || 900;
        res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({
          error: `Too many failed verification attempts. Try again in ${Math.ceil(retryAfter / 60)} minute(s).`,
          retryAfter
        });
      }

      const { role, username, displayName, password, currentPassword } = req.body || {};
      const targetRoleSlug = String(role || '').toLowerCase().trim();
      const targetRoleUpper = targetRoleSlug.toUpperCase();
      const cleanUsername = String(username || '').toLowerCase().trim();

      if (!targetRoleSlug || !cleanUsername) {
        return res.status(400).json({ error: 'Target role and username are required' });
      }

      if (!['operator', 'supervisor', 'admin'].includes(targetRoleSlug)) {
        return res.status(400).json({ error: 'Invalid user role specified' });
      }

      const rawCurrentPassword = currentPassword !== undefined && currentPassword !== null ? String(currentPassword) : '';
      if (!rawCurrentPassword) {
        return res.status(400).json({ error: 'Current Admin password is required to modify credentials.' });
      }

      // Re-authenticate calling Admin via Supabase Auth
      const callerAuthUser = await findSupabaseAuthUser({ role: 'admin', username: adminUser.username });
      const callerEmail = callerAuthUser?.email || toAuthEmail(adminUser.username);
      const verifyClient = createStatelessAuthClient();
      const { data: verifyData, error: verifyErr } = await verifyClient.auth.signInWithPassword({
        email: callerEmail,
        password: rawCurrentPassword
      });

      if (verifyErr || !verifyData?.user) {
        await recordFailedAttempt(pwRateKey, MAX_FAILED_ATTEMPTS);
        return res.status(403).json({ error: 'Current Admin password verification failed.' });
      }
      if (verifyData.session?.access_token) {
        await supabaseAdmin.auth.admin.signOut(verifyData.session.access_token, 'local').catch(() => {});
      }
      await clearAccountLockout(pwRateKey);

      // Check username uniqueness across Supabase Auth and user_accounts
      const allAuthUsers = await listAllSupabaseAuthUsers();
      const authCollision = allAuthUsers.find(u =>
        String(u.app_metadata?.role || '').toLowerCase() !== targetRoleSlug &&
        (String(u.app_metadata?.username || '').toLowerCase() === cleanUsername ||
         String(u.email || '').toLowerCase() === toAuthEmail(cleanUsername))
      );
      if (authCollision) {
        const colRole = String(authCollision.app_metadata?.role || 'OTHER').toUpperCase();
        return res.status(409).json({ error: `Username "${cleanUsername}" is already in use by ${colRole}` });
      }

      const checkUrl = `${SUPABASE_URL}/rest/v1/user_accounts?select=role,username&username=eq.${encodeURIComponent(cleanUsername)}&role=neq.${encodeURIComponent(targetRoleUpper)}`;
      const cRes = await fetch(checkUrl, { method: 'GET', headers: dbHeaders() });
      if (cRes.ok) {
        const collisions = await cRes.json().catch(() => []);
        if (Array.isArray(collisions) && collisions.length > 0) {
          return res.status(409).json({ error: `Username "${cleanUsername}" is already in use by ${collisions[0].role}` });
        }
      }

      const hasPassword = password !== undefined && password !== null && String(password).length > 0;
      const rawNewPassword = hasPassword ? String(password) : '';
      if (hasPassword && rawNewPassword.length < 12) {
        return res.status(400).json({ error: 'Password must be at least 12 characters.' });
      }

      const newEmail = toAuthEmail(cleanUsername);
      const cleanDisplayName = displayName ? String(displayName).trim() : undefined;

      // Update or create target user in Supabase Auth (auth.users)
      let targetAuthUser = allAuthUsers.find(u => String(u.app_metadata?.role || '').toLowerCase() === targetRoleSlug);
      const previousUsername = String(targetAuthUser?.app_metadata?.username || '').toLowerCase();
      if (targetAuthUser) {
        const authUpdates = {
          email: newEmail,
          email_confirm: true,
          app_metadata: {
            ...(targetAuthUser.app_metadata || {}),
            role: targetRoleSlug,
            username: cleanUsername
          }
        };
        if (cleanDisplayName) {
          authUpdates.user_metadata = {
            ...(targetAuthUser.user_metadata || {}),
            display_name: cleanDisplayName
          };
        }
        if (hasPassword) {
          authUpdates.password = rawNewPassword;
        }
        const { data: updData, error: updErr } = await supabaseAdmin.auth.admin.updateUserById(targetAuthUser.id, authUpdates);
        if (updErr || !updData?.user) {
          console.error('[Auth] Supabase Auth updateUserById error:', updErr);
          return res.status(500).json({ error: 'Failed to update credentials in Supabase Auth' });
        }
        targetAuthUser = updData.user;
      } else {
        if (!hasPassword) {
          return res.status(400).json({ error: 'A new password (at least 12 characters) is required to initialize this Supabase Auth account.' });
        }
        const { data: crtData, error: crtErr } = await supabaseAdmin.auth.admin.createUser({
          email: newEmail,
          password: rawNewPassword,
          email_confirm: true,
          app_metadata: { role: targetRoleSlug, username: cleanUsername },
          user_metadata: { display_name: cleanDisplayName || cleanUsername }
        });
        if (crtErr || !crtData?.user) {
          console.error('[Auth] Supabase Auth createUser error:', crtErr);
          return res.status(500).json({ error: 'Failed to create account in Supabase Auth' });
        }
        targetAuthUser = crtData.user;
      }

      // Keep public.user_accounts directory synchronized
      const patch = { username: cleanUsername };
      if (cleanDisplayName) patch.display_name = cleanDisplayName;
      if (hasPassword) patch.password_hash = bcrypt.hashSync(rawNewPassword, 12);

      await fetch(`${SUPABASE_URL}/rest/v1/user_accounts?role=eq.${encodeURIComponent(targetRoleUpper)}`, {
        method: 'PATCH',
        headers: dbHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(patch)
      }).catch(() => {});

      // Invalidate all existing sessions for the updated user
      await supabaseAdmin
        .from('auth_sessions')
        .update({ revoked_at: new Date().toISOString() })
        .eq('user_id', targetAuthUser.id)
        .is('revoked_at', null);

      // Clear any lockouts on both the new and previous username
      await clearAccountLockoutPrefix(`acct:${cleanUsername}`);
      if (previousUsername && previousUsername !== cleanUsername) {
        await clearAccountLockoutPrefix(`acct:${previousUsername}`);
      }

      // If Admin updated their own ADMIN account, rotate to a fresh HttpOnly session cookie seamlessly
      if (targetRoleSlug === 'admin') {
        await createServerSession(req, res, targetAuthUser);
      }

      return res.status(200).json({
        success: true,
        user: {
          id: targetAuthUser.id,
          role: targetRoleUpper,
          username: cleanUsername,
          displayName: targetAuthUser.user_metadata?.display_name || cleanDisplayName || cleanUsername
        }
      });
    } catch (err) {
      console.error('[Auth] PUT internal error:', err);
      return res.status(500).json({ error: 'Failed to update user account' });
    }
  }

  // 4. DELETE /api/auth — Logout (invalidates server session in DB + clears HttpOnly cookie)
  if (req.method === 'DELETE') {
    if (!verifyCsrfOrigin(req, res)) return;
    try {
      await revokeSessionByCookie(req, res);
    } catch (err) {
      console.error('[Auth] Logout error:', err);
    }
    return res.status(200).json({ message: 'Session invalidated and logged out successfully' });
  }

  return res.status(405).json({ error: `Method ${req.method} not allowed` });
};

module.exports.verifyPassword = verifyPassword;
