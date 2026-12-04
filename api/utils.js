const crypto = require('crypto');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';

function dbHeaders(extra = {}) {
  const h = { apikey: SUPABASE_KEY, ...extra };
  if (!String(SUPABASE_KEY).startsWith('sb_')) {
    h.Authorization = `Bearer ${SUPABASE_KEY}`;
  }
  return h;
}

function requireDb(res) {
  if (SUPABASE_URL && SUPABASE_KEY) return true;
  res.status(503).json({ error: 'Server database credentials are not configured' });
  return false;
}

const JWT_FROM_ENV = !!process.env.JWT_SECRET;
if (!JWT_FROM_ENV) {
  console.warn('[Security Warning] process.env.JWT_SECRET is not configured! Using ephemeral per-process secret.');
}
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(48).toString('hex');

const VALID_ROLES = ['ADMIN', 'SUPERVISOR', 'OPERATOR'];

function setCorsHeaders(res) {
  if (process.env.ALLOWED_ORIGIN) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function getClientIp(req) {
  const headers = (req && req.headers) || {};
  if (process.env.VERCEL) {
    const vercelIp = headers['x-vercel-forwarded-for'];
    if (vercelIp) return String(vercelIp).split(',')[0].trim();
    const forwarded = headers['x-forwarded-for'];
    if (forwarded) return String(forwarded).split(',')[0].trim();
    return (req && req.socket && req.socket.remoteAddress) || '0.0.0.0';
  }
  if (process.env.TRUST_PROXY === '1') {
    const forwarded = headers['x-forwarded-for'];
    if (forwarded) return String(forwarded).split(',')[0].trim();
    const realIp = headers['x-real-ip'];
    if (realIp) return String(realIp).trim();
  }
  return (req && req.socket && req.socket.remoteAddress) || '127.0.0.1';
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex');
}

function generateToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + (8 * 60 * 60); // 8 hours
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const signature = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  try {
    const parsedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    if (!parsedHeader || parsedHeader.alg !== 'HS256') return null;
  } catch (e) {
    return null;
  }
  const expectedSig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload || typeof payload !== 'object') return null;
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    if (!VALID_ROLES.includes(String(payload.role || '').toUpperCase())) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

function requireAuth(req, res, allowedRoles = null) {
  const headers = req.headers || {};
  const authHeader = headers.authorization || headers.Authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader.trim();
  const user = verifyToken(token);

  if (!user) {
    res.status(401).json({ error: 'Unauthenticated: Valid session token required' });
    return null;
  }

  if (allowedRoles && Array.isArray(allowedRoles) && allowedRoles.length > 0) {
    const roleUpper = (user.role || '').toUpperCase();
    const hasRole = allowedRoles.some(r => r.toUpperCase() === roleUpper);
    if (!hasRole) {
      res.status(403).json({ error: `Unauthorized: Role '${user.role}' lacks permission for this operation` });
      return null;
    }
  }

  return user;
}

// In-Memory Rate Limiting for Login / Sensitive Operations
const loginAttempts = new Map();

function checkRateLimit(identifier, maxAttempts = 5, windowMs = 60000) {
  const now = Date.now();
  const record = loginAttempts.get(identifier);
  if (!record) return { allowed: true, remaining: maxAttempts };

  if (now - record.startTime > windowMs) {
    loginAttempts.delete(identifier);
    return { allowed: true, remaining: maxAttempts };
  }

  if (record.count >= maxAttempts) {
    const retryAfter = Math.ceil((record.startTime + windowMs - now) / 1000);
    return { allowed: false, retryAfter };
  }

  return { allowed: true, remaining: maxAttempts - record.count };
}

function recordFailedLogin(identifier, windowMs = 60000) {
  const now = Date.now();
  const record = loginAttempts.get(identifier);
  if (!record || (now - record.startTime > windowMs)) {
    loginAttempts.set(identifier, { count: 1, startTime: now });
  } else {
    record.count++;
  }
}

function clearRateLimit(identifier) {
  loginAttempts.delete(identifier);
}

// ----------------------------------------------------------------------------
// Plant Timezone, Shift, Calendar & Canonical Area Helpers
// ----------------------------------------------------------------------------
const PLANT_TIMEZONE = process.env.PLANT_TIMEZONE || 'Asia/Kolkata';

function getPlantTodayParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: PLANT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    isoDate: `${map.year}-${map.month}-${map.day}`,
    yearMonth: `${map.year}-${map.month}`
  };
}

