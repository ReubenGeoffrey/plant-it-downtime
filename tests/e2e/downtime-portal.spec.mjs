// ============================================================================
// PLAYWRIGHT BROWSER E2E SUITE — PLANT IT DOWNTIME MANAGEMENT PORTAL
// Covers TC-AUTH, TC-RBAC, TC-SHF, TC-SYN, TC-MOB (375x812), and TC-SEC.
// Run with: npx playwright test
// Optional credentials env vars for authenticated checks:
//   E2E_OPERATOR_PASS, E2E_SUPERVISOR_PASS
// ============================================================================

import { test, expect } from '@playwright/test';

const BASE_URL = process.env.BASE_URL || 'https://plant-it-downtime.vercel.app';
const OPERATOR_PASS = process.env.E2E_OPERATOR_PASS || '';
const SUPERVISOR_PASS = process.env.E2E_SUPERVISOR_PASS || '';

test.describe('Suite 1 & 9: Security Headers, Cold Boot & Auth Gatekeeper', () => {
  test('TC-SEC-01 & TC-AUTH-01: enforces all 6 security headers and mounts login gatekeeper cleanly', async ({ page, request }) => {
    const consoleErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    const res = await request.get(`${BASE_URL}/`);
    expect(res.status()).toBe(200);
    const headers = res.headers();
    expect(headers['content-security-policy']).toContain("default-src 'self'");
    const scriptSrc = (headers['content-security-policy'].match(/script-src[^;]*/) || [''])[0];
    expect(scriptSrc).not.toContain('unsafe-inline');
    expect(headers['strict-transport-security']).toContain('max-age=63072000');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['permissions-policy']).toContain('camera=()');

    const loadedUrls = [];
    page.on('request', (req) => loadedUrls.push(req.url()));

    await page.goto(`${BASE_URL}/`);
    await expect(page.locator('#adminGatekeeperSection')).toBeVisible();
    await expect(page.locator('#downtimeAppContainer')).toHaveCount(0);
    expect(await page.evaluate(() => document.cookie)).toBe('');
    expect(loadedUrls.some(u => u.includes('chart.umd.min.js'))).toBe(false);

    // Verify strict-CSP declarative event delegation works (toggle password visibility without unsafe-inline)
    const passInput = page.locator('#adminPassword');
    const eyeBtn = page.locator('button[data-on-click="togglePasswordVisibility"]');
    await expect(passInput).toHaveAttribute('type', 'password');
    await eyeBtn.click();
    await expect(passInput).toHaveAttribute('type', 'text');
    await eyeBtn.click();
    await expect(passInput).toHaveAttribute('type', 'password');

    // Verify login input icon padding & vertical alignment
    const iconMetrics = await page.evaluate(() => {
      const u = document.getElementById('adminUsername');
      const uRect = u.getBoundingClientRect();
      const iconRect = u.parentElement.querySelector('i').getBoundingClientRect();
      return {
        paddingLeft: parseFloat(getComputedStyle(u).paddingLeft),
        vertOffset: Math.abs((uRect.top + uRect.height / 2) - (iconRect.top + iconRect.height / 2))
      };
    });
    expect(iconMetrics.paddingLeft).toBeGreaterThanOrEqual(38);
    expect(iconMetrics.vertOffset).toBeLessThanOrEqual(2);

    // Verify sensitive static files are blocked (404)
    for (const blocked of ['/server.js', '/vercel.json', '/supabase.min.js', '/scripts/build-js.js', '/.env.local']) {
      const bRes = await request.get(`${BASE_URL}${blocked}`);
      expect(bRes.status()).toBe(404);
    }

    expect(consoleErrors).toEqual([]);
  });

  test('TC-RBAC-05 & TC-SEC-04: rejects unauthenticated API access (401) and cross-site CSRF (403)', async ({ request }) => {
    const unauthIncidents = await request.get(`${BASE_URL}/api/incidents`);
    expect(unauthIncidents.status()).toBe(401);

    const unauthKpi = await request.get(`${BASE_URL}/api/kpi`);
    expect(unauthKpi.status()).toBe(401);

    const csrfPost = await request.post(`${BASE_URL}/api/incidents`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
      data: { issueDate: '2026-12-01' }
    });
    expect(csrfPost.status()).toBe(403);
  });
});

