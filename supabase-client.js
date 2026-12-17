// ============================================================================
// YOKOHAMA MES PORTAL - SECURE API CLIENT DATA LAYER (v3.6)
// Production Hardened: Supabase Auth + HttpOnly Secure Cookies, Zero JS Tokens
// ============================================================================

// ----------------------------------------------------------------------------
// Runtime Environment Detection (Local Dev vs Vercel Cloud Production)
// ----------------------------------------------------------------------------
function getRuntimeEnvironment() {
  if (typeof window === 'undefined') return { isLocal: false, isOnline: true, name: 'server' };
  const host = window.location.hostname || '';
  const proto = window.location.protocol || '';
  const isLocal = host === 'localhost' ||
                  host === '127.0.0.1' ||
                  host === '0.0.0.0' ||
                  proto === 'file:' ||
                  typeof window.__TAURI__ !== 'undefined';
  const isOnline = proto === 'http:' || proto === 'https:';
  return {
    isLocal: isLocal,
    isOnline: isOnline,
    name: isLocal ? 'local' : 'vercel-cloud',
    label: isLocal ? `Local Dev (${window.location.port || '8080'})` : 'Vercel Cloud (Live)',
    host: host
  };
}
window.getRuntimeEnvironment = getRuntimeEnvironment;
window.isLocalEnvironment = function() { return getRuntimeEnvironment().isLocal; };

// Session tokens are held exclusively in HttpOnly cookies — never readable by JS
function getSessionToken() {
  return '';
}

function setSessionToken() {
  if (typeof window === 'undefined') return;
  try { window.localStorage?.removeItem('YOKOHAMA_SESSION_TOKEN'); } catch (e) {}
  try { window.sessionStorage?.removeItem('YOKOHAMA_SESSION_TOKEN'); } catch (e) {}
}

// ----------------------------------------------------------------------------
// 1. Authenticate user strictly via Serverless /api/auth (sets HttpOnly cookie)
// ----------------------------------------------------------------------------
async function authenticateUserWithSupabase(username, password) {
  const cleanUsername = (username || '').trim().toLowerCase();
  const rawPassword = password !== undefined && password !== null ? String(password) : '';
  const env = getRuntimeEnvironment();

  if (!env.isOnline) {
    return { user: null, connected: false, error: 'Server authentication requires HTTP/HTTPS origin.' };
  }

  try {
    const res = await fetch('/api/auth', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: cleanUsername, password: rawPassword })
    });

    if (res.status === 429) {
      const errData = await res.json().catch(() => ({}));
      return { user: null, rateLimited: true, retryAfter: errData.retryAfter || 900, error: errData.error };
    }

    if (res.status === 503) {
      const errData = await res.json().catch(() => ({}));
      return { user: null, connected: false, serviceUnavailable: true, error: errData.error || 'Authentication service unavailable' };
    }

    if (res.ok) {
      const data = await res.json();
      if (data && data.user) {
        setSessionToken();
        return { user: data.user, connected: true };
      }
    }

    const errData = await res.json().catch(() => ({}));
    return { user: null, connected: true, error: errData.error || 'Invalid username or password' };
  } catch (err) {
    return { user: null, connected: false, networkError: true };
  }
}
window.authenticateUserWithSupabase = authenticateUserWithSupabase;

async function logoutFromServer() {
  setSessionToken();
  const env = getRuntimeEnvironment();
  if (!env.isOnline) return true;
  try {
    const res = await fetch('/api/auth', {
      method: 'DELETE',
      credentials: 'same-origin'
    });
    return res.ok;
  } catch (e) {
    return false;
  }
}
window.logoutFromServer = logoutFromServer;

// ----------------------------------------------------------------------------
// 2. Fetch all incidents (Authenticated via HttpOnly Cookie)
// ----------------------------------------------------------------------------
async function fetchCloudIncidents() {
  const env = getRuntimeEnvironment();

  if (env.isOnline) {
    try {
      const res = await fetch('/api/incidents', {
        method: 'GET',
        credentials: 'same-origin'
      });
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data.data) ? data.data : (Array.isArray(data.records) ? data.records : []);
        return list.filter(r => r && r.id !== 'SYS_CONFIG_MASTER_DATA');
      }
    } catch (e) {
      console.warn('[Data] Cloud fetch failed:', e);
    }
  }

  return null;
}
window.fetchCloudIncidents = fetchCloudIncidents;