function isRealCalendarDate(iso) {
  const clean = String(iso || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return false;
  const [y, m, d] = clean.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === m && dt.getUTCDate() === d;
}

function calcUtcDaysInclusive(startIso, endIso) {
  const [sy, sm, sd] = String(startIso || '').trim().split('-').map(Number);
  const [ey, em, ed] = String(endIso || '').trim().split('-').map(Number);
  if (!sy || !sm || !sd || !ey || !em || !ed) return 1;
  const sUtc = Date.UTC(sy, sm - 1, sd);
  const eUtc = Date.UTC(ey, em - 1, ed);
  return Math.max(1, Math.round((eUtc - sUtc) / 86400000) + 1);
}

function getShiftFromTime(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || '').trim());
  if (!m) return '';
  const mins = Number(m[1]) * 60 + Number(m[2]);
  if (mins >= 420 && mins < 900) return 'Shift A (07:00 - 15:00)';
  if (mins >= 900 && mins < 1380) return 'Shift B (15:00 - 23:00)';
  return 'Shift C (23:00 - 07:00)';
}

// ----------------------------------------------------------------------------
// Canonical Area Normalization & Database Schema Mappers
// ----------------------------------------------------------------------------
const CANONICAL_AREAS = [
  'Plant 1', 'Plant 2', 'Plant 3', 'Plant 4',
  '4Roll shed', 'Mixing Shed', 'FID', 'IT infra'
];
const CANONICAL_AREA_MAP = new Map(
  CANONICAL_AREAS.map(a => [a.replace(/[-\s_]+/g, '').toLowerCase(), a])
);

function normalizeAreaName(areaStr) {
  const raw = String(areaStr || '').trim();
  if (!raw || raw.toUpperCase() === 'ALL') return raw;
  return raw
    .split(',')
    .map(part => {
      const p = part.trim();
      const key = p.replace(/[-\s_]+/g, '').toLowerCase();
      return CANONICAL_AREA_MAP.get(key) || p;
    })
    .filter(Boolean)
    .join(', ');
}

function recordMatchesArea(recordArea, targetArea) {
  const targetRaw = String(targetArea || '').trim();
  if (!targetRaw || targetRaw.toUpperCase() === 'ALL') return true;
  const raw = String(recordArea || '').trim();
  if (!raw) return false;
  if (raw.toUpperCase() === 'ALL') return true;
  const normTarget = normalizeAreaName(targetRaw).toLowerCase();
  return raw
    .split(',')
    .map(part => normalizeAreaName(part.trim()).toLowerCase())
    .some(token => token === normTarget);
}

function isMissingColumnError(errText) {
  const s = String(errText || '');
  return s.includes('PGRST204') || s.includes('Could not find') || s.includes('does not exist');
}

function mapRowToRecord(row) {
  if (!row) return null;
  const dtMin = parseInt(row.downtime_minutes, 10) || 0;
  const aff = parseInt(row.affected_machines, 10) || 1;
  const tot = parseInt(row.total_downtime_minutes, 10) || (dtMin * aff);
  const recDate = row.date || getPlantTodayParts().isoDate;
  const resp = row.responsible_person || 'Pardhu';

  return {
    id: String(row.id),
    date: recDate,
    issueDate: recDate,
    issueTime: row.issue_time || '',
    closedTime: row.closed_time || '',
    shift: row.shift || getShiftFromTime(row.issue_time) || 'Shift A (07:00 - 15:00)',
    nature: row.nature || 'MES',
    area: normalizeAreaName(row.area || 'Plant 1'),
    process: row.process || 'General',
    machineNo: row.machine_no || 'GEN_001',
    machineType: row.machine_no || '',
    isCritical: (row.is_critical === 'Yes' || row.is_critical === true) ? 'Yes' : 'No',
    downtimeMinutes: dtMin,
    affectedMachines: aff,
    totalDowntimeMinutes: tot,
    category: row.category || 'Other',
    issueDetails: row.issue_details || '',
    actionPlan: row.action_plan || '',
    responsibility: row.responsibility || 'ATC',
    closedDate: row.closed_date || (row.status === 'Completed' || row.status === 'Closed' ? recDate : ''),
    solvedBy: resp,
    responsiblePerson: resp,
    status: row.status || 'Open',
    remarks: row.remarks || '',
    createdBy: row.created_by || 'System',
    createdByName: row.created_by_name || row.created_by || 'System',
    updatedBy: row.updated_by || 'System',
    actorName: row.actor_name || row.updated_by || 'System',
    createdAt: row.created_at || new Date().toISOString(),
    updatedAt: row.updated_at || new Date().toISOString()
  };
}

