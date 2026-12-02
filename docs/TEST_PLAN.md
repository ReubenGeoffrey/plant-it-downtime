# Master QA Test Plan — Plant IT Downtime Management Portal

> **Target System**: Yokohama Tire Manufacturing — Plant IT Downtime Management Portal (`https://plant-it-downtime.vercel.app/`)  
> **Architecture**: Static SPA (`index.html`, `app.js`, `observability-dashboard.js`, `supabase-client.js`) + Vercel Serverless API (`api/auth.js`, `api/session.js`, `api/incidents.js`, `api/kpi.js`, `api/master-data.js`, `api/health.js`) + Supabase Auth & PostgreSQL (RLS locked to server `service_role`).

---

## 1. Test Scope & Environments

- **Environments Under Test**:
  - **Production / Staging**: Vercel HTTPS deployment (`__Host-plant_session` cookie, `PLANT_TIMEZONE=Asia/Kolkata`).
  - **Desktop Browsers**: Chrome, Edge, Firefox, Safari (`1366x860` and `1920x1080`).
  - **Mobile / Tablet Viewports**: iOS Safari (`375x812`), Android Chrome (`360x800`), iPad (`768x1024`).
- **Test Accounts Required**:
  - `operator` (`OPERATOR` — Entry only)
  - `supervisor` (`SUPERVISOR` — Entry, KPI, Logs, All, Export, Append Import)
  - `admin` (`ADMIN` — Full CRUD, Empty Logs, Replace Import, Master Settings, Health & Credentials)
- **Entry / Exit Criteria**:
  - **Entry**: All 15 automated Node test suites in `tests/*.js` pass; Vercel env vars (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `JWT_SECRET`) configured; Supabase RLS active.
  - **Exit**: 100% pass on Critical/Security test cases (`TC-AUTH-*`, `TC-RBAC-*`, `TC-SEC-*`), zero P0/P1 open defects, and parity within `0.01%` between UI KPIs, `/api/kpi`, and Excel exports.

---

## 2. Suite 1 — Login & Session Lifecycle (`TC-AUTH`)

| ID | Scenario | Preconditions | Test Steps | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-AUTH-01** | Cold unauthenticated boot & DOM isolation | Fresh incognito window; no session cookie | 1. Navigate to `/`.<br>2. Open DevTools Console & Elements.<br>3. Inspect `#appMountRoot` and Network tab. | Login screen (`#adminGatekeeperSection`) renders; `#downtimeAppContainer` is **not** in active DOM; `GET /api/auth?probe=1` returns `200 {"authenticated":false,"user":null}` with **0 console errors** and zero unauthenticated `/api/incidents` calls. |
| **TC-AUTH-02** | Valid server-side login & `HttpOnly` cookie attributes | Registered `supervisor` account | 1. Enter valid `supervisor` username and password.<br>2. Submit `#adminLoginForm`.<br>3. Inspect DevTools -> Application -> Cookies and run `document.cookie` in Console. | `POST /api/auth` returns `200` with `{ authenticated: true, user }` (no raw token in JSON); browser stores `__Host-plant_session` with `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, `Max-Age=28800`; `document.cookie` returns `""`. |
| **TC-AUTH-03** | Invalid password & non-existent username handling | Unlocked test username | 1. Submit valid username + wrong password.<br>2. Submit non-existent username + any password. | Both return HTTP `401` with identical generic message `"Invalid username or password"` (no account enumeration; response timing equalized). |
| **TC-AUTH-04** | Account lockout after 5 failed attempts | Dedicated test account; `auth_lockouts` clear | 1. Submit wrong password 4 times (`401`).<br>2. Submit wrong password a 5th time.<br>3. Immediately submit the **correct** password on attempt 6. | Attempt 5 returns HTTP `429 Too Many Requests` with `Retry-After: 900` and 15-minute lockout message; attempt 6 with valid password is also blocked (`429`) until the 15-minute lockout expires. |
| **TC-AUTH-05** | Session persistence across refresh & new tab | Logged in as `supervisor` | 1. Press `F5` (hard reload).<br>2. Open `/` in a second browser tab. | Both tabs restore `supervisor` session via `/api/auth?probe=1`, sync cloud incidents, and stay mounted on the authorized view without re-prompting for credentials. |
| **TC-AUTH-06** | Server-side logout & immediate token revocation | Logged in; capture `Cookie` header from DevTools | 1. Click **Sign Out**.<br>2. Replay the captured `__Host-plant_session` cookie against `GET /api/incidents` or `GET /api/auth`. | `DELETE /api/auth` sets `revoked_at` in `public.auth_sessions` and clears cookie (`Max-Age=0`); UI unmounts `#downtimeAppContainer`; replaying the old cookie returns `401 Unauthorized`. |
| **TC-AUTH-07** | Mid-shift 8-hour session expiry recovery | Logged in; expire session row (`expires_at = now() - interval '1 min'`) in DB | 1. Fill out a new downtime entry and click **Save**.<br>2. Observe UI state and `localStorage.YOKOHAMA_PENDING_MUTATIONS`. | `POST /api/incidents` returns `401`; client fires `yokohama:session-expired`, queues the unsaved incident in `YOKOHAMA_PENDING_MUTATIONS`, unmounts to login screen with warning toast, and auto-flushes the queued entry upon re-login. |