function emitClientAuthExpired() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('yokohama:session-expired'));
  }
}

async function emitIncidentRejected(res, record) {
  const errData = await res.json().catch(() => ({}));
  const msg = (Array.isArray(errData.validationErrors) && errData.validationErrors.length > 0)
    ? errData.validationErrors.join(' ')
    : (errData.error || `Server rejected incident (HTTP ${res.status}).`);
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('yokohama:incident-rejected', {
      detail: {
        id: record && record.id ? record.id : null,
        status: res.status,
        error: msg,
        code: errData.code || null,
        conflict: errData.code === 'STALE_RECORD',
        serverUpdatedAt: errData.serverUpdatedAt || null,
        existingId: errData.existingId || null
      }
    }));
  }
}

// ----------------------------------------------------------------------------
// 3. Upsert / Update a single incident via /api/incidents
// ----------------------------------------------------------------------------
async function upsertCloudIncident(record) {
  const env = getRuntimeEnvironment();
  if (env.isOnline) {
    try {
      const res = await fetch('/api/incidents', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record)
      });
      if (res.ok) {
        try {
          const saved = await res.json();
          if (saved && saved.data && saved.data.id && record && typeof record === 'object') {
            record.id = saved.data.id;
          }
        } catch (e) {}
        return true;
      }
      if (res.status === 401) {
        emitClientAuthExpired();
        return false;
      }
      if (res.status === 400 || res.status === 409) {
        await emitIncidentRejected(res, record);
        return true; // Do not queue permanent validation/duplicate rejections
      }
    } catch (e) {}
  }
  return false;
}

async function updateCloudIncidentRecord(record) {
  if (!record || !record.id) return false;
  const env = getRuntimeEnvironment();
  if (env.isOnline) {
    try {
      const res = await fetch(`/api/incidents?id=${encodeURIComponent(record.id)}`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record)
      });
      if (res.ok) {
        try {
          const saved = await res.json();
          if (saved && saved.data && saved.data.updatedAt && record && typeof record === 'object') {
            record.updatedAt = saved.data.updatedAt;
          }
        } catch (e) {}
        return true;
      }
      if (res.status === 401) {
        emitClientAuthExpired();
        return false;
      }
      if (res.status === 400 || res.status === 403 || res.status === 404 || res.status === 409) {
        await emitIncidentRejected(res, record);
        return true;
      }
    } catch (e) {}
  }
  return false;
}
async function insertCloudIncident(record) {
  return await upsertCloudIncident(record);
}

async function updateCloudIncident(record) {
  return await updateCloudIncidentRecord(record);
}

window.upsertCloudIncident = upsertCloudIncident;
window.insertCloudIncident = insertCloudIncident;
window.updateCloudIncident = updateCloudIncident;

// ----------------------------------------------------------------------------
// 4. Bulk upsert / replace incidents (chunked at 500 rows to stay under Vercel 4.5MB payload limit)
// ----------------------------------------------------------------------------
async function bulkUpsertCloudIncidents(records, mode = 'append') {
  if (!Array.isArray(records) || records.length === 0) return false;
  const env = getRuntimeEnvironment();

  if (env.isOnline) {
    try {
      const CHUNK_SIZE = 500;
      for (let i = 0; i < records.length; i += CHUNK_SIZE) {
        const chunk = records.slice(i, i + CHUNK_SIZE);
        const chunkMode = (i === 0) ? mode : 'append';
        const res = await fetch('/api/incidents', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ records: chunk, mode: chunkMode })
        });
        if (res.status === 401) {
          emitClientAuthExpired();
          return false;
        }
        if (!res.ok) return false;
      }
      return true;
    } catch (e) {}
  }
  return false;
}
window.bulkUpsertCloudIncidents = bulkUpsertCloudIncidents;

