const {
  SUPABASE_URL,
  dbHeaders,
  requireDb,
  setCorsHeaders,
  mapRowToRecord,
  recordMatchesArea,
  getPlantTodayParts,
  isRealCalendarDate,
  calcUtcDaysInclusive,
  calculateAuthoritativeAvailability,
  calculateAuthoritativeClosureRate,
  calculateAuthoritativeMTTR
} = require('./utils');
const { requireSessionAuth } = require('./session');

module.exports = async function handler(req, res) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }

  const user = await requireSessionAuth(req, res, ['supervisor', 'admin']);
  if (!user) return; // 401/403 sent
  if (!requireDb(res)) return;

  try {
    const { month, year, startDate, endDate, area } = req.query || {};

    if (month && month !== 'ALL' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month).trim())) {
      return res.status(400).json({ error: 'Invalid month filter. Expected YYYY-MM.' });
    }
    if (startDate && !isRealCalendarDate(startDate)) {
      return res.status(400).json({ error: 'Invalid startDate filter. Expected valid YYYY-MM-DD.' });
    }
    if (endDate && !isRealCalendarDate(endDate)) {
      return res.status(400).json({ error: 'Invalid endDate filter. Expected valid YYYY-MM-DD.' });
    }
    if (startDate && endDate && String(endDate).trim() < String(startDate).trim()) {
      return res.status(400).json({ error: 'endDate cannot be earlier than startDate.' });
    }

    let query = `${SUPABASE_URL}/rest/v1/incidents?select=*&id=neq.SYS_CONFIG_MASTER_DATA&limit=5000`;
    if (startDate) query += `&date=gte.${encodeURIComponent(String(startDate).trim())}`;
    if (endDate) query += `&date=lte.${encodeURIComponent(String(endDate).trim())}`;
    if (month && month !== 'ALL' && !startDate && !endDate) query += `&date=like.${encodeURIComponent(String(month).trim())}*`;

    const sRes = await fetch(query, {
      method: 'GET',
      headers: dbHeaders({ 'Range-Unit': 'items', 'Range': '0-4999' })
    });

    if (!sRes.ok) {
      const errText = await sRes.text().catch(() => '');
      console.error('[KPI] Failed to fetch incidents:', sRes.status, errText);
      return res.status(500).json({ error: 'Failed to fetch incident telemetry for KPIs' });
    }

    const rows = await sRes.json();
    let records = (Array.isArray(rows) ? rows : [])
      .filter(r => r && r.id !== 'SYS_CONFIG_MASTER_DATA')
      .map(mapRowToRecord);
    if (area && area !== 'ALL') {
      records = records.filter(r => recordMatchesArea(r.area, area));
    }
    const hasRecords = records.length > 0;

    // Check if the plant was operating during the period (in Plant Timezone)
    let periodDays = 0;
    if (startDate && endDate) {
      periodDays = calcUtcDaysInclusive(startDate, endDate);
    } else if (month && month !== 'ALL') {
      const [y, m] = month.split('-').map(Number);
      const totalDaysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const today = getPlantTodayParts();
      if (y === today.year && m === today.month) {
        periodDays = Math.min(totalDaysInMonth, Math.max(1, today.day));
      } else {
        periodDays = totalDaysInMonth;
      }
    } else if (hasRecords) {
      const dates = records.map(r => r.issueDate).filter(Boolean).sort();
      if (dates.length > 0) {
        periodDays = calcUtcDaysInclusive(dates[0], dates[dates.length - 1]);
      }
    }

    const standardAreasCount = 8;
    const effectiveAreasCount = (area && area !== 'ALL') ? 1 : standardAreasCount;
    const totalOperatingMinutes = periodDays * 24 * 60 * effectiveAreasCount;
    const totalOutageMinutes = records.reduce((acc, r) => acc + (parseInt(r.downtimeMinutes, 10) || 0), 0);
    const totalMachineImpactMinutes = records.reduce((acc, r) => {
      const explicitTotal = parseInt(r.totalDowntimeMinutes, 10);
      if (!isNaN(explicitTotal) && explicitTotal > 0) return acc + explicitTotal;
      const dt = parseInt(r.downtimeMinutes, 10) || 0;
      const aff = parseInt(r.affectedMachines, 10) || 1;
      return acc + (dt * aff);
    }, 0);
    const totalWallClockDowntimeMinutes = totalOutageMinutes;
    const totalEquipmentDowntimeMinutes = totalMachineImpactMinutes;
    const totalDowntimeMinutes = totalOutageMinutes;

    const hasOperatingData = hasRecords || (periodDays > 0);

    // Authoritative calculations
    const availability = calculateAuthoritativeAvailability(totalOperatingMinutes, totalOutageMinutes, hasOperatingData);
    const closure = calculateAuthoritativeClosureRate(records);
    const mttr = calculateAuthoritativeMTTR(records);

    const openCount = records.filter(r => {
      const s = String(r.status || '').trim().toLowerCase();
      return s === 'open' || s === 'in progress';
    }).length;

    const completedCount = records.filter(r => {
      const s = String(r.status || '').trim().toLowerCase();
      return s === 'completed' || s === 'closed';
    }).length;

    return res.status(200).json({
      periodDays,
      effectiveAreasCount,
      totalOperatingMinutes,
      totalDowntimeMinutes,
      totalOutageMinutes,
      totalMachineImpactMinutes,
      totalWallClockDowntimeMinutes,
      totalEquipmentDowntimeMinutes,
      totalDowntimeHours: parseFloat((totalOutageMinutes / 60).toFixed(1)),
      totalEquipmentDowntimeHours: parseFloat((totalMachineImpactMinutes / 60).toFixed(1)),
      totalIncidents: records.length,
      openCount,
      completedCount,
      availability: availability.availabilityPct,
      availabilityDisplay: availability.display,
      availabilityStatus: availability.status,
      closureRate: closure.rate,
      closureRateDisplay: closure.display,
      mttrMinutes: mttr.mttrMinutes,
      mttrDisplay: mttr.display,
      hasOperatingData
    });
  } catch (err) {
    console.error('[KPI] Calculation failed:', err);
    return res.status(500).json({ error: 'KPI calculation failed' });
  }
};