---

## 3. Suite 2 — Role-Based Access Control (`TC-RBAC`)

| ID | Scenario | Preconditions | Test Steps | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-RBAC-01** | `OPERATOR` UI & API least-privilege enforcement | Logged in as `operator` | 1. Inspect navigation tabs and Export buttons.<br>2. Call `switchTab('kpi')`, `switchTab('logs')`, `switchTab('settings')` in Console.<br>3. Send `GET /api/kpi` and `DELETE /api/incidents?id=TEST` via `fetch()`. | Only **Entry** tab is visible; `switchTab` blocks unauthorized tabs with warning toast; `GET /api/kpi` and `DELETE /api/incidents` return HTTP `403 Forbidden`. |
| **TC-RBAC-02** | `SUPERVISOR` analytics & export access | Logged in as `supervisor` | 1. Navigate across `Entry`, `KPI`, `Logs`, and `All` tabs.<br>2. Click **Export Excel** and **Export CSV**.<br>3. Open Bulk Import modal. | All 4 operational tabs render; `GET /api/kpi` returns `200`; Excel and CSV downloads succeed; Bulk Import allows **Append** mode. |
| **TC-RBAC-03** | `SUPERVISOR` blocked from destructive mutations | Logged in as `supervisor` | 1. Inspect Incident Log rows for Edit/Toggle/Delete buttons and `#btnEmptyIncidentLogs`.<br>2. Send `PUT /api/incidents`, `DELETE /api/incidents`, `POST /api/incidents` (`mode: "replace"`), and `PUT /api/master-data` via `fetch()`. | Row action buttons, Empty Logs button, and Master Settings tab are hidden; all four server endpoints reject `supervisor` with HTTP `403 Forbidden`. |
| **TC-RBAC-04** | `ADMIN` full operational & master settings control | Logged in as `admin` | 1. Open `Entry`, `KPI`, `Logs`, `All`, and `Master Settings`.<br>2. Run **Database & Security Health Audit**.<br>3. Add and remove a test technician in Master Settings. | All 5 tabs accessible; `GET /api/health` returns `200` with `connected: true` and `anonAccessBlocked: true`; `PUT /api/master-data` persists changes (`200`). |
| **TC-RBAC-05** | Unauthenticated direct API rejection | Signed out (no cookie) | 1. Call `GET /api/incidents`, `POST /api/incidents`, `GET /api/kpi`, `GET /api/master-data`, `GET /api/health`, and `GET /api/auth`. | Every endpoint returns HTTP `401 Unauthorized` with zero incident, KPI, or master configuration data leaked. |
| **TC-RBAC-06** | Server-side audit identity stamping | Logged in as `operator` | 1. Submit `POST /api/incidents` with spoofed JSON fields `"createdBy": "admin"`, `"actorName": "Spoofed Admin"`.<br>2. Fetch created record as `supervisor`. | Server ignores client-supplied identity fields and stamps `createdBy: "operator"` and `actorName: "Plant Operator"` from the verified session. |

