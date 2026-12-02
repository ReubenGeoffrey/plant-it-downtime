const {
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  dbHeaders,
  requireDb,
  setCorsHeaders
} = require('./utils');
const {
  supabaseAdmin,
  requireSessionAuth
} = require('./session');

async function probeAnonBlocked(tableName) {
  const anonHeaders = { apikey: SUPABASE_ANON_KEY };
  if (!String(SUPABASE_ANON_KEY).startsWith('sb_')) {
    anonHeaders.Authorization = `Bearer ${SUPABASE_ANON_KEY}`;
  }
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${tableName}?select=*&limit=1`, {
    method: 'GET',
    headers: anonHeaders
  });
  if (res.status === 401 || res.status === 403 || res.status === 404) {
    return true;
  }
  if (res.ok) {
    const body = await res.json().catch(() => null);
    if (Array.isArray(body) && body.length === 0) {
      return true;
    }
    return false;
  }
  return true;
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }

  const admin = await requireSessionAuth(req, res, ['admin']);
  if (!admin) return;
  if (!requireDb(res)) return;

  const checkedAt = new Date().toISOString();

  try {
    const t0 = Date.now();
    const incRes = await fetch(`${SUPABASE_URL}/rest/v1/incidents?select=id,status&limit=5000`, {
      method: 'GET',
      headers: dbHeaders()
    });
    const latencyMs = Date.now() - t0;

    if (!incRes.ok) {
      const errText = await incRes.text().catch(() => '');
      console.error('[Health] Incidents query failed:', incRes.status, errText);
      return res.status(200).json({
        connected: false,
        checkedAt,
        latencyMs,
        error: 'Database health check failed'
      });
    }

    const rows = await incRes.json();
    const list = Array.isArray(rows) ? rows : [];
    const masterRowPresent = list.some(r => r && r.id === 'SYS_CONFIG_MASTER_DATA');
    const realIncidents = list.filter(r => r && r.id !== 'SYS_CONFIG_MASTER_DATA');
    const cloudIncidentCount = realIncidents.length;
    const cloudOpenCount = realIncidents.filter(r => {
      const s = String(r.status || '').trim().toLowerCase();
      return s === 'open' || s === 'in progress';
    }).length;
    const cloudCompletedCount = realIncidents.filter(r => {
      const s = String(r.status || '').trim().toLowerCase();
      return s === 'completed' || s === 'closed';
    }).length;

    const [extRes, masterRes, authUsersRes, anonProbeRes] = await Promise.allSettled([
      fetch(`${SUPABASE_URL}/rest/v1/incidents?select=id,issue_time,closed_time,shift,created_by,created_by_name,updated_by,actor_name&limit=1`, {
        method: 'GET',
        headers: dbHeaders()
      }),
      fetch(`${SUPABASE_URL}/rest/v1/incidents?id=eq.SYS_CONFIG_MASTER_DATA&select=issue_details&limit=1`, {
        method: 'GET',
        headers: dbHeaders()
      }),
      supabaseAdmin ? supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 50 }) : Promise.resolve(null),
      (async () => {
        if (!SUPABASE_ANON_KEY) return null;
        const [usersBlocked, incBlocked, sessBlocked, lockBlocked] = await Promise.all([
          probeAnonBlocked('user_accounts'),
          probeAnonBlocked('incidents'),
          probeAnonBlocked('auth_sessions'),
          probeAnonBlocked('auth_lockouts')
        ]);
        return Boolean(usersBlocked && incBlocked && sessBlocked && lockBlocked);
      })()
    ]);

    const extendedSchemaActive = extRes.status === 'fulfilled' && extRes.value && extRes.value.ok;

    let cloudMasterStats = null;
    if (masterRes.status === 'fulfilled' && masterRes.value && masterRes.value.ok) {
      try {
        const mRows = await masterRes.value.json();
        if (Array.isArray(mRows) && mRows.length > 0 && mRows[0].issue_details) {
          const md = JSON.parse(mRows[0].issue_details);
          if (md && typeof md === 'object') {
            cloudMasterStats = {
              machines: Array.isArray(md.machines) ? md.machines.length : 0,
              areas: Array.isArray(md.areas) ? md.areas.length : 0,
              natures: Array.isArray(md.natures) ? md.natures.length : 0,
              categories: Array.isArray(md.categories) ? md.categories.length : 0,
              responsibilities: Array.isArray(md.responsibilities) ? md.responsibilities.length : 0,
              technicians: Array.isArray(md.technicians) ? md.technicians.length : 0
            };
          }
        }
      } catch (e) {
        console.error('[Health] Failed to parse master stats:', e);
      }
    }

    let userAccountsCount = null;
    if (authUsersRes.status === 'fulfilled' && authUsersRes.value && authUsersRes.value.data && Array.isArray(authUsersRes.value.data.users)) {
      userAccountsCount = authUsersRes.value.data.users.length;
    }

    let anonAccessBlocked = null;
    if (anonProbeRes.status === 'fulfilled') {
      anonAccessBlocked = anonProbeRes.value;
    }

    return res.status(200).json({
      connected: true,
      checkedAt,
      latencyMs,
      cloudIncidentCount,
      cloudOpenCount,
      cloudCompletedCount,
      masterRowPresent,
      extendedSchemaActive,
      cloudMasterStats,
      userAccountsCount,
      anonAccessBlocked,
      authMode: 'supabase-auth-httponly-cookie'
    });
  } catch (err) {
    console.error('[Health] Internal error:', err);
    return res.status(200).json({
      connected: false,
      checkedAt,
      error: 'Database health check failed'
    });
  }
};