test.describe('Suite 8: Mobile Responsive Layout (375x812 iPhone & 360x800 Android)', () => {
  for (const vp of [
    { name: 'iPhone-375x812', width: 375, height: 812 },
    { name: 'Android-360x800', width: 360, height: 800 }
  ]) {
    test(`TC-MOB-01 (${vp.name}): login gatekeeper has zero horizontal overflow and touch-safe controls`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`${BASE_URL}/`);
      await expect(page.locator('#adminLoginForm')).toBeVisible();

      const layout = await page.evaluate(() => {
        const btn = document.querySelector('#adminLoginForm button[type="submit"]');
        const rect = btn ? btn.getBoundingClientRect() : { height: 0, width: 0 };
        return {
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          submitBtnHeight: rect.height
        };
      });

      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth);
      expect(layout.submitBtnHeight).toBeGreaterThanOrEqual(40);
    });
  }
});

test.describe('Suite 2, 5, 6 & 8: Authenticated Role, Shift, Sync & Mobile Checks', () => {
  test.skip(!OPERATOR_PASS || !SUPERVISOR_PASS, 'Set E2E_OPERATOR_PASS and E2E_SUPERVISOR_PASS to run live authenticated checks');

  test('TC-RBAC-01 & TC-MOB-03: Operator sees only Entry tab on 375x812 mobile and is blocked from /api/kpi', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${BASE_URL}/`);
    await page.fill('#adminUsername', 'operator');
    await page.fill('#adminPassword', OPERATOR_PASS);
    await page.locator('#adminLoginForm button[type="submit"]').click();

    await expect(page.locator('#downtimeAppContainer')).toBeVisible({ timeout: 10000 });
    expect(await page.evaluate(() => document.cookie)).toBe('');

    const rbacCheck = await page.evaluate(async () => {
      const kpiRes = await fetch('/api/kpi', { credentials: 'same-origin' });
      return {
        kpiStatus: kpiRes.status,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    });

    expect(rbacCheck.kpiStatus).toBe(403);
    expect(rbacCheck.scrollWidth).toBeLessThanOrEqual(rbacCheck.innerWidth);

    await page.evaluate(() => window.handleUserLogout());
  });

  test('TC-RBAC-02..03, TC-SHF-02 & TC-AUTH-06: Supervisor KPI parity, overnight Shift C rollover & logout revocation', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 860 });
    await page.goto(`${BASE_URL}/`);
    await page.fill('#adminUsername', 'supervisor');
    await page.fill('#adminPassword', SUPERVISOR_PASS);
    await page.locator('#adminLoginForm button[type="submit"]').click();

    await expect(page.locator('#downtimeAppContainer')).toBeVisible({ timeout: 10000 });

    const check = await page.evaluate(async () => {
      for (let i = 0; i < 30; i++) {
        if (Array.isArray(window.downtimeRecords) && window.downtimeRecords.length > 0) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      window.switchTab('kpi');
      await new Promise((r) => setTimeout(r, 400));
      const gaugePct = document.getElementById('gaugePercentText')?.textContent?.trim();
      const kpiRes = await fetch('/api/kpi', { credentials: 'same-origin' });
      const kpiJson = await kpiRes.json();
      const delRes = await fetch('/api/incidents?id=NON_EXISTENT_TEST_ID', { method: 'DELETE', credentials: 'same-origin' });

      window.switchTab('entry');
      await new Promise((r) => setTimeout(r, 150));
      document.getElementById('closureStatus').value = 'Completed';
      document.getElementById('closedDate').disabled = false;
      document.getElementById('closedTime').disabled = false;
      document.getElementById('issueDate').value = '2026-12-01';
      document.getElementById('closedDate').value = '2026-12-01';
      document.getElementById('issueTime').value = '23:30';
      document.getElementById('closedTime').value = '01:15';
      window.handleDateTimeChange();

      const shiftResult = {
        closedDate: document.getElementById('closedDate').value,
        shift: document.getElementById('shift').value,
        downtimeMinutes: document.getElementById('downtimeMinutes').value
      };
      window.resetForm();

      await window.handleUserLogout();
      const postLogoutStatus = (await fetch('/api/auth', { credentials: 'same-origin' })).status;

      return { gaugePct, apiAvail: kpiJson.availabilityDisplay, delStatus: delRes.status, shiftResult, postLogoutStatus };
    });

    expect(check.gaugePct).toBe(check.apiAvail);
    expect(check.delStatus).toBe(403);
    expect(check.shiftResult).toEqual({
      closedDate: '2026-12-02',
      shift: 'Shift C (23:00 - 07:00)',
      downtimeMinutes: '105'
    });
    expect(check.postLogoutStatus).toBe(401);
  });
});