---

## 4. Suite 3 — Creating Downtime Incidents (`TC-CRT`)

| ID | Scenario | Preconditions | Test Steps | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-CRT-01** | Create valid `Open` incident | Logged in (`operator`, `supervisor`, or `admin`) | 1. Select today's `Issue Date`, `Issue Time` (`09:15`), `Nature` (`MES`), `Area` (`Plant 1`), `Machine` (`CU_A01`), `Downtime Min` (`30`), `Category` (`Scanner`), `Issue Details`, `Responsibility` (`ATC`), `Responsible Person`, `Status = Open`.<br>2. Click **Save Record**. | `#closedDate` and `#closedTime` remain disabled and blank; `POST /api/incidents` returns `201 Created`; record appears in Incident Log with `status: "Open"` and increases Open Incident count by 1. |
| **TC-CRT-02** | Create `Completed` incident with auto-calculated duration | Logged in on Entry tab | 1. Set `Status = Completed`.<br>2. Enter `Issue Date = 2026-12-01`, `Issue Time = 10:00`, `Closed Date = 2026-12-01`, `Closed Time = 11:25`.<br>3. Set `Affected Machines = 3` and save. | `#closedDate` and `#closedTime` enable automatically; `Downtime Min` auto-calculates to `85`; `Total Downtime` auto-calculates to `255` (`85 * 3`); record saves as `Completed`. |
| **TC-CRT-03** | Multi-machine, multi-area & plant-wide (`ALL`) creation | Logged in on Entry tab | 1. Select `Plant 1` and `Plant 2` in Area selector.<br>2. Select 2 machines (`BLD_A01`, `BLD_F10`) — verify `Affected Machines = 2`.<br>3. Test **Select All Machines** option and save. | Multi-machine selection sets `area: "Plant 1, Plant 2"` and `affectedMachines: 2`; selecting all machines sets `machineNo: "ALL"`, `area: "ALL"`, `process: "ALL"`. |
| **TC-CRT-04** | Required fields, impossible calendar dates & future dates | Logged in on Entry tab | 1. Attempt submit with blank `Issue Details` or `Downtime Min = 0` or `-10`.<br>2. Enter future `Issue Date` (tomorrow).<br>3. Send `POST /api/incidents` with `issueDate: "2026-02-31"`. | Client blocks blank/non-positive/future entries with field focus and warning toast; server `validateIncident()` rejects `2026-02-31` and `downtimeMinutes <= 0` with `400 Bad Request`. |
| **TC-CRT-05** | Chronology & duration-exceeds-span validation | Logged in on Entry tab (`Status = Completed`) | 1. Set `Closed Date` earlier than `Issue Date`.<br>2. Set same date with `Issue Time = 14:00` and `Closed Time = 14:00` (or `13:30`).<br>3. Set `10:00` -> `10:15` (`15m` span) and manually type `Downtime Min = 480`. | All three invalid combinations are rejected by both client validation and server `validateIncident()` (`400`) with descriptive chronology/span error messages. |
| **TC-CRT-06** | Rapid multi-click mutex & server duplicate detection | Logged in on Entry tab | 1. Fill valid incident and click **Save Record** 5 times rapidly.<br>2. Re-enter the exact same `Issue Date`, `Machine`, `Downtime Min`, and `Issue Details` and submit (or POST directly to `/api/incidents` when machine already has multiple outages that day). | `window.isDowntimeSubmitting` mutex allows only 1 in-flight submit; duplicate attempt is caught by client check or server `limit=100` duplicate check (`409 Conflict`), rolling back any optimistic UI row via `yokohama:incident-rejected`. |

---

## 5. Suite 4 — Editing, Status Toggling & Deleting Downtime (`TC-MOD`)

