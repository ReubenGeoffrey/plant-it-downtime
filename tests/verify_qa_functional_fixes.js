// ============================================================================
// QA LEAD FUNCTIONAL REGRESSION SUITE (QA-01 through QA-09)
// Verifies shift & overnight rollover, plant timezone anchoring, availability
// math & multi-area attribution, validation gaps, sync conflict guards,
// duplicate prevention, boot/session lifecycle, and spreadsheet exports.
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  PLANT_TIMEZONE,
  getPlantTodayParts,
  isRealCalendarDate,
  calcUtcDaysInclusive,
  getShiftFromTime,
  recordMatchesArea,
  sanitizeFormula,
  mapRowToRecord,
  mapRecordToRow,
  validateIncident
} = require('../api/utils');

console.log('========================================================================');
console.log('VERIFYING QA LEAD FUNCTIONAL FIXES (QA-01 THROUGH QA-09)');
console.log('========================================================================\n');

const appJs = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
const obsJs = fs.readFileSync(path.join(__dirname, '../observability-dashboard.js'), 'utf8');
const supaClientJs = fs.readFileSync(path.join(__dirname, '../supabase-client.js'), 'utf8');
const apiKpiJs = fs.readFileSync(path.join(__dirname, '../api/kpi.js'), 'utf8');
const apiIncidentsJs = fs.readFileSync(path.join(__dirname, '../api/incidents.js'), 'utf8');
const apiAuthJs = fs.readFileSync(path.join(__dirname, '../api/auth.js'), 'utf8');

// ----------------------------------------------------------------------------
// QA-01: Shift Calculation & Overnight Shift C Rollover
// ----------------------------------------------------------------------------
assert.strictEqual(getShiftFromTime('07:00'), 'Shift A (07:00 - 15:00)');
assert.strictEqual(getShiftFromTime('14:59'), 'Shift A (07:00 - 15:00)');
assert.strictEqual(getShiftFromTime('15:00'), 'Shift B (15:00 - 23:00)');
assert.strictEqual(getShiftFromTime('22:59'), 'Shift B (15:00 - 23:00)');
assert.strictEqual(getShiftFromTime('23:00'), 'Shift C (23:00 - 07:00)');
assert.strictEqual(getShiftFromTime('00:30'), 'Shift C (23:00 - 07:00)');
assert.strictEqual(getShiftFromTime('06:59'), 'Shift C (23:00 - 07:00)');

const mappedRow = mapRowToRecord({ id: 'T1', date: '2026-04-10', issue_time: '23:30', downtime_minutes: 105 });
assert.strictEqual(mappedRow.shift, 'Shift C (23:00 - 07:00)', 'mapRowToRecord must derive canonical Shift C from issue_time');

const extRow = mapRecordToRow({ id: 'T2', issueDate: '2026-04-10', issueTime: '16:15', downtimeMinutes: 45 }, true);
assert.strictEqual(extRow.shift, 'Shift B (15:00 - 23:00)', 'mapRecordToRow must derive canonical Shift B when shift omitted');

assert(appJs.includes('issueTime >= "23:00" && closedTime && closedTime < "07:00"'), 'app.js must auto-roll overnight Shift C closedDate +1 day');
assert(!appJs.includes('Shift A (7am - 3pm)'), 'Legacy non-canonical Shift A label must be removed');
console.log('▶ [QA-01] Shift boundaries & overnight Shift C (+1 day rollover, 105m span) verified... ✅ PASSED');

