# HR Staging rollout and recovery

**Hold for live preflight and explicit approval.** This is a runbook, not a deployment script. Use PowerShell from the repository root. Never use the default Attendance Worker configuration for these commands. Do not supply credentials in command arguments or store them in the repository.

## Local and read-only checks

The local generator reuses the repository's approved Staging IDs, Firebase project, tenant, R2 and origins. It refuses to overwrite a generated configuration. Inspect any existing generated file before reusing it. Use a secure authenticated operator session for remote reads.

```powershell
$ErrorActionPreference = 'Stop'
$attendance = '.wrangler.attendance-staging.local.generated.jsonc'
$core = 'wrangler.core.staging.jsonc'
$db = 'malikat-staging-attendance'
function Invoke-HrWrangler {
  & node node_modules/wrangler/bin/wrangler.js @args
  if ($LASTEXITCODE -ne 0) { throw 'Wrangler failed. Stop the rollout.' }
}
node scripts/prepare-hr-staging.mjs --write
if ($LASTEXITCODE -ne 0) { throw 'Staging isolation check failed' }
Invoke-HrWrangler deployments list --config $core
Invoke-HrWrangler deployments list --config $attendance
Invoke-HrWrangler d1 migrations list $db --remote --config $attendance
$readiness = Get-Content -Raw scripts/hr-staging-readiness.sql
Invoke-HrWrangler d1 execute $db --remote --config $attendance --command $readiness
Invoke-HrWrangler d1 execute $db --remote --config $attendance --command "SELECT sql FROM sqlite_schema WHERE name IN ('attendance_operations_core_pending','attendance_operations_employee_pending')"
Invoke-HrWrangler d1 time-travel info $db --config $attendance
```

Record the current Worker version IDs, immutable frontend preview and D1 bookmark privately. Verify previous versions are available. If either Worker is absent, provision a separate approved first-deployment and rollback plan before continuing.

Require four compatible columns, zero unexpected tenants, zero duplicate pending groups and no unreconciled administrator operations. Investigate any repeated punch groups against the work date and legitimate multi-interval evidence. Do not merge or remove data automatically. Require 0001–0009 already applied and **only 0010** pending. If the index already exists, verify its exact columns and predicate and resolve any ledger discrepancy before proceeding. An existing index with a different definition is not corrected by IF NOT EXISTS.

## Future approved change window only

Pause Staging HR writes and rerun readiness. Preserve evidence and keep scheduled triggers disabled. D1 migration apply processes all pending migrations. Stop if the list changed.

```powershell
Invoke-HrWrangler d1 migrations apply $db --remote --config $attendance
Invoke-HrWrangler d1 migrations list $db --remote --config $attendance
Invoke-HrWrangler d1 execute $db --remote --config $attendance --command $readiness
Invoke-HrWrangler d1 execute $db --remote --config $attendance --command "SELECT sql FROM sqlite_schema WHERE name='attendance_operations_core_pending'"
```

Require one unique partial index on (salon_id, employee_id) for non-completed admin operations. Check for zero duplicate groups. Stop on any unexpected result.

```powershell
Invoke-HrWrangler deploy --config $core
Invoke-HrWrangler deploy --config $attendance
& .\node_modules\.bin\vite.cmd build --mode staging --outDir dist-hr-staging
if ($LASTEXITCODE -ne 0) { throw 'Staging frontend build failed' }
```

Publish only the Staging build through the approved isolated preview workflow. Confirm the preview origin is in the approved allowlist. Never promote the default web build. Verify both endpoints against the approved Staging origins before sending requests.

```powershell
node scripts/prepare-hr-staging.mjs
if ($LASTEXITCODE -ne 0) { throw 'Staging isolation check failed' }
$envFile = Get-Content .env.staging.local
function Get-HrStagingOrigin([string]$key, [string]$worker) {
  $matchesForKey = @($envFile | Where-Object { $_.StartsWith("$key=") })
  if ($matchesForKey.Count -ne 1) { throw 'Ambiguous Staging endpoint' }
  $origin = $matchesForKey[0].Split('=',2)[1].Trim().Trim('"').TrimEnd('/')
  if ($origin -notmatch ('^https://' + [regex]::Escape($worker) + '\.[a-z0-9-]+\.workers\.dev$')) { throw 'Unexpected endpoint' }
  return $origin
}
$a = Get-HrStagingOrigin 'VITE_ATTENDANCE_WORKER_URL' 'malikat-staging-attendance'
$c = Get-HrStagingOrigin 'VITE_CORE_WORKER_URL' 'malikat-staging-core-api'
$health = Invoke-RestMethod "$a/health"
if (!$health.ok -or !$health.databaseReady -or !$health.coreDatabaseReady -or $health.salonId -ne 'staging') { throw 'Attendance health failed' }
if ((Invoke-WebRequest "$c/api/core/health" -UseBasicParsing).StatusCode -ne 200) { throw 'Core health failed' }
Invoke-HrWrangler d1 execute $db --remote --config $attendance --command $readiness
```

Use synthetic Staging employees. Check create, update, targeted deletion, denied permissions, replay after account linking, open-shift adoption, the two audit identities, draft reload, cross-user isolation and narrow/mobile layouts. Compare approved and paid payroll entries before and after each correction. Require unchanged locked money and exactly the expected residual settlement. No automated cron is enabled. Retry pending corrections through their original operation IDs and verify completion before re-opening writes.

## Recovery

Keep writes paused on any failed check. Restore the previous immutable frontend preview using its recorded deployment. Enter only the recorded **Staging** version IDs.

```powershell
$previousAttendance = Read-Host 'Previous Staging Attendance version ID'
$previousCore = Read-Host 'Previous Staging Core version ID'
if (!$previousAttendance -or !$previousCore) { throw 'Missing previous version' }
Invoke-HrWrangler rollback $previousAttendance --config $attendance
Invoke-HrWrangler rollback $previousCore --config $core
Invoke-HrWrangler deployments list --config $attendance
Invoke-HrWrangler deployments list --config $core
Invoke-HrWrangler d1 execute $db --remote --config $attendance --command $readiness
```

Retain the additive index and all audit, attendance and payroll rows. Worker rollback does not reverse D1 changes. Older code may not understand Core-only rows. Keep affected workflows paused until a compatible version is verified. Never replay settlements with a new operation ID. If data restoration is required, preserve the current state, assess intervening writes against the recorded bookmark and obtain a separate recovery decision. Do not automatically restore a database, drop the index or modify the migration ledger.