| ID | Scenario | Preconditions | Test Steps | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-MOD-01** | Edit existing single & multi-machine incident | Logged in as `admin`; existing record in Logs | 1. Click **Edit** on a multi-machine record in Incident Logs.<br>2. Verify all fields (`Area`, `Machine` pills, `Issue Time`, `Closed Time`, `Critical`, `Downtime Min`) populate.<br>3. Change `Downtime Min` from `30` to `45` and click **Update Record**. | Form restores exact multi-machine/area selections and `isCritical` state; `PUT /api/incidents?id=...` returns `200 OK`; table, KPIs, and `updatedBy` update immediately without creating a duplicate row. |
| **TC-MOD-02** | Quick status toggle (`Open` <-> `Completed`) | Logged in as `admin`; existing `Open` incident | 1. Click **Toggle Status** button on an `Open` row.<br>2. Verify status changes to `Completed` and `closedDate` populates.<br>3. Click **Toggle Status** again to reopen. | `PUT /api/incidents` updates only that single record (`saveToStorage(true)` — no bulk table re-upload); Closure Rate and MTTR KPIs recalculate immediately. |
| **TC-MOD-03** | Delete single incident & next-ID collision safety | Logged in as `admin`; records `001`, `002`, `003` exist | 1. Click **Delete** on record `002` -> confirm in `#deleteRecordModal`.<br>2. Reload page (`F5`).<br>3. Create a new incident without custom ID. | `DELETE /api/incidents?id=...` returns `200`; `002` stays deleted after refresh; `generateNextIncidentId()` assigns `004` (max numeric suffix + 1), never colliding with `003`. |
| **TC-MOD-04** | Empty All Incident Logs (`CONFIRM RESET` + backup) | Logged in as `admin` on staging/test DB | 1. Click `#btnEmptyIncidentLogs`.<br>2. Type `"DELETE"` — verify confirm button/API rejects (`400`).<br>3. Type `"CONFIRM RESET"` and confirm. | Browser automatically downloads a timestamped JSON backup snapshot; `DELETE /api/incidents?action=clear_all` clears incident rows while preserving `SYS_CONFIG_MASTER_DATA` master settings. |
| **TC-MOD-05** | Reserved `SYS_CONFIG_MASTER_DATA` protection | Logged in as `admin` | 1. Send `POST`, `PUT`, and `DELETE` to `/api/incidents` with `id: "SYS_CONFIG_MASTER_DATA"`. | All three requests are rejected with HTTP `400 Bad Request` (`Reserved ID` / `System configuration record cannot be deleted`). |

---

## 6. Suite 5 — Shift Calculation & Overnight Transitions (`TC-SHF`)

| ID | Scenario | Preconditions | Test Steps | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-SHF-01** | Exact shift boundary classification | Logged in on Entry tab | 1. Enter `Issue Time` values: `06:59`, `07:00`, `14:59`, `15:00`, `22:59`, `23:00`, `00:00`.<br>2. Inspect hidden `#shift` value after each change. | `07:00`–`14:59` -> `Shift A (07:00 - 15:00)`; `15:00`–`22:59` -> `Shift B (15:00 - 23:00)`; `23:00`–`06:59` (including `00:00` and `06:59`) -> `Shift C (23:00 - 07:00)`. |
| **TC-SHF-02** | Overnight Shift C midnight date auto-rollover | Logged in on Entry tab; `Status = Completed` | 1. Set `Issue Date = 2026-12-01` and `Closed Date = 2026-12-01`.<br>2. Set `Issue Time = 23:30` and `Closed Time = 01:15`. | `handleDateTimeChange()` automatically advances `Closed Date` to `2026-12-02` (+1 day), sets `Shift C (23:00 - 07:00)`, and computes `Downtime Min = 105`. |
| **TC-SHF-03** | Cross-shift outage (Shift B into Shift C) | Logged in on Entry tab; `Status = Completed` | 1. Set `Issue Date = 2026-12-01`, `Issue Time = 21:30`.<br>2. Set `Closed Date = 2026-12-02`, `Closed Time = 01:00`. | Shift is attributed to the originating shift `Shift B (15:00 - 23:00)` and `Downtime Min` calculates accurately to `210` minutes. |
| **TC-SHF-04** | Historical incident without `Issue Time` | Logged in during Shift C (e.g., `23:45`) | 1. Select past `Issue Date = 2026-11-15`, clear `Issue Time`, fill required fields, and save. | Historical record defaults cleanly (`Shift A (07:00 - 15:00)`) instead of stamping today's live wall-clock Shift C badge onto a past date. |
| **TC-SHF-05** | `Asia/Kolkata` (`+05:30`) midnight vs UTC month boundary | Simulated clock at `2026-12-01 02:00 IST` (`2026-11-30T20:30:00Z`) | 1. Query `GET /api/kpi?month=2026-12` and check `getPlantTodayParts()`.<br>2. Click **Last 7 Days** / **Last 30 Days** quick presets on KPI Dashboard. | Server anchors MTD day count to `2026-12-01` (`periodDays = 1` in `Asia/Kolkata`, not November 30 UTC); client quick presets format local ISO dates without UTC `-1 day` shift. |

