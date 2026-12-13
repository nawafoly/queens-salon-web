import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (path) =>
  readFileSync(resolve(process.cwd(), path), "utf8").replace(/\r\n/g, "\n");

test("successful save rehydrates canonical schedule editor baseline", () => {
  const source = read("src/pages/DashboardEmployees.tsx");
  assert.match(source, /EMPLOYEE_SAVE_DIRTY_BASELINE_FIX_V1/);
  assert.match(
    source,
    /setModalCustomWorkingHours\(\s*resolveCoreScheduleEditorRows\(\s*refreshedCoreSchedules,\s*todayIso\(\)/
  );
});

test("savebar is not rendered when the employee form is clean", () => {
  const source = read("src/pages/dashboardEmployees/EmployeeProfilePageLayout.tsx");
  assert.match(source, /const savebar = showSavebar \? \(/);
  assert.match(source, /!savebar \|\| typeof document === "undefined"/);
});

test("employee offboarding is independent from save actions", () => {
  const profile = read("src/pages/dashboardEmployees/EmployeeProfilePageLayout.tsx");
  const editor = read("src/pages/dashboardEmployees/EmployeeEditorModal.tsx");

  assert.doesNotMatch(profile, /أرشفة الموظفة/);
  assert.doesNotMatch(editor, />\s*أرشفة\s*</);
  assert.match(profile, /إنهاء الخدمة/);
  assert.match(editor, /إنهاء الخدمة/);

  const savebarStart = profile.indexOf("employees-v2-profile-savebar");
  const savebarEnd = profile.indexOf("const savebarPortal", savebarStart);
  assert.ok(savebarStart >= 0 && savebarEnd > savebarStart);
  assert.doesNotMatch(profile.slice(savebarStart, savebarEnd), /إنهاء الخدمة/);
});

test("Dashboard V2 secondary copy uses shared readable semantic tokens", () => {
  const foundation = read("src/styles/dashboard-v2/foundation.css");
  const forms = read("src/styles/dashboard-v2/forms.css");
  const modals = read("src/styles/dashboard-v2/modals.css");
  const states = read("src/styles/dashboard-v2/states.css");
  const employeeWorkspace = read("src/styles/dashboard-v2/pages/employee-workspace.css");

  assert.match(foundation, /\.dsv2-page-subtitle[\s\S]*?color: var\(--dsv2-text-soft\)/);
  assert.match(foundation, /\.dsv2-section-caption[\s\S]*?color: var\(--dsv2-text-soft\)/);
  assert.match(forms, /\.dsv2-field__hint[\s\S]*?color: var\(--dsv2-text-soft\)/);
  assert.match(modals, /\.dsv2-dialog__description[\s\S]*?color: var\(--dsv2-text-soft\)/);
  assert.match(modals, /DSV2_MODAL_READABILITY_FLOOR_V1/);
  assert.match(states, /\.dsv2-state__description[\s\S]*?color: var\(--dsv2-text-soft\)/);
  assert.match(employeeWorkspace, /--dsv2-ew-muted: var\(--dsv2-text-soft\)/);
});

test("same-employee save reload preserves canonical schedule exception baseline", () => {
  const source = read("src/pages/DashboardEmployees.tsx");
  assert.match(source, /EMPLOYEE_SAVE_CANONICAL_OVERRIDE_REBASE_V1/);

  const openEditStart = source.indexOf("const openEdit =");
  const switchStart = source.indexOf("const switchingScheduleEmployee", openEditStart);
  const marker = source.indexOf("EMPLOYEE_SAVE_CANONICAL_OVERRIDE_REBASE_V1", switchStart);
  const scheduleReset = source.indexOf("setModalScheduleEffectiveFrom(todayIso())", marker);

  assert.ok(openEditStart >= 0);
  assert.ok(switchStart > openEditStart);
  assert.ok(marker > switchStart);
  assert.ok(scheduleReset > marker);

  const guardedRegion = source.slice(switchStart, scheduleReset);
  assert.match(
    guardedRegion,
    /if \(switchingScheduleEmployee\)[\s\S]*EMPLOYEE_SAVE_CANONICAL_OVERRIDE_REBASE_V1[\s\S]*setModalCustomHourOverrides\(\s*\[\]\s*\)/
  );
});

test("shift-template hydration distinguishes load failure from canonical empty state", () => {
  const booking = read("src/pages/dashboardEmployees/BookingSettingsSection.tsx");
  const live = read(
    "src/components/dashboard-v2/employee-workspace/live/EmployeeWorkspaceOperationalTabsLiveV2.tsx"
  );

  assert.match(booking, /SHIFT_TEMPLATE_HYDRATION_SAFETY_V1/);
  assert.match(booking, /window\.addEventListener\("online", retry\)/);
  assert.match(booking, /window\.addEventListener\("focus", retry\)/);
  assert.match(booking, /shiftTemplatesError=\{shiftTemplatesError\}/);
  assert.match(booking, /setShiftTemplatesError\(/);

  assert.match(live, /shiftTemplatesError\?: string/);
  assert.match(live, /description=\{shiftTemplatesError\}/);
  assert.match(
    live,
    /shiftTemplatesError \? \([\s\S]*!shiftTemplatesLoading && !shiftTemplates\.length \? \(/
  );
});

test("post-save editor fingerprint baseline clears false dirty state", () => {
  const source = read("src/pages/DashboardEmployees.tsx");
  assert.match(source, /EMPLOYEE_POST_SAVE_BASELINE_V3/);
  assert.match(source, /employeeProfileEditorFingerprint/);
  assert.match(source, /employeeProfilePostSaveBaseline/);
  assert.match(source, /setEmployeeProfileBaselineCaptureNonce/);
  assert.match(
    source,
    /postSaveBaselineMatchesEmployee[\s\S]*employeeProfilePostSaveBaseline\.fingerprint !==[\s\S]*employeeProfileEditorFingerprint/
  );
});

test("Staff Management carries dashboard language through HR and employee workspace", () => {
  const dashboard = read("src/pages/Dashboard.tsx");
  const hr = read("src/pages/AdminHrDashboard.tsx");
  const employees = read("src/pages/DashboardEmployees.tsx");
  const directory = read("src/pages/dashboardEmployees/EmployeeListPanel.tsx");
  const profile = read("src/pages/dashboardEmployees/EmployeeProfilePageLayout.tsx");
  const monthPicker = read(
    "src/components/dashboard-v2/employee-workspace/live/EmployeeAttendanceCalendarAlignedLiveV2.tsx"
  );
  const primitives = read(
    "src/components/dashboard-v2/employee-workspace/EmployeeWorkspacePrimitivesV2.tsx"
  );

  assert.match(
    dashboard,
    /<AdminHrDashboard\s+embedded\s+language=\{dashboardLanguage\}\s*\/>/
  );
  assert.match(
    hr,
    /<DashboardEmployees\s+language=\{language\}\s*\/>/
  );
  assert.match(
    hr,
    /const workspaceDirection = isEmployeesRoute && language === "en" \? "ltr" : "rtl"/
  );
  assert.match(
    employees,
    /<EmployeeLanguageProvider\s+language=\{language\}>/
  );
  assert.match(employees, /dir=\{direction\}/);
  assert.match(directory, /dir=\{direction\}/);
  assert.match(profile, /dir=\{direction\}/);
  assert.match(monthPicker, /useEmployeeLanguage\(\)/);
  assert.match(monthPicker, /aria-label=\{t\("اختيار شهر الحضور"\)\}/);
  assert.match(primitives, /buildEnglishWorkspaceHelpTopicV2/);
  assert.match(
    primitives,
    /language === "en" \? buildEnglishWorkspaceHelpTopicV2\(topic, t\) : topic/
  );
});

test("Staff Management has centralized static and dynamic English translation coverage", () => {
  const language = read("src/pages/dashboardEmployees/employeeLanguage.tsx");
  const dashboardLanguage = read("src/helpers/dashboardLanguage.ts");

  assert.match(language, /const employeeEnglish: Record<string, string>/);
  assert.match(language, /function employeeDynamicEnglishText/);
  assert.match(language, /dashboardText\(language, arabic\)/);
  assert.match(dashboardLanguage, /"إدارة الموظفات":\s*"Staff management"/);
  assert.match(language, /"البيانات الأساسية":\s*"Basic information"/);
  assert.match(language, /"الدوام والشفتات":\s*"Schedule & shifts"/);
  assert.match(language, /"الحضور":\s*"Attendance"/);
  assert.match(language, /"سجل الرواتب":\s*"Payroll record"/);
  assert.match(language, /"الطلبات":\s*"Requests"/);
  assert.match(language, /"الرسائل":\s*"Messages"/);
  assert.match(language, /"ملفات الموظفات"|"المستندات والسجل"/);
  assert.match(language, /On leave until/);
  assert.match(language, /pending requests/);
  assert.match(language, /Missing hours/);
});

test("Staff Management translation dictionary stays unique and direct actions stay localized", () => {
  const language = read("src/pages/dashboardEmployees/employeeLanguage.tsx");
  const operational = read(
    "src/components/dashboard-v2/employee-workspace/live/EmployeeWorkspaceOperationalTabsLiveV2.tsx"
  );

  const keys = [...language.matchAll(/^\s*"((?:[^"\\]|\\.)+)":/gm)].map((match) => match[1]);
  assert.equal(new Set(keys).size, keys.length, "employeeEnglish contains duplicate translation keys");

  assert.doesNotMatch(operational, />\s*تحديث النطاقات\s*</);
  assert.match(operational, /\{t\("تحديث النطاقات"\)\}/);
});

test("Staff Management service cards translate canonical catalog labels in English", () => {
  const services = read(
    "src/components/dashboard-v2/employee-workspace/live/EmployeeWorkspaceCoreTabsLiveV2.tsx"
  );
  const employees = read("src/pages/DashboardEmployees.tsx");

  assert.match(
    services,
    /translateBookingCatalogLabel\(language, service\.label, "service"\)/
  );
  assert.match(
    services,
    /translateBookingCatalogLabel\([\s\S]*serviceSectionLabel\(service, sectionOptions\)[\s\S]*"section"/
  );
  assert.match(
    employees,
    /translateBookingCatalogLabel\(\s*"en",\s*String\(s\.label \|\| ""\),\s*"service"\s*\)/
  );
});

test("Staff Management tab visibility is account-controlled and route-enforced", () => {
  const permissions = read("src/helpers/permissions.ts");
  const access = read("src/helpers/employeeProfileTabAccess.ts");
  const employees = read("src/pages/DashboardEmployees.tsx");
  const accounts = read("src/pages/settings/SettingsUsers.tsx");
  const migration = read(
    "migrations/core/0089_employee_profile_tab_permissions.sql"
  );

  for (const key of [
    "employees.tabs.basic.view",
    "employees.tabs.profile.view",
    "employees.tabs.services.view",
    "employees.tabs.schedule.view",
    "employees.tabs.attendance.view",
    "employees.tabs.payroll.view",
    "employees.tabs.requests.view",
    "employees.tabs.leave.view",
    "employees.tabs.messages.view",
  ]) {
    assert.match(permissions, new RegExp(key.replaceAll(".", "\\.")));
    assert.match(access, new RegExp(key.replaceAll(".", "\\.")));
    assert.match(migration, new RegExp(key.replaceAll(".", "\\.")));
  }

  assert.match(
    employees,
    /\.filter\(\(tab\) => canDisplayEmployeeTab\(tab\.key\)\)/
  );
  assert.match(
    employees,
    /allowedRouteSection = canDisplayEmployeeTab\(resolvedRouteSection\)/
  );
  assert.match(
    employees,
    /allowedRouteSection !== routeSection[\s\S]*?navigate\([\s\S]*?replace: true[\s\S]*?selectEmployeeSection\(allowedRouteSection\)/
  );

  assert.match(accounts, /Allowed Staff Management tabs/);
  assert.match(accounts, /التبويبات المسموح بها في ملف الموظفة/);
  assert.match(accounts, /Services only/);
  assert.match(accounts, /الخدمات فقط/);
  assert.match(accounts, /currentCount <= 1/);

  assert.match(
    migration,
    /\('main', 'reception', 'employees\.tabs\.services\.view'/
  );
  assert.doesNotMatch(
    migration,
    /\('main', 'reception', 'employees\.tabs\.(?:basic|profile|schedule|attendance|payroll|requests|leave|messages)\.view'/
  );
});