function mapRecordToRow(record, includeExtended = false) {
  if (!record) return null;
  const dtMin = parseInt(record.downtimeMinutes, 10) || 0;
  const aff = parseInt(record.affectedMachines !== undefined ? record.affectedMachines : 1, 10) || 1;
  const tot = parseInt(record.totalDowntimeMinutes, 10) || (dtMin * aff);
  const recDate = (record.issueDate || record.date || getPlantTodayParts().isoDate).toString().trim();
  const resp = (record.solvedBy || record.responsiblePerson || 'Pardhu').toString().trim();

  const isClosed = String(record.status || '').toLowerCase() === 'completed' || String(record.status || '').toLowerCase() === 'closed';
  const closedDateVal = isClosed ? (record.closedDate ? String(record.closedDate).trim() : recDate) : null;
  const issueTimeVal = record.issueTime || record.issue_time || '';

  const baseRow = {
    id: String(record.id),
    date: recDate,
    nature: record.nature || 'MES',
    area: normalizeAreaName(record.area || 'Plant 1'),
    process: record.process || 'General',
    machine_no: record.machineNo || record.machine_no || 'GEN_001',
    is_critical: (record.isCritical === 'Yes' || record.isCritical === true) ? 'Yes' : 'No',
    downtime_minutes: dtMin,
    affected_machines: aff,
    total_downtime_minutes: tot,
    category: record.category || 'Other',
    issue_details: record.issueDetails || record.issue_details || '',
    action_plan: record.actionPlan || record.action_plan || '',
    responsibility: record.responsibility || 'ATC',
    closed_date: closedDateVal,
    responsible_person: resp,
    status: record.status || 'Open',
    remarks: record.remarks || ''
  };

  if (includeExtended) {
    baseRow.issue_time = issueTimeVal;
    baseRow.closed_time = isClosed ? (record.closedTime || record.closed_time || '') : '';
    baseRow.shift = record.shift || getShiftFromTime(issueTimeVal) || '';
    if (record.createdBy || record.created_by) baseRow.created_by = record.createdBy || record.created_by;
    if (record.createdByName || record.created_by_name) baseRow.created_by_name = record.createdByName || record.created_by_name;
    if (record.updatedBy || record.updated_by) baseRow.updated_by = record.updatedBy || record.updated_by;
    if (record.actorName || record.actor_name) baseRow.actor_name = record.actorName || record.actor_name;
  }

  return baseRow;
}

