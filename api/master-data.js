const {
  SUPABASE_URL,
  dbHeaders,
  requireDb,
  setCorsHeaders
} = require('./utils');
const { requireSessionAuth } = require('./session');
const {
  DEFAULT_MACHINES,
  DEFAULT_PROCESSES,
  SAMPLE_IMPORT_RECORDS
} = require('./_plant-defaults');

// Default plant master constants
const DEFAULT_AREAS = [
  "Plant 1", "Plant 2", "Plant 3", "Plant 4",
  "4Roll shed", "Mixing Shed", "FID", "IT infra"
];

const DEFAULT_CATEGORIES = [
  "NSNL", "IPC", "Printer", "Scanner", "Infra", "MES",
  "Hardware / PC", "Network / Switch", "PLC / SCADA", "Other"
];

const DEFAULT_NATURES = ["INFRA", "MES"];

const DEFAULT_RESPONSIBILITIES = ["ATC", "MELSS"];

const DEFAULT_TECHNICIANS = [
  "Bharadwaj", "Jagadeesh", "Srinivas", "Narayana",
  "Pardhu", "Ramesh Kumar", "Karthik V", "MELSS Team", "ATC IT Team"
];

function buildDefaultMasterData() {
  return {
    machines: DEFAULT_MACHINES.map(m => ({ ...m })),
    areas: [...DEFAULT_AREAS],
    processes: [...DEFAULT_PROCESSES],
    categories: [...DEFAULT_CATEGORIES],
    natures: [...DEFAULT_NATURES],
    responsibilities: [...DEFAULT_RESPONSIBILITIES],
    technicians: [...DEFAULT_TECHNICIANS],
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
}

let currentMasterData = buildDefaultMasterData();

function sanitizeStringList(list) {
  if (!Array.isArray(list)) return null;
  const cleaned = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed.length === 0 || trimmed.length > 100) continue;
    cleaned.push(trimmed);
    if (cleaned.length >= 500) break;
  }
  return cleaned;
}

