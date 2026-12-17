const crypto = require('crypto');
const {
  SUPABASE_URL,
  dbHeaders,
  requireDb,
  setCorsHeaders,
  validateIncident,
  mapRowToRecord,
  mapRecordToRow,
  recordMatchesArea,
  getPlantTodayParts,
  isRealCalendarDate,
  isMissingColumnError
} = require('./utils');
const { requireSessionAuth } = require('./session');

async function allocateNextServerIncidentId(year, useRandomFallback = false) {
  const safeYear = /^\d{4}$/.test(String(year || '')) ? String(year) : String(getPlantTodayParts().year);
  if (useRandomFallback) {
    return `YOKO-DT-${safeYear}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }
  try {
    const prefix = `YOKO-DT-${safeYear}-`;
    const qRes = await fetch(
      `${SUPABASE_URL}/rest/v1/incidents?select=id&id=like.${encodeURIComponent(prefix)}*&limit=5000`,
      {
        method: 'GET',
        headers: dbHeaders({ 'Range-Unit': 'items', 'Range': '0-4999' })
      }
    );
    if (qRes.ok) {
      const rows = await qRes.json();
      let maxSeq = 0;
      if (Array.isArray(rows)) {
        rows.forEach(r => {
          if (r && typeof r.id === 'string' && r.id.startsWith(prefix)) {
            const numPart = parseInt(r.id.slice(prefix.length), 10);
            if (!isNaN(numPart) && /^\d+$/.test(r.id.slice(prefix.length)) && numPart > maxSeq) {
              maxSeq = numPart;
            }
          }
        });
      }
      return `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;
    }
  } catch (e) {}
  return `YOKO-DT-${safeYear}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

async function postOrPatchWithSchemaFallback(url, method, headers, extendedPayload, basePayload) {
  let res = await fetch(url, { method, headers, body: JSON.stringify(extendedPayload) });
  if (!res.ok && res.status === 400) {
    const errText = await res.text();
    if (isMissingColumnError(errText)) {
      res = await fetch(url, { method, headers, body: JSON.stringify(basePayload) });
      return { res, errText: res.ok ? '' : await res.text() };
    }
    return { res, errText };
  }
  return { res, errText: res.ok ? '' : await res.text() };
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // 1. GET /api/incidents (List / Filter incidents - Supervisor & Admin only; Operator is entry-only)
  if (req.method === 'GET') {
    const user = await requireSessionAuth(req, res, ['supervisor', 'admin']);
    if (!user) return; // 401/403 sent
    if (!requireDb(res)) return;

    try {
      const { month, year, startDate, endDate, area, status } = req.query || {};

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

      let query = `${SUPABASE_URL}/rest/v1/incidents?select=*&id=neq.SYS_CONFIG_MASTER_DATA&order=date.desc,id.desc&limit=5000`;
      if (startDate) query += `&date=gte.${encodeURIComponent(String(startDate).trim())}`;
      if (endDate) query += `&date=lte.${encodeURIComponent(String(endDate).trim())}`;
      if (month && month !== 'ALL' && !startDate && !endDate) query += `&date=like.${encodeURIComponent(String(month).trim())}*`;
      if (status && status !== 'ALL') query += `&status=eq.${encodeURIComponent(String(status).trim())}`;

      const sRes = await fetch(query, {
        method: 'GET',
        headers: dbHeaders({ 'Range-Unit': 'items', 'Range': '0-4999' })
      });

      if (!sRes.ok) {
        const errText = await sRes.text().catch(() => '');
        console.error('[Incidents] GET failed:', sRes.status, errText);
        return res.status(500).json({ error: 'Failed to fetch incidents' });
      }

      const rows = await sRes.json();
      let records = (Array.isArray(rows) ? rows : [])
        .filter(r => r && r.id !== 'SYS_CONFIG_MASTER_DATA')
        .map(mapRowToRecord);
      if (area && area !== 'ALL') {
        records = records.filter(r => recordMatchesArea(r.area, area));
      }

      return res.status(200).json({ count: records.length, data: records, records });
    } catch (err) {
      console.error('[Incidents] GET internal error:', err);
      return res.status(500).json({ error: 'Database fetch failed' });
    }
  }

  // 2. POST /api/incidents (Create incident with server-side validation & mapping)
  if (req.method === 'POST') {
    const user = await requireSessionAuth(req, res, ['operator', 'supervisor', 'admin']);
    if (!user) return; // 401/403 sent
    if (!requireDb(res)) return;

    try {
      const body = req.body || {};

      // A. Bulk Import Handling (Append or Replace)
      if (Array.isArray(body.records)) {
        if (!['SUPERVISOR', 'ADMIN'].includes((user.role || '').toUpperCase())) {
          return res.status(403).json({ error: 'Only Supervisors and Administrators can perform bulk imports' });
        }

        const mode = String(body.mode || 'append').toLowerCase();
        if (mode === 'replace' && user.role !== 'ADMIN') {
          return res.status(403).json({ error: 'Only Administrators can perform replace imports that overwrite existing logs' });
        }

        const validRecords = [];
        const invalidRecords = [];

        body.records.forEach((r, idx) => {
          if (!r || typeof r !== 'object') {
            invalidRecords.push({ index: idx, id: null, errors: ['Invalid record object'] });
            return;
          }
          r.createdBy = user.username;
          r.createdByName = user.displayName || user.username;
          r.updatedBy = user.username;
          r.actorName = user.displayName || user.username;
          const val = validateIncident(r);
          if (val.isValid) {
            validRecords.push(val.cleaned);
          } else {
            invalidRecords.push({ index: idx, id: r.id, errors: val.errors });
          }
        });

        if (validRecords.length === 0) {
          return res.status(400).json({ error: 'No valid records to import', failures: invalidRecords });
        }

        // Mode: REPLACE - Atomic snapshot, clear, insert with rollback on error
        if (mode === 'replace') {
          // 1. Fetch current snapshot for rollback protection
          const snapRes = await fetch(`${SUPABASE_URL}/rest/v1/incidents?select=*&id=neq.SYS_CONFIG_MASTER_DATA`, {
            headers: dbHeaders()
          });
          const currentSnapshot = snapRes.ok ? await snapRes.json() : [];

          // 2. Clear current records
          const delRes = await fetch(`${SUPABASE_URL}/rest/v1/incidents?id=neq.SYS_CONFIG_MASTER_DATA`, {
            method: 'DELETE',
            headers: dbHeaders()
          });

          if (!delRes.ok) {
            const errText = await delRes.text().catch(() => '');
            console.error('[Incidents] Replace clear failed:', delRes.status, errText);
            return res.status(500).json({ error: 'Failed to clear current records for replace import' });
          }

          // 3. Map to snake_case rows and insert (extended schema with automatic base fallback)
          const extRows = validRecords.map(r => mapRecordToRow(r, true));
          const baseRows = validRecords.map(r => mapRecordToRow(r, false));
          const { res: insRes, errText: insErr } = await postOrPatchWithSchemaFallback(
            `${SUPABASE_URL}/rest/v1/incidents`,
            'POST',
            dbHeaders({
              'Content-Type': 'application/json',
              'Prefer': 'return=representation'
            }),
            extRows,
            baseRows
          );

          if (!insRes.ok) {
            console.error('[Incidents] Replace insert failed:', insRes.status, insErr);
            // Rollback snapshot
            if (currentSnapshot.length > 0) {
              await fetch(`${SUPABASE_URL}/rest/v1/incidents`, {
                method: 'POST',
                headers: dbHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify(currentSnapshot)
              });
            }
            return res.status(500).json({ error: 'Replace import failed during insertion; rolled back to previous snapshot' });
          }

          const insertedRows = await insRes.json();
          return res.status(200).json({
            mode: 'replace',
            imported: insertedRows.length,
            skipped: invalidRecords.length,
            failures: invalidRecords,
            audit: {
              action: 'REPLACE_IMPORT',
              performedBy: user.username,
              timestamp: new Date().toISOString()
            }
          });
        }

        // Mode: APPEND - Upsert rows (only ADMIN may overwrite duplicates)
        const extRows = validRecords.map(r => mapRecordToRow(r, true));
        const baseRows = validRecords.map(r => mapRecordToRow(r, false));
        const upsertUrl = `${SUPABASE_URL}/rest/v1/incidents?on_conflict=id`;
        const preferHeader = user.role === 'ADMIN'
          ? 'resolution=merge-duplicates,return=representation'
          : 'resolution=ignore-duplicates,return=representation';
        const { res: uRes, errText: uErr } = await postOrPatchWithSchemaFallback(
          upsertUrl,
          'POST',
          dbHeaders({
            'Content-Type': 'application/json',
            'Prefer': preferHeader
          }),
          extRows,
          baseRows
        );

        if (!uRes.ok) {
          console.error('[Incidents] Bulk append failed:', uRes.status, uErr);
          return res.status(500).json({ error: 'Failed to persist bulk records' });
        }

        const inserted = await uRes.json();
        return res.status(200).json({
          mode: 'append',
          imported: inserted.length,
          skipped: invalidRecords.length,
          failures: invalidRecords
        });
      }

      // Single Record Submission — always stamp identity server-side
      body.createdBy = user.username;
      body.createdByName = user.displayName || user.username;
      body.updatedBy = user.username;
      body.actorName = user.displayName || user.username;

      const validation = validateIncident(body);
      if (!validation.isValid) {
        return res.status(400).json({
          error: 'Validation failed',
          validationErrors: validation.errors
        });
      }

      const rec = validation.cleaned;

      // Duplicate prevention: inspect all matching machine+date+duration records (not just limit=1)
      const dupeQuery = `${SUPABASE_URL}/rest/v1/incidents?select=id,issue_details&date=eq.${encodeURIComponent(rec.issueDate)}&machine_no=eq.${encodeURIComponent(rec.machineNo)}&downtime_minutes=eq.${encodeURIComponent(rec.downtimeMinutes)}&limit=100`;
      const dRes = await fetch(dupeQuery, {
        headers: dbHeaders()
      });
      if (dRes.ok) {
        const existing = await dRes.json();
        if (Array.isArray(existing) && existing.length > 0) {
          const targetDetails = (rec.issueDetails || '').trim().toLowerCase();
          const matchedDupe = existing.find(
            ex => ex && (ex.issue_details || '').trim().toLowerCase() === targetDetails
          );
          if (matchedDupe) {
            return res.status(409).json({
              error: 'Duplicate record detected: an identical incident is already recorded for this machine and date.',
              existingId: matchedDupe.id
            });
          }
        }
      }

      // Generate collision-safe ID if missing, and auto-reallocate on primary-key collision
      const idYear = rec.issueDate ? rec.issueDate.substring(0, 4) : getPlantTodayParts().year;
      if (!rec.id) {
        rec.id = await allocateNextServerIncidentId(idYear, false);
      }

      const insertHeaders = dbHeaders({
        'Content-Type': 'application/json',
        'Prefer': 'return=representation'
      });

      let insRes = null;
      let insErr = '';
      for (let attempt = 0; attempt < 3; attempt++) {
        const extRow = mapRecordToRow(rec, true);
        const baseRow = mapRecordToRow(rec, false);
        const attemptOut = await postOrPatchWithSchemaFallback(
          `${SUPABASE_URL}/rest/v1/incidents`,
          'POST',
          insertHeaders,
          extRow,
          baseRow
        );
        insRes = attemptOut.res;
        insErr = attemptOut.errText;

        const isPkConflict = !insRes.ok && (
          insRes.status === 409 ||
          String(insErr).includes('23505') ||
          String(insErr).toLowerCase().includes('duplicate key')
        );
        if (!isPkConflict || attempt === 2) {
          break;
        }
        rec.id = await allocateNextServerIncidentId(idYear, attempt >= 1);
      }

      if (!insRes.ok) {
        console.error('[Incidents] Single insert failed:', insRes.status, insErr);
        return res.status(500).json({ error: 'Database insertion failed' });
      }

      const created = await insRes.json();
      return res.status(201).json({
        message: 'Incident record saved successfully',
        data: mapRowToRecord(created[0])
      });
    } catch (err) {
      console.error('[Incidents] POST internal error:', err);
      return res.status(500).json({ error: 'Failed to create incident' });
    }
  }

  // 3. PUT /api/incidents (Update incident - Admin only)
  if (req.method === 'PUT') {
    const user = await requireSessionAuth(req, res, ['admin']);
    if (!user) return; // 401/403 sent
    if (!requireDb(res)) return;

    try {
      const body = req.body || {};
      const id = String(body.id || req.query.id || '').trim();

      if (!id) {
        return res.status(400).json({ error: 'Incident ID is required for update' });
      }

      if (id.toUpperCase() === 'SYS_CONFIG_MASTER_DATA') {
        return res.status(400).json({ error: 'Reserved ID.' });
      }

      body.id = id;
      body.updatedBy = user.username;
      body.actorName = user.displayName || user.username;

      const validation = validateIncident(body);
      if (!validation.isValid) {
        return res.status(400).json({ error: 'Validation failed', validationErrors: validation.errors });
      }

      const extRow = mapRecordToRow(validation.cleaned, true);
      const baseRow = mapRecordToRow(validation.cleaned, false);
      delete extRow.id;
      delete baseRow.id;
      extRow.updated_at = new Date().toISOString();

      // Optimistic concurrency guard: reject stale overwrites with HTTP 409 Conflict
      const expectedUpdatedAt = String(body.expectedUpdatedAt || body.expected_updated_at || '').trim();
      if (expectedUpdatedAt) {
        const checkRes = await fetch(
          `${SUPABASE_URL}/rest/v1/incidents?select=id,updated_at&id=eq.${encodeURIComponent(id)}&limit=1`,
          { headers: dbHeaders() }
        );
        if (checkRes.ok) {
          const currentRows = await checkRes.json();
          if (Array.isArray(currentRows) && currentRows.length > 0) {
            const serverTs = String(currentRows[0].updated_at || '').trim();
            if (serverTs) {
              const serverMs = Date.parse(serverTs);
              const expectedMs = Date.parse(expectedUpdatedAt);
              const differs = (!Number.isNaN(serverMs) && !Number.isNaN(expectedMs))
                ? Math.abs(serverMs - expectedMs) > 1000
                : serverTs !== expectedUpdatedAt;
              if (differs) {
                return res.status(409).json({
                  error: `Conflict: incident ${id} was modified by another user. Refreshing latest data before editing.`,
                  code: 'STALE_RECORD',
                  serverUpdatedAt: serverTs
                });
              }
            }
          }
        }
      }

      const { res: uRes, errText: uErr } = await postOrPatchWithSchemaFallback(
        `${SUPABASE_URL}/rest/v1/incidents?id=eq.${encodeURIComponent(id)}`,
        'PATCH',
        dbHeaders({
          'Content-Type': 'application/json',
          'Prefer': 'return=representation'
        }),
        extRow,
        baseRow
      );

      if (!uRes.ok) {
        console.error('[Incidents] PUT failed:', uRes.status, uErr);
        return res.status(500).json({ error: 'Database update failed' });
      }

      const updated = await uRes.json();
      if (!Array.isArray(updated) || updated.length === 0) {
        return res.status(404).json({ error: `Incident ${id} not found` });
      }

      return res.status(200).json({
        message: 'Incident updated successfully',
        data: mapRowToRecord(updated[0])
      });
    } catch (err) {
      console.error('[Incidents] PUT internal error:', err);
      return res.status(500).json({ error: 'Update failed' });
    }
  }

  // 4. DELETE /api/incidents (Delete incident - Admin only)
  if (req.method === 'DELETE') {
    const adminUser = await requireSessionAuth(req, res, ['admin']);
    if (!adminUser) return; // 401/403 sent
    if (!requireDb(res)) return;

    try {
      const query = req.query || {};
      const body = req.body || {};
      const id = query.id || body.id;
      const action = body.action || query.action;

      // Handle Clear All / Empty Logs with Strict Confirmation Phrase
      if (action === 'clear_all') {
        const requiredPhrase1 = 'CONFIRM RESET';
        const requiredPhrase2 = 'PERMANENTLY DELETE ALL LOGS';
        const userPhrase = String(body.confirmPhrase || query.confirmPhrase || '').trim().toUpperCase();

        const validPhrases = [requiredPhrase1, requiredPhrase2];
        if (!validPhrases.includes(userPhrase)) {
          return res.status(400).json({
            error: `Confirmation phrase required to empty all logs. You must provide confirmPhrase: "${requiredPhrase1}"`
          });
        }

        const cRes = await fetch(`${SUPABASE_URL}/rest/v1/incidents?id=neq.SYS_CONFIG_MASTER_DATA`, {
          method: 'DELETE',
          headers: dbHeaders()
        });

        if (!cRes.ok) {
          const errText = await cRes.text().catch(() => '');
          console.error('[Incidents] Clear all failed:', cRes.status, errText);
          return res.status(500).json({ error: 'Failed to clear incidents in database' });
        }

        return res.status(200).json({
          message: 'All incident logs cleared successfully by Admin',
          auditEvent: {
            action: 'EMPTY_ALL_LOGS',
            performedBy: adminUser.username,
            actorName: adminUser.displayName || adminUser.username,
            timestamp: new Date().toISOString()
          }
        });
      }

      if (!id) {
        return res.status(400).json({ error: 'Incident ID is required for deletion' });
      }

      if (String(id).trim().toUpperCase() === 'SYS_CONFIG_MASTER_DATA') {
        return res.status(400).json({ error: 'System configuration record cannot be deleted via incident endpoint' });
      }

      const dRes = await fetch(`${SUPABASE_URL}/rest/v1/incidents?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: dbHeaders()
      });

      if (!dRes.ok) {
        const errText = await dRes.text().catch(() => '');
        console.error('[Incidents] Delete failed:', dRes.status, errText);
        return res.status(500).json({ error: 'Failed to delete record' });
      }

      return res.status(200).json({
        message: `Incident ${id} permanently deleted`,
        auditEvent: {
          action: 'DELETE_INCIDENT',
          id,
          performedBy: adminUser.username,
          timestamp: new Date().toISOString()
        }
      });
    } catch (err) {
      console.error('[Incidents] DELETE internal error:', err);
      return res.status(500).json({ error: 'Deletion failed' });
    }
  }

  return res.status(405).json({ error: `Method ${req.method} not allowed` });
};