---

## 7. Suite 6 — Offline / Online Sync & Conflict Handling (`TC-SYN`)

| ID | Scenario | Preconditions | Test Steps | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-SYN-01** | Offline incident creation & pending badge | Logged in; set DevTools Network -> **Offline** | 1. Submit a valid downtime entry.<br>2. Inspect `#offlineSyncBadge` and `localStorage.YOKOHAMA_PENDING_MUTATIONS`. | Record saves immediately to local table/KPIs; `#offlineSyncBadge` appears showing `1 Pending Sync`; `YOKOHAMA_PENDING_MUTATIONS` contains 1 `INSERT_INCIDENT` item. |
| **TC-SYN-02** | Offline Admin edit, status toggle & delete queueing | Logged in as `admin`; DevTools Network -> **Offline** | 1. Toggle status on Record A.<br>2. Delete Record B.<br>3. Check `YOKOHAMA_PENDING_MUTATIONS`. | Both `UPDATE_INCIDENT` and `DELETE_INCIDENT` mutations are appended to `YOKOHAMA_PENDING_MUTATIONS`; badge updates to `3 Pending Sync`. |
| **TC-SYN-03** | Automatic reconnection flush (`online` event) | Pending items in `YOKOHAMA_PENDING_MUTATIONS` | 1. Switch DevTools Network back to **Online**.<br>2. Wait 2 seconds and refresh (`F5`). | `window` `online` listener runs `flushMutationQueue()`, replays queued `POST`/`PUT`/`DELETE` calls in order, clears `YOKOHAMA_PENDING_MUTATIONS`, hides `#offlineSyncBadge`, and persists all changes across reload. |
| **TC-SYN-04** | Manual `Cloud Sync` button reconciliation | Logged in as `supervisor` or `admin` | 1. Click `#btnCloudSync` in top header.<br>2. Observe button spinner, toast, and Master Settings / Incident counts. | Button shows `"Syncing..."` -> `"Synced!"`, reconciles Master Settings + live incidents from `/api/master-data` and `/api/incidents`, and updates tooltip with last-synced timestamp. |
| **TC-SYN-05** | Poison-pill `409` / `400` eviction during queue flush | Inject duplicate or invalid record into `YOKOHAMA_PENDING_MUTATIONS` while offline | 1. Switch Network to **Online** to trigger `flushMutationQueue()`. | Server responds `409` or `400`; `supabase-client.js` fires `yokohama:incident-rejected`, removes the rejected item from `YOKOHAMA_PENDING_MUTATIONS` (preventing an infinite retry loop), rolls back the ghost row, and shows an error toast. |

---

## 8. Suite 7 — Export & Bulk Import (`TC-EXP`)

