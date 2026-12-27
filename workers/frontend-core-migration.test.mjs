import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { listCatalogRows } from "./core/repositories/catalog-admin.js";

test("frontend migration guard passes", () => {
  const result = spawnSync(
    process.execPath,
    ["scripts/check-frontend-core-migration.mjs"],
    { encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("Core Worker URL is mandatory without retired source-selection flags", () => {
  const source = readFileSync(
    "src/config/dataSourceFlags.ts",
    "utf8"
  );
  assert.match(source, /export function requireCoreWorkerUrl/);
  assert.match(source, /CORE_D1_CONFIG_ERROR: VITE_CORE_WORKER_URL is required/);
  assert.doesNotMatch(source, /getDataSourceFlags|VITE_USE_CORE_D1|VITE_USE_PACKAGES_D1|VITE_USE_R2_FILES|requirePackagesWorkerUrl/);
});

test("booking resolver is pinned to Core D1 without Firestore fallback", () => {
  const source = readFileSync(
    "src/services/bookingDataSource.ts",
    "utf8"
  );
  assert.match(
    source,
    /resolveBookingDataSource\(\): BookingDataSource \{\s*return resolveCoreBookingDataSource\(\);/
  );
  assert.doesNotMatch(source, /firestoreBookingDataSource/);
  assert.doesNotMatch(source, /if \(flags\.useCoreD1\)/);
  assert.match(source, /readonly kind: "d1";/);
  assert.doesNotMatch(source, /readonly kind: "firestore"/);
});

test("live booking compatibility facade never selects a legacy data source", () => {
  const facade = readFileSync("src/services/bookingDataSourceCompat.ts", "utf8");
  const publicBooking = readFileSync("src/pages/Booking.tsx", "utf8");
  assert.match(publicBooking, /from "\.\.\/services\/bookingDataSourceCompat"/);
  assert.match(facade, /return resolveCoreBookingDataSource\(\);/);
  assert.doesNotMatch(facade, /\bresolveBookingDataSource\b|mode\s*===/);
  assert.match(facade, /export type BookingDataSourceMode = "auto" \| "core";/);
});

test("retired strict-Firebase catalog fallback shim stays absent", () => {
  assert.equal(
    existsSync("src/data/catalogFallback.ts"),
    false,
    "Unused static catalog fallback facade must not return"
  );
  assert.equal(
    existsSync("src/config/strictFirebase.ts"),
    false,
    "Retired VITE_STRICT_FIREBASE source gate must not return"
  );
  const pricing = readFileSync("src/pages/Pricing.tsx", "utf8");
  assert.match(pricing, /CoreCatalogService\.listSections\(true\)/);
});

test("orphan Firestore staff facades stay absent without changing Core onboarding", () => {
  assert.equal(
    existsSync("src/helpers/EmployeeService.ts"),
    false,
    "Unconsumed direct-Firestore staff helper must not return"
  );
  assert.equal(
    existsSync("src/services/adminStaffService.ts"),
    false,
    "Unconsumed Firebase callable staff-create frontend wrapper must not return"
  );
  const editor = readFileSync("src/pages/dashboardEmployees/EmployeeEditorModal.tsx", "utf8");
  const coordinator = readFileSync("src/services/employeeOnboardingCoordinator.ts", "utf8");
  assert.match(editor, /onboarding: createLogin/);
  assert.doesNotMatch(coordinator, /CoreHrService\.saveEmployee\s*=/);
  assert.match(coordinator, /saveEmployeeWithOnboarding/);
  assert.match(coordinator, /CoreAccountService\.create/);
  assert.match(coordinator, /CoreHrService\.saveEmployee/);
});

test("retired Firestore package CRUD has no frontend runtime or type consumers", () => {
  assert.equal(
    existsSync("src/services/firestorePackages.ts"),
    false,
    "Unconsumed Firebase package CRUD implementation must not return"
  );
  const shared = readFileSync("src/types/bookingShared.ts", "utf8");
  const cart = readFileSync("src/helpers/bookingCartUtils.ts", "utf8");
  assert.ok(shared.includes("export type PackageServiceItem = {"));
  assert.ok(shared.includes("services: PackageServiceItem[]"));
  assert.ok(cart.includes('import type { CartItem, PackageServiceItem } from "../types/bookingShared"'));
  assert.ok(!shared.includes("services/firestorePackages"));
  assert.ok(!cart.includes("services/firestorePackages"));
});

test("unconsumed Firestore catalog CRUD stays retired while Core booking DTOs remain", () => {
  assert.equal(existsSync("src/services/firestoreCatalog.ts"), false);
  const dto = readFileSync("src/types/bookingCatalog.ts", "utf8");
  const dataSource = readFileSync("src/services/bookingDataSource.ts", "utf8");
  const facade = readFileSync("src/services/bookingDataSourceCompat.ts", "utf8");
  const mapper = readFileSync("src/services/coreBookingMappers.ts", "utf8");
  const bookingPage = readFileSync("src/pages/Booking.tsx", "utf8");
  for (const name of ["SectionDoc", "CategoryDoc", "ServiceDoc"]) {
    assert.ok(dto.includes(`export type ${name} = {`));
  }
  assert.ok(dto.includes("السعر: number;"));
  assert.ok(dto.includes("المدة: number;"));
  for (const source of [dataSource, facade, mapper]) {
    assert.ok(source.includes('from "../types/bookingCatalog"'));
    assert.ok(!source.includes('from "./firestoreCatalog"'));
  }
  assert.ok(bookingPage.includes('from "../types/bookingCatalog"'));
  assert.ok(!bookingPage.includes('from "../services/firestoreCatalog"'));
  assert.ok(dataSource.includes("resolveCoreBookingDataSource"));
});

test("retired Firestore staff public reader stays absent while Core booking staff DTOs remain", () => {
  assert.equal(existsSync("src/services/firestoreStaffPublic.ts"), false);
  const dto = readFileSync("src/types/bookingStaff.ts", "utf8");
  assert.ok(dto.includes("export type StaffPublicDoc = {"));
  assert.ok(dto.includes("export type StaffPublicWithId = StaffPublicDoc & { id: string };"));
  const sources = [
    "src/services/bookingDataSource.ts",
    "src/services/bookingDataSourceCompat.ts",
    "src/services/coreBookableStaffService.ts",
    "src/services/coreBookingMappers.ts",
    "src/pages/DashboardBookings.tsx",
    "src/pages/Booking.tsx",
  ];
  for (const path of sources) {
    const source = readFileSync(path, "utf8");
    assert.ok(source.includes('from "../types/bookingStaff"'), path);
    assert.ok(!source.includes("services/firestoreStaffPublic"), path);
    assert.ok(!source.includes('from "./firestoreStaffPublic"'), path);
  }
  const dataSource = readFileSync("src/services/bookingDataSource.ts", "utf8");
  assert.ok(dataSource.includes("resolveCoreBookingDataSource"));
});

test("booking DTOs and reports are decoupled from legacy Firestore bookings", () => {
  const dto = readFileSync("src/types/bookingRecord.ts", "utf8");
  const reportService = readFileSync("src/services/coreBookingReadService.ts", "utf8");
  const reportPage = readFileSync("src/pages/DashboardReports.tsx", "utf8");
  assert.ok(dto.includes("export type BookingDoc = {"));
  assert.ok(dto.includes("export type BookingDocWithId = BookingDoc & { id: string };"));
  assert.ok(dto.includes('import type { Timestamp } from "firebase/firestore";'));
  assert.ok(!dto.includes("getDocs("));
  assert.ok(!dto.includes("setDoc("));
  assert.ok(reportService.includes("CoreBookingService.list()"));
  assert.ok(reportService.includes("coreBookingToLegacy"));
  assert.ok(reportPage.includes('from "../services/coreBookingReadService"'));
  assert.ok(!reportPage.includes('from "../services/firestoreBookings"'));
  const paths = ["src/services/bookingDataSource.ts","src/services/checkoutCoreBookingService.ts","src/services/bookingDataSourceCompat.ts","src/pages/Dashboard.tsx","src/pages/DashboardQueueTv.tsx","src/services/coreBookingMappers.ts","src/pages/hr/EmployeeOverview.tsx","src/pages/dashboardEmployees/shared.ts","src/pages/DashboardBookings.tsx","src/pages/DashboardBookings.helpers.ts","src/services/bookingDataSources/coreD1BookingDataSource.ts"];
  for (const path of paths) {
    const source = readFileSync(path, "utf8");
    assert.ok(source.includes("types/bookingRecord"), path);
    assert.ok(!source.includes('from "./firestoreBookings"'), path);
    assert.ok(!source.includes('from "../firestoreBookings"'), path);
    assert.ok(!source.includes('from "../services/firestoreBookings"'), path);
    assert.ok(!source.includes('from "../../services/firestoreBookings"'), path);
  }
});

test("employee monthly booking statistics use Core-only reader with the original scope contract", () => {
  const employee = readFileSync("src/pages/DashboardEmployees.tsx", "utf8");
  const service = readFileSync("src/services/coreBookingReadService.ts", "utf8");
  assert.ok(employee.includes('from "../services/coreBookingReadService"'));
  assert.ok(employee.includes('from "../types/bookingRecord"'));
  assert.ok(employee.includes("await listCoreBookings({"));
  assert.ok(!employee.includes('from "../services/firestoreBookings"'));
  for (const token of [
    "dateFrom?: string",
    "dateTo?: string",
    "statuses?: BookingStatus[]",
    "scope?.dateFrom",
    "scope?.dateTo",
    "scope?.statuses",
  ]) {
    assert.ok(service.includes(token), `Missing scoped Core booking read: ${token}`);
  }
  assert.ok(service.includes("CoreBookingService.list()"));
  assert.ok(service.includes("coreBookingToLegacy"));
  assert.ok(!service.includes("firebase/firestore"));
});

test("frontend runtime has no remaining import of the retired Firestore bookings module", () => {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = dir + "/" + entry.name;
      return entry.isDirectory()
        ? walk(path)
        : /\.(?:tsx?|jsx?)$/.test(entry.name)
          ? [path]
          : [];
    });
  const importRule = /(?:from\s*["']|import\s*\(\s*["']|require\s*\(\s*["'])[^"']*\/firestoreBookings["']/;
  const files = walk("src");
  assert.ok(files.length > 100, "Expected to scan the complete source tree");
  for (const path of files) {
    const source = readFileSync(path, "utf8");
    assert.doesNotMatch(source, importRule, "Unexpected legacy booking import in " + path);
  }
});

test("Firestore bookings module remains retired while migration history remains available", () => {
  assert.equal(existsSync("src/services/firestoreBookings.ts"), false);
  const audit = readFileSync("scripts/audit-legacy-booking-runtime.mjs", "utf8");
  const migration = readFileSync("scripts/migrate-core-firestore-to-d1.mjs", "utf8");
  assert.match(audit, /Firestore bookings module import/);
  assert.match(migration, /firestore|migration/i);
  const source = readFileSync("src/services/coreBookingReadService.ts", "utf8");
  assert.match(source, /CoreBookingService\.list\(\)/);
});

test("orphan Firestore availability index and read profiler stay out of runtime", () => {
  const retired = [
    "src/services/firestoreAvailabilityDays.ts",
    "src/services/firestoreReadStats.ts",
  ];
  for (const file of retired) {
    assert.equal(existsSync(file), false, "Retired module returned: " + file);
  }

  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = dir + "/" + entry.name;
      return entry.isDirectory()
        ? walk(path)
        : /\.(?:tsx?|jsx?)$/.test(entry.name)
          ? [path]
          : [];
    });
  const importRule = /(?:from\s*["']|import\s*\(\s*["']|require\s*\(\s*["'])[^"']*\/(?:firestoreAvailabilityDays|firestoreReadStats)["']/;
  const files = walk("src");
  assert.ok(files.length > 100, "Expected complete src source scan");
  for (const file of files) {
    assert.doesNotMatch(readFileSync(file, "utf8"), importRule, file);
  }

  // The separate one-time backfill is intentionally preserved in DEV tooling.
  assert.equal(existsSync("src/services/firestoreAvailabilityBackfill.ts"), true);
  const debug = readFileSync("src/services/firestoreDebug.ts", "utf8");
  assert.ok(debug.includes('from "./firestoreAvailabilityBackfill"'));
  assert.ok(readFileSync("src/main.tsx", "utf8").includes('import("./services/firestoreDebug")'));
});

test("account deletion remains Core-only without resurrecting orphan Firebase hard-delete frontend", () => {
  assert.equal(
    existsSync("src/services/adminAccountDeletionService.ts"),
    false,
    "Retired two-step D1/Firebase Auth hard-delete wrapper must not return"
  );
  const ui = readFileSync("src/pages/settings/SettingsUsers.tsx", "utf8");
  const facade = readFileSync("src/services/CoreAccountService.ts", "utf8");
  const core = readFileSync("workers/core/repositories/accounts.js", "utf8");
  const worker = readFileSync("workers/core/index.js", "utf8");

  assert.ok(ui.includes("CoreAccountService.remove(account.id)"));
  assert.ok(ui.includes("بدون حذف سجل الهوية من Firebase"));
  assert.ok(facade.includes("/api/admin/accounts/${encodeURIComponent(id)}"));
  assert.match(core, /export async function deleteAccount\(/);
  assert.ok(core.includes("return updateAccount(db, salonId, id, { status: 'deleted' }, actor, { allowDeletion: true })"));
  assert.ok(core.includes("ACCOUNT_DELETE_ENDPOINT_REQUIRED"));
  assert.ok(core.includes("ACCOUNT_SELF_DELETE_FORBIDDEN"));
  assert.match(core, /if \(status === 'deleted' \|\| account\.deleted_at\) throw new AppError\(403, 'ACCOUNT_DELETED'\)/);
  assert.ok(worker.includes('requirePermission(ctx, "accounts.delete")'));

  const scan = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((item) => {
    const child = directory + "/" + item.name;
    return item.isDirectory()
      ? scan(child)
      : /\.(?:ts|tsx|js|jsx)$/.test(item.name) ? [child] : [];
  });
  const files = scan("src");
  assert.ok(files.length > 100);
  for (const file of files) {
    const code = readFileSync(file, "utf8");
    assert.ok(!code.includes("adminAccountDeletionService"), file);
    assert.ok(!code.includes("adminDeleteUserAccount"), file);
  }
});

test("core API client sends a bearer token without logging it", () => {
  const source = readFileSync(
    "src/services/coreApiClient.ts",
    "utf8"
  );
  assert.match(source, /Authorization: `Bearer \$\{token\}`/);
  assert.doesNotMatch(source, /console\.(log|debug|info)\([^)]*token/);
});

test("package saga uses deterministic operation keys and release compensation", () => {
  const source = readFileSync(
    "src/services/packageBookingSaga.ts",
    "utf8"
  );
  assert.match(source, /packageSagaOperationId/);
  assert.match(source, /PackageOperationsService\.reserve/);
  assert.match(source, /PackageOperationsService\.release/);
  assert.match(source, /Promise\.allSettled/);
});

test("booking pages use one Core availability engine", () => {
  for (const file of [
    "src/pages/Booking.tsx",
    "src/features/internal-booking-v2/BookingInternalV2.tsx",
  ]) {
    const source = readFileSync(file, "utf8");
    assert.match(source, /getStaffAvailability|listCoreBookableStaffForDate/);
    assert.doesNotMatch(source, /collection\([^\n]*["']booking_slots["']/);
    assert.doesNotMatch(source, /doc\([^\n]*["']availability_days["']/);
  }

  assert.equal(existsSync("src/pages/BookingInternal.tsx"), false, "historical BookingInternal wrapper must stay deleted");
});

test("public booking loads catalog, packages, settings and files from Core-only services", () => {
  const source = readFileSync("src/pages/Booking.tsx", "utf8");
  assert.match(source, /listActiveCategoriesBySection\(sectionId, SALON_ID, "core"\)/);
  assert.match(source, /listActiveServices\(\{ sectionId \}, SALON_ID, "core"\)/);
  assert.match(source, /listActiveSections\(SALON_ID, "core"\)/);
  assert.match(source, /PackageService\.getActive\(\)/);
  assert.match(source, /CoreSettingsService\.get<any>\("app"\)/);
  assert.match(source, /ClientPortalService\.snapshot\(\)/);
  assert.match(source, /CoreMediaService/);
  assert.match(source, /uploadCoreMedia\(\s*"booking-hair-guide",\s*file,\s*mediaSession/);
  assert.match(source, /getPublicMediaUrl\(mediaReceipt\.fileName\)/);
  assert.doesNotMatch(source, /\buploadFileToR2\b/);
  assert.doesNotMatch(source, /\/api\/r2-upload\b/);
  assert.doesNotMatch(source, /\/api\/r2-presign\b/);
  assert.doesNotMatch(source, /firebase\/firestore|firebase\/storage/);
  assert.doesNotMatch(source, /firestorePackages|createOrLoadUserProfile|getDataSourceFlags/);
});

test("Core availability service caches per staff day and supports invalidation", () => {
  const source = readFileSync(
    "src/services/CoreAvailabilityService.ts",
    "utf8"
  );
  assert.match(source, /\/api\/core\/availability/);
  assert.match(source, /CACHE_TTL_MS/);
  assert.match(source, /invalidate\(/);
});

test("checkout never increments legacy Firestore package usage after Core booking", () => {
  const checkout = readFileSync("src/pages/Checkout.tsx", "utf8");
  assert.doesNotMatch(checkout, /firestorePackages|incrementPackageUsage/);
  assert.match(checkout, /checkoutCoreBookingService/);
});

test("mixed package booking delegates reservation references to the atomic Core transaction", () => {
  const source = readFileSync(
    "src/services/bookingDataSources/coreD1BookingDataSource.ts",
    "utf8"
  );
  const bookings = readFileSync("workers/core/repositories/bookings.js", "utf8");
  const migration = readFileSync(
    "migrations/core/0115_atomic_booking_package_reservations.sql",
    "utf8"
  );
  assert.doesNotMatch(source, /createBookingWithPackageSaga/);
  assert.match(bookings, /buildAtomicPackageReservationStatements/);
  assert.match(bookings, /package_reservation_id = reservationId/);
  assert.match(migration, /package_reservation_missing/);
  assert.match(source, /bookingDate:/);
  assert.match(source, /startTime:/);
});

test("Phase 5 facades use the correct Core source strategy", () => {
  const financeChecks = [
    ["src/services/CoreIncomeService.ts", /CoreFinanceService/],
    ["src/services/CoreExpenseService.ts", /CoreFinanceService/],
  ];

  for (const [file, servicePattern] of financeChecks) {
    const source = readFileSync(file, "utf8");
    assert.match(source, servicePattern);
    assert.doesNotMatch(source, /firebase\/firestore/);
    assert.doesNotMatch(source, /getDataSourceFlags/);
  }

  const coreOnlyChecks = [
    ["src/services/coreBookingReadService.ts", /CoreBookingService/],
    ["src/services/logService.ts", /CoreAuditService/],
  ];

  for (const [file, servicePattern] of coreOnlyChecks) {
    const source = readFileSync(file, "utf8");
    assert.match(source, servicePattern);
    assert.doesNotMatch(source, /getDataSourceFlags|useCoreD1|useBookingsD1/);
  }

  const offers = readFileSync("src/services/firestoreOffers.ts", "utf8");
  assert.match(offers, /CoreOfferService/);
  assert.doesNotMatch(offers, /firebase\/firestore/);
  assert.doesNotMatch(offers, /getDataSourceFlags/);
});

test("Phase 5 migration adds admin operations without forcing unique client phones", () => {
  const migration = readFileSync("migrations/core/0004_admin_operations.sql", "utf8");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS service_sections/i);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS refunds/i);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS audit_logs/i);
  assert.match(migration, /voided_at/i);
  assert.doesNotMatch(migration, /CREATE\s+UNIQUE\s+INDEX[^;]*clients[^;]*phone_normalized/is);
});

test("dashboard refund workflows use Core refunds without a Firestore branch", () => {
  const dashboard = readFileSync("src/pages/DashboardBookings.tsx", "utf8");
  const internalV2 = readFileSync("src/features/internal-booking-v2/BookingInternalV2.tsx", "utf8");

  assert.match(dashboard, /CoreRefundService/);
  assert.doesNotMatch(dashboard, /getDataSourceFlags\(\)\.useCoreD1/);
  assert.doesNotMatch(dashboard, /firebase\/firestore/);
  assert.match(dashboard, /CoreRefundService\.create/);
  assert.match(dashboard, /CoreRefundService\.remove/);
  assert.match(dashboard, /idempotencyKey:\s*`dashboard-refund:/);

  assert.equal(existsSync("src/pages/BookingInternal.tsx"), false, "legacy internal booking entrypoint must stay deleted");
  assert.doesNotMatch(internalV2, /CoreRefundService|getDataSourceFlags/);
});

test("Core migration preserves explicit halala fields", () => {
  const source = readFileSync("scripts/migrate-core-firestore-to-d1.mjs", "utf8");
  assert.match(source, /function moneyHalalas/);
  assert.match(source, /amountHalalas/);
  assert.match(source, /totalHalalas/);
});

test("Core migration writes D1 SQL through a file without explicit transactions", () => {
  const source = readFileSync("scripts/migrate-core-firestore-to-d1.mjs", "utf8");
  assert.match(source, /wrangler[\s\S]*d1[\s\S]*execute[\s\S]*--file/);
  assert.match(source, /mkdtempSync/);
  assert.doesNotMatch(source, /"BEGIN TRANSACTION;"/);
  assert.doesNotMatch(source, /"COMMIT;"/);
});

test("Core and package migrations share client canonicalization policy", () => {
  const core = readFileSync("scripts/migrate-core-firestore-to-d1.mjs", "utf8");
  const packages = readFileSync("scripts/migrate-session-packages-firestore-to-d1.mjs", "utf8");
  const shared = readFileSync("scripts/migration-client-canonicalization.mjs", "utf8");
  assert.match(core, /migration-client-canonicalization\.mjs/);
  assert.match(packages, /migration-client-canonicalization\.mjs/);
  assert.match(shared, /activePackageIds/);
  assert.match(shared, /client_alias_conflict/);
});

test("dashboard bookings refresh from Core D1 without a Firestore source switch", () => {
  const service = readFileSync("src/services/coreBookingReadService.ts", "utf8");
  const dashboard = readFileSync("src/pages/DashboardBookings.tsx", "utf8");
  const contract = readFileSync("src/types/bookingRecord.ts", "utf8");

  assert.equal(existsSync("src/services/firestoreBookings.ts"), false);
  assert.match(service, /CoreBookingService\.list\(\)/);
  assert.match(service, /scopeAllowsBooking/);
  assert.match(contract, /export type BookingDocWithId/);
  assert.doesNotMatch(service, /firebase\/firestore|getDataSourceFlags|readFirestoreBookings/);
  assert.match(dashboard, /CoreBookingService\.list\(\)/);
  assert.match(dashboard, /requestInFlight/);
  assert.match(dashboard, /visibilitychange/);
  assert.match(dashboard, /addEventListener\("focus", refreshWhenActive\)/);
  assert.doesNotMatch(dashboard, /setInterval\([\s\S]{0,80}loadCoreBookings/);
  assert.doesNotMatch(dashboard, /watchAllBookings|getDataSourceFlags|firebase\/firestore/);
  assert.match(dashboard, /تحديث البيانات/);
});

test("internal booking V2 uses dated Core HR staff and scheduleWindows", () => {
  const v2Source = readFileSync("src/features/internal-booking-v2/BookingInternalV2.tsx", "utf8");
  assert.match(v2Source, /listCoreBookableStaffForDate/);
  assert.match(v2Source, /getCoreStaffBookableStartSlots/);
  assert.match(v2Source, /getStaffAvailability/);
  assert.doesNotMatch(v2Source, /filterStaffForInternalBookingTarget|filterStaffSlotsByWorkingHours|isStaffAvailableForDate|isStaffOperationallyActiveForDate/);
  assert.doesNotMatch(v2Source, /firestoreStaffPublic|staff_public|bookingDataSourceCompat/);
  assert.doesNotMatch(v2Source, /Wessam|وسام/i);
});

test("backdated dates are exposed only by internal booking V2 and require confirmation", () => {
  const v2 = readFileSync("src/features/internal-booking-v2/BookingInternalV2.tsx", "utf8");
  const publicBooking = readFileSync("src/pages/Booking.tsx", "utf8");
  const coreService = readFileSync("src/services/CoreBookingService.ts", "utf8");
  const coreDataSource = readFileSync("src/services/bookingDataSources/coreD1BookingDataSource.ts", "utf8");

  assert.match(v2, /DashboardDatePickerV2[\s\S]{0,220}value=\{bookingDate\}/);
  assert.match(v2, /isPastBookingDate/);
  assert.match(v2, /أنت تقوم بإنشاء حجز بتاريخ سابق/);
  assert.match(v2, /تأكيد وإنشاء الحجز/);
  assert.match(v2, /submittingRef\.current/);
  assert.match(publicBooking, /id="bookingDate"[\s\S]{0,220}min=\{todayISO\(\)\}/);
  assert.match(publicBooking, /const isPast = cell\.iso < todayISO\(\)/);
  assert.match(coreService, /\/api\/core\/internal\/bookings/);
  assert.match(coreDataSource, /CoreBookingService\.createInternal/);
});

test("Core invoice printing is not Firestore-only and supports success reprint rows", () => {
  const dashboard = readFileSync("src/pages/DashboardBookings.tsx", "utf8");
  const coreInvoice = readFileSync("src/services/CoreInvoiceService.ts", "utf8");
  const workerIndex = readFileSync("workers/core/index.js", "utf8");
  const v2Source = readFileSync("src/features/internal-booking-v2/BookingInternalV2.tsx", "utf8");

  assert.match(coreInvoice, /getByBookingId/);
  assert.match(coreInvoice, /query:\s*\{\s*bookingId\s*\}/);
  assert.match(workerIndex, /getInvoiceByBookingId/);
  assert.match(workerIndex, /query\.bookingId\s*\|\|\s*query\.booking_id/);
  assert.match(dashboard, /enrichCoreBookingForInvoicePrint/);
  assert.match(dashboard, /CoreInvoiceService\.getByBookingId/);
  assert.match(dashboard, /CorePaymentService\.list/);
  const printBlockStart = dashboard.indexOf("const handlePrintBookingInvoice");
  const printBlockEnd = dashboard.indexOf("const renderBookingSection");
  const printBlock = dashboard.slice(printBlockStart, printBlockEnd);
  assert.match(printBlock, /getCoreBookingById/);
  assert.doesNotMatch(printBlock, /getDoc\(/);

  assert.match(v2Source, /buildInternalV2InvoiceRows/);
  assert.match(v2Source, /localStorage\.setItem\("allBookings"/);
  assert.match(v2Source, /success-internal/);
  assert.match(v2Source, /paymentMethod === "mixed"/);
  assert.match(v2Source, /paymentType === "none"/);
  assert.doesNotMatch(v2Source, /CoreAuditService/);
});

test("internal booking V2 uses shared discount snapshot flow instead of hardcoded zero discounts", () => {
  const v2Source = readFileSync("src/features/internal-booking-v2/BookingInternalV2.tsx", "utf8");
  const coreDataSource = readFileSync("src/services/bookingDataSources/coreD1BookingDataSource.ts", "utf8");
  const helper = readFileSync("src/helpers/bookingDiscountSnapshot.ts", "utf8");
  const migration = readFileSync("migrations/core/0006_booking_discount_snapshots.sql", "utf8");

  assert.match(v2Source, /buildDiscountSnapshot/);
  assert.match(v2Source, /CoreOfferService\.list/);
  assert.match(v2Source, /isCoreOfferActiveNow/);
  assert.match(v2Source, /CoreSettingsService\.get<InternalBookingAppSettings>\("app"\)/);
  assert.match(v2Source, /discountSnapshot/);
  assert.match(v2Source, /discountMode === "offer"/);
  assert.match(v2Source, /discountMode === "coupon"/);
  assert.match(v2Source, /setDiscountMode\("fixed"\)/);
  assert.match(v2Source, /setDiscountMode\("percent"\)/);
  assert.doesNotMatch(v2Source, /className="is-discount"[\s\S]{0,120}<strong>0 ر\.س<\/strong>/);
  assert.match(coreDataSource, /discountSnapshot/);
  assert.match(coreDataSource, /discountHalalasForBooking/);
  assert.match(coreDataSource, /finalHalalasForBooking/);
  assert.match(helper, /eligibleSubtotalHalalas/);
  assert.match(helper, /usageCount/);
  assert.match(migration, /discount_snapshot_json/);
  assert.match(migration, /final_total_halalas/);
});


test("internal booking pricing keeps catalog, agreed price, discount and payment separate", () => {
  const v2 = readFileSync(
    "src/features/internal-booking-v2/BookingInternalV2.tsx",
    "utf8"
  );
  const dataSource = readFileSync(
    "src/services/bookingDataSources/coreD1BookingDataSource.ts",
    "utf8"
  );
  const bookingRepo = readFileSync(
    "workers/core/repositories/bookings.js",
    "utf8"
  );
  const permissions = readFileSync("src/helpers/permissions.ts", "utf8");
  const migration = readFileSync(
    "migrations/core/0083_internal_booking_price_adjustments.sql",
    "utf8"
  );
  const clientPortal = readFileSync(
    "src/services/ClientPortalService.ts",
    "utf8"
  );
  const clientPortalRepo = readFileSync(
    "workers/core/repositories/client-portal.js",
    "utf8"
  );

  assert.match(v2, /bookings\.price\.adjust/);
  assert.match(v2, /bookings\.discount\.apply/);
  assert.match(v2, /disabled=\{!canAdjustBookingPrice\}/);
  assert.match(v2, /disabled=\{!canApplyManualDiscount\}/);
  assert.match(v2, /لا تملك صلاحية تعديل سعر الحجز/);
  assert.match(v2, /الخصم اليدوي يحتاج صلاحية مستقلة/);
  assert.match(v2, /سعر الكتالوج/);
  assert.match(v2, /سعر الحجز المعدل/);
  assert.match(v2, /سبب تعديل السعر/);
  assert.match(v2, /bookingPriceForService/);
  assert.match(v2, /originalAmountHalalas:\s*toHalalas\(bookingPriceForService\(service\)\)/);
  assert.match(v2, /bookingPrice:\s*itemOriginal/);
  assert.match(v2, /priceAdjustmentReason:/);
  assert.match(v2, /bookingPriceByService/);
  assert.doesNotMatch(
    v2,
    /buildInternalV2InvoiceRows[\s\S]*?catalogPriceAtBooking/
  );

  assert.match(dataSource, /booking\.bookingPrice/);
  assert.match(dataSource, /priceAdjustmentReason/);
  assert.match(bookingRepo, /catalog_unit_price_halalas/);
  assert.match(bookingRepo, /booking_price_adjusted/);
  assert.match(bookingRepo, /allowPriceAdjustment/);
  assert.match(bookingRepo, /allowManualDiscount/);

  assert.match(permissions, /"bookings\.price\.adjust"/);
  assert.match(permissions, /"bookings\.discount\.apply"/);
  assert.match(migration, /catalog_unit_price_halalas/);
  assert.match(migration, /price_adjustment_reason/);
  assert.match(migration, /price_adjusted_by_uid/);
  assert.match(migration, /price_adjusted_at/);
  assert.match(migration, /FROM roles r/);
  assert.doesNotMatch(
    migration,
    /\('main',\s*'(?:owner|admin|reception)',\s*'bookings\.(?:price\.adjust|discount\.apply)'/
  );

  // Client mapping intentionally exposes only the agreed booking price/final
  // amount. Internal catalog delta and adjustment audit metadata stay hidden.
  const clientMapStart = clientPortal.indexOf("function mapItem");
  const clientMapEnd = clientPortal.indexOf("function mapBooking", clientMapStart);
  const clientMapItem = clientPortal.slice(clientMapStart, clientMapEnd);
  assert.match(clientMapItem, /unit_price_halalas/);
  assert.doesNotMatch(clientMapItem, /catalog_unit_price_halalas/);
  assert.doesNotMatch(clientMapItem, /price_adjustment_reason/);
  assert.doesNotMatch(clientMapItem, /price_adjusted_by_uid/);
  assert.doesNotMatch(clientMapItem, /price_adjusted_at/);

  assert.match(clientPortalRepo, /sanitizeClientBookingItem/);
  assert.match(clientPortalRepo, /delete safe\.catalog_unit_price_halalas/);
  assert.match(clientPortalRepo, /delete safe\.price_adjustment_reason/);
  assert.match(clientPortalRepo, /delete safe\.price_adjusted_by_uid/);
  assert.match(clientPortalRepo, /delete safe\.price_adjusted_at/);

  const incomePage = readFileSync("src/pages/DashboardIncome.tsx", "utf8");
  const bookingsPage = readFileSync("src/pages/DashboardBookings.tsx", "utf8");
  assert.match(incomePage, /إجمالي الحجز \(للقراءة فقط\)/);
  assert.doesNotMatch(
    incomePage,
    /CoreBookingService\.patch\(bookingId, \{[\s\S]{0,240}totalHalalas/
  );
  assert.doesNotMatch(
    dataSource,
    /async updateBooking\(id, patch\)[\s\S]{0,2400}totalHalalas:/
  );
  assert.match(bookingsPage, /إجمالي الحجز \(للقراءة فقط\)/);
  assert.match(bookingsPage, /تعديل السعر لا يتم من الدفع/);
});

test("internal booking disables cross-service overlapping time choices before submit", () => {
  const v2 = readFileSync(
    "src/features/internal-booking-v2/BookingInternalV2.tsx",
    "utf8"
  );

  assert.match(
    v2,
    /bookingLineClientKey\(other\) === currentClientKey/
  );
  assert.match(
    v2,
    /start < otherClientEnd &&\s*otherStart < clientEnd/
  );
  assert.match(
    v2,
    /const conflict = getCartScheduleConflict\(key, selection\.staffId, time\)/
  );
  assert.match(v2, /disabled=\{conflicting\}/);
  assert.match(
    v2,
    /هذا الموعد يتعارض مع خدمة أخرى في نفس حجز العميلة/
  );
});

test("internal booking V2 keeps internal staff visible independently from public booking visibility", () => {
  const helper = readFileSync("src/helpers/bookingAvailabilityUtils.ts", "utf8");
  const v2 = readFileSync("src/features/internal-booking-v2/BookingInternalV2.tsx", "utf8");
  assert.match(helper, /filterStaffForInternalBookingTarget/);
  assert.match(helper, /specialties\.length === 0/);
  assert.match(v2, /requireShowOnBooking:\s*false/);
  assert.doesNotMatch(v2, /filter\(\(staff: any\) => staff\?\.showOnBooking !== false\)/);
});

test("Core refunds are exposed as negative revenue and excluded from expenses", () => {
  const income = readFileSync("src/services/CoreIncomeService.ts", "utf8");
  const expenses = readFileSync("src/services/CoreExpenseService.ts", "utf8");
  const refundsRepo = readFileSync("workers/core/repositories/refunds.js", "utf8");
  const financeRepo = readFileSync("workers/core/repositories/finance.js", "utf8");
  const cleanupMigration = readFileSync("migrations/core/0009_remove_refund_expense_shadows.sql", "utf8");

  assert.match(income, /CoreRefundService\.list\(\)/);
  assert.match(income, /amount:\s*-Math\.abs/);
  assert.match(income, /source:\s*"refund"/);
  assert.match(expenses, /filter\(\(expense\) => !isRefundExpense\(expense\)\)/);
  assert.doesNotMatch(refundsRepo, /INSERT INTO expense_entries/);
  assert.match(financeRepo, /COALESCE\(source_kind/);
  assert.match(cleanupMigration, /DELETE FROM expense_entries/i);
});

test("dashboard reports read finance and payroll from explicit Malikat Core sources", () => {
  const reports = readFileSync("src/pages/DashboardReports.tsx", "utf8");
  assert.match(reports, /listCoreBookings\(\)/);
  assert.match(reports, /listAllIncomeCore\(\)/);
  assert.match(reports, /listAllExpensesCore\(\)/);
  assert.match(reports, /CoreHrService\.listPayrollEntries\(\)/);
  assert.match(reports, /generatePayrollEntriesForMonths/);
  assert.match(reports, /projectCorePayrollEntriesToFinancialRows/);
  assert.match(reports, /refreshInFlight/);
  assert.match(reports, /visibilitychange/);
  assert.doesNotMatch(reports, /setInterval\([\s\S]{0,80}refreshFinancialData/);

  assert.doesNotMatch(reports, /CoreHrService\.listEmployees\(\)/);
  assert.doesNotMatch(reports, /CoreSettingsService/);
  assert.doesNotMatch(reports, /normalizeCoreStaffPayrollRows/);
  assert.doesNotMatch(reports, /helpers\/staffPayroll/);
  assert.match(reports, /return Number\(item\.amount \|\| 0\)/);
  assert.doesNotMatch(reports, /firebase\/firestore/);
  assert.doesNotMatch(reports, /services\/firebase/);
  assert.doesNotMatch(reports, /AppSettingsService/);
  assert.doesNotMatch(reports, /FirestoreReadStats/);
  assert.doesNotMatch(reports, /staff_public/);
  assert.doesNotMatch(reports, /listAllIncomeFS\(/);
  assert.doesNotMatch(reports, /listAllExpensesFS\(/);
  assert.doesNotMatch(reports, /collection\(db/);
  assert.doesNotMatch(reports, /getDocs\(/);
});

test("dashboard income totals each payment row without replacing it with the full booking paid total", () => {
  const income = readFileSync("src/pages/DashboardIncome.tsx", "utf8");
  assert.match(income, /const effectiveAmount = Number\(x\.amount \|\| 0\)/);
  assert.match(income, /const rowEffectiveAmount = \(item: IncomeItem\) => Number\(item\.amount \|\| 0\)/);
  assert.doesNotMatch(income, /bm \? Number\(bm\.paidAmount \|\| 0\) : Number\(item\.amount \|\| 0\)/);
});

test("Core booking responses carry invoice paid totals and V2 retries idempotent financial posting", () => {
  const bookingsRepo = readFileSync("workers/core/repositories/bookings.js", "utf8");
  const mapper = readFileSync("src/services/coreBookingMappers.ts", "utf8");
  const paymentsRepo = readFileSync("workers/core/repositories/payments.js", "utf8");
  const v2 = readFileSync("src/features/internal-booking-v2/BookingInternalV2.tsx", "utf8");
  assert.match(bookingsRepo, /paid_halalas:\s*Number\(invoice\?\.paid_halalas \|\| 0\)/);
  assert.match(mapper, /paidAmount = Math\.max/);
  assert.match(paymentsRepo, /payment_breakdown_json/);
  assert.match(paymentsRepo, /'booking'/);
  assert.match(v2, /recordPaymentWithRetry/);
  assert.match(v2, /لا تعيدي إنشاء (?:الحجوزات|المجموعة كاملة)/);
});


test("internal booking V2 is direct Core-only and cannot read Firestore operational data", () => {
  const v2 = readFileSync("src/features/internal-booking-v2/BookingInternalV2.tsx", "utf8");
  const availabilityHelper = readFileSync("src/helpers/coreBookingAvailability.ts", "utf8");
  const envWeb = readFileSync(".env.web", "utf8");
  assert.match(v2, /const bookingDataSource = resolveCoreBookingDataSource\(\)/);
  assert.match(v2, /bookingDataSource\.createBookingGroup\(\{ parent, items: itemRows \}\)/);
  assert.match(v2, /listCoreBookableStaffForDate/);
  assert.match(v2, /getCoreStaffBookableStartSlots/);
  assert.match(v2, /CoreOfferService\.list\(\{ active: true/);
  assert.match(v2, /CoreSettingsService\.get<InternalBookingAppSettings>\("app"\)/);
  assert.match(v2, /forceFresh:\s*true/);
  assert.match(v2, /bookingDataSource\.updateBooking/);
  assert.match(availabilityHelper, /start \+ service duration \+ buffer/i);
  assert.doesNotMatch(v2, /filterStaffSlotsByWorkingHours|isStaffAvailableForDate|isStaffWorkingAtTime|resolveStaffWorkingWindowsForDate/);
  assert.doesNotMatch(v2, /getDataSourceFlags|bookingDataSourceCompat|AppSettingsService|firestoreOffers/);
  assert.doesNotMatch(v2, /firebase\/firestore|firebase\/storage|services\/firebase/);
  assert.match(v2, /firebase\/auth/);
  assert.match(envWeb, /VITE_CORE_WORKER_URL=https:\/\/queens-salon-core-api\.maedin\.workers\.dev/);
});

test("dashboard booking edit uses Core D1, owner bypasses password, and admins reauthenticate", () => {
  const dashboard = readFileSync("src/pages/DashboardBookings.tsx", "utf8");
  const coreDataSource = readFileSync("src/services/bookingDataSources/coreD1BookingDataSource.ts", "utf8");
  const coreService = readFileSync("src/services/CoreBookingService.ts", "utf8");
  const repo = readFileSync("workers/core/repositories/bookings.js", "utf8");

  assert.match(dashboard, /reauthenticateWithCredential/);
  assert.match(dashboard, /EmailAuthProvider\.credential/);
  assert.match(dashboard, /if \(uiRole === "owner"\) \{\s*openEditBookingModalUnsafe\(b\)/);
  assert.match(dashboard, /sanitizeBookingNoteForEditor/);
  assert.match(dashboard, /resolveBookingDataSource\(\)\.getServiceSections/);
  assert.match(dashboard, /resolveBookingDataSource\(\)\.getActiveStaff/);
  assert.match(dashboard, /className="bk-time-popover"/);
  assert.match(dashboard, /className="bk-time-hours"/);
  assert.match(dashboard, /className="bk-time-minutes"/);
  assert.match(dashboard, /className="bk-time-period"/);
  assert.match(dashboard, /slotStepMin=/);
  assert.doesNotMatch(dashboard, /showPicker\(\)/);
  assert.doesNotMatch(dashboard, /className="bk-edit-time-input"/);
  assert.doesNotMatch(dashboard, /className="bk-edit-picker-native-input"/);
  assert.match(dashboard, /<EditBookingModal target=\{editTarget\} language=\{language\}/);
  assert.match(dashboard, /translateBookingCatalogLabel/);
  assert.match(dashboard, /bookingActivityDisplayText\(event\.title, language\)/);
  assert.match(dashboard, /bookingActivityDisplayText\(change, language\)/);
  assert.match(dashboard, /bookingDateTimeLabelText\(event\.atLabel, language\)/);
  assert.match(dashboard, /label=\{t\("حالة الحجز"\)\}/);
  assert.match(dashboard, /t\("حفظ التعديلات"\)/);
  const bookingLanguage = readFileSync("src/helpers/dashboardBookingsLanguage.ts", "utf8");
  for (const key of [
    "تم تعديل الحجز",
    "الإدارة",
    "القسم",
    "التصنيف",
    "حالة الحجز",
    "حفظ التعديلات",
    "اختيار الوقت",
  ]) {
    assert.match(bookingLanguage, new RegExp(JSON.stringify(key).slice(1, -1)));
  }
  assert.doesNotMatch(dashboard, /const BOOKING_ACTION_PIN/);

  assert.match(dashboard, /coreD1BookingDataSource\.updateBooking\(/);
  assert.match(coreDataSource, /async updateBooking\(/);
  assert.match(coreDataSource, /CoreBookingService\.patch/);
  assert.doesNotMatch(coreDataSource, /CORE_D1_BOOKING_RESCHEDULE_REQUIRES_PHASE6/);

  assert.match(coreDataSource, /reconcilePayment/);
  assert.match(coreDataSource, /clientName/);
  assert.match(coreDataSource, /serviceId/);
  assert.match(coreService, /paidHalalas/);
  assert.match(repo, /Booking details updated from dashboard/);
  assert.match(repo, /DELETE FROM payments WHERE salon_id = \? AND booking_id = \?/);
  assert.match(repo, /UPDATE booking_items/);
});

test("booking references are compact and dashboard delete preserves financial records", () => {
  const reference = readFileSync("src/helpers/bookingReference.ts", "utf8");
  const dashboard = readFileSync("src/pages/DashboardBookings.tsx", "utf8");
  const v2 = readFileSync("src/features/internal-booking-v2/BookingInternalV2.tsx", "utf8");
  const repo = readFileSync("workers/core/repositories/bookings.js", "utf8");
  const migration = readFileSync("migrations/core/0007_booking_soft_delete.sql", "utf8");
  const sequenceMigration = readFileSync("migrations/core/0008_booking_reference_sequence.sql", "utf8");

  assert.match(reference, /QS-/);
  assert.match(reference, /formatBookingReference/);
  assert.match(v2, /createdBookingReference/);
  assert.match(v2, /رقم الحجز/);
  assert.match(dashboard, /setBookings\(\(current\) => current\.filter/);
  assert.match(dashboard, /الاحتفاظ بالفاتورة والمدفوعات والسجل المالي/);
  assert.match(repo, /financialRecordsPreserved:\s*true/);
  assert.match(repo, /deleted_at IS NULL/);
  assert.match(migration, /ALTER TABLE bookings ADD COLUMN deleted_at TEXT/);
  assert.match(sequenceMigration, /VALUES \(\'main\', 10422/);
  assert.match(sequenceMigration, /CREATE TABLE IF NOT EXISTS booking_counters/);
  assert.match(repo, /allocateBookingPublicId/);
  assert.match(repo, /INSERT INTO booking_counters/);
  assert.match(repo, /booking_counters\.last_number\s*\+\s*1/);
  assert.match(repo, /referenceAllocation\.statements/);
  assert.match(repo, /FROM booking_counters WHERE salon_id = \?/);
  assert.match(repo, /await dbBatch\(db, statements\)/);
  assert.match(repo, /json_set\(/);
  assert.doesNotMatch(repo, /await allocateBookingPublicId\(db, salonId\)/);
  assert.match(repo, /'MK-'\s*\|\|\s*last_number/);
  assert.match(repo, /publicId:\s*`MK-\$\{next\}`/);
  assert.match(repo, /last_number BETWEEN 10423 AND 9007199254740991/);
  assert.doesNotMatch(repo, /optionalText\(data\.publicId \|\| data\.public_id\)/);
});

test("internal booking exposes packages and sessions management from Packages D1", () => {
  const v2 = readFileSync("src/features/internal-booking-v2/BookingInternalV2.tsx", "utf8");
  const panel = readFileSync("src/features/internal-booking-v2/PackageSessionsManager.tsx", "utf8");
  const service = readFileSync("src/services/PackageOperationsService.ts", "utf8");
  const routes = readFileSync("workers/packages/routes.js", "utf8");
  const d1 = readFileSync("workers/packages/d1.js", "utf8");

  assert.match(v2, /PackageSessionsManager/);
  assert.match(v2, /الباقات والجلسات/);
  assert.doesNotMatch(v2, /إدارة الحجوزات ستكون في مساحة مستقلة/);
  assert.match(panel, /العميلات المشتركات/);
  assert.match(panel, /سجل الجلسات/);
  assert.match(panel, /تحتاج متابعة/);
  assert.match(panel, /PackageOperationsService\.sessionDashboard/);
  assert.match(panel, /PackageOperationsService\.adjust/);
  assert.match(panel, /تعديل جلسات الباقة/);
  assert.match(panel, /الرصيد بعد التعديل/);
  assert.doesNotMatch(panel, /window\.prompt/);
  assert.match(service, /\/api\/packages\/admin\/session-dashboard/);
  assert.match(service, /normalizePackagesWorkerBaseUrl/);
  assert.match(service, /indexOf\("\/api\/packages"\)/);
  assert.match(routes, /sessionDashboardAdminD1/);
  assert.match(routes, /const pathname = url\.pathname/);
  assert.match(routes, /url\.pathname\.replace/);
  assert.match(d1, /package_transactions/);
  assert.match(d1, /subscribedClients/);
  assert.doesNotMatch(panel, /firebase\/firestore/);
});

test("dashboard exposes standalone attendance device security center in the V2 visual language", () => {
  const dashboard = readFileSync("src/pages/Dashboard.tsx", "utf8");
  const mobileNav = readFileSync("src/components/DashboardMobileNav.tsx", "utf8");
  const page = readFileSync("src/pages/DashboardAttendanceSecurity.tsx", "utf8");
  const service = readFileSync("src/services/attendanceWorkerService.ts", "utf8");
  const worker = readFileSync("workers/attendance-worker.js", "utf8");
  const migration = readFileSync("workers/attendance-migrations/0005_create_attendance_device_security.sql", "utf8");

  assert.match(dashboard, /path="attendance"/);
  assert.match(dashboard, /سجل البصمة والأجهزة/);
  assert.match(mobileNav, /\/dashboard\/attendance/);
  assert.match(page, /Attendance D1/);
  assert.match(page, /سجل البصمات/);
  assert.match(page, /الأجهزة/);
  assert.match(page, /التنبيهات/);
  assert.match(page, /updateAttendanceDeviceStatus/);
  assert.match(service, /\/attendance\/admin\/dashboard/);
  assert.match(worker, /attendance_security_events/);
  assert.match(worker, /blocked_device_attempt/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS attendance_devices/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS attendance_device_assignments/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS attendance_security_events/);
  assert.doesNotMatch(page, /firebase\/firestore/);
});

test("client portal uses authenticated Core D1 snapshot instead of fixed profile counters", () => {
  const profile = readFileSync("src/pages/Profile.tsx", "utf8");
  const service = readFileSync("src/services/ClientPortalService.ts", "utf8");
  const worker = readFileSync("workers/core/index.js", "utf8");

  assert.match(profile, /ClientPortalService\.snapshot\(\)/);
  assert.match(profile, /const kpis = useMemo/);
  assert.match(profile, /const total = bookings\.length/);
  assert.match(profile, /setLoyaltyData\(snapshot\.loyalty\)/);
  assert.doesNotMatch(profile, /points\s*:\s*300/);
  assert.doesNotMatch(profile, /completed\s*:\s*6/);
  assert.match(service, /\/api\/core\/client\/portal/);
  assert.match(service, /\/api\/core\/client\/me/);
  assert.match(worker, /client\/bookings/);
  assert.match(worker, /client\/loyalty/);
  assert.match(worker, /client\/offers/);
  assert.match(worker, /getClientPortalSnapshot/);
  assert.match(worker, /listSelfBookings/);
  assert.match(worker, /getSelfLoyalty/);
  assert.match(worker, /listSelfOffers/);
});

test("client profile and admin Client 360 keep profile fields Core-authoritative", () => {
  const profile = readFileSync("src/pages/Profile.tsx", "utf8");
  const portalService = readFileSync("src/services/ClientPortalService.ts", "utf8");
  const adminRecord = readFileSync(
    "src/features/customers/CustomerRecordModal.tsx",
    "utf8"
  );
  const clientRepo = readFileSync(
    "workers/core/repositories/client-portal.js",
    "utf8"
  );
  const adminRepo = readFileSync(
    "workers/core/repositories/clients.js",
    "utf8"
  );
  const authRegister = readFileSync(
    "workers/core/repositories/auth-register.js",
    "utf8"
  );
  const authService = readFileSync("src/services/authService.ts", "utf8");
  const userProfileService = readFileSync("src/services/userProfile.ts", "utf8");

  assert.match(profile, /ClientPortalService\.patchProfile\(\{[\s\S]*city: updated\.city,[\s\S]*birthdate: updated\.birthdate/);
  assert.match(profile, /ClientPortalService\.patchProfile\(\{\s*avatarUrl: publicUrl/);
  assert.match(profile, /snapshot\.profile\.city/);
  assert.match(profile, /snapshot\.profile\.birthdate/);
  assert.match(profile, /snapshot\.profile\.avatarUrl/);
  assert.doesNotMatch(profile, /updateUserProfile\(/);
  assert.doesNotMatch(profile, /createOrLoadUserProfile\(/);
  assert.doesNotMatch(profile, /isMalikatAdminEmail/);
  assert.match(profile, /Core account role/);
  assert.match(profile, /snapshot\.preferences/);
  assert.match(profile, /ClientPortalService\.updatePreferences/);
  assert.match(profile, /اختيار مختصة مفضلة يساعد ملكات/);

  const patchProfileStart = portalService.indexOf("async patchProfile(input:");
  const patchProfileEnd = portalService.indexOf("): Promise<ClientPortalProfile>", patchProfileStart);
  const patchProfileSignature = portalService.slice(patchProfileStart, patchProfileEnd);
  assert.doesNotMatch(patchProfileSignature, /membershipId|membershipPercent/);
  assert.match(portalService, /preferences: ClientPortalPreferences/);
  assert.match(portalService, /"\/api\/core\/client\/preferences"/);

  assert.match(clientRepo, /Membership identity\/tier are system-owned/);
  assert.match(clientRepo, /const membershipId = client\.membership_id \|\| null/);
  assert.match(clientRepo, /core_client:phone_conflict/);
  assert.match(clientRepo, /core_client:invalid_birthdate/);
  assert.match(clientRepo, /getClientPreferences\(db, salonId, client\.id\)/);
  assert.match(clientRepo, /serviceMessagesEnabled/);
  assert.match(clientRepo, /marketingConsent/);
  assert.match(clientRepo, /connectEnabled/);

  // Registration is another profile-write path: it must enforce the same Core
  // invariants and must never accept membership identity/tier from the client.
  assert.match(authRegister, /Membership identity\/tier are system-owned/);
  assert.doesNotMatch(
    authRegister,
    /data\.membership(?:Id|_id|Percent|_percent)/
  );
  assert.match(authRegister, /const birthdate = normalizeBirthdate\(data\.birthdate\)/);
  assert.match(authRegister, /core_client:invalid_birthdate/);
  assert.match(authRegister, /core_client:invalid_phone/);
  assert.match(authRegister, /core_client:phone_conflict/);
  assert.match(
    authRegister,
    /SELECT id FROM clients WHERE salon_id = \? AND phone_normalized = \? AND id <> \? LIMIT 1/
  );

  const registerClientStart = authService.indexOf("export async function registerClientWithEmail");
  const registerClientEnd = authService.indexOf("export async function logoutFirebase", registerClientStart);
  const registerClientBlock = authService.slice(registerClientStart, registerClientEnd);
  assert.doesNotMatch(registerClientBlock, /membershipId|membershipPercent/);

  const ensureClientInputStart = userProfileService.indexOf("async function ensureClientAccount");
  const ensureClientInputEnd = userProfileService.indexOf("async function loadClientMe", ensureClientInputStart);
  const ensureClientInputBlock = userProfileService.slice(ensureClientInputStart, ensureClientInputEnd);
  assert.doesNotMatch(ensureClientInputBlock, /membershipId|membershipPercent/);

  const legacyUpdateStart = userProfileService.indexOf("export async function updateUserProfile");
  const legacyUpdateEnd = userProfileService.indexOf("export function canAccessDashboard", legacyUpdateStart);
  const legacyUpdateBlock = userProfileService.slice(legacyUpdateStart, legacyUpdateEnd);
  assert.doesNotMatch(legacyUpdateBlock, /body\.membershipId|body\.membershipPercent/);
  assert.match(legacyUpdateBlock, /k === "membershipId"/);
  assert.match(legacyUpdateBlock, /k === "membershipPercent"/);
  assert.match(legacyUpdateBlock, /const merged = \{ \.\.\.\(current \|\| \{\}\), \.\.\.body, uid \}/);
  assert.doesNotMatch(legacyUpdateBlock, /const merged = \{[^\n]*\.\.\.updates/);

  for (const field of ["البريد الإلكتروني", "المدينة", "تاريخ الميلاد", "رقم العضوية"]) {
    assert.match(adminRecord, new RegExp(field));
  }
  assert.match(adminRecord, /CoreClientService\.updateProfile\(clientId, \{[\s\S]*email,[\s\S]*city,[\s\S]*birthdate/);
  assert.match(adminRecord, /updateCommunicationPreference/);
  assert.match(adminRecord, /serviceMessagesEnabled/);
  assert.match(adminRecord, /marketingConsent/);
  assert.match(adminRecord, /connectEnabled/);
  assert.match(adminRecord, /إدارة تفضيلات التواصل/);
  assert.match(adminRepo, /avatar_url:/);
  assert.match(adminRepo, /normalizedClientBirthdate/);
});

test("public booking repairs stale service IDs before creating a Core booking", () => {
  const booking = readFileSync("src/pages/Booking.tsx", "utf8");
  const serviceRepo = readFileSync(
    "workers/core/repositories/services.js",
    "utf8"
  );

  assert.match(booking, /function serviceNamesEquivalent/);
  assert.match(booking, /Repair an old local booking draft/);
  assert.match(booking, /let canonicalId = resolveCanonicalServiceId/);
  assert.match(booking, /allCoreServicesForSubmit/);
  assert.match(booking, /coreServiceByIdForSubmit/);
  assert.match(booking, /await ensureServiceByIdForOffer\(canonicalId\)/);
  assert.match(booking, /serviceId:\s*canonicalId/);
  assert.match(booking, /const unresolvedService = items\.find/);
  assert.match(booking, /localStorage\.removeItem\("bookingDraft"\)/);
  assert.match(serviceRepo, /normalizedServiceNameTokens/);
  assert.match(serviceRepo, /shared\.length >= 2/);
  assert.match(serviceRepo, /normalizedMatches\.length === 1/);
});

test("administrative bookings attach to the selected canonical client without unsafe profile-read relinking", () => {
  const internalBooking = readFileSync("src/features/internal-booking-v2/BookingInternalV2.tsx", "utf8");
  const bookingSource = readFileSync("src/services/bookingDataSources/coreD1BookingDataSource.ts", "utf8");
  const portalRepo = readFileSync("workers/core/repositories/client-portal.js", "utf8");

  assert.match(internalBooking, /let canonicalClientId = ""/);
  assert.match(internalBooking, /clientId:\s*plan\.canonicalClientId/);
  assert.match(internalBooking, /userId:\s*null/);
  assert.match(internalBooking, /createdByUid:\s*userId/);
  assert.match(bookingSource, /const explicitClientId = String\(booking\.clientId/);
  assert.match(bookingSource, /CoreClientService\.get\(explicitClientId\)/);
  assert.doesNotMatch(
    portalRepo,
    /UPDATE (?:bookings|invoices|payments|refunds) SET client_id = \?/
  );
  assert.match(
    portalRepo,
    /Never claim a legacy client using unverified phone or email/
  );
});

test("client mobile routes and bottom navigation expose packages instead of Instagram", () => {
  const profile = readFileSync("src/pages/Profile.tsx", "utf8");
  const app = readFileSync("src/App.tsx", "utf8");
  const css = readFileSync("src/index.css", "utf8");

  for (const route of [
    "/client",
    "/client/bookings",
    "/client/packages",
    "/client/offers",
    "/client/profile",
  ]) {
    assert.match(profile + app, new RegExp(route.replaceAll("/", "\\/")));
  }
  assert.match(profile, /client-bottom-navigation/);
  assert.match(profile, /باقاتي/);
  assert.doesNotMatch(profile, /Instagram|انستغرام|إنستغرام/i);
  assert.match(app, /path="\/client\/\*"/);
  assert.match(css, /\.client-app-shell\s*\{[^}]*width:\s*100%/);
  assert.match(css, /\.client-app-shell\s*\{[^}]*min-height:\s*100dvh/);
  assert.match(css, /\.client-app-shell\s+\.client-mobile-page\s*\{[^}]*max-width:\s*none/);
  assert.match(css, /@media\s*\(min-width:\s*760px\)/);
  assert.match(css, /@media\s*\(min-width:\s*960px\)/);
  assert.match(css, /\.client-app-shell\s+\.p-bookings-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*2fr\)/);
  assert.match(css, /min-height:\s*100dvh/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.doesNotMatch(css, /^main\s*\{[\s\S]*?max-width:\s*480px/m);
});

test("client package wallet and catalog remain Packages D1-only", () => {
  const panel = readFileSync("src/components/packages/MyPackagesPanel.tsx", "utf8");
  const operations = readFileSync("src/services/PackageOperationsService.ts", "utf8");
  const catalog = readFileSync("src/services/PackageService.ts", "utf8");
  const settings = readFileSync("src/pages/settings/SettingsCatalogV2.tsx", "utf8");
  const routes = readFileSync("workers/packages/routes.js", "utf8");

  assert.match(panel, /PackageOperationsService\.myWallet/);
  assert.match(panel, /PackageOperationsService\.myCatalog/);
  assert.match(panel, /لا توجد لديك باقات نشطة حاليًا/);
  assert.doesNotMatch(panel, /firebase\/firestore/);
  assert.match(operations, /\/api\/packages\/my-wallet/);
  assert.match(operations, /\/api\/packages\/my-catalog/);
  assert.match(catalog, /PackageOperationsService\.listCatalog/);
  assert.match(settings, /PackageService/);
  assert.match(routes, /GET \/api\/packages\/my-catalog/);
  assert.match(routes, /GET \/api\/packages\/admin\/catalog/);
});

test("package session state changes are booking-idempotent across completion cancellation and refunds", () => {
  const packageRepo = readFileSync("workers/packages/d1.js", "utf8");
  const packageRoutes = readFileSync("workers/packages/routes.js", "utf8");
  const packageService = readFileSync("src/services/PackageOperationsService.ts", "utf8");
  const bookingSource = readFileSync("src/services/bookingDataSources/coreD1BookingDataSource.ts", "utf8");
  const dashboard = readFileSync("src/pages/DashboardBookings.tsx", "utf8");

  assert.match(packageRepo, /async function bookingSessionLedger/);
  assert.match(packageRepo, /for \(const source of ledger\.sources\)/);
  assert.match(packageRepo, /reapplyBookingSessionD1/);
  assert.match(packageRoutes, /POST \/api\/packages\/redemption\/reapply/);
  assert.match(packageService, /reapplyBookingSession/);
  assert.match(bookingSource, /CoreBookingService\.complete\(id\)/);
  assert.match(bookingSource, /CoreBookingService\.cancel\(id\)/);
  assert.match(dashboard, /PackageOperationsService\.restoreConsumed/);
  assert.match(dashboard, /PackageOperationsService\.reapplyBookingSession/);
  const restoreStart = packageService.indexOf("restoreConsumed(bookingId");
  const restoreEnd = packageService.indexOf("reapplyBookingSession", restoreStart);
  assert.doesNotMatch(packageService.slice(restoreStart, restoreEnd), /operationId|Math\.random/);

  const lifecycleDataSource = bookingSource;

  assert.doesNotMatch(
    lifecycleDataSource,
    /PackageOperationsService\.(?:consumeReserved|restoreReserved)\s*\(/
  );

  assert.match(
    lifecycleDataSource,
    /CoreBookingService\.complete\(id\)/
  );

  assert.match(
    lifecycleDataSource,
    /CoreBookingService\.cancel\(id\)/
  );
});

test("loyalty ledger earns only from completed bookings and reverses cumulative refunds deterministically", () => {
  const portalRepo = readFileSync("workers/core/repositories/client-portal.js", "utf8");
  const migration = readFileSync("migrations/core/0010_client_portal_loyalty_offers.sql", "utf8");

  assert.match(portalRepo, /status = 'completed' AND deleted_at IS NULL/);
  assert.match(portalRepo, /DELETE FROM loyalty_point_transactions/);
  assert.match(portalRepo, /loyalty_earn_/);
  assert.match(portalRepo, /loyalty_refund_/);
  assert.match(portalRepo, /refundedHalalas/);
  assert.match(portalRepo, /targetReversal/);
  assert.match(portalRepo, /Math\.min\(\s*completedBooking\.points/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS loyalty_point_transactions/);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS idx_core_loyalty_idempotency/);
});

test("client offers require publication, active dates, and matching target identity", () => {
  const portalRepo = readFileSync("workers/core/repositories/client-portal.js", "utf8");
  const offersPage = readFileSync("src/pages/DashboardOffers.tsx", "utf8");
  const offerService = readFileSync("src/services/CoreOfferService.ts", "utf8");

  assert.match(portalRepo, /COALESCE\(published, 1\) = 1/);
  assert.match(portalRepo, /starts_at IS NULL[\s\S]*starts_at <= \?/);
  assert.match(portalRepo, /ends_at IS NULL[\s\S]*ends_at >= \?/);
  assert.match(portalRepo, /target_scope/);
  assert.match(portalRepo, /target_client_ids_json/);
  assert.match(offersPage, /draft/);
  assert.match(offersPage, /scheduled/);
  assert.match(offersPage, /expired/);
  assert.match(offersPage, /targetScope/);
  assert.match(offerService, /published/);
  assert.match(offerService, /targetClientIds/);
});

test("admin client overview is Core D1-backed, permission-protected, and supports idempotent loyalty adjustments", () => {
  const worker = readFileSync("workers/core/index.js", "utf8");
  const repo = readFileSync("workers/core/repositories/client-portal.js", "utf8");
  const service = readFileSync("src/services/CoreClientService.ts", "utf8");
  const page = readFileSync("src/pages/DashboardClients.tsx", "utf8");

  assert.match(worker, /clientOverview = \/\^\\\/api\\\/core\\\/clients/);
  assert.match(worker, /client:admin-overview/);
  assert.match(worker, /client:loyalty-adjustment/);
  assert.match(worker, /requirePermission\(ctx, "clients\.loyalty\.manage"\)/);
  assert.match(worker, /requirePermission\(ctx, "clients\.manage"\)/);
  assert.doesNotMatch(worker, /clients\.update/);
  assert.match(worker, /const isClientSelfRoute = new Set/);
  assert.doesNotMatch(worker, /startsWith\("client:"\)/);
  assert.match(repo, /getAdminClientOverview/);
  assert.match(repo, /adjustClientLoyalty/);
  assert.match(repo, /loyalty_adjustment_\$\{operationId\}/);
  assert.match(repo, /INSERT OR IGNORE INTO loyalty_point_transactions/);
  assert.match(service, /\/overview/);
  assert.match(service, /\/loyalty-adjustments/);
  assert.match(page, /CoreClientService\.overview/);
  assert.match(page, /CoreClientService\.adjustLoyalty/);
  assert.match(page, /السجل الموحد للعميلة/);
  assert.match(page, /الدفعات والاسترجاعات/);
  assert.match(page, /العروض المستخدمة/);
});

test("client offer CTA preselects the offer through the booking page supported query contract", () => {
  const profile = readFileSync("src/pages/Profile.tsx", "utf8");
  const booking = readFileSync("src/pages/Booking.tsx", "utf8");

  assert.match(profile, /scope=offers&pick=/);
  assert.match(profile, /offer:\$\{offer\.id\}/);
  assert.match(booking, /params\.get\("scope"\)/);
  assert.match(booking, /pickRaw/);
  assert.match(booking, /offer:/);
});

test("public and client booking never query the administrative client list", () => {
  const source = readFileSync(
    "src/services/bookingDataSources/coreD1BookingDataSource.ts",
    "utf8"
  );
  const start = source.indexOf("async function resolveClientId");
  const end = source.indexOf("function generatedBookingId", start);
  const block = source.slice(start, end);
  assert.match(block, /CoreClientService\.create/);
  assert.doesNotMatch(block, /CoreClientService\.list/);
  assert.match(block, /booking\.channel === "client"/);
});

test("client audit calls are not sent to the administrative Core audit endpoint", () => {
  const source = readFileSync("src/services/logService.ts", "utf8");
  assert.match(source, /\["client", "guest"\]/);
  assert.match(source, /return null/);
});

test("Core worker binds authenticated bookings to the verified client identity", () => {
  const source = readFileSync("workers/core/index.js", "utf8");
  const authContext = readFileSync("workers/core/auth-context.js", "utf8");
  assert.match(source, /getAuthContext/);
  assert.match(authContext, /resolveAccountForVerifiedIdentity/);
  assert.match(source, /resolveSelfClient/);
  assert.match(source, /clientId:\s*selfClient\.id/);
  assert.match(source, /source:\s*"client"/);
});

test("front-end operational identity comes from Core app_users and permissions", () => {
  const app = readFileSync("src/App.tsx", "utf8");
  const permissionContext = readFileSync("src/security/PermissionContext.tsx", "utf8");
  const settingsUsers = readFileSync("src/pages/settings/SettingsUsers.tsx", "utf8");
  const dashboard = readFileSync("src/pages/Dashboard.tsx", "utf8");
  const dashboardSettings = readFileSync("src/pages/DashboardSettings.tsx", "utf8");
  const authAccess = readFileSync("src/services/authAccess.ts", "utf8");
  const coreAccountService = readFileSync("src/services/CoreAccountService.ts", "utf8");

  assert.match(coreAccountService, /\/api\/auth\/me/);
  assert.match(coreAccountService, /\/api\/admin\/accounts/);
  assert.match(app, /CoreAccountService\.me/);
  assert.match(app, /permissions:\s*me\.permissions/);
  assert.match(app, /getEffectiveAppPermissions\(permissionSource\)/);
  assert.match(app, /window\.addEventListener\("focus", refreshWhenActive\)/);
  assert.match(app, /document\.addEventListener\("visibilitychange", refreshWhenActive\)/);
  assert.match(app, /\[App\] failed to refresh live Core account access/);
  assert.match(app, /if \(code === "ACCOUNT_PENDING"\) \{\s*clearStoredAuthSession\(\);\s*setStoredSession\(null\);/);
  assert.match(app, /if \(code === "ACCOUNT_DISABLED"\) \{\s*clearStoredAuthSession\(\);\s*setStoredSession\(null\);/);
  assert.match(app, /if \(code === "ACCOUNT_DELETED"\) \{\s*clearStoredAuthSession\(\);\s*setStoredSession\(null\);/);
  assert.doesNotMatch(app, /firebase\/firestore|getDoc\(|onSnapshot\(doc\(db/);
  assert.match(permissionContext, /getEffectiveAppPermissions/);
  assert.doesNotMatch(permissionContext, /normalizeAppPermissions\(permissions\)/);
  assert.match(settingsUsers, /CoreAccountService/);
  assert.match(settingsUsers, /CoreAccountService\.linkEmployee/);
  assert.doesNotMatch(settingsUsers, /firebase\/firestore|collection\(db|doc\(db|getDocs\(|setDoc\(|deleteDoc\(/);
  assert.match(dashboard, /readVerifiedUserAccess/);
  assert.doesNotMatch(dashboard, /createOrLoadUserProfile/);
  assert.match(dashboardSettings, /normalizeAuthRole/);
  assert.doesNotMatch(dashboardSettings, /firebase\/firestore|onAuthStateChanged|doc\(db|getDoc\(/);
  assert.match(authAccess, /CoreAccountService\.me/);
  assert.doesNotMatch(authAccess, /firebase\/firestore|FirestoreRestClient|batchGet|runQuery/);
});

test("retired permanent-admin-delete frontend shim stays absent while Core account actions remain", () => {
  assert.equal(existsSync("src/services/adminAccountDeletionService.ts"), false);
  const settingsUsers = readFileSync("src/pages/settings/SettingsUsers.tsx", "utf8");
  const coreAccounts = readFileSync("src/services/CoreAccountService.ts", "utf8");
  const functions = readFileSync("functions/src/index.ts", "utf8");
  assert.match(settingsUsers, /CoreAccountService\.remove\(account\.id\)/);
  assert.match(settingsUsers, /CoreAccountService\.disable\(account\.id\)/);
  assert.match(settingsUsers, /CoreAccountService\.restore\(account\.id\)/);
  assert.match(coreAccounts, /remove\(id: string\)/);
  assert.match(coreAccounts, /method: "DELETE"/);
  assert.match(functions, /export const adminDeleteUserAccount = onCall/);

  // Search all shipped frontend source, not only GitHub's index of small files.
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = dir + "/" + entry.name;
      return entry.isDirectory() ? walk(path) : /\.(?:tsx?|jsx?)$/.test(entry.name) ? [path] : [];
    });
  const sourceFiles = walk("src");
  assert.ok(sourceFiles.length > 100, "Complete frontend import scan required");
  const forbidden = /(?:from\s*["']|import\s*\(\s*["']|require\s*\(\s*["'])[^"']*\/adminAccountDeletionService["']/;
  for (const path of sourceFiles) {
    assert.doesNotMatch(readFileSync(path, "utf8"), forbidden, path);
  }
});

test("Core auth path does not read Firestore role profiles", () => {
  const coreAuth = readFileSync("workers/core/auth-context.js", "utf8");
  const packageAuth = readFileSync("workers/packages/auth.js", "utf8");
  const accountRepo = readFileSync("workers/core/repositories/accounts.js", "utf8");

  assert.match(coreAuth, /resolveAccountForVerifiedIdentity/);
  assert.match(coreAuth, /assertAccountCanAuthenticate/);
  assert.match(accountRepo, /SELECT \* FROM app_users WHERE salon_id = \? AND firebase_uid = \?/);
  assert.doesNotMatch(packageAuth, /documents\/users|documents\/admin_users|firestore\.googleapis/);
  assert.doesNotMatch(packageAuth, /readOwnRoleDocument|documentData|roleDocumentUrl/);
});
test("public catalog surfaces never require Firestore authentication", () => {
  const booking = readFileSync("src/pages/Booking.tsx", "utf8");
  assert.match(booking, /listActiveSections\(SALON_ID, "core"\)/);
  assert.match(booking, /PackageService\.getActive\(\)/);
  assert.match(booking, /loadSectionCatalogFromCore/);
  assert.doesNotMatch(booking, /firebase\/firestore|firebase\/storage/);
  assert.doesNotMatch(booking, /getDoc\(|getDocs\(|collection\(db|firestorePackages/);

  for (const file of [
    "src/pages/Services.tsx",
    "src/pages/Pricing.tsx",
    "src/components/HomeServices.tsx",
  ]) {
    const source = readFileSync(file, "utf8");
    assert.match(source, /CoreCatalogService/);
    assert.doesNotMatch(source, /firebase\/firestore/);
  }

  const settings = readFileSync("src/services/AppSettingsService.ts", "utf8");
  assert.match(settings, /CoreSettingsService\.get/);
  assert.match(settings, /CoreSettingsService\.save/);
  assert.doesNotMatch(settings, /firebase\/firestore|getDataSourceFlags|useSettingsD1|useCoreD1/);
});
test("public booking staff loading is Core-only and cannot keep a stale spinner", () => {
  const source = readFileSync("src/pages/Booking.tsx", "utf8");
  assert.match(source, /listStaffForService/);
  assert.match(source, /getStaffAvailability/);
  assert.match(source, /staffRequestVersionRef/);
  assert.match(source, /Always finish the newest request/);
  assert.doesNotMatch(source, /finally\s*\{\s*if \(!cancelled\)\s*\{\s*setStaffLoadingByService/);
  assert.match(source, /setStaffDisplayById\(next\)/);
  assert.doesNotMatch(source, /staff_public|firebase\/firestore/);
});

test("production dashboards refresh Core data from application events instead of fixed polling", () => {
  const sources = [
    "src/pages/DashboardBookings.tsx",
    "src/pages/DashboardReports.tsx",
    "src/pages/AdminHrDashboard.tsx",
    "src/components/AdminUnifiedNotificationBell.tsx",
    "src/components/EmployeeRequestNotificationBell.tsx",
    "src/components/AdminAttendanceSecurityBell.tsx",
  ].map((path) => readFileSync(path, "utf8"));

  for (const source of sources) {
    assert.doesNotMatch(source, /setInterval\(/);
    assert.match(source, /visibilitychange/);
  }
});


test("internal booking categories stay scoped to the selected section", async () => {
  let observed = null;
  const db = {
    __fakeD1: true,
    async all(sql, params) {
      observed = { sql, params };
      return [];
    },
  };

  await listCatalogRows(db, "main", "categories", {
    active: true,
    sectionId: "section-hair",
  });

  assert.ok(observed);
  assert.match(observed.sql, /section_id = \?/);
  assert.deepEqual(observed.params, ["main", 1, "section-hair"]);

  const source = readFileSync(
    "src/services/bookingDataSources/coreD1BookingDataSource.ts",
    "utf8"
  );
  assert.match(
    source,
    /listCategories\(\s*true,\s*normalizedSectionId \|\| undefined\s*\)/
  );
  assert.match(
    source,
    /String\(row\.sectionId \|\| ""\)\.trim\(\) === normalizedSectionId/
  );
  assert.doesNotMatch(
    source,
    /sectionId:\s*row\.sectionId\s*\|\|\s*sectionId/
  );
});

test("internal booking ships the iPad cashier workspace contract", () => {
  const shell = readFileSync("src/styles/dashboard-v2/dashboard-v2.css", "utf8");
  const ipad = readFileSync(
    "src/styles/dashboard-v2/pages/booking-internal-ipad.css",
    "utf8"
  );

  assert.match(shell, /booking-internal-ipad\.css/);
  assert.match(ipad, /IPAD_CASHIER_WORKSPACE_V1/);
  assert.match(ipad, /@media \(min-width: 744px\) and \(max-width: 1400px\)/);
  assert.match(ipad, /min-height:\s*44px/);
  assert.match(ipad, /max-width: 1119px/);
  assert.match(ipad, /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
});


test("internal booking ships the phone cashier workspace contract", () => {
  const shell = readFileSync("src/styles/dashboard-v2/dashboard-v2.css", "utf8");
  const mobile = readFileSync(
    "src/styles/dashboard-v2/pages/booking-internal-mobile.css",
    "utf8"
  );

  assert.match(shell, /booking-internal-mobile\.css/);
  assert.match(mobile, /MOBILE_CASHIER_WORKSPACE_V1/);
  assert.match(mobile, /@media \(max-width: 743px\)/);
  assert.match(
    mobile,
    /grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\)/
  );
  assert.match(mobile, /min-height:\s*44px/);
  assert.match(mobile, /overflow-x:\s*clip/);
  assert.match(mobile, /@media \(max-width: 390px\)/);
});


test("client personal profile exposes relationship-first home insights", () => {
  const profile = readFileSync("src/pages/Profile.tsx", "utf8");
  const portal = readFileSync("src/services/ClientPortalService.ts", "utf8");

  assert.match(profile, /const lastVisit = useMemo/);
  assert.match(profile, /const mostVisitedSpecialist = useMemo/);
  assert.match(profile, /حجزك القادم/);
  assert.match(profile, /آخر زيارة/);
  assert.match(profile, /مختصتك الأكثر زيارة/);
  assert.match(profile, /cashbackData\?\.enabled/);
  assert.match(profile, /لا سحب نقدي ولا تحويل/);
  assert.match(portal, /ClientPortalCashback/);
  assert.match(portal, /redeemScope: "salon_only"/);
});