// ----------------------------------------------------------------------------
// 5. Delete incident from Cloud (Admin Only)
// ----------------------------------------------------------------------------
async function deleteCloudIncident(id) {
  if (!id || id === 'SYS_CONFIG_MASTER_DATA') return false;
  const env = getRuntimeEnvironment();

  if (env.isOnline) {
    try {
      const res = await fetch(`/api/incidents?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'same-origin'
      });
      if (res.ok) {
        try {
          const saved = await res.json();
          if (saved && saved.data && saved.data.updatedAt && record && typeof record === 'object') {
            record.updatedAt = saved.data.updatedAt;
          }
        } catch (e) {}
        return true;
      }
      if (res.status === 401) {
        emitClientAuthExpired();
        return false;
      }
      if (res.status === 400 || res.status === 403 || res.status === 404) {
        return true; // Do not perpetually re-queue forbidden or already-deleted records
      }
    } catch (e) {}
  }
  return false;
}
window.deleteCloudIncident = deleteCloudIncident;

// ----------------------------------------------------------------------------
// 6. Clear All Incidents (Strict Confirmation Phrase Required - Admin Only)
// ----------------------------------------------------------------------------
async function clearAllCloudIncidents(confirmPhrase = '') {
  const env = getRuntimeEnvironment();
  const phrase = confirmPhrase || 'CONFIRM RESET';
  let apiSuccess = false;

  if (env.isOnline) {
    try {
      const res = await fetch(`/api/incidents?action=clear_all&confirmPhrase=${encodeURIComponent(phrase)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'clear_all',
          confirmPhrase: phrase
        })
      });
      if (res.ok) apiSuccess = true;
    } catch (e) {
      console.warn('Clear all incidents warning:', e);
    }
  }

  return apiSuccess;
}
window.clearAllCloudIncidents = clearAllCloudIncidents;

// ----------------------------------------------------------------------------
// 6b. Master Data Synchronization via /api/master-data
// ----------------------------------------------------------------------------
async function fetchCloudMasterData() {
  const env = getRuntimeEnvironment();

  if (env.isOnline) {
    try {
      const res = await fetch('/api/master-data', {
        method: 'GET',
        credentials: 'same-origin'
      });
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data === 'object' && (data.areas || data.machines || data.categories)) {
          return data;
        }
      }
    } catch (e) {
      console.warn('[MasterData] Cloud fetch failed:', e);
    }
  }
  return null;
}
window.fetchCloudMasterData = fetchCloudMasterData;

async function saveCloudMasterData(masterConfig) {
  if (!masterConfig || typeof masterConfig !== 'object') return false;
  const env = getRuntimeEnvironment();

  if (env.isOnline) {
    try {
      const res = await fetch('/api/master-data', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(masterConfig)
      });
      if (res.ok) {
        try {
          const saved = await res.json();
          if (saved && saved.data && saved.data.updatedAt && record && typeof record === 'object') {
            record.updatedAt = saved.data.updatedAt;
          }
        } catch (e) {}
        return true;
      }
    } catch (e) {
      console.warn('[MasterData] Cloud save failed:', e);
    }
  }
  return false;
}
window.saveCloudMasterData = saveCloudMasterData;

// ----------------------------------------------------------------------------
// 7. Update User Account Credentials (Admin Only via /api/auth)
// ----------------------------------------------------------------------------
async function updateCloudUserAccount(role, username, displayName, password, currentPassword) {
  const env = getRuntimeEnvironment();
  if (env.isOnline) {
    try {
      const res = await fetch('/api/auth', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, username, displayName, password, currentPassword })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        return { success: true, updated: data.user };
      }
      return { success: false, error: data.error || 'Server rejected credential update' };
    } catch (e) {
      return { success: false, error: 'Server unavailable. Credentials not updated.' };
    }
  }

  return { success: false, error: 'Server unavailable. Credentials not updated.' };
}
window.updateCloudUserAccount = updateCloudUserAccount;

// ----------------------------------------------------------------------------
// 8. Offline Mutation Queue & Network Reconnection Sync (SYNC-05)
// ----------------------------------------------------------------------------
const MUTATION_QUEUE_KEY = 'YOKOHAMA_PENDING_MUTATIONS';

function getPendingMutationQueue() {
  try {
    return JSON.parse(localStorage.getItem(MUTATION_QUEUE_KEY) || '[]');
  } catch (e) {
    return [];
  }
}

function queueMutation(type, payload) {
  const queue = getPendingMutationQueue();
  queue.push({
    id: 'mut_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
    type,
    payload,
    timestamp: new Date().toISOString()
  });
  localStorage.setItem(MUTATION_QUEUE_KEY, JSON.stringify(queue));
  updateSyncStatusBadge();
}