| ID | Scenario | Preconditions | Test Steps | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-EXP-01** | Multi-sheet Excel (`.xlsx`) KPI parity | Logged in as `supervisor`; All Months selected | 1. Note live Dashboard Radial Gauge % and `/api/kpi` values.<br>2. Export **All Months Excel (`.xlsx`)** and open `PLANT_DASHBOARD` + `IT_DOWNTIME_LOG`. | Workbook contains `PLANT_DASHBOARD`, `IT_DOWNTIME_LOG`, `UPTIME_ALL_MONTHS`, and monthly sheets; `PLANT_DASHBOARD` Overall Availability %, Planned Operating Time, Net Available Run Time, Closure Rate, and MTTR match the live portal. |
| **TC-EXP-02** | Dashboard export isolation from Incident Log filters | Logged in as `supervisor` | 1. In Incident Logs, filter by `Machine = CU_A01` (e.g., 2 rows).<br>2. Switch to KPI Dashboard and export **All Months Excel**. | Dashboard export (`customOptions` present) exports all plant records for the selected dashboard period—unaffected by the Incident Log table's machine/area filter. |
| **TC-EXP-03** | Table-filtered CSV export & UTF-8 BOM | Logged in as `supervisor` | 1. Filter Incident Logs by `Area = Plant 2` and `Status = Completed`.<br>2. Click **Export CSV** from the Logs toolbar and open in Excel. | CSV includes only filtered `Plant 2` (including `"ALL"` and multi-area `"Plant 1, Plant 2"`) `Completed` rows, starts with UTF-8 BOM (`\uFEFF`), and renders special characters cleanly. |
| **TC-EXP-04** | Multi-machine uptime attribution in `UPTIME_ALL_MONTHS` | Incident with `machineNo = "CU_A01, CU_A02"` (`60m`) exists | 1. Export All Months `.xlsx` (both primary ExcelJS path and SheetJS fallback).<br>2. Inspect `CU_A01` and `CU_A02` rows in `UPTIME_ALL_MONTHS`. | Both `CU_A01` and `CU_A02` reflect the `60m` downtime via `isMachineAffectedByRecord()` in both ExcelJS and SheetJS fallback paths. |
| **TC-EXP-05** | Bulk Excel import (`Append`, `Replace` rollback, `10 MB` cap, `500`-row chunking) | Logged in as `admin` | 1. Try dropping a `> 10 MB` file or `.exe` file (expect immediate client block).<br>2. Import valid `.xlsx` in **Append** mode.<br>3. Test **Replace** mode with > 500 rows. | Files `> 10 MB` or non-`.xlsx/.xls/.csv` are blocked; `Append` adds new rows; large imports chunk into `500`-row requests under Vercel's `4.5 MB` body limit; failed `Replace` rolls back to pre-import snapshot. |

---

## 9. Suite 8 — Mobile & Responsive Layout (`TC-MOB`)

| ID | Scenario | Preconditions | Test Steps | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-MOB-01** | Mobile login viewport & zero horizontal overflow | Viewport `375x812` (iPhone) & `360x800` (Android) | 1. Open `/` and inspect login card.<br>2. Tap username/password inputs and check `document.documentElement.scrollWidth <= window.innerWidth`. | Login card fits cleanly within viewport with zero horizontal scrollbar; inputs and Sign In button have touch-friendly height (`>= 40–44px`) and readable font sizes (`>= 16px` or zoom-safe). |
| **TC-MOB-02** | Mobile header & role tab bar responsiveness | Viewport `375x812`; logged in as `admin` | 1. Inspect top header, Cloud Sync button, Sign Out button, and 5-tab bar.<br>2. Tap through `Entry`, `KPI`, `Logs`, `All`, `Settings`. | Desktop-only badges (`hidden md:flex`) collapse gracefully; all 5 role tabs remain reachable and tappable without overlapping header controls. |
| **TC-MOB-03** | Mobile Downtime Entry form & searchable popovers | Viewport `375x812`; on `Entry` tab | 1. Scroll form fields (single-column stack).<br>2. Tap **Area** and **Machine Code** multi-select dropdowns.<br>3. Search and select multiple machines. | Multi-column desktop grids collapse to 1 column; Area and Machine dropdown popovers remain fully visible inside viewport bounds without right-edge clipping (`#form-card` overflow safe). |
| **TC-MOB-04** | Mobile KPI charts & theme switching | Viewport `375x812` and `768x1024`; on `KPI` tab | 1. Rotate orientation (`375x812` <-> `812x375`).<br>2. Switch themes (`Light`, `Dark`, `Control-Room`). | Radial Availability Gauge (`ResizeObserver`) and Chart.js canvases redraw smoothly without clipping or overlapping labels across all 3 themes. |
| **TC-MOB-05** | Mobile Incident Log table scroll & modal dialogs | Viewport `375x812`; on `Logs` tab | 1. Swipe horizontally inside `#recordsTableScrollWrap` while checking page body width.<br>2. Open Import / Delete modal and press `Escape` or tap Close. | Table scrolls horizontally inside `#recordsTableScrollWrap` with sticky header/actions while outer page never overflows; modals fit mobile screen height with internal scroll. |