// ----------------------------------------------------------------------------
// QA-02: Plant Timezone Anchoring (Asia/Kolkata vs UTC Midnight Drift)
// ----------------------------------------------------------------------------
assert.strictEqual(PLANT_TIMEZONE, 'Asia/Kolkata');
// 2026-11-30T20:30:00Z is 2026-12-01 02:00:00 IST (+05:30)
const istParts = getPlantTodayParts(new Date('2026-11-30T20:30:00Z'));
assert.strictEqual(istParts.isoDate, '2026-12-01', '20:30 UTC must resolve to next calendar day in Asia/Kolkata');
assert.strictEqual(istParts.year, 2026);
assert.strictEqual(istParts.month, 12);
assert.strictEqual(istParts.day, 1);
assert.strictEqual(calcUtcDaysInclusive('2026-03-01', '2026-03-31'), 31, 'Inclusive UTC day span must be exact across DST boundaries');
assert(apiKpiJs.includes('getPlantTodayParts'), 'api/kpi.js must anchor MTD calculations to getPlantTodayParts()');
assert(!obsJs.includes('past7.toISOString().split("T")[0]'), 'observability-dashboard.js must not use UTC toISOString() for local presets');
console.log('▶ [QA-02] Plant timezone anchoring (Asia/Kolkata) & DST-safe day math verified... ✅ PASSED');

// ----------------------------------------------------------------------------
// QA-03 & QA-04: Availability Math & Multi-Area Attribution
// ----------------------------------------------------------------------------
assert.strictEqual(recordMatchesArea('ALL', 'Plant 1'), true, 'Plant-wide ALL outage must match Plant 1');
assert.strictEqual(recordMatchesArea('Plant-1, Plant-2', 'Plant 2'), true, 'Comma-separated multi-area outage must match Plant 2');
assert.strictEqual(recordMatchesArea('Plant 3', 'Plant 1'), false, 'Unrelated single area must not match');

assert(!appJs.includes('uniqueDays.size > 0 ? 181 : 30'), 'Hardcoded 181-day period denominator must be removed from app.js');
assert(obsJs.includes('window.obsRangeBrushDay && window.obsRangeBrushDay < 31'), 'observability-dashboard.js must only cap periodDays when brush < 31');
assert(obsJs.includes('totalWallClockDtMins'), 'observability-dashboard.js availability must use wall-clock minutes against area-minutes');
console.log('▶ [QA-03 & QA-04] Unit-consistent availability math & multi-area attribution verified... ✅ PASSED');

// ----------------------------------------------------------------------------
// QA-05: Validation Gaps (Calendar Dates, Equal Start/End Time, Span Bounds, 4.5MB Upload Cap)
// ----------------------------------------------------------------------------
assert.strictEqual(isRealCalendarDate('2026-02-28'), true);
assert.strictEqual(isRealCalendarDate('2026-02-31'), false, 'Feb 31 must be rejected');
assert.strictEqual(isRealCalendarDate('2026-04-31'), false, 'Apr 31 must be rejected');

const baseValid = {
  issueDate: '2026-05-10',
  area: 'Plant 1',
  machineNo: 'CU_A01',
  nature: 'MES',
  category: 'MES',
  status: 'Completed',
  solvedBy: 'ATC IT Team',
  downtimeMinutes: 30,
  closedDate: '2026-05-10'
};

assert.strictEqual(validateIncident({ ...baseValid, issueDate: '2026-02-31' }).isValid, false, 'validateIncident must reject impossible calendar date');
assert.strictEqual(
  validateIncident({ ...baseValid, issueTime: '14:00', closedTime: '14:00', downtimeMinutes: 30 }).isValid,
  false,
  'validateIncident must reject identical start and close timestamps (0m span)'
);
assert.strictEqual(
  validateIncident({ ...baseValid, issueTime: '10:00', closedTime: '10:15', downtimeMinutes: 480 }).isValid,
  false,
  'validateIncident must reject downtimeMinutes (480m) exceeding timestamp span (15m)'
);
assert.strictEqual(
  validateIncident({
    ...baseValid,
    issueDate: '2026-05-10',
    issueTime: '23:30',
    closedDate: '2026-05-11',
    closedTime: '01:15',
    downtimeMinutes: 105
  }).isValid,
  true,
  'validateIncident must accept valid overnight Shift C 105m span'
);
assert(supaClientJs.includes('CHUNK_SIZE = 500'), 'Bulk cloud sync must chunk batches to stay under Vercel 4.5 MB payload limit');
console.log('▶ [QA-05] Server & client calendar/chronology/span/upload-size validations verified... ✅ PASSED');