function sanitizeMachinesList(list) {
  if (!Array.isArray(list)) return null;
  const cleaned = [];
  for (const m of list) {
    if (!m || typeof m !== 'object' || typeof m.code !== 'string') continue;
    const code = m.code.trim();
    if (code.length === 0 || code.length > 64) continue;
    const name = typeof m.name === 'string' ? m.name.trim().slice(0, 200) : '';
    const area = typeof m.area === 'string' ? m.area.trim().slice(0, 200) : '';
    const process = typeof m.process === 'string' ? m.process.trim().slice(0, 200) : '';
    const critical = typeof m.critical === 'boolean'
      ? m.critical
      : (String(m.critical || 'No').trim() === 'Yes' ? 'Yes' : 'No');
    cleaned.push({ code, name, area, process, critical });
    if (cleaned.length >= 2000) break;
  }
  return cleaned;
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // 1. GET /api/master-data - Strictly require authentication
  if (req.method === 'GET') {
    const user = await requireSessionAuth(req, res, ['operator', 'supervisor', 'admin']);
    if (!user) return; // 401 sent if not authenticated
    if (!requireDb(res)) return;

    try {
      const sRes = await fetch(`${SUPABASE_URL}/rest/v1/incidents?id=eq.SYS_CONFIG_MASTER_DATA&select=issue_details`, {
        method: 'GET',
        headers: dbHeaders()
      });
      if (!sRes.ok) {
        const errText = await sRes.text().catch(() => '');
        console.error('[MasterData] Supabase fetch error:', sRes.status, errText);
        return res.status(502).json({ error: 'Failed to fetch master data from database' });
      }

      const resolved = buildDefaultMasterData();
      const rows = await sRes.json();
      if (Array.isArray(rows) && rows.length > 0 && rows[0].issue_details) {
        const stored = JSON.parse(rows[0].issue_details);
        if (stored && typeof stored === 'object') {
          if (Array.isArray(stored.machines) && stored.machines.length > 0) resolved.machines = stored.machines;
          if (Array.isArray(stored.areas) && stored.areas.length > 0) resolved.areas = stored.areas;
          if (Array.isArray(stored.processes) && stored.processes.length > 0) resolved.processes = stored.processes;
          if (Array.isArray(stored.categories) && stored.categories.length > 0) resolved.categories = stored.categories;
          if (Array.isArray(stored.natures) && stored.natures.length > 0) resolved.natures = stored.natures;
          if (Array.isArray(stored.responsibilities) && stored.responsibilities.length > 0) resolved.responsibilities = stored.responsibilities;
          if (Array.isArray(stored.technicians) && stored.technicians.length > 0) resolved.technicians = stored.technicians;
          if (stored.updatedAt) resolved.updatedAt = stored.updatedAt;
        }
      }

      currentMasterData = resolved;
      const responsePayload = {
        ...resolved,
        defaultMachines: DEFAULT_MACHINES
      };
      if (String(req.query?.include || '').toLowerCase() === 'sample' && ['supervisor', 'admin'].includes(user.roleSlug)) {
        responsePayload.sampleImport = SAMPLE_IMPORT_RECORDS;
      }
      return res.status(200).json(responsePayload);
    } catch (e) {
      console.error('[MasterData] Failed to fetch master data from Supabase:', e);
      return res.status(502).json({ error: 'Failed to fetch master data from database' });
    }
  }

  // 2. PUT /api/master-data (Admin only)
  if (req.method === 'PUT') {
    const admin = await requireSessionAuth(req, res, ['admin']);
    if (!admin) return; // 401/403 sent
    if (!requireDb(res)) return;

    const body = req.body || {};
    const sanitizedMachines = sanitizeMachinesList(body.machines);
    const sanitizedAreas = sanitizeStringList(body.areas);
    const sanitizedProcesses = sanitizeStringList(body.processes);
    const sanitizedCategories = sanitizeStringList(body.categories);
    const sanitizedNatures = sanitizeStringList(body.natures);
    const sanitizedResponsibilities = sanitizeStringList(body.responsibilities);
    const sanitizedTechnicians = sanitizeStringList(body.technicians);

    const nextMasterData = {
      ...buildDefaultMasterData(),
      ...currentMasterData
    };
    if (sanitizedMachines) nextMasterData.machines = sanitizedMachines;
    if (sanitizedAreas && sanitizedAreas.length > 0) nextMasterData.areas = sanitizedAreas;
    if (sanitizedProcesses) nextMasterData.processes = sanitizedProcesses;
    if (sanitizedCategories && sanitizedCategories.length > 0) nextMasterData.categories = sanitizedCategories;
    if (sanitizedNatures && sanitizedNatures.length > 0) nextMasterData.natures = sanitizedNatures;
    if (sanitizedResponsibilities && sanitizedResponsibilities.length > 0) nextMasterData.responsibilities = sanitizedResponsibilities;
    if (sanitizedTechnicians && sanitizedTechnicians.length > 0) nextMasterData.technicians = sanitizedTechnicians;
    nextMasterData.updatedAt = new Date().toISOString();

    try {
      // Upsert to Supabase
      const payload = {
        id: 'SYS_CONFIG_MASTER_DATA',
        date: new Date().toISOString().split('T')[0],
        nature: 'SYSTEM',
        area: 'SYSTEM',
        process: 'SYSTEM_CONFIG',
        machine_no: 'SYS_MASTER',
        is_critical: 'No',
        downtime_minutes: 0,
        affected_machines: 1,
        total_downtime_minutes: 0,
        category: 'System',
        issue_details: JSON.stringify(nextMasterData),
        action_plan: 'Automatic Cloud Synchronization of Plant Master Registry',
        responsibility: 'ATC',
        responsible_person: admin.displayName || admin.username || 'Administrator',
        status: 'Completed'
      };

      const uRes = await fetch(`${SUPABASE_URL}/rest/v1/incidents`, {
        method: 'POST',
        headers: dbHeaders({
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates'
        }),
        body: JSON.stringify(payload)
      });

      if (!uRes.ok) {
        const errText = await uRes.text().catch(() => '');
        console.error('[MasterData] Supabase save error:', uRes.status, errText);
        return res.status(500).json({ error: 'Failed to save master data configuration' });
      }
    } catch (err) {
      console.error('[MasterData] Supabase network error:', err);
      return res.status(500).json({ error: 'Failed to save master data configuration' });
    }

    currentMasterData = nextMasterData;
    return res.status(200).json({
      message: 'Master data configuration saved to Supabase successfully by Administrator',
      data: nextMasterData,
      audit: {
        action: 'UPDATE_MASTER_DATA',
        performedBy: admin.username,
        timestamp: nextMasterData.updatedAt
      }
    });
  }

  return res.status(405).json({ error: `Method ${req.method} not allowed` });
};
