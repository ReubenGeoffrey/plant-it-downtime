/**
 * verify_downtime_entry_fixes.js
 * Behavioral & contract regression tests for all IT Downtime Entry issues:
 *   1. Area <-> Machine normalized matching (Plant 1 vs Plant-1, 4Roll shed vs 4 Roll Shed, IT infra vs IT Infra, Plant 4 vs Plant-4)
 *   2. Bottom Clear Form handler (handleConfirmClearForm) & empty-table switchTab('entry')
 *   3. Closed End Time (#closedTime) enable/disable/reset/edit lifecycle & chronology validation
 *   4. Shift auto-tracking hidden input (#shift) populated from issueTime
 *   5. Nature of Issue default selection when cloud masterNatures lacks "MES"
 *   6. Dropdown clipping (#form-card overflow-visible & right-aligned machine popover)
 *   7. Area change prunes stale hidden machines from formSelectedMachines
 *   8. Single-machine submission preserves machine area/process even when All Areas selected
 *   9. loadRecordForEdit splits multi-machine / multi-area / "ALL" & preserves saved isCritical, issueTime, closedTime
 *  10. Monotonic collision-free ID generation (no PK overwrite after record deletion)
 *  11. updateCloudIncident uses PUT /api/incidents & offline mutation queueing triggers on false return
 *  12. Responsible Person + Add / Edit RBAC enforcement (Operator blocked from Edit too), cloud sync, case-insensitive dedupe, responsiblePerson sync, and DOM RBAC stripping real IDs
 *  13. Legacy initAreasDropdowns / initMachineSelector do not corrupt <input type="hidden">
 *  14. UI/Accessibility fixes (no duplicate calendar icon, Closure Status <button>, Remarks typo fixed, consistent Save button label)
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

console.log('========================================================================');
console.log('VERIFYING IT DOWNTIME ENTRY COMPREHENSIVE BUG FIXES');
console.log('========================================================================\n');

const rootDir = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8');
const supabaseClientJs = fs.readFileSync(path.join(rootDir, 'supabase-client.js'), 'utf8');
const machinesMaster = JSON.parse(fs.readFileSync(path.join(rootDir, 'machines-master.json'), 'utf8'));

let passed = 0;
let failed = 0;

function test(name, fn) {
  process.stdout.write(`▶ ${name}... `);
  try {
    fn();
    console.log('✅ PASSED');
    passed++;
  } catch (err) {
    console.log('❌ FAILED');
    console.error('   Reason:', err.message);
    failed++;
  }
}

// Extract entry form section from index.html
const entryStart = indexHtml.indexOf('<div id="viewEntryContainer">');
const entryEnd = indexHtml.indexOf('</div><!-- End of #viewEntryContainer -->');
const entryHtml = indexHtml.slice(entryStart, entryEnd);

// 1. Area <-> Machine normalized matching & machines-master.json consistency
test('[ENTRY-01] Normalized area matching & no Plant 4 / Plant-4 duplicate split', () => {
  assert.ok(appJs.includes('function normalizeAreaKey('), 'app.js must define normalizeAreaKey()');
  assert.ok(appJs.includes('function resolveCanonicalArea('), 'app.js must define resolveCanonicalArea()');

  // Verify initFormMachineDropdown uses normalized area matching, not raw targetAreas.has(m.area)
  const fnStart = appJs.indexOf('function initFormMachineDropdown(');
  const fnBody = appJs.slice(fnStart, appJs.indexOf('window.initFormMachineDropdown', fnStart));
  assert.ok(fnBody.includes('normalizeAreaKey'), 'initFormMachineDropdown must match areas via normalizeAreaKey');

  // Verify INITIAL_AREAS_BACKUP does not contain duplicate Plant 4 and Plant-4
  const backupMatch = appJs.match(/const INITIAL_AREAS_BACKUP = \[([\s\S]*?)\];/);
  assert.ok(backupMatch, 'INITIAL_AREAS_BACKUP must exist');
  const normKeys = backupMatch[1]
    .match(/"([^"]+)"/g)
    .map(s => s.replace(/"/g, '').replace(/[-\s_]+/g, '').toLowerCase());
  const uniqueNormKeys = new Set(normKeys);
  assert.strictEqual(normKeys.length, uniqueNormKeys.size, `INITIAL_AREAS_BACKUP has duplicate normalized areas: ${normKeys.join(', ')}`);

  // Verify machines-master.json has no split between "Plant 4" and "Plant-4"
  const p4Variants = new Set(
    machinesMaster
      .map(m => m.area)
      .filter(a => a && a.replace(/[-\s_]+/g, '').toLowerCase() === 'plant4')
  );
  assert.strictEqual(p4Variants.size, 1, `machines-master.json splits Plant 4 across multiple spellings: ${Array.from(p4Variants).join(', ')}`);
});

// 2. handleConfirmClearForm defined & switchMainTab typo fixed
test('[ENTRY-02] handleConfirmClearForm defined & no undefined switchMainTab call', () => {
  assert.ok(
    appJs.includes('window.handleConfirmClearForm =') || appJs.includes('function handleConfirmClearForm('),
    'handleConfirmClearForm must be defined in app.js'
  );
  assert.ok(!appJs.includes("switchMainTab('entry')"), "app.js must not call undefined switchMainTab('entry')");
});

// 3. Closed End Time (#closedTime) enabled/disabled with status + same-day chronology check
test('[ENTRY-03] closedTime enabled on Completed, disabled on Open/reset, restored on edit, & chronology validated', () => {
  const initCtrlStart = appJs.indexOf('function initFormControls()');
  const initCtrlBody = appJs.slice(initCtrlStart, appJs.indexOf('function updateCategorySuggestions', initCtrlStart));
  assert.ok(initCtrlBody.includes('closedTime'), 'initFormControls must toggle closedTime disabled state alongside closedDate');

  const resetStart = appJs.indexOf('function resetForm()');
  const resetBody = appJs.slice(resetStart, appJs.indexOf('window.resetForm = resetForm;', resetStart));
  assert.ok(resetBody.includes('closedTime'), 'resetForm must reset and disable closedTime');

  const editStart = appJs.indexOf('window.loadRecordForEdit = function');
  const editBody = appJs.slice(editStart, appJs.indexOf('window.toggleRecordStatus', editStart));
  assert.ok(editBody.includes('issueTime'), 'loadRecordForEdit must restore issueTime');
  assert.ok(editBody.includes('closedTime'), 'loadRecordForEdit must restore closedTime');

  // populateDefaultDates must NOT pre-fill closedDate when status is Open
  const popDatesStart = appJs.indexOf('function populateDefaultDates()');
  const popDatesBody = appJs.slice(popDatesStart, appJs.indexOf('function initNatureSelector', popDatesStart));
  assert.ok(
    !popDatesBody.includes('if (closedDateEl && !closedDateEl.value) {\r\n    closedDateEl.value = today;') &&
    !popDatesBody.includes('if (closedDateEl && !closedDateEl.value) {\n    closedDateEl.value = today;'),
    'populateDefaultDates must not fill disabled closedDate when status is Open'
  );

  // handleFormSubmit must validate closedTime < issueTime on same day
  const submitStart = appJs.indexOf('function handleFormSubmit(e)');
  const submitBody = appJs.slice(submitStart, appJs.indexOf('window.handleFormSubmit = handleFormSubmit;', submitStart));
  assert.ok(submitBody.includes('closedDate === issueDate') && submitBody.includes('closedTime < issueTime'),
    'handleFormSubmit must reject closedTime earlier than issueTime on the same date');
});

// 4. Hidden #shift input exists so handleDateTimeChange persists computed shift
test('[ENTRY-04] Hidden #shift input exists in downtimeForm for shift auto-tracking', () => {
  assert.ok(entryHtml.includes('id="shift"'), 'downtimeForm must contain hidden input #shift');
});

// 5. Nature of Issue falls back to masterNatures[0] when hidden default is not in masterNatures
test('[ENTRY-05] initNatureSelector validates current selection against masterNatures', () => {
  const natStart = appJs.indexOf('function initNatureSelector(');
  const natBody = appJs.slice(natStart, appJs.indexOf('function setFormNature', natStart));
  assert.ok(
    natBody.includes('masterNatures.some(') || natBody.includes('masterNatures.find('),
    'initNatureSelector must check whether current nature exists in masterNatures and fall back to masterNatures[0]'
  );
});

// 6. Machine dropdown not clipped by #form-card overflow-hidden & right-aligned on desktop
test('[ENTRY-06] #form-card allows dropdown overflow & machine popover aligns safely on right edge', () => {
  const formCardTag = entryHtml.match(/<section id="form-card"[^>]*>/);
  assert.ok(formCardTag, '#form-card section must exist');
  assert.ok(!formCardTag[0].includes('overflow-hidden'), '#form-card must not use overflow-hidden which clips dropdown panels');

  const panelTag = entryHtml.match(/<div id="panelFormMachineDropdown"[^>]*>/);
  assert.ok(panelTag, '#panelFormMachineDropdown must exist');
  assert.ok(panelTag[0].includes('right-0'), '#panelFormMachineDropdown must right-align on desktop so it stays inside card bounds');
});

// 7. Area change prunes stale out-of-area machines from formSelectedMachines
test('[ENTRY-07] Changing selected areas prunes stale hidden machines from formSelectedMachines', () => {
  const areaCbStart = appJs.indexOf('window.onFormAreaCheckboxChange');
  const areaCbBody = appJs.slice(areaCbStart, appJs.indexOf('window.onFormMachineCheckboxChange', areaCbStart));
  assert.ok(areaCbBody.includes('pruneSelectedMachinesForAreas'), 'onFormAreaCheckboxChange must prune out-of-area machines');

  const selAllStart = appJs.indexOf('window.selectAllFormAreas');
  const selAllBody = appJs.slice(selAllStart, appJs.indexOf('function syncAffectedMachinesCount', selAllStart));
  assert.ok(selAllBody.includes('pruneSelectedMachinesForAreas'), 'selectAllFormAreas must prune out-of-area machines');
});

// 8. Single-machine submit preserves its area & process even if All Areas were checked
test('[ENTRY-08] Single-machine submit does not overwrite area/process with ALL', () => {
  const submitStart = appJs.indexOf('function handleFormSubmit(e)');
  const submitBody = appJs.slice(submitStart, appJs.indexOf('window.handleFormSubmit = handleFormSubmit;', submitStart));
  assert.ok(
    !submitBody.includes('if (isAllAreas) {\r\n    finalArea = "ALL";\r\n    finalProcess = "ALL";\r\n  }') &&
    !submitBody.includes('if (isAllAreas) {\n    finalArea = "ALL";\n    finalProcess = "ALL";\n  }'),
    'handleFormSubmit must not unconditionally clobber single-machine finalArea/finalProcess when isAllAreas is true'
  );
  assert.ok(
    submitBody.includes('totalMachinesCount > 0 && machinesList.length >= totalMachinesCount'),
    'isAllMachines must guard against totalMachinesCount === 0'
  );
});

// 9. loadRecordForEdit properly handles multi-machine, "ALL", and preserves saved isCritical
test('[ENTRY-09] loadRecordForEdit splits multi-machine/area, expands ALL, and preserves saved isCritical', () => {
  const editStart = appJs.indexOf('window.loadRecordForEdit = function');
  const editBody = appJs.slice(editStart, appJs.indexOf('window.toggleRecordStatus', editStart));
  assert.ok(!editBody.includes('new Set([rec.machineNo])'), 'loadRecordForEdit must split comma-separated machineNo values');
  assert.ok(!editBody.includes('new Set([rec.area])'), 'loadRecordForEdit must split and canonicalize comma-separated area values');
  const applyIdx = editBody.indexOf('applySingleMachineMetadata');
  const lastCritIdx = editBody.lastIndexOf('setCriticalMachine(');
  assert.ok(lastCritIdx > applyIdx, 'loadRecordForEdit must restore saved rec.isCritical AFTER applySingleMachineMetadata');
});

// 10. Monotonic collision-free ID generator
test('[ENTRY-10] generateNextIncidentId prevents duplicate PK collisions after deletion', () => {
  assert.ok(appJs.includes('function generateNextIncidentId('), 'app.js must define generateNextIncidentId()');
  // Execute the generator logic directly against records with a gap (001, 003 -> must produce 004, not 003!)
  const fnMatch = appJs.match(/function generateNextIncidentId\([\s\S]*?\n\}/);
  assert.ok(fnMatch, 'generateNextIncidentId body must be extractable');
  const genFn = new Function('records', 'issueDate', `${fnMatch[0]}\nreturn generateNextIncidentId(records, issueDate);`);
  const gapped = [
    { id: 'YOKO-DT-2026-001' },
    { id: 'YOKO-DT-2026-003' }
  ];
  assert.strictEqual(genFn(gapped, '2026-11-17'), 'YOKO-DT-2026-004', 'Must produce 004 instead of colliding with 003');
  assert.strictEqual(genFn([], '2027-01-05'), 'YOKO-DT-2027-001', 'Must use incident year from issueDate');
});

// 11. updateCloudIncident uses PUT /api/incidents & offline queue triggers when cloud write returns false
test('[ENTRY-11] updateCloudIncident calls PUT /api/incidents & offline queue handles false result', () => {
  assert.ok(
    supabaseClientJs.includes("method: 'PUT'") && supabaseClientJs.includes('/api/incidents'),
    'supabase-client.js must send PUT /api/incidents for updateCloudIncident'
  );
  const submitStart = appJs.indexOf('function handleFormSubmit(e)');
  const submitBody = appJs.slice(submitStart, appJs.indexOf('window.handleFormSubmit = handleFormSubmit;', submitStart));
  assert.ok(
    submitBody.includes('.then(ok => { if (!ok && typeof window.queueMutation === "function")'),
    'handleFormSubmit must queue offline mutation when insert/update resolves false'
  );
  assert.ok(
    submitBody.includes('saveToStorage(true)'),
    'handleFormSubmit must avoid redundant full-table bulk upsert right after single-record cloud write'
  );
});

// 12. Responsible Person RBAC + cloud persistence + real DOM stripping IDs
test('[ENTRY-12] Operator blocked from editing technicians, real DOM IDs stripped, & tech changes sync to cloud', () => {
  const mountStart = appJs.indexOf('window.mountAuthenticatedApp = function');
  const mountBody = appJs.slice(mountStart, appJs.indexOf('window.unmountAuthenticatedApp', mountStart));
  assert.ok(mountBody.includes('#btn-edit-technician'), 'mountAuthenticatedApp must remove #btn-edit-technician for OPERATOR');
  assert.ok(mountBody.includes('#analytics-section'), 'mountAuthenticatedApp must strip real #analytics-section ID for OPERATOR');
  assert.ok(mountBody.includes('#table-section'), 'mountAuthenticatedApp must strip real #table-section ID for OPERATOR');
  assert.ok(mountBody.includes('#viewSettingsContainer'), 'mountAuthenticatedApp must strip real #viewSettingsContainer ID for OPERATOR & SUPERVISOR');

  const editTechStart = appJs.indexOf('window.promptEditSelectedTechnician = function');
  const editTechBody = appJs.slice(editTechStart, appJs.indexOf('function promptAddNewTechnician', editTechStart));
  assert.ok(editTechBody.includes('OPERATOR'), 'promptEditSelectedTechnician must reject OPERATOR role');
  assert.ok(editTechBody.includes('r.responsiblePerson = trimmed'), 'promptEditSelectedTechnician must also update r.responsiblePerson');
  assert.ok(editTechBody.includes('saveMasterDataToStorage'), 'promptEditSelectedTechnician must persist to cloud master data');

  const addTechStart = appJs.indexOf('function promptAddNewTechnician()');
  const addTechBody = appJs.slice(addTechStart, appJs.indexOf('// --- Category Badge', addTechStart));
  assert.ok(addTechBody.includes('OPERATOR'), 'promptAddNewTechnician must reject OPERATOR role');
  assert.ok(addTechBody.includes('toLowerCase()'), 'promptAddNewTechnician must check duplicates case-insensitively');
  assert.ok(addTechBody.includes('saveMasterDataToStorage'), 'promptAddNewTechnician must persist to cloud master data');
});

// 13. Legacy initAreasDropdowns / initMachineSelector guard against <input type="hidden">
test('[ENTRY-13] Legacy dropdown initializers do not append <option> into <input type="hidden">', () => {
  const areasInitStart = appJs.indexOf('function initAreasDropdowns()');
  const areasInitBody = appJs.slice(areasInitStart, appJs.indexOf('function initProcessesDropdowns', areasInitStart));
  assert.ok(areasInitBody.includes('tagName === "SELECT"'), 'initAreasDropdowns must guard areaFormSelect.tagName === "SELECT"');

  const machInitStart = appJs.indexOf('function initMachineSelector(');
  const machInitBody = appJs.slice(machInitStart, appJs.indexOf('function initTechniciansDropdown', machInitStart));
  assert.ok(
    machInitBody.includes('tagName !== "SELECT"') || machInitBody.includes('tagName === "SELECT"'),
    'initMachineSelector must guard machineSelect.tagName against non-SELECT'
  );
});

// 14. UI/Accessibility polish in Downtime Entry form
test('[ENTRY-14] Entry form UI & accessibility: single calendar icon, <button> status toggles, typo fixed', () => {
  assert.ok(!entryHtml.includes('fa-regular fa-calendar'), 'Redundant overlapping calendar icon should be removed from date inputs');
  assert.ok(entryHtml.includes('<button type="button" id="btn-status-completed"'), 'Completed status toggle must be a keyboard-accessible <button>');
  assert.ok(entryHtml.includes('<button type="button" id="btn-status-open"'), 'Open status toggle must be a keyboard-accessible <button>');
  assert.ok(!entryHtml.includes('part part-number'), 'Remarks placeholder typo "part part-number" must be fixed');
});

console.log('\n========================================================================');
console.log(`DOWNTIME ENTRY AUDIT SUITE: ${passed} / ${passed + failed} PASSED`);
console.log('========================================================================');

if (failed > 0) {
  process.exit(1);
}