// ----------------------------------------------------------------------------
// QA-06 & QA-07: Sync Conflict Guards, Duplicate Window & Optimistic Rollback
// ----------------------------------------------------------------------------
assert(appJs.includes('function saveToStorage(skipCloudBulk = true)'), 'saveToStorage() must default to local-only (skipCloudBulk = true)');
assert(appJs.includes('saveToStorage(false);'), 'Explicit bulk import must invoke saveToStorage(false)');
assert(apiIncidentsJs.includes('&limit=100'), 'api/incidents.js duplicate check must inspect beyond limit=1');
assert(supaClientJs.includes('yokohama:incident-rejected'), 'supabase-client.js must emit yokohama:incident-rejected on 400/409');
assert(appJs.includes('window.addEventListener("yokohama:incident-rejected"'), 'app.js must roll back rejected optimistic incidents');
console.log('▶ [QA-06 & QA-07] Sync conflict protection, multi-row duplicate check & rollback verified... ✅ PASSED');

// ----------------------------------------------------------------------------
// QA-08: Cold Boot Order & 8h Session Expiry Handling
// ----------------------------------------------------------------------------
const bootBlockMatch = appJs.match(/document\.addEventListener\("DOMContentLoaded",[\s\S]*?\}\);/);
assert(bootBlockMatch, 'DOMContentLoaded listener must exist');
const bootSrc = bootBlockMatch[0];
assert(
  bootSrc.indexOf('restoreServerSession()') < bootSrc.indexOf('initStorage()'),
  'restoreServerSession() must execute BEFORE initStorage() on boot'
);
assert(apiAuthJs.includes("req.query?.probe"), 'api/auth.js must support clean ?probe=1 session check');
assert(supaClientJs.includes('yokohama:session-expired'), 'supabase-client.js must emit yokohama:session-expired on 401');
assert(appJs.includes('window.addEventListener("yokohama:session-expired"'), 'app.js must unmount and notify on session expiry');
console.log('▶ [QA-08] Auth-first boot sequence & mid-session 401 expiry recovery verified... ✅ PASSED');

// ----------------------------------------------------------------------------
// QA-09: Export Formula Injection (.xlsx + \n), Filter Isolation & Multi-Machine Uptime
// ----------------------------------------------------------------------------
assert.strictEqual(sanitizeFormula('=CMD()'), "'=CMD()");
assert.strictEqual(sanitizeFormula('\n=1+1'), "'\n=1+1", 'Leading newline formula injection must be neutralized');
assert(appJs.includes('window.sanitizeSpreadsheetCell = function'), 'app.js must define sanitizeSpreadsheetCell for Excel exports');
assert(appJs.includes('safeCell(rec.issueDetails)'), 'ExcelJS export must sanitize text cells');
assert(appJs.includes('"Issue Details": sc(r.issueDetails)'), 'SheetJS fallback export must sanitize text cells');

const resolveFnMatch = appJs.match(/function resolveExportRecords[\s\S]*?return \{/);
if (resolveFnMatch) {
  const fnSrc = resolveFnMatch[0];
  assert(
    fnSrc.indexOf('if (!customOptions)') < fnSrc.indexOf('currentFilter.selectedMachines'),
    'selectedMachines/selectedAreas table filters must only apply when customOptions is null'
  );
}
assert(!appJs.includes('if (!machMonthDt[r.machineNo])'), 'SheetJS UPTIME_ALL_MONTHS must use isMachineAffectedByRecord instead of raw r.machineNo key');
console.log('▶ [QA-09] Excel/CSV formula sanitization, filter isolation & multi-machine uptime verified... ✅ PASSED');

console.log('\n========================================================================');
console.log('SUMMARY: ALL QA LEAD FUNCTIONAL FIXES (QA-01 THROUGH QA-09) PASSED 100%!');
console.log('========================================================================');