async function flushMutationQueue() {
  const queue = getPendingMutationQueue();
  if (!queue || queue.length === 0) return;

  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  const remaining = [];
  for (const item of queue) {
    try {
      if (item.type === 'INSERT_INCIDENT') {
        const ok = await insertCloudIncident(item.payload);
        if (!ok) remaining.push(item);
      } else if (item.type === 'UPDATE_INCIDENT') {
        const ok = await updateCloudIncident(item.payload);
        if (!ok) remaining.push(item);
      } else if (item.type === 'DELETE_INCIDENT') {
        const ok = await deleteCloudIncident(item.payload.id);
        if (!ok) remaining.push(item);
      }
    } catch (e) {
      remaining.push(item);
    }
  }
  localStorage.setItem(MUTATION_QUEUE_KEY, JSON.stringify(remaining));
  updateSyncStatusBadge();
}

function updateSyncStatusBadge() {
  if (typeof document === 'undefined') return;
  const count = getPendingMutationQueue().length;
  const badge = document.getElementById('offlineSyncBadge');
  if (badge) {
    if (count > 0) {
      badge.classList.remove('hidden');
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400 animate-ping"></span><span>${count} Pending Sync</span>`;
    } else {
      badge.classList.add('hidden');
    }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    console.log('[Sync] Network reconnected. Flushing mutation queue...');
    flushMutationQueue();
  });
  window.getPendingMutationQueue = getPendingMutationQueue;
  window.queueMutation = queueMutation;
  window.flushMutationQueue = flushMutationQueue;
  window.updateSyncStatusBadge = updateSyncStatusBadge;
}

// Deprecated: Never expose user accounts or password hashes to the client
window.fetchCloudUserAccounts = async function() {
  return null;
};

// ----------------------------------------------------------------------------
// Server-Mediated Database & System Health Diagnostic (Master Settings)
// ----------------------------------------------------------------------------
async function runDatabaseHealthAudit() {
  const checkedAt = new Date().toISOString();
  const env = getRuntimeEnvironment();
  const pendingQueue = getPendingMutationQueue();

  const report = {
    checkedAt,
    environment: env.label,
    isOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
    connected: false,
    latencyMs: 0,
    cloudIncidentCount: null,
    cloudOpenCount: 0,
    cloudCompletedCount: 0,
    masterRowPresent: false,
    cloudMasterStats: null,
    extendedSchemaActive: false,
    userAccountsCount: null,
    anonAccessBlocked: null,
    pendingQueueCount: pendingQueue.length,
    error: null
  };

  if (!env.isOnline) {
    report.error = 'Server connection required';
    return report;
  }

  const t0 = Date.now();
  try {
    const res = await fetch('/api/health', {
      method: 'GET',
      credentials: 'same-origin'
    });
    const elapsed = Date.now() - t0;
    if (!res.ok) {
      report.latencyMs = elapsed;
      report.error = `HTTP ${res.status}`;
      return report;
    }
    const data = await res.json();
    report.checkedAt = data.checkedAt || checkedAt;
    report.connected = !!data.connected;
    report.latencyMs = typeof data.latencyMs === 'number' ? data.latencyMs : elapsed;
    report.cloudIncidentCount = data.cloudIncidentCount ?? null;
    report.cloudOpenCount = data.cloudOpenCount || 0;
    report.cloudCompletedCount = data.cloudCompletedCount || 0;
    report.masterRowPresent = !!data.masterRowPresent;
    report.cloudMasterStats = data.cloudMasterStats || null;
    report.extendedSchemaActive = !!data.extendedSchemaActive;
    report.userAccountsCount = data.userAccountsCount ?? null;
    report.anonAccessBlocked = data.anonAccessBlocked !== undefined ? data.anonAccessBlocked : null;
    report.error = data.error || null;
    return report;
  } catch (err) {
    report.latencyMs = Date.now() - t0;
    report.error = err.message || 'Network unreachable';
    return report;
  }
}
window.runDatabaseHealthAudit = runDatabaseHealthAudit;

async function checkSupabaseConnection() {
  const audit = await runDatabaseHealthAudit();
  return {
    connected: audit.connected,
    latencyMs: audit.latencyMs,
    error: audit.error
  };
}
window.checkSupabaseConnection = checkSupabaseConnection;