// ----------------------------------------------------------------------------
// Formula & String Sanitization
// ----------------------------------------------------------------------------
function sanitizeFormula(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  // Protect against spreadsheet formula injection (=, +, -, @, \t, \r, \n)
  if (/^[=+\-@\t\r\n]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ----------------------------------------------------------------------------
// Authoritative Availability Calculation (MATH-01: Zero Downtime = 100.0%)
// ----------------------------------------------------------------------------
function calculateAuthoritativeAvailability(operatingMinutes, downtimeMinutes, hasOperatingData) {
  if (!hasOperatingData || !operatingMinutes || operatingMinutes <= 0) {
    return {
      availabilityPct: null,
      display: 'N/A',
      status: 'No Data'
    };
  }

  const dt = Math.max(0, Number(downtimeMinutes) || 0);
  const op = Math.max(0, Number(operatingMinutes) || 0);

  // MATH-01: When downtime is zero with operating data, availability is 100.0% Optimal
  if (dt === 0) {
    return { availabilityPct: 100.00, display: '100.00%', status: 'Optimal' };
  }

  const uptime = Math.max(0, op - dt);
  const pct = Math.min(100.0, Math.max(0.0, (uptime / op) * 100.0));
  const formatted = pct.toFixed(2);

  let status = 'Optimal';
  if (pct < 95.0) status = 'Critical';
  else if (pct < 99.0) status = 'Warning';

  return {
    availabilityPct: parseFloat(formatted),
    display: `${formatted}%`,
    status
  };
}

// ----------------------------------------------------------------------------
// Authoritative Closure Rate Calculation
// ----------------------------------------------------------------------------
function calculateAuthoritativeClosureRate(records) {
  if (!Array.isArray(records) || records.length === 0) {
    return {
      rate: null,
      display: 'N/A',
      closedCount: 0,
      totalCount: 0
    };
  }

  const validRecords = records.filter(r => r && typeof r.status === 'string');
  if (validRecords.length === 0) {
    return { rate: null, display: 'N/A', closedCount: 0, totalCount: 0 };
  }

  const closedCount = validRecords.filter(r => {
    const s = r.status.trim().toLowerCase();
    return s === 'completed' || s === 'closed';
  }).length;

  const rate = Math.round((closedCount / validRecords.length) * 100);
  return {
    rate,
    display: `${rate}%`,
    closedCount,
    totalCount: validRecords.length
  };
}

// ----------------------------------------------------------------------------
// Authoritative MTTR Calculation
// ----------------------------------------------------------------------------
function calculateAuthoritativeMTTR(records) {
  if (!Array.isArray(records) || records.length === 0) {
    return {
      mttrMinutes: null,
      display: 'N/A'
    };
  }

  const closedRecords = records.filter(r => {
    if (!r || typeof r.status !== 'string') return false;
    const s = r.status.trim().toLowerCase();
    return s === 'completed' || s === 'closed';
  });

  if (closedRecords.length === 0) {
    return { mttrMinutes: null, display: 'N/A' };
  }

  const totalClosedDowntime = closedRecords.reduce((acc, r) => acc + (parseInt(r.downtimeMinutes, 10) || 0), 0);
  const mttr = Math.round(totalClosedDowntime / closedRecords.length);

  return {
    mttrMinutes: mttr,
    display: `${mttr} min`
  };
}

// ----------------------------------------------------------------------------
// Comprehensive Server-Side Incident Validation
// ----------------------------------------------------------------------------
function validateIncident(data) {
  const errors = [];

  if (!data || typeof data !== 'object') {
    return { isValid: false, errors: ['Request body must be a valid JSON object'] };
  }

  // Incident ID format & reserved ID guard
  if (data.id !== undefined && data.id !== null && String(data.id).trim() !== '') {
    const idStr = String(data.id).trim();
    if (idStr.toUpperCase() === 'SYS_CONFIG_MASTER_DATA') {
      errors.push('Reserved ID.');
    } else if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(idStr)) {
      errors.push('Incident ID contains invalid characters or exceeds 64 characters.');
    }
  }

  // Length caps on text fields
  const longTextFields = [
    { field: 'issueDetails', name: 'Issue Details', max: 5000 },
    { field: 'actionPlan', name: 'Action Plan', max: 5000 },
    { field: 'remarks', name: 'Remarks', max: 5000 }
  ];
  longTextFields.forEach(({ field, name, max }) => {
    if (data[field] !== undefined && data[field] !== null && String(data[field]).length > max) {
      errors.push(`${name} exceeds maximum length of ${max} characters.`);
    }
  });

  const shortTextFields = [
    { field: 'area', name: 'Area / Plant', max: 500 },
    { field: 'machineNo', name: 'Machine Code', max: 500 },
    { field: 'nature', name: 'Nature of Issue', max: 500 },
    { field: 'category', name: 'Category', max: 500 },
    { field: 'solvedBy', name: 'Responsible Person', max: 500 },
    { field: 'process', name: 'Process', max: 500 },
    { field: 'responsibility', name: 'Responsibility', max: 500 }
  ];
  shortTextFields.forEach(({ field, name, max }) => {
    if (data[field] !== undefined && data[field] !== null && String(data[field]).length > max) {
      errors.push(`${name} exceeds maximum length of ${max} characters.`);
    }
  });

  // Required string fields (cannot be whitespace-only)
  const requiredFields = [
    { field: 'issueDate', name: 'Issue Date' },
    { field: 'area', name: 'Area / Plant' },
    { field: 'machineNo', name: 'Machine Code' },
    { field: 'nature', name: 'Nature of Issue' },
    { field: 'category', name: 'Category' },
    { field: 'status', name: 'Status' },
    { field: 'solvedBy', name: 'Responsible Person' }
  ];

  requiredFields.forEach(({ field, name }) => {
    const val = data[field];
    if (val === undefined || val === null || String(val).trim() === '') {
      errors.push(`${name} is required and cannot be empty.`);
    }
  });

  // Date format & real calendar check
  const issueDateClean = data.issueDate ? String(data.issueDate).trim() : '';
  if (issueDateClean) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDateClean)) {
      errors.push('Issue Date must be in YYYY-MM-DD format.');
    } else if (!isRealCalendarDate(issueDateClean)) {
      errors.push('Issue Date is not a valid calendar date.');
    }
  }

  // Optional 24-hour time checks
  const hhmmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  const issueTimeClean = data.issueTime ? String(data.issueTime).trim() : '';
  const closedTimeClean = data.closedTime ? String(data.closedTime).trim() : '';
  if (issueTimeClean && !hhmmRe.test(issueTimeClean)) {
    errors.push('Issue Time must be in HH:MM (24-hour) format.');
  }

  // Downtime minutes validation (strictly positive, non-negative, non-zero)
  const dt = parseInt(data.downtimeMinutes, 10);
  if (isNaN(dt) || dt <= 0) {
    errors.push('Downtime minutes must be a positive integer greater than 0.');
  } else if (dt > 100000) {
    errors.push('Downtime minutes exceeds realistic operational bounds (max 100,000).');
  }

  // Affected machines validation
  const affected = parseInt(data.affectedMachines !== undefined ? data.affectedMachines : 1, 10);
  if (isNaN(affected) || affected < 1) {
    errors.push('Affected machines count must be an integer of at least 1.');
  } else if (affected > 1000) {
    errors.push('Affected machines count exceeds realistic plant capacity.');
  }

  // Status-specific validation
  const statusClean = String(data.status || '').trim();
  const validStatuses = ['Open', 'Completed', 'Closed', 'In Progress'];
  if (statusClean && !validStatuses.some(vs => vs.toLowerCase() === statusClean.toLowerCase())) {
    errors.push(`Status must be one of: ${validStatuses.join(', ')}.`);
  }

  const isClosed = statusClean.toLowerCase() === 'completed' || statusClean.toLowerCase() === 'closed';
  const closedDateClean = data.closedDate ? String(data.closedDate).trim() : '';

  if (isClosed) {
    if (closedTimeClean && !hhmmRe.test(closedTimeClean)) {
      errors.push('Closed Time must be in HH:MM (24-hour) format.');
    }
    if (!closedDateClean) {
      errors.push('Closed Date is required when status is Completed or Closed.');
    } else {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(closedDateClean)) {
        errors.push('Closed Date must be in YYYY-MM-DD format.');
      } else if (!isRealCalendarDate(closedDateClean)) {
        errors.push('Closed Date is not a valid calendar date.');
      } else if (issueDateClean && isRealCalendarDate(issueDateClean) && closedDateClean < issueDateClean) {
        errors.push(`Closed Date (${closedDateClean}) cannot be earlier than Issue Date (${data.issueDate}).`);
      } else if (
        issueDateClean &&
        isRealCalendarDate(issueDateClean) &&
        hhmmRe.test(issueTimeClean) &&
        hhmmRe.test(closedTimeClean)
      ) {
        const spanMins = Math.round(
          (Date.parse(`${closedDateClean}T${closedTimeClean}:00Z`) - Date.parse(`${issueDateClean}T${issueTimeClean}:00Z`)) / 60000
        );
        if (spanMins <= 0) {
          errors.push('Closed Date/Time must be strictly after Issue Date/Time (for overnight Shift C, advance Closed Date by +1 day).');
        } else if (!isNaN(dt) && dt > spanMins) {
          errors.push(`Downtime minutes (${dt}) cannot exceed elapsed time between Issue Date/Time and Closed Date/Time (${spanMins} min).`);
        }
      }
    }
  }

  return {
    isValid: errors.length === 0,
    errors,
    cleaned: {
      ...data,
      downtimeMinutes: dt,
      affectedMachines: affected,
      totalDowntimeMinutes: dt * affected,
      closedDate: isClosed ? closedDateClean : '',
      closedTime: isClosed ? closedTimeClean : ''
    }
  };
}

module.exports = {
  SUPABASE_URL,
  SUPABASE_KEY,
  SUPABASE_ANON_KEY,
  PLANT_TIMEZONE,
  JWT_FROM_ENV,
  dbHeaders,
  requireDb,
  setCorsHeaders,
  getClientIp,
  sha256,
  generateToken,
  verifyToken,
  requireAuth,
  checkRateLimit,
  recordFailedLogin,
  clearRateLimit,
  getPlantTodayParts,
  isRealCalendarDate,
  calcUtcDaysInclusive,
  getShiftFromTime,
  mapRowToRecord,
  mapRecordToRow,
  normalizeAreaName,
  recordMatchesArea,
  isMissingColumnError,
  sanitizeFormula,
  escapeHtml,
  calculateAuthoritativeAvailability,
  calculateAuthoritativeClosureRate,
  calculateAuthoritativeMTTR,
  validateIncident
};