---

## 10. Suite 9 — Security & Hardening (`TC-SEC`)

| ID | Scenario | Preconditions | Test Steps | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-SEC-01** | HTTP security headers enforcement | Production URL `https://plant-it-downtime.vercel.app/` | 1. Run `curl -I https://plant-it-downtime.vercel.app/` and `curl -I .../api/auth?probe=1`. | Root & static responses include `Content-Security-Policy`, `Strict-Transport-Security` (`max-age=63072000; includeSubDomains; preload`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy`; `/api/*` includes `Cache-Control: no-store`. |
| **TC-SEC-02** | Stored & reflected XSS neutralization | Logged in on test environment | 1. Submit incident with `issueDetails: "<img src=x onerror=alert(1)>"` and `solvedBy: "');alert(2);//"`.<br>2. Render Incident Logs, KPI drill-downs, heatmap tooltips, and Master Settings lists. | Payloads render strictly as inert literal text via `escapeHtml()` and `jsArg()`; **zero** JavaScript execution occurs on render, hover, or button click. |
| **TC-SEC-03** | Spreadsheet formula injection (CSV & `.xlsx`) | Incident containing `=CMD\|'/C calc'!A0`, `+1+1`, `-1+1`, `@SUM(1,1)`, and `\n=1+1` in `remarks` / `issueDetails` | 1. Export `.xlsx` (ExcelJS), SheetJS fallback `.xlsx`, and `.csv`.<br>2. Inspect exported cell strings. | Every dangerous leading character (`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`) is prefixed with a single quote (`'`) by `sanitizeSpreadsheetCell()`, `sanitizeCsvField()`, and server `sanitizeFormula()`. |
| **TC-SEC-04** | Cross-Site Request Forgery (CSRF) defense | Logged in with active `__Host-plant_session` cookie | 1. Send `POST /api/incidents` or `DELETE /api/auth` with header `Origin: https://evil.example` or `Sec-Fetch-Site: cross-site`. | `verifyCsrfOrigin()` in `api/session.js` blocks the request immediately with HTTP `403 Forbidden`. |
| **TC-SEC-05** | Zero secrets or tokens in client bundle & storage | Logged in on Production | 1. Search all loaded `.js`/`.html` sources for `sb_secret_`, `eyJhbGci`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, or `supabase.co`.<br>2. Check `localStorage`, `sessionStorage`, and `document.cookie`. | Zero keys, URLs, password hashes, or session tokens appear anywhere in client bundles, Web Storage, or `document.cookie`. |
| **TC-SEC-06** | Direct Supabase PostgREST RLS lockdown | Obtain project URL + anon key | 1. Query `https://<project>.supabase.co/rest/v1/incidents?select=*`, `user_accounts`, `auth_sessions`, and `auth_lockouts` directly using the `anon` key.<br>2. Check `/api/health` as `admin`. | Direct PostgREST queries return `401`/`403` or `[]` (zero rows exposed or writable); `/api/health` reports `anonAccessBlocked: true`. |
| **TC-SEC-07** | CDN Subresource Integrity (SRI) tamper check | Inspect `index.html` | 1. Verify `<script>` and `<link>` tags for Chart.js, Three.js, SheetJS, and Font Awesome.<br>2. Simulate modified SRI hash in local copy. | Pinned CDN assets carry `integrity="sha384-..."` and `crossorigin="anonymous"`; browser blocks execution if CDN payload hash mismatches. |
| **TC-SEC-08** | Admin credential change re-authentication & username uniqueness | Logged in as `admin` in Master Settings | 1. Attempt to change `operator` password with wrong `currentPassword` (`401`/`403`).<br>2. Attempt to rename `operator` username to `"supervisor"` (`400`/`409` collision). | Server `PUT /api/auth` verifies Admin's current password via Supabase Auth before any update, enforces 5-attempt rate-limiting on password verification, and blocks duplicate usernames across roles. |
