const bcrypt = require('bcryptjs');
const {
  SUPABASE_URL,
  dbHeaders,
  requireDb,
  setCorsHeaders,
  getClientIp,
  generateToken,
  requireAuth,
  checkRateLimit,
  recordFailedLogin,
  clearRateLimit
} = require('./utils');

// Bcrypt-only password verification
function verifyPassword(raw, stored) {
  if (!raw || !stored || !/^\$2[aby]\$\d{2}\$/.test(String(stored))) return false;
  try {
    return bcrypt.compareSync(String(raw), String(stored));
  } catch (e) {
    return false;
  }
}

// Constant-time equalization hash for unknown usernames
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer-not-a-password', 10);

module.exports = async function handler(req, res) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // 1. POST /api/auth (Login with Rate Limiting & Timing Equalization)
  if (req.method === 'POST') {
    if (!requireDb(res)) return;

    try {
      const { username, password } = req.body || {};
      const cleanUser = String(username || '').trim().toLowerCase();
      const rawPassword = password !== undefined && password !== null ? String(password) : '';

      if (!cleanUser || !rawPassword) {
        return res.status(400).json({ error: 'Username and password are required' });
      }

      const clientIp = getClientIp(req);
      const userRateKey = `${clientIp}:${cleanUser}`;
      const ipRateKey = `ip:${clientIp}`;

      const userRateCheck = checkRateLimit(userRateKey, 5, 60000);
      const ipRateCheck = checkRateLimit(ipRateKey, 20, 60000);
      if (!userRateCheck.allowed || !ipRateCheck.allowed) {
        const retryAfter = Math.max(userRateCheck.retryAfter || 0, ipRateCheck.retryAfter || 0) || 60;
        res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({
          error: `Too many login attempts. Please wait ${retryAfter} seconds before trying again.`,
          retryAfter
        });
      }

      // Authenticate strictly against Supabase user_accounts using exact match (eq, not ilike)
      const queryUrl = `${SUPABASE_URL}/rest/v1/user_accounts?select=id,username,role,display_name,password_hash,can_export,can_manage_settings,theme_color&username=eq.${encodeURIComponent(cleanUser)}&limit=1`;
      let sRes;
      try {
        sRes = await fetch(queryUrl, {
          method: 'GET',
          headers: dbHeaders()
        });
      } catch (cloudErr) {
        console.error('[Auth] Database connection error during login:', cloudErr);
        return res.status(503).json({ error: 'Authentication service unavailable' });
      }

      if (!sRes.ok) {
        const errText = await sRes.text().catch(() => '');
        console.error('[Auth] Database query failed during login:', sRes.status, errText);
        return res.status(503).json({ error: 'Authentication service unavailable' });
      }

      const rows = await sRes.json();
      let userRow = null;
      if (Array.isArray(rows) && rows.length > 0) {
        const row = rows[0];
        if (verifyPassword(rawPassword, row.password_hash)) {
          userRow = row;
        }
      } else {
        // Equalize timing when username does not exist
        try {
          bcrypt.compareSync(rawPassword, DUMMY_HASH);
        } catch (e) {}
      }

      if (!userRow) {
        recordFailedLogin(userRateKey, 60000);
        recordFailedLogin(ipRateKey, 60000);
        return res.status(401).json({ error: 'Invalid username or password' });
      }

      // Successful login - clear per-user rate limit
      clearRateLimit(userRateKey);
      const token = generateToken({
        id: userRow.id,
        username: userRow.username,
        role: userRow.role,
        displayName: userRow.display_name
      });

      // Strictly omit password_hash from response
      const dName = userRow.display_name || userRow.displayName || (userRow.role === 'OPERATOR' ? 'Plant Operator' : (userRow.role === 'SUPERVISOR' ? 'Production Supervisor' : 'Plant IT Admin'));
      const safeUser = {
        id: userRow.id,
        username: userRow.username,
        role: userRow.role,
        displayName: dName,
        display_name: dName,
        canExport: userRow.can_export !== false,
        canManageSettings: userRow.can_manage_settings === true,
        themeColor: userRow.theme_color || 'red',
        allowedTabs: userRow.role === 'OPERATOR' ? ['entry'] : (userRow.role === 'SUPERVISOR' ? ['entry', 'kpi', 'logs', 'all'] : ['entry', 'kpi', 'logs', 'all', 'settings'])
      };

      return res.status(200).json({
        token,
        user: safeUser
      });
    } catch (err) {
      console.error('[Auth] POST internal error:', err);
      return res.status(500).json({ error: 'Authentication internal error' });
    }
  }

  // 2. GET /api/auth (Verify session)
  if (req.method === 'GET') {
    const user = requireAuth(req, res);
    if (!user) return; // 401 already sent by requireAuth
    return res.status(200).json({
      authenticated: true,
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        displayName: user.displayName,
        canExport: user.role === 'ADMIN' || user.role === 'SUPERVISOR',
        canManageSettings: user.role === 'ADMIN',
        allowedTabs: user.role === 'OPERATOR' ? ['entry'] : (user.role === 'SUPERVISOR' ? ['entry', 'kpi', 'logs', 'all'] : ['entry', 'kpi', 'logs', 'all', 'settings'])
      }
    });
  }

  // 3. PUT /api/auth (Update user credentials - Admin only, requires currentPassword check)
  if (req.method === 'PUT') {
    const adminUser = requireAuth(req, res, ['ADMIN']);
    if (!adminUser) return; // 401/403 already sent
    if (!requireDb(res)) return;

    try {
      const pwRateKey = `pw:${adminUser.id}`;
      const pwRateCheck = checkRateLimit(pwRateKey, 5, 60000);
      if (!pwRateCheck.allowed) {
        const retryAfter = pwRateCheck.retryAfter || 60;
        res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({
          error: `Too many password change attempts. Please wait ${retryAfter} seconds.`,
          retryAfter
        });
      }

      const { role, username, displayName, password, currentPassword } = req.body || {};
      const targetRole = String(role || '').toUpperCase().trim();
      const cleanUsername = String(username || '').toLowerCase().trim();

      if (!targetRole || !cleanUsername) {
        return res.status(400).json({ error: 'Target role and username are required' });
      }

      if (!['ADMIN', 'SUPERVISOR', 'OPERATOR'].includes(targetRole)) {
        return res.status(400).json({ error: 'Invalid user role specified' });
      }

      // SEC-03: Mandatory Current Password Verification against caller's own row
      const rawCurrentPassword = currentPassword !== undefined && currentPassword !== null ? String(currentPassword) : '';
      if (!rawCurrentPassword) {
        return res.status(400).json({ error: 'Current Admin password is required to modify credentials.' });
      }

      const adminCheckUrl = `${SUPABASE_URL}/rest/v1/user_accounts?select=password_hash&id=eq.${encodeURIComponent(adminUser.id)}&limit=1`;
      let aRes;
      try {
        aRes = await fetch(adminCheckUrl, {
          method: 'GET',
          headers: dbHeaders()
        });
      } catch (e) {
        console.error('[Auth] Database error verifying admin password:', e);
        return res.status(503).json({ error: 'Authentication service unavailable' });
      }

      if (!aRes.ok) {
        const errText = await aRes.text().catch(() => '');
        console.error('[Auth] Admin lookup failed:', aRes.status, errText);
        return res.status(503).json({ error: 'Authentication service unavailable' });
      }

      const adminRows = await aRes.json();
      const adminVerified = Array.isArray(adminRows) && adminRows.length > 0 && verifyPassword(rawCurrentPassword, adminRows[0].password_hash);
      if (!adminVerified) {
        recordFailedLogin(pwRateKey, 60000);
        return res.status(403).json({ error: 'Current Admin password verification failed.' });
      }

      clearRateLimit(pwRateKey);

      // SEC-04: Prevent login username collisions across roles (exact match)
      const checkUrl = `${SUPABASE_URL}/rest/v1/user_accounts?select=role,username&username=eq.${encodeURIComponent(cleanUsername)}&role=neq.${encodeURIComponent(targetRole)}`;
      const cRes = await fetch(checkUrl, {
        method: 'GET',
        headers: dbHeaders()
      });
      if (!cRes.ok) {
        const errText = await cRes.text().catch(() => '');
        console.error('[Auth] Username collision check failed:', cRes.status, errText);
        return res.status(500).json({ error: 'Failed to validate username availability' });
      }
      const collisions = await cRes.json();
      if (Array.isArray(collisions) && collisions.length > 0) {
        return res.status(409).json({ error: `Username "${cleanUsername}" is already in use by ${collisions[0].role}` });
      }

      const patch = {
        username: cleanUsername
      };
      if (displayName) patch.display_name = String(displayName).trim();

      // Hash new password with bcrypt (minimum 12 characters, never trimmed)
      const hasPassword = password !== undefined && password !== null && String(password).length > 0;
      if (hasPassword) {
        const rawNewPassword = String(password);
        if (rawNewPassword.length < 12) {
          return res.status(400).json({ error: 'Password must be at least 12 characters.' });
        }
        patch.password_hash = bcrypt.hashSync(rawNewPassword, 12);
      }

      const updateUrl = `${SUPABASE_URL}/rest/v1/user_accounts?role=eq.${encodeURIComponent(targetRole)}`;
      const uRes = await fetch(updateUrl, {
        method: 'PATCH',
        headers: dbHeaders({
          'Content-Type': 'application/json',
          'Prefer': 'return=representation'
        }),
        body: JSON.stringify(patch)
      });

      if (!uRes.ok) {
        const errText = await uRes.text().catch(() => '');
        console.error('[Auth] Failed to update credentials in database:', uRes.status, errText);
        return res.status(500).json({ error: 'Failed to update credentials in database' });
      }

      const updatedRows = await uRes.json();
      if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
        return res.status(404).json({ error: `Account with role ${targetRole} not found` });
      }

      const updated = updatedRows[0];
      return res.status(200).json({
        success: true,
        user: {
          role: updated.role,
          username: updated.username,
          displayName: updated.display_name
        }
      });
    } catch (err) {
      console.error('[Auth] PUT internal error:', err);
      return res.status(500).json({ error: 'Failed to update user account' });
    }
  }

  // 4. DELETE /api/auth (Session Logout acknowledgement)
  if (req.method === 'DELETE') {
    return res.status(200).json({ message: 'Session logged out successfully' });
  }

  return res.status(405).json({ error: `Method ${req.method} not allowed` });
};

module.exports.verifyPassword = verifyPassword;
