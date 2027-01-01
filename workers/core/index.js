import { withPayrollAccrualProjection } from "./repositories/payroll-accrual-projection.js";
import {
  createWeeklyRestRescheduling,
  cancelWeeklyRestRescheduling,
  listWeeklyRestRescheduling,
  getWeeklyRestReschedulingState,
} from './repositories/weekly-rest-rescheduling.js';

import { recoverNewWeeklyRestAssignment } from './repositories/weekly-rest-recovery.js';
// CORE D1 ONLY â€” do not add Firestore fallback.

import { authorizePackageReplay, handleRequest as handleUnifiedPackagesRequest } from '../packages/routes.js';
import { expireClientPackagesD1 } from '../packages/d1.js';
import {
  ADMIN_ROLES,
  OPERATIONS_ROLES,
  cleanText,
  dbFirst,
  requireDb,
  requireRole,
  requiredId,
} from './d1.js';
import { listCollections, recordCollection, CollectionError } from './repositories/payroll-collections.js';
import { AppError, normalizeError } from './errors.js';
import { readVerifiedPayrollSettlement, readPayrollSettlementOperation } from "./payroll-settlement-identity.js";
import { getAuthContext } from './auth-context.js';
import {
  abandonIdempotentOperation,
  beginIdempotentOperation,
  completeIdempotentOperation,
  normalizeOperationId,
  requestFingerprint,
  shouldUseIdempotency,
  usesEmployeeRequestDomainIdempotency,
} from './idempotency.js';
import { readBookingExecutionReceipt } from './booking-execution.js';
import {
  readBookingLifecycleReconciliation,
  readFinancialReconciliationStatus,
} from './repositories/booking-reconciliation.js';
import {
  createClient,
  getClient,
  getClientDirectorySummary,
  getClientLoyaltySummary,
  listClients,
  patchClient,
  upsertImportedClient,
} from './repositories/clients.js';
import {
  createService,
  listServices,
  patchService,
} from './repositories/services.js';
import {
  listPromoPrices,
  getActivePromoForService,
  upsertPromoPrice,
  deactivatePromoPrice,
} from './repositories/service-promo-prices.js';
import {
  getStaff,
  listStaff,
  patchStaff,
  staffIsPubliclyBookable,
} from './repositories/staff.js';
import {
  deleteInternalBookingDraft,
  getInternalBookingDraft,
  listInternalBookingDrafts,
  saveInternalBookingDraft,
} from './repositories/internal-booking-drafts.js';
import {
  cancelBooking,
  completeBooking,
  createBooking,
  deleteBooking,
  getBooking,
  getPublicBookingTrack,
  listBookings,
  patchBooking,
  rescheduleBooking,
  rollbackInternalBookingCreation,
  listTakenBookingTimes,
} from './repositories/bookings.js';
import { correctCompletedBookingItemStaff, listBookingItemStaffCorrectionCandidates } from './repositories/booking-item-attribution.js';
import { changeConfirmedBookingItemStaff, listConfirmedBookingItemStaffCandidates } from './repositories/booking-item-operational-staff.js';
import {
  acknowledgeOwnBooking,
  listOwnStaffBookings,
  updateOwnBookingStatus,
} from './repositories/booking-staff-portal.js';
import {
  createInvoice,
  getInvoiceByBookingId,
  getInvoice,
  listInvoices,
} from './repositories/invoices.js';
import {
  createPayment,
  listPayments,
} from './repositories/payments.js';
import {
  createExpense,
  createIncome,
  deleteExpense,
  deleteIncome,
  listExpenses,
  listIncome,
  patchExpense,
  patchIncome,
} from './repositories/finance.js';
import { getStaffAvailability } from './repositories/availability.js';
import {
  createDiscount,
  deleteDiscount,
  incrementDiscountUsage,
  listDiscounts,
  patchDiscount,
} from './repositories/discounts.js';
import {
  listCategories as listInventoryCategories,
  createCategory as createInventoryCategory,
  listItems as listInventoryItems,
  getItem as getInventoryItem,
  createItem as createInventoryItem,
  updateItem as updateInventoryItem,
  listLocations as listInventoryLocations,
  ensureDefaultLocation,
  setStaffHomeLocation,
  listStaffHomeLocations,
  getStaffHomeLocation,
  createLocation,
  listStockLevels,
  recordOpeningBalance,
  listMovements as listInventoryMovements,
  getInventoryConsumptionCostReport,
  getActiveRecipeForService,
  upsertServiceRecipe,
  confirmServiceConsumption,
  getServiceConsumptionByBookingItem,
  listPurchaseOrders,
  createPurchaseOrder,
  addPurchaseOrderLine,
  receivePurchaseOrderLine,
  listPendingServiceConsumptions,
  listSuppliers,
  createSupplier,
  issueToEmployee,
  returnFromEmployee,
  recordWaste,
  transferStock,
  adjustAfterStocktake,
  receivePurchase,
  sellProduct,
  returnProduct,
} from './repositories/inventory.js';
import {
  createCatalogRow,
  deleteCatalogRow,
  listCatalogRows,
  patchCatalogRow,
} from './repositories/catalog-admin.js';
import { createRefund, listRefunds, patchRefund, voidRefund } from './repositories/refunds.js';
import { listAudit, recordAudit } from './repositories/audit.js';
import {
  adjustClientLoyalty,
  getAdminClientOverview,
  getClientPortalSnapshot,
  getSelfLoyalty,
  getSelfCashback,
  getSelfProfile,
  listSelfBookings,
  listSelfOffers,
  patchSelfProfile,
  resolveSelfClient,
} from './repositories/client-portal.js';
import {
  getClientPreferences,
  updateClientPreferences,
} from './repositories/client-preferences.js';
import {
  expireCashbackCredits,
  getCashbackPolicy,
  getClientCashbackWallet,
  redeemCashbackForBooking,
  upsertCashbackPolicy,
} from './repositories/cashback.js';
import {
  assignConnectConversation,
  getConnectSecurityEventContext,
  listClientConnectConversations,
  listConnectMessages,
  listConnectSecurityEvents,
  listStaffConnectConversations,
  openClientConnectConversation,
  reviewConnectSecurityEvent,
  sendConnectMessage,
  setConnectResponderPresence,
} from './repositories/client-connect.js';

import {
  getHrEmployee,
  getHrEmployeeAvatarProfile,
  listHrEmployees,
  replaceHrSchedules,
  upsertHrEmployee,
} from './repositories/hr-employees.js';
import { offboardHrEmployee } from './repositories/employee-offboarding.js';
import {
  listAttendance,
} from './repositories/attendance.js';
import { createLeave, decideLeave, listLeaves } from './repositories/leaves.js';
import { FINAL_LEAVE_APPROVAL_KEY, getApprovalAuthority, assignApprovalAuthority, requireFinalLeaveAuthority } from './repositories/approval-authorities.js';
import { registerAdminDirectLeave } from './repositories/admin-direct-leaves.js';
import {
  cancelAnnualLeaveRecall,
  cancelWeeklyRestWorkAssignment,
  createAnnualLeaveRecall,
  createWeeklyRestWorkAssignment,
  getLeaveRestOverview,
  listAnnualLeaveRecalls,
  listWeeklyRestWorkAssignments,
  reconcileAssignedWeeklyRestWork,
} from './repositories/leave-rest-workflows.js';
import {
  adjustLeaveBalance,
  getLeaveBalanceState,
  reverseLeaveBalanceAdjustment,
  setLeaveEntitlementDate,
} from './repositories/leave-balance.js';
import {
  adjustAnnualLeaveBalance,
  setAnnualLeaveOpeningBalance,
} from './repositories/annual-leave.js';
import {
  adjustWeeklyRestDue,
  setHistoricalWeeklyRestOpeningBalance,
} from './repositories/weekly-rest-entitlements.js';
import {
  createPermissionRequest,
  decidePermissionRequest,
  listPermissionRequests,
  markPermissionOut,
  markPermissionReturned,
  permissionPayrollSummary,
} from './repositories/permissions.js';
import { createAbsence, deleteAbsence, listAbsences } from './repositories/absences.js';
import {
  getEmployeeAttendancePolicyState,
  getOwnAttendancePolicyState,
  createAttendancePolicyPeriod,
  updateAttendancePolicyPeriod,
  cancelAttendancePolicyPeriod,
} from './repositories/attendance-policy.js';
import {
  approvePayrollEntry,
  withPayrollDeferralEvidence,
  recordDirectPayrollPayment,
  recordLatePayrollApproval,
  deferPayrollDeductions,
  deferAttendanceDeduction,
  getPayrollEntry,
  listPayrollEntries,
  listPayrollAdvanceDeductions,
  listPayrollPeriods,
  listPayrollCarryoverAdjustments,
  listPayrollHistoricalSettlements,
  recordPayrollHistoricalSettlement,
  voidPayrollHistoricalSettlement,
  reconcilePayrollCarryoversBatch,
  markPayrollEntryPaid,
  reversePayrollEntryPayment,
  previewPayrollEntry,
  reopenPayrollEntry,
  togglePayrollOvertime,
  updatePayrollEntryAdjustments,
  upsertPayrollEntry,
  upsertPayrollPeriod,
} from './repositories/payroll.js';
import {
  readHistoricalPayrollSettings,
  saveHistoricalPayrollSettings,
} from './repositories/payroll-historical-settings.js';
import {
  cancelPayrollObligation,
  createPayrollObligation,
  deferPayrollObligationInstallment,
  listPayrollObligationDeductions,
  listPayrollObligations,
  listPayrollRecurringDeductions,
  savePayrollRecurringDeduction,
} from './repositories/payroll-obligations.js';
import {
  cancelPayrollDeductionCourtOverride,
  classifyPayrollObligationDeduction,
  classifyRecurringPayrollDeduction,
  listPayrollDeductionClassificationEvents,
  listPayrollDeductionCourtOverrides,
  savePayrollDeductionCourtOverride,
} from './repositories/payroll-deduction-compliance.js';
import {
  createDisciplinaryFineFundDisbursement,
  getDisciplinaryFineFundBalance,
  listDisciplinaryFineFundLedger,
} from './repositories/disciplinary-fine-fund.js';
import {
  cancelDisciplinaryCase,
  createDisciplinaryCase,
  listDisciplinaryCases,
} from './repositories/disciplinary-compliance.js';
import {
  createPublicHolidayWorkAssignment,
  ensureFixedSaudiPublicHolidays,
  reconcilePublicHolidayWorkDate,
  verifySaudiEidHolidayPeriod,
} from './repositories/holiday-calendar-compliance.js';
import {
  deferSalaryAdvanceInstallment,
  listSalaryAdvanceInstallments,
} from './repositories/salary-advance-deferrals.js';
import {
  createTargetAdjustment,
  getEmployeeTargetDetails,
  listEmployeeTargetDashboard,
  listTargetPlans,
  rebuildEmployeeTargetLedgerForPeriod,
  saveTargetPlan,
} from './repositories/employee-targets.js';
import { getSetting, listSettings, upsertSetting, getPayrollPaymentPolicy, setPayrollPaymentPolicy, PAYROLL_PAYMENT_MODE_KEY } from './repositories/settings.js';
import {
  createContactMessage,
  listContactMessages,
  markContactMessageRead,
} from './repositories/contact-messages.js';
import {
  createTestimonial,
  deleteTestimonial,
  listTestimonials,
  patchTestimonial,
} from './repositories/testimonials.js';
import { listPublicAboutStaff } from './repositories/staff-public.js';
import { ensureClientAccount } from './repositories/auth-register.js';
import {
  cancelShiftAssignment,
  createScheduleException,
  createShiftAssignment,
  listScheduleExceptions,
  listShiftAssignments,
  listShiftPayrollAdjustments,
  listShiftPayrollPeriodLocks,
  listShiftTemplates,
  markClosedCheckInWindowsAbsent,
  previewShiftChange,
  resolveEmployeeShift,
  resolveEmployeeShiftsBatch,
  saveShiftPayrollPeriodLock,
  saveShiftTemplate,
  syncWorkingHourScheduleExceptions,
  updateScheduleException,
  updateShiftAssignment,
} from './repositories/shift-control.js';
import {
  deleteAdminProfile,
  listAdminProfiles,
  upsertAdminProfile,
} from './repositories/admin-profiles.js';
import {
  createAccount,
  deleteAccount,
  deleteEmployeeLink,
  getAccountDetail,
  getPermissionCatalog,
  getRoleCatalog,
  hasPermission,
  listAccounts,
  replaceAccountPermissions,
  replaceEmployeeLink,
  requireAnyPermission,
  requirePermission,
  restoreAccount,
  sendPasswordReset,
  serializeAuthMe,
  touchAccountLogin,
  updateAccount,
  disableAccount,
} from './repositories/accounts.js';
import {
  createFileMetadata,
  getFileContent,
  getFileContentFromMetadata,
  getFileMetadata,
  listFileMetadata,
  patchFileMetadata,
  putFileContent,
} from './repositories/files.js';
import {
  createEmployeeNotification,
  createEmployeeMessage,
  createRecruitmentApplication,
  listEmployeeMessages,
  listEmployeeNotifications,
  listRecruitmentApplications,
  markAllEmployeeNotificationsRead,
  markEmployeeNotificationRead,
  markEmployeeThreadRead,
  patchRecruitmentApplication,
} from './repositories/workforce-communications.js';
import {
  flushEmployeeWebPushOutbox,
  getEmployeePushPublicConfig,
  removeEmployeePushSubscription,
  upsertEmployeePushSubscription,
} from './repositories/web-push.js';
import {
  addEmployeeRequestAttachment,
  addEmployeeRequestComment,
  createEmployeeRequest,
  employeeRequestStats,
  getEmployeeRequest,
  getEmployeeRequestPayrollImpact,
  getExceptionalFinancialPaymentPreview,
  listEmployeeRequests,
  listEmployeeRequestNotifications,
  listEmployeeRequestAssignees,
  markAllEmployeeRequestNotificationsRead,
  markEmployeeRequestNotificationRead,
  notifyOverdueEmployeeRequests,
  transitionEmployeeRequest,
} from './repositories/employee-requests.js';

import {
  listBookingAvailabilityConflicts,
} from './repositories/booking-conflicts.js';

import {
  getOvertimeBookingRevocation,
  revokeOvertimeBookingAuthorization,
} from './repositories/overtime-booking-revocations.js';

const HR_MANAGEMENT_ROLES = new Set(["owner", "admin", "hr"]);
const PAYROLL_MANAGEMENT_ROLES = new Set(["owner", "admin", "hr", "accountant"]);

function hasAnyPermissionKey(ctx, keys) {
  return keys.some((key) => Array.isArray(ctx.permissions) && ctx.permissions.includes(key));
}

async function assertFileAccess(ctx, fileId, write = false) {
  const metadata = await getFileMetadata(ctx.coreDb, ctx.salonId, fileId);
  const ownFile = cleanText(ctx.employeeId) && cleanText(metadata.employee_id) === cleanText(ctx.employeeId);
  const ownRequestFile = ownFile && cleanText(metadata.category) === "employee_request";
  if (ownFile && (!write || ownRequestFile)) return metadata;
  const required = write
    ? ["employees.files.manage", "employee_requests.manage"]
    : ["employees.files.view", "employees.files.manage", "employee_requests.view"];
  requireAnyPermission(ctx, required);
  return metadata;
}

const DEFAULT_ALLOWED_ORIGINS = new Set([
  // Retain native WebView origins. Development ports must be configured only
  // for local wrangler dev, never as a permissive production fallback.
  "http://localhost",
  "https://localhost",
  "capacitor://localhost",
  "https://queens-salon-web.vercel.app",
  "https://queens-salon-web-gnxk.vercel.app",
]);

function allowedOrigins(env) {
  const configured = cleanText(env.ALLOWED_ORIGINS);
  if (!configured) return DEFAULT_ALLOWED_ORIGINS;
  return new Set(
    configured
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const headers = {
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Request-Id, Idempotency-Key",
    "Access-Control-Expose-Headers": "X-Request-Id",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (origin && allowedOrigins(env).has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function jsonResponse(request, env, status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(request, env),
    },
  });
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new AppError(400, "core_api:invalid_json");
  }
}

function salonId(data, env) {
  // CORE_TENANT_AUTHORITY_V1
  // The Worker deployment/binding selects the tenant. Request data is never
  // allowed to escape that tenant boundary.
  const configuredSalonId =
    cleanText(env.SALON_ID);

  const requestedSalonId =
    cleanText(
      data?.salonId ??
        data?.salon_id
    );

  if (
    configuredSalonId &&
    requestedSalonId &&
    requestedSalonId !== configuredSalonId
  ) {
    throw new AppError(
      403,
      "core_auth:tenant_mismatch"
    );
  }

  return requiredId(
    configuredSalonId ||
      requestedSalonId ||
      "main",
    "salonId"
  );
}

function isPublicRoute(route, method) {
  return (
    (method === "GET" &&
      ["services", "staff", "availability", "discounts", "sections", "categories", "settings", "health", "booking:public-track", "public:employee-avatar", "staff:public-about", "bookings:taken-times", "testimonials"].includes(route.name)) ||
    (method === "POST" &&
      ["clients", "bookings", "discount:use", "contact-messages", "auth:ensure-client"].includes(route.name))
  );
}

async function actor(request, env, data, allowGuest, options = {}) {
  const sid = salonId(data || {}, env);
  const authorization =
    request.headers.get("Authorization") || "";

  if (!authorization.startsWith("Bearer ")) {
    if (allowGuest) {
      return {
        identity: { uid: "", claims: {} },
        role: "guest",
        salonId: sid,
        coreDb: requireDb(env),
        guestAccess: true,
        permissions: [],
        employeeLink: null,
        employeeId: "",
      };
    }
    throw new AppError(401, "core_auth:login_required");
  }

  return getAuthContext(request, env, {
    salonId: sid,
    allowPublicFallback: Boolean(allowGuest),
    touchLogin: options.touchLogin === true,
  });
}

function match(url, method) {
  const path = url.pathname;
  const one = (prefix) => {
    if (!path.startsWith(`${prefix}/`)) return "";
    const rest = path.slice(prefix.length + 1);
    return rest && !rest.includes("/") ? rest : "";
  };

  if ((path === "/api/auth/me" || path === "/api/core/auth/me") && method === "GET") {
    return { name: "auth:me" };
  }

  const accountAction = /^\/api\/(?:core\/)?admin\/accounts\/([^/]+)\/(disable|restore|permissions|employee-link|reset-password)$/.exec(path);
  if (accountAction) {
    return { name: `admin:account:${accountAction[2]}`, id: accountAction[1] };
  }
  const accountDetail = /^\/api\/(?:core\/)?admin\/accounts\/([^/]+)$/.exec(path);
  if (accountDetail) {
    return { name: "admin:account", id: accountDetail[1] };
  }
  if (path === "/api/admin/accounts" || path === "/api/core/admin/accounts") {
    return { name: "admin:accounts" };
  }
  if (path === "/api/admin/roles" || path === "/api/core/admin/roles") {
    return { name: "admin:roles" };
  }
  if (path === "/api/admin/permissions" || path === "/api/core/admin/permissions") {
    return { name: "admin:permissions" };
  }

  if ((path === "/api/core/auth/ensure-client" || path === "/api/auth/ensure-client") && method === "POST") {
    return { name: "auth:ensure-client" };
  }
  if (path === "/api/core/staff/public-about" && method === "GET") {
    return { name: "staff:public-about" };
  }
  if (path === "/api/core/bookings/taken-times" && method === "GET") {
    return { name: "bookings:taken-times" };
  }

  const internalBookingDraftDetail =
    /^\/api\/core\/internal-booking-drafts\/([^/]+)$/.exec(path);
  if (internalBookingDraftDetail) {
    return { name: "internal-booking-drafts", id: internalBookingDraftDetail[1] };
  }
  if (path === "/api/core/internal-booking-drafts") {
    return { name: "internal-booking-drafts" };
  }
  const testimonialDetail = /^\/api\/core\/testimonials\/([^/]+)$/.exec(path);
  if (testimonialDetail) {
    return { name: "testimonials", id: testimonialDetail[1] };
  }
  if (path === "/api/core/testimonials") {
    return { name: "testimonials" };
  }
  if (path === "/api/core/service-promo-prices") {
    return { name: "service-promo-prices" };
  }
  if (path === "/api/core/service-promo-prices/active" && method === "GET") {
    return { name: "service-promo-prices:active" };
  }
  const servicePromoDeactivate = /^\/api\/core\/service-promo-prices\/([^/]+)\/deactivate$/.exec(path);
  if (servicePromoDeactivate && method === "POST") {
    return { name: "service-promo-deactivate", id: servicePromoDeactivate[1] };
  }

  const clientPortalRoutes = new Map([
    ["/api/core/client/portal", "client:portal"],
    ["/api/core/client/me", "client:me"],
    ["/api/core/client/bookings", "client:bookings"],
    ["/api/core/client/loyalty", "client:loyalty"],
    ["/api/core/client/cashback", "client:cashback"],
    ["/api/core/client/offers", "client:offers"],
    ["/api/core/client/preferences", "client:preferences"],
  ]);
  if (clientPortalRoutes.has(path)) {
    return { name: clientPortalRoutes.get(path) };
  }

  if (path === "/api/core/client/connect/conversations" && ["GET", "POST"].includes(method)) {
    return { name: "client-connect:client-conversations" };
  }
  const clientConnectMessages = /^\/api\/core\/client\/connect\/conversations\/([^/]+)\/messages$/.exec(path);
  if (clientConnectMessages && ["GET", "POST"].includes(method)) {
    return { name: "client-connect:client-messages", id: clientConnectMessages[1] };
  }

  if (path === "/api/core/hr/client-connect/conversations" && method === "GET") {
    return { name: "client-connect:staff-conversations" };
  }
  const staffConnectMessages = /^\/api\/core\/hr\/client-connect\/conversations\/([^/]+)\/messages$/.exec(path);
  if (staffConnectMessages && ["GET", "POST"].includes(method)) {
    return { name: "client-connect:staff-messages", id: staffConnectMessages[1] };
  }
  const staffConnectPresence = /^\/api\/core\/hr\/client-connect\/conversations\/([^/]+)\/presence$/.exec(path);
  if (staffConnectPresence && method === "PUT") {
    return { name: "client-connect:staff-presence", id: staffConnectPresence[1] };
  }

  if (path === "/api/core/admin/client-connect/security-events" && method === "GET") {
    return { name: "client-connect:security-events" };
  }
  const connectSecurityReview = /^\/api\/core\/admin\/client-connect\/security-events\/([^/]+)\/review$/.exec(path);
  if (connectSecurityReview && method === "POST") {
    return { name: "client-connect:security-review", id: connectSecurityReview[1] };
  }
  const connectSecurityEvent = /^\/api\/core\/admin\/client-connect\/security-events\/([^/]+)$/.exec(path);
  if (connectSecurityEvent && method === "GET") {
    return { name: "client-connect:security-event", id: connectSecurityEvent[1] };
  }
  const connectAssignment = /^\/api\/core\/admin\/client-connect\/conversations\/([^/]+)\/assign$/.exec(path);
  if (connectAssignment && method === "POST") {
    return { name: "client-connect:assign", id: connectAssignment[1] };
  }


  if (path === "/api/core/clients/loyalty-summary" && method === "GET") {
    return { name: "client:loyalty-summary" };
  }

  if (path === "/api/core/clients/directory-summary" && method === "GET") {
    return { name: "client:directory-summary" };
  }

  if (path === "/api/core/clients/import-upsert" && method === "POST") {
    return { name: "client:import-upsert" };
  }

  const clientPreferences = /^\/api\/core\/clients\/([^/]+)\/preferences$/.exec(path);
  if (clientPreferences && ["GET", "PATCH"].includes(method)) {
    return { name: "client:admin-preferences", id: clientPreferences[1] };
  }

  const clientOverview = /^\/api\/core\/clients\/([^/]+)\/overview$/.exec(path);
  if (clientOverview && method === "GET") {
    return { name: "client:admin-overview", id: clientOverview[1] };
  }
  const loyaltyAdjustment = /^\/api\/core\/clients\/([^/]+)\/loyalty-adjustments$/.exec(path);
  if (loyaltyAdjustment && method === "POST") {
    return { name: "client:loyalty-adjustment", id: loyaltyAdjustment[1] };
  }
  if (path === "/api/core/admin/cashback/policy" && ["GET", "PATCH"].includes(method)) {
    return { name: "cashback:policy" };
  }
  const clientCashbackRedeem = /^\/api\/core\/clients\/([^/]+)\/cashback\/redeem$/.exec(path);
  if (clientCashbackRedeem && method === "POST") {
    return { name: "cashback:redeem", id: clientCashbackRedeem[1] };
  }
  const clientCashback = /^\/api\/core\/clients\/([^/]+)\/cashback$/.exec(path);
  if (clientCashback && method === "GET") {
    return { name: "cashback:client-wallet", id: clientCashback[1] };
  }

  if (path === "/api/core/public/booking-track" && method === "GET") {
    return { name: "booking:public-track" };
  }

  const internalBookingRollback =
    /^\/api\/core\/internal\/bookings\/([^/]+)\/rollback$/.exec(path);
  if (internalBookingRollback && method === "POST") {
    return { name: "bookings:internal-rollback", id: internalBookingRollback[1] };
  }

  if (path === "/api/core/internal/bookings" && method === "POST") {
    return { name: "bookings:internal" };
  }

  if (path === "/api/core/bookings/mine" && method === "GET") {
    return { name: "bookings:mine" };
  }
  if (path === "/api/core/booking-conflicts") {
    return {
      name: "booking:availability-conflicts",
    };
  }

  const operationalCandidates = /^\/api\/core\/bookings\/([^/]+)\/items\/([^/]+)\/staff-change\/candidates$/.exec(path);
  if (operationalCandidates && method === "GET") {
    return { name: "booking:item-staff-change-candidates", id: operationalCandidates[1], itemId: operationalCandidates[2] };
  }
  const operationalChange = /^\/api\/core\/bookings\/([^/]+)\/items\/([^/]+)\/staff-change$/.exec(path);
  if (operationalChange && method === "POST") {
    return { name: "booking:item-staff-change", id: operationalChange[1], itemId: operationalChange[2] };
  }
  const itemCandidates = /^\/api\/core\/bookings\/([^/]+)\/items\/([^/]+)\/staff-correction\/candidates$/.exec(path);
  if (itemCandidates && method === "GET") {
    return { name: "booking:item-staff-candidates", id: itemCandidates[1], itemId: itemCandidates[2] };
  }
  const itemCorrection = /^\/api\/core\/bookings\/([^/]+)\/items\/([^/]+)\/staff-correction$/.exec(path);
  if (itemCorrection && method === "POST") {
    return { name: "booking:item-staff-correction", id: itemCorrection[1], itemId: itemCorrection[2] };
  }
  const bookingAction =
    /^\/api\/core\/bookings\/([^/]+)\/(complete|cancel|reschedule|acknowledge|staff-status)$/.exec(
      path
    );
  if (bookingAction && method === "POST") {
    return {
      name: `booking:${bookingAction[2]}`,
      id: bookingAction[1],
    };
  }


  if (path === "/api/core/hr/messages" && ["GET", "POST"].includes(method)) return { name: "employee-messages" };
  const employeeMessageThreadRead = /^\/api\/core\/hr\/messages\/thread\/([^/]+)\/read$/.exec(path);
  if (employeeMessageThreadRead && method === "POST") return { name: "employee-message-thread:read", id: employeeMessageThreadRead[1] };
  if (path === "/api/core/hr/push/config" && method === "GET") return { name: "employee-push:config" };
  if (path === "/api/core/hr/push/subscriptions" && method === "POST") return { name: "employee-push:subscribe" };
  if (path === "/api/core/hr/push/unsubscribe" && method === "POST") return { name: "employee-push:unsubscribe" };
  if (path === "/api/core/hr/notifications/read-all" && method === "POST") return { name: "employee-notifications:read-all" };
  const employeeNotificationRead = /^\/api\/core\/hr\/notifications\/([^/]+)\/read$/.exec(path);
  if (employeeNotificationRead && method === "POST") return { name: "employee-notification:read", id: employeeNotificationRead[1] };
  if (path === "/api/core/hr/notifications" && ["GET", "POST"].includes(method)) return { name: "employee-notifications" };
  const recruitmentDetail = /^\/api\/core\/hr\/recruitment\/([^/]+)$/.exec(path);
  if (recruitmentDetail && method === "PATCH") return { name: "recruitment:detail", id: recruitmentDetail[1] };
  if (path === "/api/core/hr/recruitment" && ["GET", "POST"].includes(method)) return { name: "recruitment" };

  if (path === "/api/core/hr/employee-profile/mine" && ["GET", "PATCH"].includes(method)) {
    return { name: "employee-profile:mine" };
  }
  const employeeOffboard = /^\/api\/core\/hr\/employees\/([^/]+)\/offboard$/.exec(path);
  if (employeeOffboard && method === "POST") {
    return { name: "hr-employee:offboard", id: employeeOffboard[1] };
  }

  if (path === "/api/core/hr/employee-request-payroll-impact/mine" && method === "GET") return { name: "employee-request:payroll-impact-mine" };
  if (path === "/api/core/hr/employee-request-notifications/read-all" && method === "POST") return { name: "employee-request-notification:read-all" };
  const employeeRequestNotificationRead = /^\/api\/core\/hr\/employee-request-notifications\/([^/]+)\/read$/.exec(path);
  if (employeeRequestNotificationRead && method === "POST") return { name: "employee-request-notification:read", id: employeeRequestNotificationRead[1] };
  if (path === "/api/core/hr/employee-request-notifications" && method === "GET") return { name: "employee-request-notifications" };
  if (path === "/api/core/hr/employee-request-assignees" && method === "GET") return { name: "employee-request-assignees" };
  if (path === "/api/core/hr/employee-requests/mine") return { name: "employee-request:mine" };
  if (path === "/api/core/hr/employee-requests/stats") return { name: "employee-request:stats" };

  if (
    path === "/api/core/hr/employee-requests/exceptional-financial-payment-preview" &&
    method === "GET"
  ) {
    return {
      name: "employee-request:exceptional-financial-payment-preview",
    };
  }
  const employeeRequestSubresource = /^\/api\/core\/hr\/employee-requests\/([^/]+)\/(comments|attachments)$/.exec(path);
  if (employeeRequestSubresource) {
    return { name: `employee-request:${employeeRequestSubresource[2]}`, id: employeeRequestSubresource[1] };
  }
  const overtimeBookingRevocation =
    /^\/api\/core\/hr\/employee-requests\/([^/]+)\/overtime-booking-revocation$/.exec(path);

  if (
    overtimeBookingRevocation &&
    ["GET", "POST"].includes(method)
  ) {
    return {
      name: "employee-request:overtime-booking-revocation",
      id: overtimeBookingRevocation[1],
    };
  }

  const employeeRequestAction = /^\/api\/core\/hr\/employee-requests\/([^/]+)\/(receive|assign|start-review|request-info|answer-info|approve|reject|execute|complete|cancel|record-exit|record-return|reopen)$/.exec(path);
  if (employeeRequestAction && method === "POST") {
    return { name: "employee-request:action", id: employeeRequestAction[1], action: employeeRequestAction[2] };
  }
  const employeeRequestDetail = /^\/api\/core\/hr\/employee-requests\/([^/]+)$/.exec(path);
  if (employeeRequestDetail) return { name: "employee-request:detail", id: employeeRequestDetail[1] };
  if (path === "/api/core/hr/employee-requests") return { name: "employee-requests" };

  const attendanceState = /^\/api\/core\/hr\/attendance\/state\/([^/]+)$/.exec(path);
  if (attendanceState && method === "GET") return { name: "attendance:state", id: attendanceState[1] };
  if (path === "/api/core/hr/attendance/check-in" && method === "POST") return { name: "attendance:check-in" };
  if (path === "/api/core/hr/attendance/check-out" && method === "POST") return { name: "attendance:check-out" };
  if (path === "/api/core/hr/permissions/payroll-summary" && method === "GET") {
    return { name: "permission:payroll-summary" };
  }
  const permissionAction = /^\/api\/core\/hr\/permissions\/([^/]+)\/(approve|reject|cancel|out|return)$/.exec(path);
  if (permissionAction && method === "POST") {
    return { name: `permission:${permissionAction[2]}`, id: permissionAction[1] };
  }
  const leaveRecallCancel = /^\/api\/core\/hr\/leaves\/([^/]+)\/recalls\/([^/]+)\/cancel$/.exec(path);
  if (leaveRecallCancel && method === "POST") {
    return { name: "leave:recall-cancel", id: leaveRecallCancel[1], recallId: leaveRecallCancel[2] };
  }
  const leaveRecalls = /^\/api\/core\/hr\/leaves\/([^/]+)\/recalls$/.exec(path);
  if (leaveRecalls && ["GET", "POST"].includes(method)) {
    return { name: "leave:recalls", id: leaveRecalls[1] };
  }
  if (path === "/api/core/hr/approval-authorities/leaves") {
    if (method === "GET") return { name: "approval-authority:leave" };
    if (method === "PUT") return { name: "approval-authority:leave-update" };
  }
  const leaveDecision = /^\/api\/core\/hr\/leaves\/([^/]+)\/(approve|reject)$/.exec(path);
  if (leaveDecision && method === "POST") return { name: `leave:${leaveDecision[2]}`, id: leaveDecision[1] };
  const leaveBalanceEntry = /^\/api\/core\/hr\/employees\/([^/]+)\/leave-balance\/entries\/([^/]+)$/.exec(path);
  if (leaveBalanceEntry && method === "DELETE") {
    return {
      name: "hr-employee:leave-balance-entry",
      id: leaveBalanceEntry[1],
      entryId: leaveBalanceEntry[2],
    };
  }

  const annualLeaveOpeningBalance = /^\/api\/core\/hr\/employees\/([^/]+)\/leave-balance\/opening-balance$/.exec(path);
  if (annualLeaveOpeningBalance && method === "POST") {
    return {
      name: "hr-employee:annual-leave-opening-balance",
      id: annualLeaveOpeningBalance[1],
    };
  }

  const annualLeaveAdjustment = /^\/api\/core\/hr\/employees\/([^/]+)\/annual-leave\/adjustments$/.exec(path);
  if (annualLeaveAdjustment && method === "POST") {
    return {
      name: "hr-employee:annual-leave-adjustment",
      id: annualLeaveAdjustment[1],
    };
  }
  const leaveBalanceAdjustment = /^\/api\/core\/hr\/employees\/([^/]+)\/leave-balance\/adjustments$/.exec(path);
  if (leaveBalanceAdjustment && method === "POST") {
    return {
      name: "hr-employee:leave-balance-adjustment",
      id: leaveBalanceAdjustment[1],
    };
  }

  const leaveEntitlementDate = /^\/api\/core\/hr\/employees\/([^/]+)\/leave-balance\/entitlement-date$/.exec(path);
  if (leaveEntitlementDate && method === "PATCH") {
    return {
      name: "hr-employee:leave-entitlement-date",
      id: leaveEntitlementDate[1],
    };
  }

  if (
    path === "/api/core/hr/employee-portal/leave-balance" &&
    method === "GET"
  ) {
    return {
      name: "employee-portal:leave-balance",
    };
  }
  if (
    path === "/api/core/hr/employee-portal/leaves" &&
    method === "GET"
  ) {
    return {
      name: "employee-portal:leaves",
    };
  }
  if (
    path === "/api/core/hr/employee-portal/absences" &&
    method === "GET"
  ) {
    return {
      name: "employee-portal:absences",
    };
  }

  if (
    path === "/api/core/hr/employee-portal/attendance-policy" &&
    method === "GET"
  ) {
    return {
      name: "employee-portal:attendance-policy",
    };
  }
  if (
    path === "/api/core/hr/employee-portal/resolved-shifts" &&
    method === "GET"
  ) {
    return {
      name: "employee-portal:resolved-shifts",
    };
  }
  const leaveBalanceState = /^\/api\/core\/hr\/employees\/([^/]+)\/leave-balance$/.exec(path);
  if (leaveBalanceState && method === "GET") {
    return {
      name: "hr-employee:leave-balance",
      id: leaveBalanceState[1],
    };
  }

  const employeeSchedules = /^\/api\/core\/hr\/employees\/([^/]+)\/schedules$/.exec(path);
  if (employeeSchedules && method === "PUT") return { name: "hr-employee:schedules", id: employeeSchedules[1] };

  const attendancePolicyRoute = path.match(
    /^\/api\/core\/hr\/employees\/([^/]+)\/attendance-policy(?:\/([^/]+))?$/
  );

  if (attendancePolicyRoute) {
    const id = attendancePolicyRoute[1];
    const policyId = attendancePolicyRoute[2] || null;

    if (!policyId && ["GET", "POST"].includes(method)) {
      return {
        name: "hr-employee:attendance-policy",
        id,
      };
    }

    if (policyId && ["PATCH", "DELETE"].includes(method)) {
      return {
        name: "hr-employee:attendance-policy",
        id,
        policyId,
      };
    }
  }
  if (
    path === "/api/core/hr/resolved-shifts/batch" &&
    method === "POST"
  ) {
    return { name: "hr-shift:resolve-batch" };
  }

  const resolveShift = /^\/api\/core\/hr\/employees\/([^/]+)\/resolved-shift$/.exec(path);
  if (resolveShift && method === "GET") return { name: "hr-shift:resolve", id: resolveShift[1] };
  if (path === "/api/core/hr/shift-change-preview" && method === "POST") return { name: "shift-change-preview" };
  if (path === "/api/core/hr/payroll-entries/mine" && method === "GET") return { name: "payroll-entries:mine" };
  if (path === "/api/core/hr/payroll-payment-policy" && ["GET", "PATCH"].includes(method)) return { name: "payroll-payment-policy" };
  if (path === "/api/core/hr/payroll-preview" && method === "POST") return { name: "payroll-preview" };
  if (
    path === "/api/core/hr/payroll-deduction-deferrals/defer" &&
    method === "POST"
  ) {
    return { name: "payroll-deduction-deferral:defer" };
  }
  if (
    path === "/api/core/hr/payroll-attendance-deductions/defer" &&
    method === "POST"
  ) {
    return { name: "payroll-attendance-deduction:defer" };
  }
  if (
    path === "/api/core/hr/payroll-advance-deductions" &&
    method === "GET"
  ) {
    return { name: "payroll-advance-deductions" };
  }
  if (
    path === "/api/core/hr/salary-advance-installments" &&
    method === "GET"
  ) {
    return { name: "salary-advance-installments" };
  }
  if (path === "/api/core/hr/payroll-obligations/deductions" && method === "GET") {
    return { name: "payroll-obligation-deductions" };
  }
  const payrollObligationClassification = /^\/api\/core\/hr\/payroll-obligations\/([^/]+)\/classification$/.exec(path);
  if (payrollObligationClassification && method === "POST") return { name: "payroll-obligation:classification", id: payrollObligationClassification[1] };
  const payrollRecurringClassification = /^\/api\/core\/hr\/payroll-recurring-deductions\/([^/]+)\/classification$/.exec(path);
  if (payrollRecurringClassification && method === "POST") return { name: "payroll-recurring-deduction:classification", id: payrollRecurringClassification[1] };
  if (path === "/api/core/hr/payroll-deduction-classification-events" && method === "GET") return { name: "payroll-deduction-classification-events" };
  const payrollDeductionOverrideCancel = /^\/api\/core\/hr\/payroll-deduction-overrides\/([^/]+)\/cancel$/.exec(path);
  if (payrollDeductionOverrideCancel && method === "POST") return { name: "payroll-deduction-override:cancel", id: payrollDeductionOverrideCancel[1] };
  if (path === "/api/core/hr/payroll-deduction-overrides" && method === "GET") return { name: "payroll-deduction-overrides" };
  if (path === "/api/core/hr/payroll-deduction-overrides" && method === "POST") return { name: "payroll-deduction-override:create" };
  const disciplinaryCaseCancel = /^\/api\/core\/hr\/disciplinary-cases\/([^/]+)\/cancel$/.exec(path);
  if (disciplinaryCaseCancel && method === "POST") return { name: "disciplinary-case:cancel", id: disciplinaryCaseCancel[1] };
  if (path === "/api/core/hr/disciplinary-cases" && ["GET", "POST"].includes(method)) return { name: "disciplinary-cases" };
  if (path === "/api/core/hr/disciplinary-fine-fund/balance" && method === "GET") return { name: "disciplinary-fine-fund:balance" };
  if (path === "/api/core/hr/disciplinary-fine-fund/ledger" && method === "GET") return { name: "disciplinary-fine-fund:ledger" };
  if (path === "/api/core/hr/disciplinary-fine-fund/disbursements" && method === "POST") return { name: "disciplinary-fine-fund:disburse" };
  const fixedSaudiHolidayEnsure = /^\/api\/core\/hr\/public-holidays\/fixed\/(\d{4})\/ensure$/.exec(path);
  if (fixedSaudiHolidayEnsure && method === "POST") return { name: "public-holidays:fixed-ensure", year: fixedSaudiHolidayEnsure[1] };
  if (path === "/api/core/hr/public-holidays/eid-periods" && method === "POST") return { name: "public-holidays:eid-period" };
  if (path === "/api/core/hr/public-holiday-work-assignments" && method === "POST") return { name: "public-holiday-work:assign" };
  if (path === "/api/core/hr/public-holiday-work/reconcile" && method === "POST") return { name: "public-holiday-work:reconcile" };
  const restReschedulingCancel =
    /^\/api\/core\/hr\/weekly-rest\/rescheduling\/([^/]+)\/cancel$/.exec(path);

  if (
    restReschedulingCancel &&
    method === "POST"
  ) {
    return {
      name: "weekly-rest:rescheduling-cancel",
      id: restReschedulingCancel[1]
    };
  }

  if (
    path === "/api/core/hr/weekly-rest/rescheduling" &&
    ["GET", "POST"].includes(method)
  ) {
    return {
      name: "weekly-rest:rescheduling"
    };
  }

  const weeklyRestWorkCancel = /^\/api\/core\/hr\/weekly-rest\/work-assignments\/([^/]+)\/cancel$/.exec(path);
  if (weeklyRestWorkCancel && method === "POST") return { name: "weekly-rest:work-cancel", id: weeklyRestWorkCancel[1] };
  if (path === "/api/core/hr/weekly-rest/work-assignments" && ["GET", "POST"].includes(method)) {
    return { name: "weekly-rest:work-assignments" };
  }

  const weeklyRestAdjustment =
    /^\/api\/core\/hr\/employees\/([^/]+)\/weekly-rest\/adjustments$/.exec(path);
  if (weeklyRestAdjustment && method === "POST") {
    return {
      name: "weekly-rest:adjustment",
      id: weeklyRestAdjustment[1],
    };
  }

  const weeklyRestOpeningBalance =
    /^\/api\/core\/hr\/employees\/([^/]+)\/weekly-rest\/opening-balance$/.exec(path);
  if (weeklyRestOpeningBalance && method === "POST") {
    return {
      name: "weekly-rest:opening-balance",
      id: weeklyRestOpeningBalance[1],
    };
  }
  const leaveRestOverview = /^\/api\/core\/hr\/employees\/([^/]+)\/leave-rest-overview$/.exec(path);
  if (leaveRestOverview && method === "GET") return { name: "leave-rest:overview", id: leaveRestOverview[1] };
  if (path === "/api/core/hr/weekly-rest/reconcile" && method === "POST") return { name: "weekly-rest:reconcile" };
  const payrollRecurringDeduction = /^\/api\/core\/hr\/payroll-recurring-deductions\/([^/]+)$/.exec(path);
  if (payrollRecurringDeduction) {
    return { name: "payroll-recurring-deduction", id: payrollRecurringDeduction[1] };
  }
  if (path === "/api/core/hr/payroll-collections") return { name: "payroll-collections" };
  if (path === "/api/core/hr/payroll-recurring-deductions") {
    return { name: "payroll-recurring-deductions" };
  }
  const payrollObligationCancel = /^\/api\/core\/hr\/payroll-obligations\/([^/]+)\/cancel$/.exec(path);
  if (payrollObligationCancel && method === "POST") {
    return { name: "payroll-obligation:cancel", id: payrollObligationCancel[1] };
  }
  if (path === "/api/core/hr/payroll-obligations") {
    return { name: "payroll-obligations" };
  }
  const payrollObligationInstallmentDefer = /^\/api\/core\/hr\/payroll-obligation-installments\/([^/]+)\/defer$/.exec(path);
  if (payrollObligationInstallmentDefer && method === "POST") {
    return { name: "payroll-obligation-installment:defer", id: payrollObligationInstallmentDefer[1] };
  }
  const salaryAdvanceInstallmentDefer = /^\/api\/core\/hr\/salary-advance-installments\/([^/]+)\/defer$/.exec(path);
  if (salaryAdvanceInstallmentDefer && method === "POST") {
    return { name: "salary-advance-installment:defer", id: salaryAdvanceInstallmentDefer[1] };
  }
  if (path === "/api/core/hr/payroll-carryovers" && method === "GET") return { name: "payroll-carryovers" };
  if (path === "/api/core/hr/payroll-historical-settlements") {
    return { name: "payroll-historical-settlements" };
  }
  const payrollHistoricalSettlementVoid =
    /^\/api\/core\/hr\/payroll-historical-settlements\/([^/]+)\/void$/.exec(path);
  if (payrollHistoricalSettlementVoid && method === "POST") {
    return {
      name: "payroll-historical-settlement:void",
      id: payrollHistoricalSettlementVoid[1],
    };
  }
  const hrPayrollOperation = /^\/api\/core\/hr\/reconciliation-operations\/([^/]+)(\/retry)?$/.exec(path);
  if (hrPayrollOperation && ((method === "GET" && !hrPayrollOperation[2]) || (method === "POST" && hrPayrollOperation[2]))) {
    return {name:hrPayrollOperation[2] ? "hr-operation:retry" : "hr-operation:get",id:hrPayrollOperation[1]};
  }
  if (path === "/api/core/hr/payroll-reconciliations/batch" && method === "POST") return { name: "payroll-reconciliations:batch" };
  const payrollEntryAction = /^\/api\/core\/hr\/payroll-entries\/([^/]+)\/(adjustments|overtime|approve|late-approve|paid|unpay|reopen|direct-payment)$/.exec(path);
  if (payrollEntryAction) return { name: `payroll-entry:${payrollEntryAction[2]}`, id: payrollEntryAction[1] };
  if (path === "/api/core/hr/employee-targets/mine" && method === "GET") return { name: "employee-targets:mine" };
  if (path === "/api/core/hr/employee-targets/rebuild" && method === "POST") return { name: "employee-targets:rebuild" };
  if (path === "/api/core/hr/employee-targets/adjustments" && method === "POST") return { name: "employee-targets:adjustments" };
  const targetPlanDetail = /^\/api\/core\/hr\/employee-targets\/plans\/([^/]+)$/.exec(path);
  if (targetPlanDetail) return { name: "employee-targets:plan", id: targetPlanDetail[1] };
  if (path === "/api/core/hr/employee-targets/plans") return { name: "employee-targets:plans" };
  const targetEmployeeDetail = /^\/api\/core\/hr\/employee-targets\/([^/]+)$/.exec(path);
  if (targetEmployeeDetail && method === "GET") return { name: "employee-targets:detail", id: targetEmployeeDetail[1] };
  const publicEmployeeAvatar = /^\/api\/core\/public\/employee-avatars\/([^/]+)$/.exec(path);
  if (publicEmployeeAvatar && method === "GET") {
    return { name: "public:employee-avatar", id: publicEmployeeAvatar[1] };
  }

  const fileContent = /^\/api\/core\/files\/([^/]+)\/content$/.exec(path);
  if (fileContent && ["GET", "PUT"].includes(method)) return { name: "file:content", id: fileContent[1] };

  for (const [name, prefix] of [
    ["clients", "/api/core/clients"],
    ["services", "/api/core/services"],
    ["staff", "/api/core/staff"],
    ["bookings", "/api/core/bookings"],
    ["invoices", "/api/core/invoices"],
    ["income", "/api/core/income"],
    ["expenses", "/api/core/expenses"],
    ["discounts", "/api/core/discounts"],
    ["sections", "/api/core/sections"],
    ["categories", "/api/core/categories"],
    ["refunds", "/api/core/refunds"],
    ["audit", "/api/core/audit"],
    ["hr-employees", "/api/core/hr/employees"],
    ["shift-templates", "/api/core/hr/shift-templates"],
    ["shift-assignments", "/api/core/hr/shift-assignments"],
    ["schedule-exceptions", "/api/core/hr/schedule-exceptions"],
    ["shift-payroll-adjustments", "/api/core/hr/shift-payroll-adjustments"],
    ["shift-payroll-period-locks", "/api/core/hr/shift-payroll-period-locks"],
    ["attendance", "/api/core/hr/attendance"],
    ["leaves", "/api/core/hr/leaves"],
    ["permissions", "/api/core/hr/permissions"],
    ["absences", "/api/core/hr/absences"],
    ["payroll-periods", "/api/core/hr/payroll-periods"],
    ["payroll-historical-settings", "/api/core/hr/payroll-historical-settings"],
    ["payroll-entries", "/api/core/hr/payroll-entries"],
    ["employee-targets", "/api/core/hr/employee-targets"],
    ["settings", "/api/core/settings"],
    ["contact-messages", "/api/core/contact-messages"],
    ["admin-profiles", "/api/core/admin-profiles"],
    ["files", "/api/core/files"],
  ]) {
    const id = one(prefix);
    if (id) return { name, id };
    if (path === prefix) return { name };
  }

  const discountUse = /^\/api\/core\/discounts\/([^/]+)\/use$/.exec(path);
  if (discountUse && method === "POST") return { name: "discount:use", id: discountUse[1] };

  if (path === "/api/core/availability") return { name: "availability" };
  if (path === "/api/core/payments") return { name: "payments" };
  if (path === "/api/core/income") return { name: "income" };
  if (path === "/api/core/health") return { name: "health" };
  // Inventory Control Center
  if (path === "/api/core/inventory/categories") return { name: "inventory:categories" };
  if (path === "/api/core/inventory/suppliers") return { name: "inventory:suppliers" };
  if (path === "/api/core/inventory/items") return { name: "inventory:items" };
  const invItem = /^\/api\/core\/inventory\/items\/([^/]+)$/.exec(path);
  if (invItem) return { name: "inventory:item", id: invItem[1] };
  if (path === "/api/core/inventory/locations") return { name: "inventory:locations" };
  if (path === "/api/core/inventory/staff-home-locations") return { name: "inventory:staff-home-locations" };
  if (path === "/api/core/inventory/stock-levels") return { name: "inventory:stock-levels" };
  if (path === "/api/core/inventory/movements") return { name: "inventory:movements" };
  if (path === "/api/core/inventory/consumption-costs" && method === "GET") {
    return { name: "inventory:consumption-costs" };
  }
  if (path === "/api/core/inventory/opening-balance" && method === "POST") {
    return { name: "inventory:opening-balance" };
  }
  const invRecipe = /^\/api\/core\/inventory\/recipes\/by-service\/([^/]+)$/.exec(path);
  if (invRecipe) return { name: "inventory:recipe-by-service", id: invRecipe[1] };
  if (path === "/api/core/inventory/purchase-receipt" && method === "POST") {
    return { name: "inventory:purchase-receipt" };
  }
  if (path === "/api/core/inventory/sell" && method === "POST") {
    return { name: "inventory:sell" };
  }
  if (path === "/api/core/inventory/sale-return" && method === "POST") {
    return { name: "inventory:sale-return" };
  }
  if (path === "/api/core/inventory/waste" && method === "POST") {
    return { name: "inventory:waste" };
  }
  if (path === "/api/core/inventory/stocktake" && method === "POST") {
    return { name: "inventory:stocktake" };
  }
  if (path === "/api/core/inventory/purchase-orders" && method === "GET") {
    return { name: "inventory:purchase-orders" };
  }
  if (path === "/api/core/inventory/purchase-orders" && method === "POST") {
    return { name: "inventory:purchase-orders-create" };
  }
  if (path === "/api/core/inventory/purchase-order-lines" && method === "POST") {
    return { name: "inventory:purchase-order-lines" };
  }
  if (path === "/api/core/inventory/purchase-order-receive" && method === "POST") {
    return { name: "inventory:purchase-order-receive" };
  }
  if (path === "/api/core/inventory/transfer" && method === "POST") {
    return { name: "inventory:transfer" };
  }
  if (path === "/api/core/inventory/employee-issue" && method === "POST") {
    return { name: "inventory:employee-issue" };
  }
  if (path === "/api/core/inventory/employee-return" && method === "POST") {
    return { name: "inventory:employee-return" };
  }
  if (path === "/api/core/inventory/consumptions/confirm" && method === "POST") {
    return { name: "inventory:consumption-confirm" };
  }
  if (path === "/api/core/inventory/consumptions/pending" && method === "GET") {
    return { name: "inventory:consumptions-pending" };
  }
  const invConsByItem = /^\/api\/core\/inventory\/consumptions\/by-booking-item\/([^/]+)$/.exec(path);
  if (invConsByItem && method === "GET") {
    return { name: "inventory:consumption-by-booking-item", id: invConsByItem[1] };
  }
  return null;
}

function publicBookingQuery(routeName, query = {}) {
  const safe = { ...query };
  if (["services", "staff", "sections", "categories"].includes(routeName)) {
    safe.active = "true";
  }
  if (routeName === "discounts") {
    safe.active = "true";
    safe.includeDeleted = "false";
  }
  return safe;
}

function publicDiscountIsVisible(row, nowMs = Date.now()) {
  if (Number(row?.active) !== 1 || Number(row?.published ?? 1) !== 1 || row?.deleted_at) return false;
  const status = cleanText(row?.status || "active").toLowerCase();
  if (["draft", "disabled", "expired"].includes(status)) return false;
  const startsAt = Date.parse(cleanText(row?.starts_at));
  const endsAt = Date.parse(cleanText(row?.ends_at));
  if (Number.isFinite(startsAt) && startsAt > nowMs) return false;
  if (Number.isFinite(endsAt) && endsAt < nowMs) return false;
  return true;
}

function publicStaffIsVisible(row) {
  return staffIsPubliclyBookable(row);
}

function authorizeBookingPatch(ctx, body) {
  const patchBody = body || {};
  const patchKeys = Object.keys(patchBody);
  const cancelling =
    cleanText(patchBody.status).toLowerCase() === "cancelled";

  if (cancelling) {
    requirePermission(ctx, "bookings.cancel");
  } else {
    const derivedPriceFields = new Set([
      "subtotalHalalas",
      "subtotal_halalas",
      "discountHalalas",
      "discount_halalas",
      "totalHalalas",
      "total_halalas",
    ]);
    const paymentFields = new Set([
      "paymentStatus",
      "payment_status",
      "paidHalalas",
      "paid_halalas",
      "paymentMethod",
      "payment_method",
      "paymentBreakdown",
      "payment_breakdown",
      "reconcilePayment",
    ]);

    if (patchKeys.some((key) => derivedPriceFields.has(key))) {
      throw new AppError(
        400,
        "core_booking:direct_price_mutation_forbidden",
        "Booking subtotal, discount and total are derived from item-level pricing and cannot be patched directly."
      );
    }

    const priceAdjustmentFields = new Set([
      "bookingItemPriceHalalas",
      "booking_item_price_halalas",
      "priceAdjustmentReason",
      "price_adjustment_reason",
      "priceAdjustmentNote",
      "price_adjustment_note",
    ]);

    const discountAdjustmentFields = new Set([
      "bookingItemDiscountHalalas",
      "booking_item_discount_halalas",
    ]);

    const hasPaymentMutation = patchKeys.some((key) =>
      paymentFields.has(key)
    );
    const hasPriceAdjustment = patchKeys.some((key) =>
      priceAdjustmentFields.has(key)
    );
    const hasDiscountAdjustment = patchKeys.some((key) =>
      discountAdjustmentFields.has(key)
    );
    const hasOperationalMutation =
      patchKeys.length === 0 ||
      patchKeys.some((key) => !paymentFields.has(key));

    if (hasOperationalMutation) {
      requirePermission(ctx, "bookings.update");
    }
    if (hasPriceAdjustment) {
      requirePermission(
        ctx,
        "bookings.price.adjust"
      );
    }
    if (hasDiscountAdjustment) {
      requirePermission(
        ctx,
        "bookings.discount.apply"
      );
    }
    if (hasPaymentMutation) {
      requirePermission(ctx, "bookings.payment.manage");
    }
  }


  return patchBody;
}


function bookingLifecycleAction(route, method) {
  if (route.name === "bookings" && route.id) {
    if (method === "PATCH") return "patch";
    if (method === "DELETE") return "delete";
  }
  if (method !== "POST") return null;
  return {
    "booking:complete": "complete",
    "booking:cancel": "cancel",
    "booking:reschedule": "reschedule",
    "bookings:internal-rollback": "rollback",
  }[route.name] ?? null;
}

function authorizeBookingExecution(ctx, env, route, action, body) {
  requireRole(ctx.role);
  const actorUid = cleanText(ctx.identity?.uid);
  const userId = cleanText(ctx.user?.id);
  const salonId = cleanText(ctx.salonId);
  if (ctx.guestAccess || !actorUid || !userId || !salonId) {
    throw new AppError(403, "core_booking:verified_actor_required");
  }
  for (const suppliedTenant of [env.SALON_ID, body?.salonId, body?.salon_id]) {
    if (suppliedTenant != null && cleanText(suppliedTenant) !== salonId) {
      throw new AppError(403, "core_booking:execution_tenant_conflict");
    }
  }
  if (action === "patch") {
    authorizeBookingPatch(ctx, body);
  } else {
    requirePermission(ctx, {
      complete: "bookings.update", cancel: "bookings.cancel", reschedule: "bookings.update",
      rollback: "bookings.create", delete: "bookings.delete",
    }[action]);
  }
  return Object.freeze({
    version: "booking-lifecycle-execution-v1", salonId, actorUid, userId,
    route: route.name, action, bookingId: route.id,
  });
}

async function handleAtomicBooking(request, env, ctx, route, body, action, markReplay) {
  const operationId = normalizeOperationId(request.headers.get("Idempotency-Key"));
  if (!operationId) throw new AppError(400, "core_api:invalid_idempotency_key");
  const scope = authorizeBookingExecution(ctx, env, route, action, body);
  const fingerprint = await requestFingerprint(request, JSON.stringify(scope));
  const requestId = normalizeRequestId(request.headers.get("X-Request-Id"));
  const executionToken = crypto.randomUUID();
  const execution = Object.freeze({ scope, operationId, fingerprint, requestId, executionToken });
  const { coreDb: db, salonId } = ctx;
  const gate = await beginIdempotentOperation(db, salonId, operationId, fingerprint, requestId, executionToken, { observe: false });
  if (gate.action === "conflict") throw new AppError(409, "core_api:idempotency_key_reused");
  if (gate.action === "in_progress") throw new AppError(409, "core_api:idempotency_in_progress");

  let data;
  if (gate.action === "replay") {
    const receipt = await readBookingExecutionReceipt(db, execution, gate);
    if (receipt.action === "delete") {
      data = { id: scope.bookingId, deleted: true, mode: "soft", financialRecordsPreserved: true };
    } else {
      try {
        data = await getBooking(db, salonId, scope.bookingId);
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "core_booking:not_found") throw error;
        data = null;
      }
    }
    const reconciliation = await readBookingLifecycleReconciliation(db, salonId, receipt);
    const pending = reconciliation && reconciliation.status !== 'completed';

    markReplay();

    return jsonResponse(request, env, pending ? 202 : 200, {
      ok: true,
      data,
      receipt,
      ...(reconciliation ? { reconciliation } : {}),
    });
  }

  ctx.bookingExecution = execution;
  try {
    data = await dispatch(ctx, route, request.method, body, {}, env);
  } catch (error) {
    // Deletion is fenced by this request token and pending state. If a commit won,
    // its evidence and completed state survive even when the response read failed.
    await abandonIdempotentOperation(db, salonId, operationId, fingerprint, executionToken);
    throw error;
  }
  const receipt = await readBookingExecutionReceipt(db, execution);
  const reconciliation = await readBookingLifecycleReconciliation(db, salonId, receipt);
  const pending = reconciliation && reconciliation.status !== 'completed';
  if (reconciliation?.status === 'completed' && data?.reconciliation_pending) {
    const { reconciliation_pending, ...booking } = data;
    data = booking;
  }
  return jsonResponse(request, env, pending ? 202 : 200, {
    ok: true,
    data,
    receipt,
    ...(reconciliation ? { reconciliation } : {}),
  });
}

async function dispatch(ctx, route, method, body, query, env) {
  const db = ctx.coreDb;
  const isClientSelfRoute = new Set([
    "client:portal",
    "client:me",
    "client:bookings",
    "client:loyalty",
    "client:cashback",
    "client:offers",
    "client:preferences",
    "client-connect:client-conversations",
    "client-connect:client-messages",
  ]).has(route.name);
  const isAuthSelfRoute = route.name === "auth:me";
  const isTestimonialWrite = route.name === "testimonials" && method === "POST";
  const publicRoute = isPublicRoute(route, method);
  const publicConsumer = publicRoute && (ctx.guestAccess || !OPERATIONS_ROLES.has(ctx.role));
  if (!ctx.guestAccess && !isAuthSelfRoute && !isClientSelfRoute && !publicRoute && !isTestimonialWrite) requireRole(ctx.role);
  const readQuery = publicConsumer ? publicBookingQuery(route.name, query) : query;
  const actorInfo = {
    uid: ctx.identity?.uid || "",
    email: ctx.identity?.claims?.email || ctx.user?.email || "",
    name: ctx.user?.display_name || ctx.identity?.claims?.name || "",
    role: ctx.role,
    userId: ctx.user?.id || "",
    ip: ctx.requestMeta?.ip || "",
    userAgent: ctx.requestMeta?.userAgent || "",
    employeeId: ctx.employeeId || "",
  };

  switch (route.name) {
    case "health":
      return { worker: "ok", d1: Boolean(db) };

    case "auth:me":
      await touchAccountLogin(db, ctx.user.id);
      return serializeAuthMe(db, ctx.salonId, ctx.user);

    case "admin:accounts":
      if (method === "GET") {
        requireAnyPermission(ctx, ["accounts.read", "admin_accounts.view"]);
        return listAccounts(db, ctx.salonId, query);
      }
      if (method === "POST") {
        requireAnyPermission(ctx, ["accounts.create", "admin_accounts.manage"]);
        return createAccount(db, ctx.salonId, body, ctx);
      }
      break;

    case "admin:account":
      if (method === "GET") {
        requireAnyPermission(ctx, ["accounts.read", "admin_accounts.view"]);
        return getAccountDetail(db, ctx.salonId, route.id);
      }
      if (method === "PATCH") {
        requireAnyPermission(ctx, ["accounts.update", "admin_accounts.manage"]);
        return updateAccount(db, ctx.salonId, route.id, body, ctx);
      }
      if (method === "DELETE") {
        requirePermission(ctx, "accounts.delete");
        return deleteAccount(db, ctx.salonId, route.id, ctx);
      }
      break;

    case "admin:account:disable":
      requireAnyPermission(ctx, ["accounts.disable", "admin_accounts.manage"]);
      if (method === "POST") return disableAccount(db, ctx.salonId, route.id, ctx);
      break;

    case "admin:account:restore":
      requireAnyPermission(ctx, ["accounts.restore", "admin_accounts.manage"]);
      if (method === "POST") return restoreAccount(db, ctx.salonId, route.id, ctx);
      break;

    case "admin:account:permissions":
      if (method === "GET") {
        requirePermission(ctx, "permissions.read");
        return getAccountDetail(db, ctx.salonId, route.id);
      }
      if (method === "PUT") {
        requirePermission(ctx, "permissions.manage");
        return replaceAccountPermissions(db, ctx.salonId, route.id, body, ctx);
      }
      break;

    case "admin:account:employee-link":
      if (method === "GET") {
        requirePermission(ctx, "employee_links.read");
        return (await getAccountDetail(db, ctx.salonId, route.id)).employeeLink;
      }
      if (method === "PUT") {
        requirePermission(ctx, "employee_links.manage");
        return replaceEmployeeLink(db, ctx.salonId, route.id, body, ctx);
      }
      if (method === "DELETE") {
        requirePermission(ctx, "employee_links.manage");
        return deleteEmployeeLink(db, ctx.salonId, route.id, ctx);
      }
      break;

    case "admin:account:reset-password":
      requireAnyPermission(ctx, ["accounts.reset_password", "admin_accounts.manage"]);
      if (method === "POST") return sendPasswordReset(db, ctx.salonId, route.id, env, ctx);
      break;

    case "admin:roles":
      requirePermission(ctx, "roles.read");
      if (method === "GET") return getRoleCatalog(db, ctx.salonId);
      break;

    case "admin:permissions":
      requirePermission(ctx, "permissions.read");
      if (method === "GET") return getPermissionCatalog(db);
      break;

    case "client:portal":
      if (method === "GET") return getClientPortalSnapshot(db, ctx.salonId, ctx.identity);
      break;

    case "client:me":
      if (method === "GET") return getSelfProfile(db, ctx.salonId, ctx.identity);
      if (method === "PATCH") return patchSelfProfile(db, ctx.salonId, ctx.identity, body);
      break;

    case "client:bookings":
      if (method === "GET") return listSelfBookings(db, ctx.salonId, ctx.identity);
      break;

    case "client:loyalty":
      if (method === "GET") return getSelfLoyalty(db, ctx.salonId, ctx.identity);
      break;

    case "client:cashback":
      if (method === "GET") return getSelfCashback(db, ctx.salonId, ctx.identity);
      break;

    case "client:offers":
      if (method === "GET") return listSelfOffers(db, ctx.salonId, ctx.identity);
      break;

    case "client:preferences": {
      if (ctx.role !== "client") {
        throw new AppError(403, "core_client_preferences:client_role_required");
      }
      const selfClient = await resolveSelfClient(
        db,
        ctx.salonId,
        ctx.identity,
        { createIfMissing: method !== 'GET', readOnly: method === 'GET' }
      );
      if (method === "GET") {
        return getClientPreferences(db, ctx.salonId, selfClient.id);
      }
      if (method === "PATCH") {
        const updated = await updateClientPreferences(
          db,
          ctx.salonId,
          selfClient.id,
          body,
          actorInfo,
          { clientSelf: true }
        );
        await recordAudit(db, ctx.salonId, {
          action: "client_preferences_self_updated",
          entityType: "client",
          entityId: selfClient.id,
          description: "Client relationship preferences updated by the client.",
          after: updated,
        }, actorInfo);
        return updated;
      }
      break;
    }

    case "client:admin-preferences": {
      requireRole(ctx.role, OPERATIONS_ROLES);
      if (method === "GET") {
        return getClientPreferences(db, ctx.salonId, route.id);
      }
      requirePermission(ctx, "clients.manage");
      const updated = await updateClientPreferences(
        db,
        ctx.salonId,
        route.id,
        body,
        actorInfo,
        { clientSelf: false }
      );
      await recordAudit(db, ctx.salonId, {
        action: "client_preferences_admin_updated",
        entityType: "client",
        entityId: route.id,
        description: "Client relationship preferences updated by operations.",
        after: updated,
      }, actorInfo);
      return updated;
    }

    case "client-connect:client-conversations": {
      if (ctx.role !== "client") throw new AppError(403, "core_client_connect:client_role_required");
      const selfClient = await resolveSelfClient(db, ctx.salonId, ctx.identity, { createIfMissing: method !== 'GET', readOnly: method === 'GET' });
      if (method === "GET") {
        return listClientConnectConversations(db, ctx.salonId, selfClient.id, query);
      }
      return openClientConnectConversation(db, ctx.salonId, selfClient.id, body);
    }

    case "client-connect:client-messages": {
      if (ctx.role !== "client") throw new AppError(403, "core_client_connect:client_role_required");
      const selfClient = await resolveSelfClient(db, ctx.salonId, ctx.identity, { createIfMissing: method !== 'GET', readOnly: method === 'GET' });
      const access = { clientId: selfClient.id, actorKind: "client" };
      if (method === "GET") {
        return listConnectMessages(db, ctx.salonId, route.id, access, query);
      }
      const result = await sendConnectMessage(
        db,
        ctx.salonId,
        route.id,
        { ...body, senderKind: "client" },
        actorInfo,
        access
      );
      if (result.blocked) {
        await recordAudit(db, ctx.salonId, {
          action: "client_connect_security_triggered",
          entityType: "client_connect_conversation",
          entityId: route.id,
          description: "A client message was blocked before delivery by the contact-exchange guard.",
          meta: {
            securityEventId: result.securityEventId,
            detectionType: result.detectionType,
            severity: result.severity,
          },
        }, actorInfo);
      }
      return result;
    }

    case "client-connect:staff-conversations": {
      requireAnyPermission(ctx, ["messages.view", "messages.manage", "workspace.employee_portal.view"]);
      return listStaffConnectConversations(db, ctx.salonId, actorInfo, query, {
        manageAll: ctx.permissions.includes("messages.manage"),
      });
    }

    case "client-connect:staff-presence": {
      requireAnyPermission(ctx, ["messages.view", "messages.manage", "workspace.employee_portal.view"]);
      return setConnectResponderPresence(db, ctx.salonId, route.id, body, actorInfo, {
        manageAll: ctx.permissions.includes("messages.manage"),
      });
    }

    case "client-connect:staff-messages": {
      requireAnyPermission(ctx, ["messages.view", "messages.manage", "workspace.employee_portal.view"]);
      const manageAll = ctx.permissions.includes("messages.manage");
      const access = {
        employeeId: ctx.employeeId || "",
        manageAll,
        actorKind: manageAll ? "admin" : "staff",
      };
      if (method === "GET") {
        return listConnectMessages(db, ctx.salonId, route.id, access, query);
      }
      if (!manageAll && !ctx.employeeId) {
        throw new AppError(403, "core_client_connect:employee_link_required");
      }
      const result = await sendConnectMessage(
        db,
        ctx.salonId,
        route.id,
        { ...body, senderKind: access.actorKind },
        actorInfo,
        access
      );
      if (result.blocked) {
        await recordAudit(db, ctx.salonId, {
          action: "client_connect_security_triggered",
          entityType: "client_connect_conversation",
          entityId: route.id,
          description: "A staff/admin message was blocked before delivery by the contact-exchange guard.",
          meta: {
            securityEventId: result.securityEventId,
            detectionType: result.detectionType,
            severity: result.severity,
          },
        }, actorInfo);
      }
      return result;
    }

    case "client-connect:security-events":
      requirePermission(ctx, "messages.manage");
      return listConnectSecurityEvents(db, ctx.salonId, query);

    case "client-connect:security-event": {
      requirePermission(ctx, "messages.manage");
      const context = await getConnectSecurityEventContext(db, ctx.salonId, route.id);
      await recordAudit(db, ctx.salonId, {
        action: "client_connect_security_review_opened",
        entityType: "client_connect_security_event",
        entityId: route.id,
        description: "Authorized management opened a flagged customer conversation for security review.",
        meta: {
          conversationId: context.event.conversation_id,
          detectionType: context.event.detection_type,
          severity: context.event.severity,
        },
      }, actorInfo);
      return context;
    }

    case "client-connect:security-review": {
      requirePermission(ctx, "messages.manage");
      const updated = await reviewConnectSecurityEvent(db, ctx.salonId, route.id, body, actorInfo);
      await recordAudit(db, ctx.salonId, {
        action: "client_connect_security_review_updated",
        entityType: "client_connect_security_event",
        entityId: route.id,
        description: "Authorized management updated a MALIKAT Connect security review.",
        meta: {
          reviewStatus: updated.event.review_status,
          conversationId: updated.event.conversation_id,
        },
      }, actorInfo);
      return updated;
    }

    case "client-connect:assign": {
      requirePermission(ctx, "messages.manage");
      const updated = await assignConnectConversation(
        db,
        ctx.salonId,
        route.id,
        body.staffId || body.staff_id,
        actorInfo
      );
      await recordAudit(db, ctx.salonId, {
        action: "client_connect_conversation_assigned",
        entityType: "client_connect_conversation",
        entityId: route.id,
        description: "MALIKAT Connect conversation specialist assignment changed.",
        after: { assignedStaffId: updated.assigned_staff_id },
      }, actorInfo);
      return updated;
    }

    case "cashback:policy":
      requireRole(ctx.role, ADMIN_ROLES);
      if (method === "GET") return getCashbackPolicy(db, ctx.salonId);
      if (method === "PATCH") {
        const updated = await upsertCashbackPolicy(
          db,
          ctx.salonId,
          body,
          ctx.identity?.uid || ""
        );
        await recordAudit(db, ctx.salonId, {
          action: "cashback_policy_updated",
          entityType: "cashback_policy",
          entityId: ctx.salonId,
          description: "MALIKAT cashback policy updated.",
          after: updated,
        }, actorInfo);
        return updated;
      }
      break;

    case "cashback:client-wallet":
      requireRole(ctx.role, OPERATIONS_ROLES);
      return getClientCashbackWallet(db, ctx.salonId, route.id);

    case "cashback:redeem": {
      requirePermission(ctx, "bookings.update");
      const wallet = await redeemCashbackForBooking(
        db,
        ctx.salonId,
        route.id,
        body,
        ctx.identity?.uid || ""
      );
      await recordAudit(db, ctx.salonId, {
        action: "cashback_redeemed",
        entityType: "client",
        entityId: route.id,
        description: body.reason || "Cashback redeemed inside MALIKAT.",
        after: {
          bookingId: body.bookingId || body.booking_id,
          amountHalalas: Number(body.amountHalalas ?? body.amount_halalas),
          balanceHalalas: wallet.balanceHalalas,
        },
      }, actorInfo);
      return wallet;
    }

    case "client:loyalty-summary":
      requireRole(ctx.role, OPERATIONS_ROLES);
      if (method === "GET") return getClientLoyaltySummary(db, ctx.salonId);
      break;

    case "client:directory-summary":
      requireRole(ctx.role, OPERATIONS_ROLES);
      if (method === "GET") {
        return getClientDirectorySummary(
          db,
          ctx.salonId,
          query
        );
      }
      break;

    case "client:import-upsert": {
      requirePermission(ctx, "clients.manage");

      const imported = await upsertImportedClient(
        db,
        ctx.salonId,
        body
      );

      await recordAudit(db, ctx.salonId, {
        action: "client_import_upserted",
        entityType: "client",
        entityId: imported.id,
        description: "Client record created or updated through the authenticated import workflow.",
        after: {
          name: imported.name,
          phone: imported.phone_normalized,
          vip: imported.vip,
        },
      }, actorInfo);

      return imported;
    }

    case "client:admin-overview":
      requireRole(ctx.role, OPERATIONS_ROLES);
      if (method === "GET") return getAdminClientOverview(db, ctx.salonId, route.id);
      break;

    case "client:loyalty-adjustment": {
      requirePermission(ctx, "clients.loyalty.manage");
      const loyalty = await adjustClientLoyalty(
        db,
        ctx.salonId,
        route.id,
        body,
        ctx.identity?.uid || ""
      );
      await recordAudit(db, ctx.salonId, {
        action: "client_loyalty_adjustment",
        entityType: "client",
        entityId: route.id,
        description: body.reason,
        after: {
          points: Number(body.points),
          balance: loyalty.balance,
          operationId: body.operationId || body.operation_id,
        },
      }, actorInfo);
      return loyalty;
    }

    case "clients":
      if (method === "GET" && route.id) {
        return getClient(db, ctx.salonId, route.id);
      }
      if (method === "GET") {
        return listClients(db, ctx.salonId, query);
      }
      if (method === "POST") {
        if (ctx.role === "client") {
          return resolveSelfClient(db, ctx.salonId, ctx.identity, {
            createIfMissing: true,
          });
        }
        if (ctx.guestAccess) {
          const { firebaseUid, uid, authUid, ...safeBody } = body || {};
          return createClient(db, ctx.salonId, safeBody);
        }
        return createClient(db, ctx.salonId, body);
      }
      if (method === "PATCH" && route.id) {
        requirePermission(ctx, "clients.manage");
        const before = await getClient(db, ctx.salonId, route.id);
        const updated = await patchClient(db, ctx.salonId, route.id, body);
        await recordAudit(db, ctx.salonId, {
          action: "client_profile_updated",
          entityType: "client",
          entityId: updated.id,
          description: "Client record updated through the authenticated Core API.",
          before: {
            name: before.name,
            phone: before.phone_normalized,
          },
          after: {
            name: updated.name,
            phone: updated.phone_normalized,
          },
        }, actorInfo);
        return updated;
      }
      break;

    case "service-promo-prices":
      if (method === "GET") {
        requireAnyPermission(ctx, ["offers.manage", "bookings.create", "bookings.view"]);
        return listPromoPrices(db, ctx.salonId, readQuery);
      }
      if (method === "POST") {
        requirePermission(ctx, "offers.manage");
        return upsertPromoPrice(db, ctx.salonId, body, actorInfo);
      }
      break;
    case "service-promo-prices:active":
      if (method === "GET") {
        requireAnyPermission(ctx, ["offers.manage", "bookings.create", "bookings.view"]);
        return getActivePromoForService(db, ctx.salonId, readQuery.serviceId || readQuery.service_id, readQuery.at || undefined);
      }
      break;
    case "service-promo-deactivate":
      if (method === "POST") {
        requirePermission(ctx, "offers.manage");
        return deactivatePromoPrice(db, ctx.salonId, route.id, actorInfo);
      }
      break;
    case "services":
      if (method === "GET") {
        return listServices(db, ctx.salonId, readQuery);
      }
      if (method === "POST") {
        return createService(db, ctx.salonId, body);
      }
      if (method === "PATCH" && route.id) {
        return patchService(db, ctx.salonId, route.id, body);
      }
      break;

    case "staff":
      if (method === "GET" && route.id) {
        const row = await getStaff(db, ctx.salonId, route.id);
        if (publicConsumer && !publicStaffIsVisible(row)) throw new AppError(404, "core_staff:not_found");
        return row;
      }
      if (method === "GET") {
        const rows = await listStaff(db, ctx.salonId, readQuery);
        return publicConsumer ? rows.filter(publicStaffIsVisible) : rows;
      }
      if (method === "PATCH" && route.id) {
        return patchStaff(db, ctx.salonId, route.id, body);
      }
      break;

    case "availability":
      if (method === "GET") {
        if (publicConsumer) {
          const staffId = requiredId(
            query.staffId || query.staff_id,
            "staffId"
          );
          const staff = await getStaff(db, ctx.salonId, staffId);

          if (!publicStaffIsVisible(staff)) {
            throw new AppError(404, "core_staff:not_found");
          }
        }

        return getStaffAvailability(db, ctx.salonId, query);
      }
      break;

    case "booking:public-track":
      if (method === "GET") return getPublicBookingTrack(db, ctx.salonId, query.publicId || query.public_id || query.code);
      break;

    case "bookings:mine":
      requirePermission(ctx, "workspace.employee_portal.view");
      if (!ctx.employeeId) {
        throw new AppError(403, "core_booking:employee_link_required");
      }
      return listOwnStaffBookings(
        db,
        ctx.salonId,
        ctx.employeeId,
        query
      );
    case "booking:availability-conflicts": {
      requirePermission(ctx, "bookings.view");

      if (method !== "GET") {
        throw new AppError(
          405,
          "core_booking:method_not_allowed"
        );
      }

      return listBookingAvailabilityConflicts(
        db,
        ctx.salonId,
        query
      );
    }

    case "booking:item-staff-change-candidates":
    case "booking:item-staff-change":
    case "booking:item-staff-candidates":
    case "booking:item-staff-correction":
      // Historical staff attribution is an audited admin operation. Do not
      // allow staff/reception, even with ordinary booking-edit permissions.
      if (ctx.role !== "owner" && ctx.role !== "admin") {
        throw new AppError(403, "core_auth:missing_permission");
      }
      requirePermission(ctx, "bookings.update");
      requirePermission(ctx, "employees.manage");
      if (route.name === "booking:item-staff-change-candidates") {
        return listConfirmedBookingItemStaffCandidates(db, ctx.salonId, route.id, route.itemId);
      }
      if (route.name === "booking:item-staff-change") {
        return changeConfirmedBookingItemStaff(
          db, ctx.salonId, route.id, { ...body, bookingItemId: route.itemId }, actorInfo
        );
      }
      if (route.name === "booking:item-staff-candidates") {
        return listBookingItemStaffCorrectionCandidates(db, ctx.salonId, route.id, route.itemId);
      }
      return correctCompletedBookingItemStaff(
        db, ctx.salonId, route.id,
        { ...body, bookingItemId: route.itemId }, actorInfo
      );

    case "bookings":
      if (method === "GET" && route.id) {
        return getBooking(db, ctx.salonId, route.id);
      }
      if (method === "GET") {
        return listBookings(db, ctx.salonId, query);
      }
      if (method === "POST") {
        if (OPERATIONS_ROLES.has(ctx.role)) {
          requirePermission(ctx, "bookings.create");
        }

        let bookingBody = body;
        if (ctx.role === "client") {
          const selfClient = await resolveSelfClient(
            db,
            ctx.salonId,
            ctx.identity,
            { createIfMissing: true }
          );
          bookingBody = {
            ...body,
            clientId: selfClient.id,
            client_id: selfClient.id,
            source: "client",
          };
        }
        return createBooking(
          db,
          ctx.salonId,
          bookingBody,
          actorInfo,
          {
            allowPriceAdjustment:
              OPERATIONS_ROLES.has(ctx.role) &&
              hasPermission(ctx, "bookings.price.adjust"),
            allowManualDiscount:
              OPERATIONS_ROLES.has(ctx.role) &&
              hasPermission(ctx, "bookings.discount.apply"),
          }
        );
      }
      if (method === "PATCH" && route.id) {
        const patchBody = authorizeBookingPatch(ctx, body);

        return patchBooking(
          db,
          ctx.salonId,
          route.id,
          patchBody,
          actorInfo,
          {
            allowPriceAdjustment: hasPermission(
              ctx,
              "bookings.price.adjust"
            ),
            allowDiscountAdjustment: hasPermission(
              ctx,
              "bookings.discount.apply"
            ),
            execution: ctx.bookingExecution,
          }
        );
      }
      if (method === "DELETE" && route.id) {
        requirePermission(ctx, "bookings.delete");
        return deleteBooking(db, ctx.salonId, route.id, actorInfo, ctx.bookingExecution);
      }
      break;

    case "booking:acknowledge":
      requirePermission(ctx, "workspace.employee_portal.view");
      if (!ctx.employeeId) {
        throw new AppError(403, "core_booking:employee_link_required");
      }
      return acknowledgeOwnBooking(
        db,
        ctx.salonId,
        route.id,
        ctx.employeeId,
        actorInfo
      );

    case "booking:staff-status":
      requirePermission(ctx, "workspace.employee_portal.view");
      if (!ctx.employeeId) {
        throw new AppError(403, "core_booking:employee_link_required");
      }
      return updateOwnBookingStatus(
        db,
        ctx.salonId,
        route.id,
        ctx.employeeId,
        body.status,
        actorInfo
      );

    case "internal-booking-drafts":
      requirePermission(ctx, "bookings.create");
      if (method === "GET" && route.id) {
        return getInternalBookingDraft(db, ctx.salonId, route.id, actorInfo);
      }
      if (method === "GET") {
        return listInternalBookingDrafts(db, ctx.salonId, actorInfo, query);
      }
      if (method === "POST" && !route.id) {
        return saveInternalBookingDraft(db, ctx.salonId, body, actorInfo);
      }
      if (method === "PATCH" && route.id) {
        return saveInternalBookingDraft(
          db,
          ctx.salonId,
          { ...body, id: route.id },
          actorInfo
        );
      }
      if (method === "DELETE" && route.id) {
        return deleteInternalBookingDraft(db, ctx.salonId, route.id, actorInfo);
      }
      break;

    case "bookings:internal":
      requirePermission(ctx, "bookings.create");
      return createBooking(
        db,
        ctx.salonId,
        { ...body, source: "internal", channel: "internal" },
        actorInfo,
        {
          allowPastDates: true,
          allowPriceAdjustment: hasPermission(
            ctx,
            "bookings.price.adjust"
          ),
          allowManualDiscount: hasPermission(
            ctx,
            "bookings.discount.apply"
          ),
        }
      );
    case "bookings:internal-rollback":
      requirePermission(ctx, "bookings.create");
      return rollbackInternalBookingCreation(
        db,
        ctx.salonId,
        route.id,
        actorInfo,
        ctx.bookingExecution
      );

    case "booking:complete":
      requirePermission(ctx, "bookings.update");
      return completeBooking(db, ctx.salonId, route.id, actorInfo, ctx.bookingExecution);

    case "booking:cancel":
      requirePermission(ctx, "bookings.cancel");
      return cancelBooking(
        db,
        ctx.salonId,
        route.id,
        body.reason,
        actorInfo,
        ctx.bookingExecution
      );

    case "booking:reschedule":
      requirePermission(ctx, "bookings.update");
      return rescheduleBooking(db, ctx.salonId, route.id, body, ctx.bookingExecution);

    case "invoices":
      requireAnyPermission(ctx, method === "GET"
        ? ["finance.view", "bookings.payment.manage"]
        : ["finance.manage", "bookings.payment.manage"]);
      if (method === "GET" && route.id) {
        return getInvoice(db, ctx.salonId, route.id);
      }
      if (method === "GET") {
        if (query.bookingId || query.booking_id) {
          return getInvoiceByBookingId(db, ctx.salonId, query.bookingId || query.booking_id);
        }
        return listInvoices(db, ctx.salonId);
      }
      if (method === "POST") {
        return createInvoice(db, ctx.salonId, body);
      }
      break;

    case "payments":
      if (method === "GET") {
        requireAnyPermission(ctx, ["finance.view", "bookings.payment.manage"]);
        return listPayments(db, ctx.salonId);
      }
      if (method === "POST") {
        requireAnyPermission(ctx, ["finance.manage", "bookings.payment.manage"]);
        if (!cleanText(body.idempotencyKey || body.idempotency_key || body.id)) {
          throw new AppError(400, "core_api:financial_operation_identity_required");
        }
        return createPayment(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "income":
      if (method === "GET") {
        requirePermission(ctx, "income.view");
        return listIncome(db, ctx.salonId, query);
      }
      if (method === "POST") {
        requirePermission(ctx, "income.manage");
        return createIncome(db, ctx.salonId, body, actorInfo);
      }
      if (method === "PATCH" && route.id) {
        requirePermission(ctx, "income.manage");
        return patchIncome(db, ctx.salonId, route.id, body, actorInfo);
      }
      if (method === "DELETE" && route.id) {
        requirePermission(ctx, "income.manage");
        return deleteIncome(db, ctx.salonId, route.id, actorInfo);
      }
      break;

    case "expenses":
      requirePermission(ctx, method === "GET" ? "finance.view" : "finance.manage");
      if (method === "GET") {
        return listExpenses(db, ctx.salonId);
      }
      if (method === "POST") {
        return createExpense(
          db,
          ctx.salonId,
          body,
          ctx.identity.uid,
          actorInfo
        );
      }
      if (method === "PATCH" && route.id) {
        return patchExpense(db, ctx.salonId, route.id, body, actorInfo);
      }
      if (method === "DELETE" && route.id) {
        return deleteExpense(db, ctx.salonId, route.id, actorInfo);
      }
      break;

    case "discounts":
      if (method === "GET") {
        const rows = await listDiscounts(db, ctx.salonId, readQuery);
        return publicConsumer ? rows.filter((row) => publicDiscountIsVisible(row)) : rows;
      }
      if (method === "POST") return createDiscount(db, ctx.salonId, body, actorInfo);
      if (method === "PATCH" && route.id) return patchDiscount(db, ctx.salonId, route.id, body, actorInfo);
      if (method === "DELETE" && route.id) return deleteDiscount(db, ctx.salonId, route.id, actorInfo);
      break;

    case "discount:use":
      return incrementDiscountUsage(db, ctx.salonId, route.id, actorInfo);

    case "sections":
    case "categories": {
      const kind = route.name;
      if (method === "GET") return listCatalogRows(db, ctx.salonId, kind, readQuery);
      if (method === "POST") return createCatalogRow(db, ctx.salonId, kind, body);
      if (method === "PATCH" && route.id) return patchCatalogRow(db, ctx.salonId, kind, route.id, body);
      if (method === "DELETE" && route.id) return deleteCatalogRow(db, ctx.salonId, kind, route.id);
      break;
    }

    case "refunds":
      requirePermission(ctx, method === "GET" ? "finance.view" : "finance.manage");
      if (method === "GET") return listRefunds(db, ctx.salonId, query);
      if (method === "POST") {
        if (!cleanText(body.idempotencyKey || body.idempotency_key || body.id)) {
          throw new AppError(400, "core_api:financial_operation_identity_required");
        }
        return createRefund(db, ctx.salonId, body, actorInfo);
      }
      if (method === "PATCH" && route.id) return patchRefund(db, ctx.salonId, route.id, body, actorInfo);
      if (method === "DELETE" && route.id) return voidRefund(db, ctx.salonId, route.id, actorInfo);
      break;

    case "audit":
      requireAnyPermission(ctx, ["audit.read", "logs.view"]);
      if (method === "GET") return listAudit(db, ctx.salonId, query);
      if (method === "POST") return recordAudit(db, ctx.salonId, body, actorInfo);
      break;

    case "employee-messages": {
      requireAnyPermission(ctx, ["messages.view", "messages.manage"]);
      if (method === "GET") {
        return listEmployeeMessages(db, ctx.salonId, query, actorInfo, {
          manageAll: ctx.permissions.includes("messages.manage"),
        });
      }
      if (method === "POST") {
        return createEmployeeMessage(db, ctx.salonId, body, actorInfo, {
          managementSender: ctx.permissions.includes("messages.manage"),
        });
      }
      break;
    }

    case "employee-message-thread:read":
      requireAnyPermission(ctx, ["messages.view", "messages.manage"]);
      return markEmployeeThreadRead(db, ctx.salonId, route.id, actorInfo);

    case "employee-push:config":
      requirePermission(ctx, "workspace.employee_portal.view");
      return getEmployeePushPublicConfig(env);

    case "employee-push:subscribe":
      requirePermission(ctx, "workspace.employee_portal.view");
      return upsertEmployeePushSubscription(db, ctx.salonId, body, actorInfo);

    case "employee-push:unsubscribe":
      requirePermission(ctx, "workspace.employee_portal.view");
      return removeEmployeePushSubscription(db, ctx.salonId, body, actorInfo);

    case "employee-notifications": {
      requireAnyPermission(ctx, [
        "attendance.view",
        "workspace.employee_portal.view",
        "messages.view",
        "messages.manage",
        "employees.view",
        "employees.update",
        "employees.create",
        "payroll.view",
      ]);
      if (method === "GET") return listEmployeeNotifications(db, ctx.salonId, query, actorInfo);
      if (method === "POST") {
        requireAnyPermission(ctx, [
          "messages.manage",
          "employees.update",
          "employees.create",
          "employees.manage",
          "attendance.leaves.manage",
          "payroll.manage",
          "admin_accounts.manage",
        ]);
        return createEmployeeNotification(db, ctx.salonId, body, actorInfo);
      }
      break;
    }

    case "employee-notification:read":
      requireAnyPermission(ctx, [
        "attendance.view",
        "workspace.employee_portal.view",
        "messages.view",
        "messages.manage",
        "employees.view",
        "payroll.view",
      ]);
      return markEmployeeNotificationRead(db, ctx.salonId, route.id, actorInfo);

    case "employee-notifications:read-all":
      requireAnyPermission(ctx, [
        "workspace.employee_portal.view",
        "messages.view",
        "messages.manage",
        "employees.view",
        "payroll.view",
      ]);
      return markAllEmployeeNotificationsRead(db, ctx.salonId, actorInfo);

    case "recruitment":
      if (method === "GET") {
        requirePermission(ctx, "recruitment.view");
        return listRecruitmentApplications(db, ctx.salonId, query);
      }
      if (method === "POST") {
        requirePermission(ctx, "recruitment.manage");
        return createRecruitmentApplication(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "recruitment:detail":
      requirePermission(ctx, "recruitment.manage");
      return patchRecruitmentApplication(db, ctx.salonId, route.id, body, actorInfo);

    case "employee-request:payroll-impact-mine":
      requireAnyPermission(ctx, ["employee_requests.own.view", "payroll.view"]);
      return getEmployeeRequestPayrollImpact(db, ctx.salonId, actorInfo);

    case "employee-request-notifications":
      requireAnyPermission(ctx, ["employee_requests.own.view", "employee_requests.view"]);
      return listEmployeeRequestNotifications(db, ctx.salonId, actorInfo, query);

    case "employee-request-assignees":
      requirePermission(ctx, "employee_requests.assign");
      return listEmployeeRequestAssignees(db, ctx.salonId, query);

    case "employee-request-notification:read":
      requireAnyPermission(ctx, ["employee_requests.own.view", "employee_requests.view"]);
      return markEmployeeRequestNotificationRead(db, ctx.salonId, route.id, actorInfo);

    case "employee-request-notification:read-all":
      requireAnyPermission(ctx, ["employee_requests.own.view", "employee_requests.view"]);
      return markAllEmployeeRequestNotificationsRead(db, ctx.salonId, actorInfo);

    case "employee-request:exceptional-financial-payment-preview":
      requireAnyPermission(ctx, [
        "employee_requests.own.view",
        "workspace.employee_portal.view",
      ]);

      if (!ctx.employeeId) {
        throw new AppError(
          409,
          "core_employee_request:employee_link_required"
        );
      }

      return getExceptionalFinancialPaymentPreview(
        db,
        ctx.salonId,
        ctx.employeeId,
        query.requestedDays
      );

    case "employee-request:mine":
      requireAnyPermission(ctx, ["employee_requests.own.view", "workspace.employee_portal.view"]);
      if (method === "GET") return listEmployeeRequests(db, ctx.salonId, query, actorInfo, { ownOnly: true });
      if (method === "POST") {
        requirePermission(ctx, "employee_requests.own.create");
        assertEmployeeRequestCreationIdempotency(ctx.request, body);
        return createEmployeeRequest(db, ctx.salonId, body, actorInfo, { employeeSelfService: true });
      }
      break;

    case "employee-requests": {
      const leaveScoped = cleanText(method === "POST"
        ? body.requestType || body.request_type
        : query.type || query.requestType || query.request_type
      ).toLowerCase() === "leave";
      const canManageLeaves = ctx.permissions.includes("attendance.leaves.manage");
      if (method === "GET") {
        if (!leaveScoped || !canManageLeaves) requirePermission(ctx, "employee_requests.view");
        return listEmployeeRequests(db, ctx.salonId, query, actorInfo);
      }
      if (method === "POST") {
        if (!leaveScoped || !canManageLeaves) requirePermission(ctx, "employee_requests.manage");
        return createEmployeeRequest(db, ctx.salonId, body, actorInfo, {
          authorizeCrossEmployee: () => {
            if (!leaveScoped || !canManageLeaves) {
              requirePermission(ctx, "employee_requests.manage");
            }
            return true;
          },
        });
      }
      break;
    }

    case "employee-request:stats":
      requirePermission(ctx, "employee_requests.view");
      if (method === "GET") return employeeRequestStats(db, ctx.salonId, query);
      break;

    case "employee-request:detail": {
      if (method !== "GET") break;
      const ownAccess = ctx.permissions.includes("employee_requests.own.view") && !ctx.permissions.includes("employee_requests.view");
      if (ownAccess) return getEmployeeRequest(db, ctx.salonId, route.id, actorInfo, { ownOnly: true });
      requireAnyPermission(ctx, ["employee_requests.view", "employee_requests.own.view"]);
      try {
        return await getEmployeeRequest(db, ctx.salonId, route.id, actorInfo, { ownOnly: false });
      } catch (error) {
        if (!ctx.permissions.includes("employee_requests.view")) throw error;
        throw error;
      }
    }

    case "employee-request:comments": {
      if (method !== "POST") break;
      const canManage = ctx.permissions.includes("employee_requests.manage");
      if (canManage) {
        if (cleanText(body.visibility) === "internal") requirePermission(ctx, "employee_requests.internal_notes");
        return addEmployeeRequestComment(db, ctx.salonId, route.id, body, actorInfo);
      }
      requirePermission(ctx, "employee_requests.own.comment");
      return addEmployeeRequestComment(db, ctx.salonId, route.id, body, actorInfo, { ownOnly: true });
    }

    case "employee-request:attachments": {
      if (method !== "POST") break;
      const canManage = ctx.permissions.includes("employee_requests.manage");
      if (canManage) return addEmployeeRequestAttachment(db, ctx.salonId, route.id, body, actorInfo);
      requirePermission(ctx, "employee_requests.own.comment");
      return addEmployeeRequestAttachment(db, ctx.salonId, route.id, body, actorInfo, { ownOnly: true });
    }

    case "employee-request:action": {
      const requestRow = await getEmployeeRequest(db, ctx.salonId, route.id, actorInfo);
      const leaveManager =
        requestRow.request_type === "leave" &&
        ctx.permissions.includes("attendance.leaves.manage");
      if (requestRow.request_type === "leave" && (
        ["approve", "reject", "execute"].includes(route.action) ||
        (route.action === "cancel" && ["approved", "executing", "completed"].includes(requestRow.status))
      )) {
        await requireFinalLeaveAuthority(db, ctx.salonId, actorInfo, requestRow.employee_id);
      }
      const employeeActions = new Set(["answer-info", "cancel"]);
      if (employeeActions.has(route.action) && !ctx.permissions.includes("employee_requests.manage") && !leaveManager) {
        requirePermission(ctx, route.action === "cancel" ? "employee_requests.own.cancel" : "employee_requests.own.comment");
        return transitionEmployeeRequest(db, ctx.salonId, route.id, route.action, body, actorInfo, { ownOnly: true, externalAttendanceDb: env.ATTENDANCE_DB || null });
      }
      const actionPermission = {
        receive: "employee_requests.receive", assign: "employee_requests.assign",
        "start-review": "employee_requests.manage", "request-info": "employee_requests.request_info",
        approve: "employee_requests.approve", reject: "employee_requests.reject",
        execute: "employee_requests.execute", complete: "employee_requests.complete",
        cancel: "employee_requests.manage", reopen: "employee_requests.reopen", "record-exit": "employee_requests.execute",
        "record-return": "employee_requests.complete",
      }[route.action] || "employee_requests.manage";
      if (!leaveManager) requirePermission(ctx, actionPermission);
      if (["approve", "execute"].includes(route.action)) {
        if (requestRow.request_type === "salary_advance" && route.action === "approve") {
          requirePermission(ctx, "employee_requests.salary_advance.approve");
        }
        if (requestRow.request_type === "attendance_correction" && route.action === "execute") {
          requirePermission(ctx, "employee_requests.attendance_correction.execute");
        }
        if (requestRow.request_type === "resignation" && route.action === "execute") {
          requirePermission(ctx, "employee_requests.resignation.execute");
        }
      }
      return transitionEmployeeRequest(
        db,
        ctx.salonId,
        route.id,
        route.action,
        body,
        actorInfo,
        {
          externalAttendanceDb: env.ATTENDANCE_DB || null,
          manualLeavePolicyAuthorized: leaveManager,
          autoExecuteApprovedLeave:
            requestRow.request_type === "leave" &&
            route.action === "approve" &&
            (leaveManager || ctx.permissions.includes("employee_requests.execute")),
        }
      );
    }

    case "employee-request:overtime-booking-revocation": {
      requirePermission(ctx, "employee_requests.view");

      if (method === "POST") {
        requirePermission(ctx, "employee_requests.manage");
        requirePermission(ctx, "employee_requests.execute");
      }

      const requestRow = await getEmployeeRequest(
        db,
        ctx.salonId,
        route.id,
        actorInfo
      );

      if (requestRow.request_type !== "overtime") {
        throw new AppError(
          409,
          "core_overtime:booking_revocation_requires_overtime_request"
        );
      }

      if (method === "GET") {
        return {
          requestId: requestRow.id,
          revocation: await getOvertimeBookingRevocation(
            db,
            ctx.salonId,
            requestRow.id
          ),
        };
      }

      if (method === "POST") {
        if (
          (
            cleanText(actorInfo.employeeId) &&
            cleanText(actorInfo.employeeId) ===
              cleanText(requestRow.employee_id)
          ) ||
          (
            cleanText(actorInfo.uid) &&
            cleanText(actorInfo.uid) ===
              cleanText(requestRow.employee_uid)
          )
        ) {
          throw new AppError(
            403,
            "core_overtime:self_booking_revocation_forbidden"
          );
        }

        return revokeOvertimeBookingAuthorization(
          db,
          ctx.salonId,
          requestRow.id,
          body,
          actorInfo
        );
      }

      break;
    }

    case "employee-profile:mine": {
      requirePermission(ctx, "workspace.employee_portal.view");
      if (!ctx.employeeId) {
        throw new AppError(409, "core_hr:employee_link_required");
      }

      const current = await getHrEmployee(db, ctx.salonId, ctx.employeeId);
      if (method === "GET") return current;

      // Employee self-service is deliberately profile-only. Never accept
      // employment, salary, attendance, GOSI, status or visibility fields
      // from the browser. Those remain administration-owned Core data.
      const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
      const safeProfile = {
        id: ctx.employeeId,
        name: has("name") ? body.name : current.name,
        phone: has("phone") ? body.phone : current.phone_normalized,
        avatarUrl: has("avatarUrl") ? body.avatarUrl : current.avatar_url,
        bio: has("bio") ? body.bio : current.bio,
      };

      return upsertHrEmployee(
        db,
        ctx.salonId,
        safeProfile,
        actorInfo
      );
    }

    case "hr-employee:offboard":
      requirePermission(ctx, "employees.delete");
      return offboardHrEmployee(db, ctx.salonId, route.id, body, actorInfo);

    case "hr-employees":
      if (method === "GET") {
        requireAnyPermission(ctx, [
          "employees.view",
          "employees.update",
          "employees.manage",
          "payroll.view",
          "payroll.manage",
          "attendance.view",
          "attendance.leaves.manage",
        ]);
        const { attachEmployeeAccountStatus } =
          await import("./repositories/employee-account-status.js");

        const canViewAccountStatus =
          ctx.permissions.includes("admin_accounts.view") ||
          ctx.permissions.includes("admin_accounts.manage");

        if (route.id) {
          const employee = await getHrEmployee(
            db, ctx.salonId, route.id
          );

          const [result] =
            await attachEmployeeAccountStatus(
              db,
              ctx.salonId,
              [employee],
              canViewAccountStatus
            );

          return result;
        }

        const employees = await listHrEmployees(
          db, ctx.salonId, query
        );

        return attachEmployeeAccountStatus(
          db,
          ctx.salonId,
          employees,
          canViewAccountStatus
        );
      }
      if (method === "POST") {
        requireAnyPermission(ctx, ["employees.create", "employees.manage"]);
        const eligibilityInput = body.employment || body;
        if (eligibilityInput.payrollEligible != null || eligibilityInput.payroll_eligible != null) requirePermission(ctx, "payroll.manage");
        return upsertHrEmployee(db, ctx.salonId, body, actorInfo);
      }
      if (method === "PATCH" && route.id) {
        requireAnyPermission(ctx, [
          "employees.update",
          "employees.manage",
          "payroll.manage",
          "attendance.leaves.manage",
        ]);
        const eligibilityInput = body.employment || body;
        if (eligibilityInput.payrollEligible != null || eligibilityInput.payroll_eligible != null) {
          const current = await getHrEmployee(db, ctx.salonId, route.id);
          const requested = eligibilityInput.payrollEligible ?? eligibilityInput.payroll_eligible;
          const enabled = requested === true || requested === 1 || requested === "1" || requested === "true";
          if (enabled !== (current.employment?.payroll_eligible !== 0)) requirePermission(ctx, "payroll.manage");
        }
        const correctingIdentity = body.identityCorrection != null;
        if (correctingIdentity) requireAnyPermission(ctx, ["employees.update", "employees.manage"]);
        return upsertHrEmployee(db, ctx.salonId, { ...body, id: route.id }, actorInfo, correctingIdentity);
      }
      break;

    case "employee-portal:leave-balance": {
      requireAnyPermission(ctx, [
        "employee_requests.own.view",
        "workspace.employee_portal.view",
      ]);

      if (!ctx.employeeId) {
        throw new AppError(
          409,
          "core_leave_balance:employee_link_required"
        );
      }

      // Employee portal receives only its own balance summary.
      // Do not expose ledger entries, actors, notes or audit metadata.
      const state = await getLeaveBalanceState(
        db,
        ctx.salonId,
        ctx.employeeId,
        {
          limit: 1,
          includeDeleted: false,
          includeReversals: false,
        }
      );

      return {
        employeeId: state.employeeId,
        leaveBalance: state.leaveBalance,
        leaveEntitlementDate:
          state.leaveEntitlementDate ?? null,
      };
    }
    case "employee-portal:leaves": {
      requireAnyPermission(ctx, [
        "employee_requests.own.view",
        "workspace.employee_portal.view",
      ]);

      if (!ctx.employeeId) {
        throw new AppError(
          409,
          "core_leave:employee_link_required"
        );
      }

      // Self endpoint is identity-bound.
      // The browser never chooses the employee identity.
      const requestedEmployeeId =
        cleanText(
          query.employeeId ||
          query.employee_id
        );

      const requestedEmployeeUid =
        cleanText(
          query.employeeUid ||
          query.employee_uid
        );

      if (
        (requestedEmployeeId &&
          requestedEmployeeId !==
            cleanText(ctx.employeeId)) ||
        (requestedEmployeeUid &&
          requestedEmployeeUid !==
            cleanText(ctx.identity?.uid))
      ) {
        throw new AppError(
          403,
          "core_employee_portal:cross_employee_forbidden"
        );
      }

      const selfQuery = {
        employeeId: ctx.employeeId,
      };

      const requestedStatus =
        cleanText(query.status);

      if (requestedStatus) {
        selfQuery.status =
          requestedStatus;
      }

      return listLeaves(
        db,
        ctx.salonId,
        selfQuery
      );
    }

    case "employee-portal:attendance-policy": {
      if (method !== "GET") {
        throw new AppError(
          405,
          "core_attendance_policy:read_only"
        );
      }

      requirePermission(ctx, "attendance.own.view");

      const ownEmployeeId = cleanText(ctx.employeeId);

      if (!ownEmployeeId) {
        throw new AppError(
          403,
          "core_attendance:employee_link_required"
        );
      }

      const requestedEmployeeIds = [
        query.employeeId,
        query.employee_id
      ].map(value => cleanText(value)).filter(Boolean);

      if (
        requestedEmployeeIds.some(
          value => value !== ownEmployeeId
        )
      ) {
        throw new AppError(
          403,
          "core_attendance:cross_employee_forbidden"
        );
      }

      return getOwnAttendancePolicyState(
        db,
        ctx.salonId,
        ownEmployeeId,
        query
      );
    }

    case "employee-portal:absences": {
      requirePermission(
        ctx,
        "attendance.own.view"
      );

      const ownEmployeeId =
        cleanText(ctx.employeeId);

      if (!ownEmployeeId) {
        throw new AppError(
          403,
          "core_attendance:employee_link_required"
        );
      }

      const requestedEmployeeId =
        cleanText(
          query.employeeId ||
          query.employee_id
        );

      if (
        requestedEmployeeId &&
        requestedEmployeeId !== ownEmployeeId
      ) {
        throw new AppError(
          403,
          "core_attendance:cross_employee_forbidden"
        );
      }

      return listAbsences(
        db,
        ctx.salonId,
        {
          employeeId: ownEmployeeId,
        }
      );
    }

    case "employee-portal:resolved-shifts": {
      requirePermission(
        ctx,
        "attendance.own.view"
      );

      const ownEmployeeId =
        cleanText(ctx.employeeId);

      if (!ownEmployeeId) {
        throw new AppError(
          403,
          "core_attendance:employee_link_required"
        );
      }

      const requestedEmployeeId =
        cleanText(
          query.employeeId ||
          query.employee_id
        );

      if (
        requestedEmployeeId &&
        requestedEmployeeId !== ownEmployeeId
      ) {
        throw new AppError(
          403,
          "core_attendance:cross_employee_forbidden"
        );
      }

      const dateFrom =
        cleanText(
          query.dateFrom ||
          query.date_from
        );

      const dateTo =
        cleanText(
          query.dateTo ||
          query.date_to ||
          dateFrom
        );

      return resolveEmployeeShiftsBatch(
        db,
        ctx.salonId,
        {
          employeeIds: [
            ownEmployeeId,
          ],
          dateFrom,
          dateTo,
        }
      );
    }

    case "hr-employee:leave-balance":
      requireAnyPermission(ctx, [
        "employees.view",
        "employees.update",
        "employees.manage",
        "attendance.view",
        "attendance.leaves.manage",
        "payroll.view",
        "payroll.manage",
      ]);
      return getLeaveBalanceState(
        db,
        ctx.salonId,
        route.id,
        query
      );

    case "hr-employee:annual-leave-opening-balance":
      requirePermission(
        ctx,
        "attendance.leaves.manage"
      );

      if (
        !body ||
        typeof body.historicalUsedDays !== "number" ||
        Object.prototype.hasOwnProperty.call(body, "days") ||
        Object.prototype.hasOwnProperty.call(body, "openingBalanceDays") ||
        Object.prototype.hasOwnProperty.call(body, "opening_balance_days")
      ) {
        throw new AppError(
          400,
          "core_annual_leave:historical_usage_required"
        );
      }

      return setAnnualLeaveOpeningBalance(
        db,
        ctx.salonId,
        route.id,
        body,
        actorInfo
      );

    case "hr-employee:annual-leave-adjustment":
      requirePermission(
        ctx,
        "attendance.leaves.manage"
      );
      return adjustAnnualLeaveBalance(
        db,
        ctx.salonId,
        route.id,
        body,
        actorInfo
      );

    case "hr-employee:leave-balance-adjustment": {
      requirePermission(
        ctx,
        "attendance.leaves.manage"
      );

      const operationId = requiredId(
        body.operationId ??
          body.operation_id,
        "operationId"
      );

      return adjustLeaveBalance(
        db,
        ctx.salonId,
        route.id,
        {
          ...body,

          // Server-controlled canonical source.
          sourceType:
            "manual_adjustment",

          // Same logical submit/retry = same ledger source.
          sourceId:
            operationId,
        },
        actorInfo
      );
    }
    case "hr-employee:leave-balance-entry":
      requirePermission(ctx, "attendance.leaves.manage");
      return reverseLeaveBalanceAdjustment(
        db,
        ctx.salonId,
        route.entryId,
        {
          reason:
            "حذف حركة رصيد الإجازة من إدارة الموظفات",
        },
        actorInfo,
        {
          allowedSourceTypes: [
            "manual_adjustment",
          ],
          expectedEmployeeId: route.id,
        }
      );

    case "hr-employee:leave-entitlement-date":
      requirePermission(ctx, "attendance.leaves.manage");
      return setLeaveEntitlementDate(
        db,
        ctx.salonId,
        route.id,
        body.leaveEntitlementDate ??
          body.leave_entitlement_date ??
          body.date ??
          "",
        actorInfo
      );

    case "hr-employee:attendance-policy": {
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);

      if (method === "GET") {
        requireAnyPermission(ctx, [
          "employees.manage",
          "attendance.view",
          "payroll.view",
          "payroll.manage",
        ]);

        return getEmployeeAttendancePolicyState(
          db,
          ctx.salonId,
          route.id,
          query
        );
      }

      requirePermission(ctx, "employees.manage");
      requirePermission(ctx, "payroll.manage");

      if (method === "POST" && !route.policyId) {
        return createAttendancePolicyPeriod(
          db,
          ctx.salonId,
          route.id,
          body,
          actorInfo
        );
      }

      if (method === "PATCH" && route.policyId) {
        return updateAttendancePolicyPeriod(
          db,
          ctx.salonId,
          route.id,
          route.policyId,
          body,
          actorInfo
        );
      }

      if (method === "DELETE" && route.policyId) {
        return cancelAttendancePolicyPeriod(
          db,
          ctx.salonId,
          route.id,
          route.policyId,
          body,
          actorInfo
        );
      }

      break;
    }

    case "hr-employee:schedules":
      requirePermission(ctx, "employees.schedule.manage");
      return replaceHrSchedules(db, ctx.salonId, route.id, body.schedules || []);

    case "shift-templates":
      requireAnyPermission(ctx, ["employees.schedule.manage", "attendance.settings.manage"]);
      if (method === "GET") return listShiftTemplates(db, ctx.salonId, query);
      if (["POST", "PATCH"].includes(method)) return saveShiftTemplate(db, ctx.salonId, { ...body, ...(route.id ? { id: route.id } : {}) }, actorInfo);
      break;

    case "shift-assignments":
      requirePermission(ctx, "employees.schedule.manage");
      if (method === "GET") return listShiftAssignments(db, ctx.salonId, query);
      if (method === "POST") return createShiftAssignment(db, ctx.salonId, body, actorInfo);
      if (method === "PATCH" && route.id) return updateShiftAssignment(db, ctx.salonId, route.id, body, actorInfo);
      if (method === "DELETE" && route.id) return cancelShiftAssignment(db, ctx.salonId, route.id, body, actorInfo);
      break;

    case "schedule-exceptions":
      requirePermission(ctx, "employees.schedule.manage");

      if (
        method === "PUT" &&
        route.id === "working-hours-sync"
      ) {
        return syncWorkingHourScheduleExceptions(
          db,
          ctx.salonId,
          body,
          actorInfo
        );
      }

      if (method === "GET") return listScheduleExceptions(db, ctx.salonId, query);
      if (method === "POST") return createScheduleException(db, ctx.salonId, body, actorInfo);
      if (method === "PATCH" && route.id) return updateScheduleException(db, ctx.salonId, route.id, body, actorInfo);
      break;

    case "shift-change-preview":
      requirePermission(ctx, "employees.schedule.manage");
      if (method === "POST") return previewShiftChange(db, ctx.salonId, body);
      break;

    case "shift-payroll-adjustments":
      requireAnyPermission(ctx, ["employees.schedule.manage", "payroll.view", "payroll.manage"]);
      if (method === "GET") return listShiftPayrollAdjustments(db, ctx.salonId, query);
      break;

    case "shift-payroll-period-locks":
      if (method === "GET") {
        requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
        return listShiftPayrollPeriodLocks(db, ctx.salonId, query);
      }
      if (method === "POST") {
        requirePermission(ctx, "payroll.manage");
        return saveShiftPayrollPeriodLock(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "hr-shift:resolve-batch": {
      requireAnyPermission(ctx, [
        "employees.schedule.manage",
        "attendance.view",
        "payroll.view",
        "payroll.manage",
      ]);

      return resolveEmployeeShiftsBatch(
        db,
        ctx.salonId,
        body
      );
    }

    case "hr-shift:resolve": {
      const actorEmployeeId = cleanText(ctx.employeeId);
      const requestedEmployeeId = cleanText(route.id);
      const isOwnEmployee =
        Boolean(actorEmployeeId) &&
        actorEmployeeId === requestedEmployeeId;

      if (!isOwnEmployee) {
        requireAnyPermission(ctx, [
          "employees.schedule.manage",
          "attendance.view",
          "payroll.view",
          "payroll.manage",
        ]);
      }

      return resolveEmployeeShift(
        db,
        ctx.salonId,
        requestedEmployeeId,
        query.date
      );
    }

    case "attendance":
      requirePermission(ctx, "attendance.view");
      if (method === "GET") return listAttendance(db, ctx.salonId, query, env.ATTENDANCE_DB || null);
      break;

    case "attendance:state":
      throw new AppError(
        410,
        "core_attendance:legacy_state_endpoint_retired"
      );

    case "attendance:check-in":
    case "attendance:check-out":
      throw new AppError(
        410,
        "core_attendance:legacy_write_endpoint_retired"
      );

    case "leaves":
      if (method === "GET") {
        requireAnyPermission(ctx, [
          "attendance.view",
          "attendance.leaves.manage",
          "payroll.view",
          "payroll.manage",
        ]);

        return listLeaves(
          db,
          ctx.salonId,
          query
        );
      }

      if (method === "POST") {
        requirePermission(
          ctx,
          "attendance.leaves.manage"
        );

        const registrationSource =
          cleanText(body.source).toLowerCase();

        if (registrationSource === "admin_direct") {
          requireRole(ctx.role, HR_MANAGEMENT_ROLES);

          return registerAdminDirectLeave(
            db,
            ctx.salonId,
            body,
            {
              ...actorInfo,
              employeeId: ctx.employeeId || "",
            },
            {
              externalAttendanceDb:
                env.ATTENDANCE_DB || null,
            }
          );
        }

        if (
          registrationSource &&
          registrationSource !== "employee_request"
        ) {
          throw new AppError(
            400,
            "core_leave:invalid_registration_source"
          );
        }

        return createLeave(
          db,
          ctx.salonId,
          body,
          actorInfo
        );
      }

      break;
    case "leave:recalls":
      requirePermission(ctx, "attendance.leaves.manage");
      if (method === "GET") {
        return listAnnualLeaveRecalls(db, ctx.salonId, { leaveId: route.id });
      }
      return createAnnualLeaveRecall(
        db,
        ctx.salonId,
        route.id,
        body,
        actorInfo,
        { externalAttendanceDb: env.ATTENDANCE_DB || null }
      );

    case "leave:recall-cancel":
      requirePermission(ctx, "attendance.leaves.manage");
      return cancelAnnualLeaveRecall(
        db,
        ctx.salonId,
        route.id,
        route.recallId,
        body,
        actorInfo,
        { externalAttendanceDb: env.ATTENDANCE_DB || null }
      );

    case "hr-operation:get": {
      requirePermission(ctx,"attendance.view");
      const {getHrPayrollOperation}=await import('./repositories/hr-payroll-operations.js');
      return getHrPayrollOperation(db,ctx.salonId,route.id);
    }
    case "hr-operation:retry": {
      requirePermission(ctx,"attendance.settings.manage");
      const {retryHrPayrollOperation}=await import('./repositories/hr-payroll-operations.js');
      return retryHrPayrollOperation(db,ctx.salonId,route.id,{externalAttendanceDb:env.ATTENDANCE_DB || null});
    }
    case "approval-authority:leave":
      requireAnyPermission(ctx, ["attendance.leaves.manage", "employee_requests.view"]);
      return getApprovalAuthority(db, ctx.salonId, FINAL_LEAVE_APPROVAL_KEY);

    case "approval-authority:leave-update":
      requireRole(ctx.role, new Set(["owner"]));
      return assignApprovalAuthority(db, ctx.salonId, FINAL_LEAVE_APPROVAL_KEY, body.approverUserId, actorInfo);

    case "leave:approve":
      requirePermission(ctx, "attendance.leaves.manage");
      await requireFinalLeaveAuthority(db, ctx.salonId, actorInfo,
        (await dbFirst(db, "SELECT employee_id FROM employee_leaves WHERE salon_id = ? AND id = ? LIMIT 1", [ctx.salonId, route.id]))?.employee_id);
      return decideLeave(
        db,
        ctx.salonId,
        route.id,
        { ...body, status: "approved" },
        actorInfo,
        { externalAttendanceDb: env.ATTENDANCE_DB || null }
      );

    case "leave:reject":
      requirePermission(ctx, "attendance.leaves.manage");
      await requireFinalLeaveAuthority(db, ctx.salonId, actorInfo,
        (await dbFirst(db, "SELECT employee_id FROM employee_leaves WHERE salon_id = ? AND id = ? LIMIT 1", [ctx.salonId, route.id]))?.employee_id);
      return decideLeave(
        db,
        ctx.salonId,
        route.id,
        { ...body, status: "rejected" },
        actorInfo,
        { externalAttendanceDb: env.ATTENDANCE_DB || null }
      );

    case "permissions": {
      const permissionActor = { ...actorInfo, employeeId: ctx.employeeId || "" };
      const isManager = HR_MANAGEMENT_ROLES.has(ctx.role);
      if (method === "GET") {
        return listPermissionRequests(
          db,
          ctx.salonId,
          isManager
            ? query
            : {
                ...query,
                employeeId: ctx.employeeId || "",
                employeeUid: ctx.identity?.uid || "",
              }
        );
      }
      if (method === "POST") {
        const source = cleanText(body.source).toLowerCase() === "admin_direct"
          ? "admin_direct"
          : "employee_request";
        if (source === "admin_direct") requireRole(ctx.role, HR_MANAGEMENT_ROLES);
        return createPermissionRequest(
          db,
          ctx.salonId,
          source === "admin_direct"
            ? { ...body, source }
            : {
                ...body,
                source,
                employeeId: ctx.employeeId || "",
                employeeUid: ctx.identity?.uid || "",
              },
          permissionActor,
          { externalAttendanceDb: env.ATTENDANCE_DB || null }
        );
      }
      break;
    }

    case "permission:approve":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      return decidePermissionRequest(
        db,
        ctx.salonId,
        route.id,
        { ...body, status: "approved" },
        { ...actorInfo, employeeId: ctx.employeeId || "" },
        { externalAttendanceDb: env.ATTENDANCE_DB || null }
      );

    case "permission:reject":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      return decidePermissionRequest(
        db,
        ctx.salonId,
        route.id,
        { ...body, status: "rejected" },
        { ...actorInfo, employeeId: ctx.employeeId || "" },
        { externalAttendanceDb: env.ATTENDANCE_DB || null }
      );

    case "permission:cancel":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      return decidePermissionRequest(
        db,
        ctx.salonId,
        route.id,
        { ...body, status: "cancelled" },
        { ...actorInfo, employeeId: ctx.employeeId || "" },
        { externalAttendanceDb: env.ATTENDANCE_DB || null }
      );

    case "permission:out":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      return markPermissionOut(
        db,
        ctx.salonId,
        route.id,
        body,
        { ...actorInfo, employeeId: ctx.employeeId || "" },
        { externalAttendanceDb: env.ATTENDANCE_DB || null }
      );

    case "permission:return":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      return markPermissionReturned(
        db,
        ctx.salonId,
        route.id,
        body,
        { ...actorInfo, employeeId: ctx.employeeId || "" },
        { externalAttendanceDb: env.ATTENDANCE_DB || null }
      );

    case "permission:payroll-summary":
      requireRole(ctx.role, PAYROLL_MANAGEMENT_ROLES);
      return permissionPayrollSummary(db, ctx.salonId, query);

    case "absences":
      requirePermission(ctx, "attendance.absences.manage");
      if (method === "GET") return listAbsences(db, ctx.salonId, query);
      if (method === "POST") {
        return createAbsence(
          db,
          ctx.salonId,
          body,
          actorInfo,
          { externalAttendanceDb: env.ATTENDANCE_DB || null }
        );
      }
      if (method === "DELETE" && route.id) {
        return deleteAbsence(
          db,
          ctx.salonId,
          route.id,
          actorInfo,
          { externalAttendanceDb: env.ATTENDANCE_DB || null }
        );
      }
      break;

    case "payroll-carryovers":
      requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
      if (method === "GET") return listPayrollCarryoverAdjustments(db, ctx.salonId, query);
      break;

    case "payroll-historical-settlements":
      if (method === "GET") {
        requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
        return listPayrollHistoricalSettlements(db, ctx.salonId, query);
      }
      if (method === "POST") {
        requirePermission(ctx, "payroll.manage");
        throw new AppError(409, "core_api:reconciliation_required");
      }
      break;

    case "payroll-historical-settlement:void":
      requirePermission(ctx, "payroll.manage");
      throw new AppError(409, "core_api:reconciliation_required");

    case "payroll-reconciliations:batch":
      requirePermission(ctx, "payroll.manage");
      if (method === "POST") return reconcilePayrollCarryoversBatch(db, ctx.salonId, body, actorInfo, { externalAttendanceDb: env.ATTENDANCE_DB || null });
      break;

    case "payroll-payment-policy":
      if (method === "GET") {
        requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
        return getPayrollPaymentPolicy(db, ctx.salonId);
      }
      if (method === "PATCH") {
        requireRole(ctx.role, ADMIN_ROLES);
        requirePermission(ctx, "payroll.manage");
        return setPayrollPaymentPolicy(db, ctx.salonId, body?.mode, actorInfo);
      }
      break;

    case "payroll-preview":
      requirePermission(ctx, "payroll.manage");
      return previewPayrollEntry(db, ctx.salonId, body, actorInfo, { externalAttendanceDb: env.ATTENDANCE_DB || null });

    case "payroll-deduction-deferral:defer":
      requirePermission(ctx, "payroll.manage");
      return deferPayrollDeductions(
        db,
        ctx.salonId,
        body,
        actorInfo,
        {
          externalAttendanceDb:
            env.ATTENDANCE_DB || null,
        }
      );

    case "payroll-attendance-deduction:defer":
      requirePermission(ctx, "payroll.manage");
      return deferAttendanceDeduction(
        db,
        ctx.salonId,
        body,
        actorInfo,
        { externalAttendanceDb: env.ATTENDANCE_DB || null }
      );

    case "payroll-entries:mine":
      requirePermission(ctx, "workspace.employee_portal.view");
      if (!ctx.employeeId) throw new AppError(403, "core_payroll:employee_link_required");
      return (await listPayrollEntries(db, ctx.salonId, { employeeId: ctx.employeeId }))
        .filter((row) => ["approved", "paid"].includes(cleanText(row.status || "").toLowerCase()));

    case "payroll-advance-deductions":
      requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
      return listPayrollAdvanceDeductions(db, ctx.salonId, query);

    case "salary-advance-installments":
      requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
      return listSalaryAdvanceInstallments(db, ctx.salonId, query);

    case "payroll-obligation:classification":
      requirePermission(ctx, "payroll.manage");
      return classifyPayrollObligationDeduction(db, ctx.salonId, route.id, body, actorInfo);

    case "payroll-recurring-deduction:classification":
      requirePermission(ctx, "payroll.manage");
      return classifyRecurringPayrollDeduction(db, ctx.salonId, route.id, body, actorInfo);

    case "payroll-deduction-classification-events":
      requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
      return listPayrollDeductionClassificationEvents(db, ctx.salonId, query);

    case "payroll-deduction-overrides":
      requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
      return listPayrollDeductionCourtOverrides(db, ctx.salonId, query);

    case "payroll-deduction-override:create":
      requirePermission(ctx, "payroll.manage");
      requireRole(ctx.role, ADMIN_ROLES);
      return savePayrollDeductionCourtOverride(db, ctx.salonId, body, actorInfo);

    case "payroll-deduction-override:cancel":
      requirePermission(ctx, "payroll.manage");
      requireRole(ctx.role, ADMIN_ROLES);
      return cancelPayrollDeductionCourtOverride(db, ctx.salonId, route.id, body, actorInfo);

    case "disciplinary-cases":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requireAnyPermission(ctx, ["employees.manage", "payroll.manage"]);
      if (method === "GET") return listDisciplinaryCases(db, ctx.salonId, query);
      if (method === "POST") return createDisciplinaryCase(db, ctx.salonId, body, actorInfo);
      break;

    case "disciplinary-case:cancel":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requireAnyPermission(ctx, ["employees.manage", "payroll.manage"]);
      return cancelDisciplinaryCase(db, ctx.salonId, route.id, body, actorInfo);
    case "disciplinary-fine-fund:balance":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
      return getDisciplinaryFineFundBalance(db, ctx.salonId);

    case "disciplinary-fine-fund:ledger":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
      return listDisciplinaryFineFundLedger(db, ctx.salonId, query);

    case "disciplinary-fine-fund:disburse":
      requireRole(ctx.role, ADMIN_ROLES);
      requirePermission(ctx, "payroll.manage");
      return createDisciplinaryFineFundDisbursement(db, ctx.salonId, body, actorInfo);
    case "public-holidays:fixed-ensure":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requireAnyPermission(ctx, ["employees.schedule.manage", "attendance.leaves.manage"]);
      return ensureFixedSaudiPublicHolidays(db, route.year);

    case "public-holidays:eid-period":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requireAnyPermission(ctx, ["employees.schedule.manage", "attendance.leaves.manage"]);
      return verifySaudiEidHolidayPeriod(db, body);

    case "public-holiday-work:assign":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requirePermission(ctx, "employees.schedule.manage");
      return createPublicHolidayWorkAssignment(db, ctx.salonId, body, actorInfo);

    case "public-holiday-work:reconcile":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requireAnyPermission(ctx, ["employees.schedule.manage", "payroll.manage"]);
      return reconcilePublicHolidayWorkDate(
        db,
        ctx.salonId,
        body.employeeId || body.employee_id,
        body.holidayDate || body.holiday_date,
        actorInfo,
        env.ATTENDANCE_DB || null
      );

    case "weekly-rest:rescheduling": {
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requirePermission(ctx, "employees.schedule.manage");

      if (method === "GET") {
        return listWeeklyRestRescheduling(
          db,
          ctx.salonId,
          query
        );
      }

      const result = await createWeeklyRestRescheduling(
        db,
        ctx.salonId,
        body,
        actorInfo,
        env.ATTENDANCE_DB || null
      );

      try {
        const state =
          await getWeeklyRestReschedulingState(
            db,
            ctx.salonId,
            result.operation.employee_id,
            result.operation.id
          );

        return {
          ...result,
          ...state
        };

      } catch {
        return {
          ...result,
          operationStateFresh: false,
          reconciliation: {
            status: "recovery_pending",
            financeCompleted: false
          }
        };
      }
    }

    case "weekly-rest:rescheduling-cancel": {
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requirePermission(ctx, "employees.schedule.manage");

      const result = await cancelWeeklyRestRescheduling(
        db,
        ctx.salonId,
        route.id,
        body,
        actorInfo,
        env.ATTENDANCE_DB || null
      );

      try {
        const state =
          await getWeeklyRestReschedulingState(
            db,
            ctx.salonId,
            result.operation.employee_id,
            result.operation.id
          );

        return {
          ...result,
          ...state
        };

      } catch {
        return {
          ...result,
          operationStateFresh: false,
          reconciliation: {
            status: "recovery_pending",
            financeCompleted: false
          }
        };
      }
    }

    case "weekly-rest:work-assignments":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requirePermission(ctx, "employees.schedule.manage");
      if (method === "GET") {
        return listWeeklyRestWorkAssignments(db, ctx.salonId, query);
      }
      {
        const result = await createWeeklyRestWorkAssignment(
          db, ctx.salonId, body, actorInfo
        );

        const reconciliation = await recoverNewWeeklyRestAssignment(
          db,
          ctx.salonId,
          result.assignment,
          env.ATTENDANCE_DB || null
        );

        let currentAssignment = null;

        try {
          currentAssignment = await db.prepare(
            `SELECT *
               FROM employee_weekly_rest_work_assignments
              WHERE salon_id = ?
                AND employee_id = ?
                AND rest_date = ?
                AND id = ?
              LIMIT 1`
          ).bind(
            ctx.salonId,
            result.assignment.employee_id,
            result.assignment.rest_date,
            result.assignment.id
          ).first();
        } catch {
          return {
            ...result,
            reconciliation: {
              ...reconciliation,
              status: 'recovery_pending',
              fullyCompleted: false
            },
            assignmentStateFresh: false
          };
        }

        if (!currentAssignment) {
          return {
            ...result,
            reconciliation: {
              ...reconciliation,
              status: 'recovery_pending',
              fullyCompleted: false
            },
            assignmentStateFresh: false
          };
        }

        const finalReconciliation =
          reconciliation.fullyCompleted &&
          (
            currentAssignment.status !== 'completed' ||
            Number(currentAssignment.correction_pending || 0) !== 0
          )
            ? {
                ...reconciliation,
                status: 'recovery_pending',
                fullyCompleted: false
              }
            : reconciliation;

        return {
          ...result,
          assignment: currentAssignment,
          reconciliation: finalReconciliation,
          assignmentStateFresh: true
        };
      }

    case "weekly-rest:work-cancel":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requirePermission(ctx, "employees.schedule.manage");
      return cancelWeeklyRestWorkAssignment(db, ctx.salonId, route.id, body, actorInfo);

    case "weekly-rest:adjustment":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requirePermission(
        ctx,
        "attendance.leaves.manage"
      );
      return adjustWeeklyRestDue(
        db,
        ctx.salonId,
        route.id,
        body,
        actorInfo
      );

    case "weekly-rest:opening-balance":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requirePermission(
        ctx,
        "attendance.leaves.manage"
      );
      return setHistoricalWeeklyRestOpeningBalance(
        db,
        ctx.salonId,
        route.id,
        body,
        actorInfo
      );

    case "leave-rest:overview":
      requireAnyPermission(ctx, [
        "attendance.view",
        "attendance.leaves.manage",
        "employees.schedule.manage",
        "payroll.view",
        "payroll.manage",
      ]);
      return getLeaveRestOverview(db, ctx.salonId, route.id);

    case "weekly-rest:reconcile":
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      requireAnyPermission(ctx, ["employees.schedule.manage", "payroll.manage"]);
      return reconcileAssignedWeeklyRestWork(
        db,
        ctx.salonId,
        body.employeeId || body.employee_id,
        body.restDate || body.rest_date,
        actorInfo,
        env.ATTENDANCE_DB || null
      );
    case "payroll-collections": {
      try {
        if (method === "GET") {
          requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
          return await listCollections(db, ctx.salonId, query.employeeId);
        }
        if (method === "POST") {
          requirePermission(ctx, "payroll.manage");
          requireRole(ctx.role, PAYROLL_MANAGEMENT_ROLES);
          if (body?.action === "create") {
            if (!body.collectionPlan || body.id) throw new CollectionError();
            return await savePayrollRecurringDeduction(db, ctx.salonId, body, actorInfo);
          }
          return await recordCollection(db, ctx.salonId, body || {}, actorInfo.uid || actorInfo.email);
        }
      } catch (error) {
        if (error instanceof CollectionError) throw new AppError(400, "core_payroll:invalid_collection_input");
        if (/collection_invalid_receipt|UNIQUE constraint failed: payroll_collection_receipts/i.test(String(error))) {
          throw new AppError(409, "core_payroll:collection_reference_or_balance_conflict");
        }
        throw error;
      }
      break;
    }
    case "payroll-recurring-deductions":
      if (method === "GET") {
        requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
        return listPayrollRecurringDeductions(db, ctx.salonId, query);
      }
      if (method === "POST") {
        requirePermission(ctx, "payroll.manage");
        if (body?.collectionPlan !== undefined) throw new AppError(400, "core_payroll:use_collection_endpoint");
        return savePayrollRecurringDeduction(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "payroll-recurring-deduction":
      requirePermission(ctx, "payroll.manage");
      if (method === "PATCH" || method === "POST") {
        if (body?.collectionPlan !== undefined) throw new AppError(400, "core_payroll:use_collection_endpoint");
        return savePayrollRecurringDeduction(db, ctx.salonId, body, actorInfo, route.id);
      }
      break;

    case "payroll-obligations":
      if (method === "GET") {
        requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
        return listPayrollObligations(db, ctx.salonId, query);
      }
      if (method === "POST") {
        requirePermission(ctx, "payroll.manage");
        return createPayrollObligation(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "payroll-obligation-deductions":
      requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
      return listPayrollObligationDeductions(db, ctx.salonId, query);

    case "payroll-obligation:cancel":
      requirePermission(ctx, "payroll.manage");
      return cancelPayrollObligation(db, ctx.salonId, route.id, body, actorInfo);

    case "payroll-obligation-installment:defer":
      requirePermission(ctx, "payroll.manage");
      return deferPayrollObligationInstallment(db, ctx.salonId, route.id, body, actorInfo);

    case "salary-advance-installment:defer":
      requirePermission(ctx, "payroll.manage");
      return deferSalaryAdvanceInstallment(
        db,
        ctx.salonId,
        route.id,
        body,
        actorInfo,
        { externalAttendanceDb: env.ATTENDANCE_DB || null }
      );

    case "payroll-periods":
      if (method === "GET") {
        requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
        return listPayrollPeriods(db, ctx.salonId);
      }
      if (method === "POST") {
        requirePermission(ctx, "payroll.manage");
        return upsertPayrollPeriod(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "payroll-historical-settings":
      if (method === "GET") {
        requirePermission(ctx, "payroll.manage");
        requireRole(ctx.role, PAYROLL_MANAGEMENT_ROLES);

        const settings = await readHistoricalPayrollSettings(
          db,
          ctx.salonId,
          query?.employeeId,
          query?.payrollMonth
        );

        return {
          settings,
          revision: settings?.revision ?? 0,
        };
      }

      if (method === "POST") {
        requirePermission(ctx, "payroll.manage");
        requireRole(ctx.role, PAYROLL_MANAGEMENT_ROLES);

        const settings = await saveHistoricalPayrollSettings(db, {
          salonId: ctx.salonId,
          employeeId: body?.employeeId,
          payrollMonth: body?.payrollMonth,
          expectedRevision: body?.expectedRevision,
          amounts: body?.amounts,
          correctionReason: body?.correctionReason,
          actorUid: actorInfo.uid,
        });

        return {
          settings,
          revision: settings.revision,
        };
      }
      break;

    case "payroll-entries":
      if (method === "GET" && route.id) {
        requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
        return getPayrollEntry(db, ctx.salonId, route.id);
      }
      if (method === "GET") {
        requireAnyPermission(ctx, ["payroll.view", "payroll.manage"]);
        return listPayrollEntries(db, ctx.salonId, query);
      }
      if (method === "POST") {
        requirePermission(ctx, "payroll.manage");
        // Saving a draft must never synthesize a paid or approved state or audit.
        if (!["draft", "reviewed"].includes(cleanText(body?.status || "draft")) ||
            body?.allowLockedUpdate || body?.auditLog != null || body?.approvedAt != null ||
            body?.paidAt != null || body?.approvedByUid != null || body?.paidByUid != null) {
          throw new AppError(409, "core_payroll:invalid_draft_transition");
        }
        return upsertPayrollEntry(db, ctx.salonId, body, actorInfo, { externalAttendanceDb: env.ATTENDANCE_DB || null });
      }
      break;

    case "payroll-entry:adjustments":
      requirePermission(ctx, "payroll.manage");
      if (method === "PATCH" || method === "POST") return updatePayrollEntryAdjustments(db, ctx.salonId, route.id, body, actorInfo, { externalAttendanceDb: env.ATTENDANCE_DB || null });
      break;

    case "payroll-entry:overtime":
      requirePermission(ctx, "payroll.manage");
      if (method === "PATCH" || method === "POST") return togglePayrollOvertime(db, ctx.salonId, route.id, body, actorInfo, { externalAttendanceDb: env.ATTENDANCE_DB || null });
      break;

    case "payroll-entry:direct-payment":
      requirePermission(ctx, "payroll.manage");
      requireRole(ctx.role, PAYROLL_MANAGEMENT_ROLES);
      if (method === "POST") {
        const policy = await getPayrollPaymentPolicy(db, ctx.salonId);
        if (policy.mode !== "direct") {
          throw new AppError(409, "core_payroll:direct_payment_disabled");
        }
        return recordDirectPayrollPayment(db, ctx.salonId, route.id, {
          expectedUpdatedAt: body?.expectedUpdatedAt,
          expectedPaymentDate: body?.expectedPaymentDate,
          paidNetHalalas: body?.paidNetHalalas,
          reason: body?.reason,
        }, actorInfo, { externalAttendanceDb: env.ATTENDANCE_DB || null, paymentPolicy: policy });
      }
      break;

    case "payroll-entry:approve":
      requirePermission(ctx, "payroll.manage");
      if (method === "POST") {
        const policy = await getPayrollPaymentPolicy(db, ctx.salonId);
        if (policy.mode === "direct") throw new AppError(409, "core_payroll:standalone_approval_disabled");
        return approvePayrollEntry(db, ctx.salonId, route.id, actorInfo, { externalAttendanceDb: env.ATTENDANCE_DB || null, paymentPolicy: policy });
      }
      break;

    case "payroll-entry:late-approve":
      requirePermission(ctx, "payroll.manage");
      requireRole(ctx.role, HR_MANAGEMENT_ROLES);
      if (method === "POST") {
        return recordLatePayrollApproval(
          db,
          ctx.salonId,
          route.id,
          body,
          actorInfo,
          {
            externalAttendanceDb:
              env.ATTENDANCE_DB || null,
          }
        );
      }
      break;

    case "payroll-entry:reopen":
      requirePermission(ctx, "payroll.manage");
      requireRole(ctx.role, ADMIN_ROLES);
      if (method === "POST") return reopenPayrollEntry(db, ctx.salonId, route.id, body, actorInfo);
      break;

    case "payroll-entry:paid":
      requirePermission(ctx, "payroll.manage");
      if (method === "POST") {
        if (body?.historicalPayment !== undefined) requireRole(ctx.role, PAYROLL_MANAGEMENT_ROLES);
        return markPayrollEntryPaid(db, ctx.salonId, route.id, actorInfo, {
          historicalPayment: body?.historicalPayment,
        });
      }
      break;

    case "payroll-entry:unpay":
      requirePermission(ctx, "payroll.manage");
      requireRole(ctx.role, PAYROLL_MANAGEMENT_ROLES);
      if (method === "POST") {
        return reversePayrollEntryPayment(
          db,
          ctx.salonId,
          route.id,
          body,
          actorInfo
        );
      }
      break;

    case "employee-targets":
      if (method === "GET") {
        requireAnyPermission(ctx, ["targets.view", "targets.view_all", "payroll.view"]);
        return listEmployeeTargetDashboard(db, ctx.salonId, query);
      }
      break;

    case "employee-targets:detail":
      requireAnyPermission(ctx, ["targets.view", "targets.view_all", "payroll.view"]);
      return getEmployeeTargetDetails(db, ctx.salonId, route.id, query);

    case "employee-targets:mine":
      requirePermission(ctx, "targets.view_own");
      if (!ctx.employeeId) throw new AppError(403, "employee_targets:employee_link_required");
      return getEmployeeTargetDetails(db, ctx.salonId, ctx.employeeId, { ...query, ownOnly: true });

    case "employee-targets:plans":
      if (method === "GET") {
        requireAnyPermission(ctx, ["targets.view", "targets.manage", "payroll.view"]);
        return listTargetPlans(db, ctx.salonId);
      }
      if (method === "POST") {
        requirePermission(ctx, "targets.manage");
        return saveTargetPlan(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "employee-targets:plan":
      requirePermission(ctx, "targets.manage");
      if (method === "PATCH" || method === "POST") return saveTargetPlan(db, ctx.salonId, { ...body, id: route.id }, actorInfo);
      break;

    case "employee-targets:rebuild":
      requirePermission(ctx, "targets.manage");
      if (method === "POST") return rebuildEmployeeTargetLedgerForPeriod(db, ctx.salonId, body);
      break;

    case "employee-targets:adjustments":
      requirePermission(ctx, "targets.adjust");
      if (method === "POST") return createTargetAdjustment(db, ctx.salonId, body, actorInfo);
      break;

    case "settings": {
      if (method === "GET" && route.id) {
        const setting = await getSetting(db, ctx.salonId, route.id);
        if (publicConsumer && setting && setting.visibility !== "public") throw new AppError(404, "core_settings:not_found");
        return setting;
      }
      if (method === "GET") {
        const settings = await listSettings(db, ctx.salonId, readQuery);
        return publicConsumer ? settings.filter((row) => row.visibility === "public") : settings;
      }
      requireRole(ctx.role, ADMIN_ROLES);
      if (["POST", "PATCH"].includes(method)) {
        const key = route.id || body.settingKey || body.setting_key;
        if (cleanText(key) === PAYROLL_PAYMENT_MODE_KEY) requirePermission(ctx, "payroll.manage");
        return upsertSetting(db, ctx.salonId, key, body, actorInfo);
      }
      break;
    }

    case "auth:ensure-client":
      return ensureClientAccount(db, ctx.salonId, env, ctx.request, body);

    case "staff:public-about":
      if (method === "GET") return listPublicAboutStaff(db, ctx.salonId);
      break;

    case "bookings:taken-times":
      if (method === "GET") return listTakenBookingTimes(db, ctx.salonId, query);
      break;

    case "testimonials": {
      if (method === "GET") {
        const includeHidden = ADMIN_ROLES.has(ctx.role) || ctx.role === "owner";
        return listTestimonials(db, ctx.salonId, query, { includeHidden });
      }
      if (method === "POST") {
        if (ctx.guestAccess || !ctx.identity?.uid) throw new AppError(401, "core_auth:login_required");
        return createTestimonial(db, ctx.salonId, body, actorInfo);
      }
      requireRole(ctx.role, ADMIN_ROLES);
      if (method === "PATCH" && route.id) return patchTestimonial(db, ctx.salonId, route.id, body);
      if (method === "DELETE" && route.id) return deleteTestimonial(db, ctx.salonId, route.id);
      break;
    }

    case "contact-messages": {
      if (method === "POST") return createContactMessage(db, ctx.salonId, body);
      requireRole(ctx.role, ADMIN_ROLES);
      if (method === "GET") return listContactMessages(db, ctx.salonId, query);
      if (method === "PATCH" && route.id) {
        const status = cleanText(body.status || "");
        if (status !== "read") throw new AppError(400, "core_validation:invalid_text", "status must be read");
        return markContactMessageRead(db, ctx.salonId, route.id);
      }
      break;
    }

    case "admin-profiles":
      // Compatibility route: preserve consumers but require canonical Core D1
      // permissions, not just the caller's admin role.
      requireRole(ctx.role, ADMIN_ROLES);
      if (method === "GET") {
        requireAnyPermission(ctx, ["accounts.read", "admin_accounts.view"]);
        return listAdminProfiles(db, ctx.salonId);
      }
      if (method === "POST" || method === "PATCH") {
        requireAnyPermission(ctx, [method === "POST" ? "accounts.create" : "accounts.update", "admin_accounts.manage"]);
        if (ctx.role !== "owner") throw new AppError(403, "core_admin:owner_required_for_legacy_mutation");
        if (Array.isArray(body.roles)) requirePermission(ctx, "roles.assign");
        return upsertAdminProfile(db, ctx.salonId, route.id ? { ...body, firebaseUid: route.id } : body, actorInfo);
      }
      if (method === "DELETE" && route.id) {
        requirePermission(ctx, "accounts.delete");
        if (ctx.role !== "owner") throw new AppError(403, "core_admin:owner_required_for_legacy_mutation");
        return deleteAdminProfile(db, ctx.salonId, route.id, actorInfo);
      }
      break;

    case "files": {
      const canViewFiles = hasAnyPermissionKey(ctx, [
        "employees.files.view",
        "employees.files.manage",
        "employee_requests.view",
      ]);
      const canManageFiles = hasAnyPermissionKey(ctx, [
        "employees.files.manage",
        "employee_requests.manage",
      ]);
      if (method === "GET" && route.id) {
        await assertFileAccess(ctx, route.id, false);
        return getFileMetadata(db, ctx.salonId, route.id);
      }
      if (method === "GET") {
        if (canViewFiles) return listFileMetadata(db, ctx.salonId, query);
        if (!ctx.employeeId) throw new AppError(403, "files_r2:employee_link_required");
        return listFileMetadata(db, ctx.salonId, { ...query, employeeId: ctx.employeeId });
      }
      if (method === "POST") {
        if (canManageFiles) return createFileMetadata(db, ctx.salonId, body, actorInfo);
        if (!ctx.employeeId) throw new AppError(403, "files_r2:employee_link_required");
        const employeeFile = {
          ...body,
          employeeId: ctx.employeeId,
          category: "employee_request",
          visibility: "private",
        };
        delete employeeFile.storageKey;
        delete employeeFile.storage_key;
        return createFileMetadata(db, ctx.salonId, employeeFile, actorInfo);
      }
      if (method === "PATCH" && route.id) {
        const metadata = await assertFileAccess(ctx, route.id, false);
        if (canManageFiles) {
          return patchFileMetadata(db, ctx.salonId, route.id, body);
        }
        if (!ctx.employeeId || cleanText(metadata.employee_id) !== cleanText(ctx.employeeId)) {
          throw new AppError(403, "files_r2:forbidden");
        }
        if (cleanText(metadata.category) !== "employee_internal_outbound") {
          throw new AppError(403, "files_r2:self_update_read_only");
        }
        const keys = Object.keys(body || {}).filter((key) => body[key] !== undefined);
        if (keys.some((key) => key !== "status") || cleanText(body.status).toLowerCase() !== "read") {
          throw new AppError(403, "files_r2:self_update_read_only");
        }
        return patchFileMetadata(db, ctx.salonId, route.id, { status: "read" });
      }
      break;
    }
    case "inventory:suppliers":
      if (method === "GET") {
        requireAnyPermission(ctx, ["inventory.view", "inventory.items.manage"]);
        return listSuppliers(db, ctx.salonId);
      }
      if (method === "POST") {
        requirePermission(ctx, "inventory.items.manage");
        return createSupplier(db, ctx.salonId, body, actorInfo);
      }
      break;
    case "inventory:categories":
      if (method === "GET") {
        requireAnyPermission(ctx, ["inventory.view", "inventory.items.manage"]);
        return listInventoryCategories(db, ctx.salonId, readQuery);
      }
      if (method === "POST") {
        requirePermission(ctx, "inventory.items.manage");
        return createInventoryCategory(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "inventory:items":
      if (method === "GET") {
        requireAnyPermission(ctx, [
          "inventory.view",
          "inventory.items.manage",
          "inventory.consume.confirm",
        ]);
        return listInventoryItems(db, ctx.salonId, readQuery);
      }
      if (method === "POST") {
        requirePermission(ctx, "inventory.items.manage");
        return createInventoryItem(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "inventory:item":
      if (method === "GET") {
        requireAnyPermission(ctx, [
          "inventory.view",
          "inventory.items.manage",
          "inventory.consume.confirm",
        ]);
        return getInventoryItem(db, ctx.salonId, route.id);
      }
      if (method === "PATCH") {
        requirePermission(ctx, "inventory.items.manage");
        return updateInventoryItem(db, ctx.salonId, route.id, body, actorInfo);
      }
      break;

    case "inventory:staff-home-locations":
      if (method === "GET") {
        requirePermission(ctx, "inventory.items.manage");
        return listStaffHomeLocations(db, ctx.salonId);
      }
      if (method === "POST") {
        requirePermission(ctx, "inventory.items.manage");
        return setStaffHomeLocation(db, ctx.salonId, body || {}, actorInfo);
      }
      break;
    case "inventory:locations":
      if (method === "GET") {
        requireAnyPermission(ctx, ["inventory.view", "inventory.items.manage"]);
        const rows = await listInventoryLocations(db, ctx.salonId, readQuery);
        if (!rows.length) return [await ensureDefaultLocation(db, ctx.salonId)];
        return rows;
      }
      if (method === "POST") {
        requirePermission(ctx, "inventory.items.manage");
        return createLocation(db, ctx.salonId, body || {}, actorInfo);
      }
      break;

    case "inventory:stock-levels":
      if (method === "GET") {
        requireAnyPermission(ctx, ["inventory.view", "inventory.items.manage"]);
        return listStockLevels(db, ctx.salonId, readQuery);
      }
      break;

    case "inventory:movements":
      if (method === "GET") {
        requireAnyPermission(ctx, ["inventory.movements.view", "inventory.view"]);
        return listInventoryMovements(db, ctx.salonId, readQuery);
      }
      break;

    case "inventory:consumption-costs":
      if (method === "GET") {
        requirePermission(ctx, "inventory.movements.view");
        return getInventoryConsumptionCostReport(db, ctx.salonId, readQuery);
      }
      break;

    case "inventory:opening-balance":
      if (method === "POST") {
        requirePermission(ctx, "inventory.adjust");
        return recordOpeningBalance(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "inventory:recipe-by-service":
      if (method === "GET") {
        requireAnyPermission(ctx, [
          "inventory.view",
          "inventory.recipes.manage",
          "inventory.consume.confirm",
        ]);
        return getActiveRecipeForService(db, ctx.salonId, route.id);
      }
      if (method === "PUT" || method === "POST") {
        requirePermission(ctx, "inventory.recipes.manage");
        return upsertServiceRecipe(db, ctx.salonId, route.id, body, actorInfo);
      }
      break;

    case "inventory:consumption-confirm":
      if (method === "POST") {
        requirePermission(ctx, "inventory.consume.confirm");
        const confirmBody =
          ctx.role === "staff"
            ? {
                ...body,
                employeeId: ctx.employeeId,
                requireBookingAcknowledgement: true,
              }
            : body;
        return confirmServiceConsumption(
          db,
          ctx.salonId,
          confirmBody,
          actorInfo
        );
      }
      break;

    case "inventory:consumptions-pending":
      if (method === "GET") {
        requireAnyPermission(ctx, [
          "inventory.consume.confirm",
          "inventory.view",
          "inventory.movements.view",
        ]);
        return listPendingServiceConsumptions(db, ctx.salonId, readQuery);
      }
      break;

    case "inventory:purchase-receipt":
      if (method === "POST") {
        requirePermission(ctx, "inventory.adjust");
        return receivePurchase(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "inventory:sell":
      if (method === "POST") {
        requirePermission(ctx, "inventory.adjust");
        return sellProduct(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "inventory:sale-return":
      if (method === "POST") {
        requirePermission(ctx, "inventory.adjust");
        return returnProduct(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "inventory:waste":
      if (method === "POST") {
        requirePermission(ctx, "inventory.waste.record");
        return recordWaste(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "inventory:stocktake":
      if (method === "POST") {
        requirePermission(ctx, "inventory.adjust");
        return adjustAfterStocktake(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "inventory:purchase-orders":
      if (method === "GET") {
        requireAnyPermission(ctx, ["inventory.view", "inventory.items.manage", "inventory.adjust"]);
        return listPurchaseOrders(db, ctx.salonId);
      }
      break;
    case "inventory:purchase-orders-create":
      if (method === "POST") {
        requirePermission(ctx, "inventory.adjust");
        return createPurchaseOrder(db, ctx.salonId, body || {}, actorInfo);
      }
      break;
    case "inventory:purchase-order-lines":
      if (method === "POST") {
        requirePermission(ctx, "inventory.adjust");
        return addPurchaseOrderLine(db, ctx.salonId, body || {}, actorInfo);
      }
      break;
    case "inventory:purchase-order-receive":
      if (method === "POST") {
        requirePermission(ctx, "inventory.adjust");
        return receivePurchaseOrderLine(db, ctx.salonId, body || {}, actorInfo);
      }
      break;
    case "inventory:transfer":
      if (method === "POST") {
        requirePermission(ctx, "inventory.adjust");
        return transferStock(db, ctx.salonId, body || {}, actorInfo);
      }
      break;
    case "inventory:employee-issue":
      if (method === "POST") {
        requirePermission(ctx, "inventory.adjust");
        return issueToEmployee(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "inventory:employee-return":
      if (method === "POST") {
        requirePermission(ctx, "inventory.adjust");
        return returnFromEmployee(db, ctx.salonId, body, actorInfo);
      }
      break;

    case "inventory:consumption-by-booking-item":
      if (method === "GET") {
        requireAnyPermission(ctx, [
          "inventory.view",
          "inventory.consume.confirm",
          "inventory.movements.view",
        ]);
        return getServiceConsumptionByBookingItem(db, ctx.salonId, route.id);
      }
      break;


    default:
      break;
  }

  throw new AppError(405, "core_api:method_not_allowed");
}


async function handleAuthorizedAtomicPayment(
  request,
  env,
  ctx,
  body,
  operationId,
  markReplay
) {
  requireRole(ctx.role);
  requireAnyPermission(ctx, ["finance.manage", "bookings.payment.manage"]);

  const actorUid = cleanText(ctx.identity?.uid);
  const userId = cleanText(ctx.user?.id);
  const salonId = cleanText(ctx.salonId);

  if (
    ctx.guestAccess ||
    !actorUid ||
    !userId ||
    !salonId
  ) {
    throw new AppError(
      403,
      "core_payment:verified_actor_required"
    );
  }

  const configuredTenant = cleanText(env.SALON_ID);

  if (
    configuredTenant &&
    configuredTenant !== salonId
  ) {
    throw new AppError(
      403,
      "core_payment:execution_tenant_conflict"
    );
  }

  for (const suppliedTenant of [
    body?.salonId,
    body?.salon_id,
  ]) {
    if (
      suppliedTenant != null &&
      cleanText(suppliedTenant) !== salonId
    ) {
      throw new AppError(
        403,
        "core_payment:execution_tenant_conflict"
      );
    }
  }

  const requestId = normalizeRequestId(
    request.headers.get("X-Request-Id")
  );

  const executionToken = crypto.randomUUID();

  const fingerprint = await requestFingerprint(
    request,
    JSON.stringify({
      version: "atomic-payment-v1",
      salonId,
      actorUid,
      userId,
    })
  );

  const db = ctx.coreDb;

  const gate = await beginIdempotentOperation(
    db,
    salonId,
    operationId,
    fingerprint,
    requestId,
    executionToken
  );

  if (gate.action === "conflict") {
    throw new AppError(
      409,
      "core_api:idempotency_key_reused"
    );
  }

  if (gate.action === "in_progress") {
    throw new AppError(
      409,
      "core_api:idempotency_in_progress"
    );
  }

  if (gate.action === "replay") {
    let payload;

    try {
      payload = JSON.parse(gate.responseBody);
    } catch {
      throw new AppError(
        409,
        "core_payment:commit_evidence_invalid"
      );
    }

    const payment = payload?.data;

    if (
      gate.status !== 200 ||
      payload?.ok !== true ||
      !payment ||
      typeof payment !== "object" ||
      Array.isArray(payment) ||
      !cleanText(payment.id) ||
      payment.salon_id !== salonId ||
      !Number.isSafeInteger(payment.amount_halalas) ||
      payment.amount_halalas <= 0
    ) {
      throw new AppError(
        409,
        "core_payment:commit_evidence_invalid"
      );
    }

    const committed = await dbFirst(
      db,
      "SELECT * FROM payments WHERE salon_id = ? AND id = ?",
      [salonId, payment.id]
    );

    if (
      !committed ||
      committed.amount_halalas !== payment.amount_halalas ||
      committed.invoice_id !== payment.invoice_id ||
      committed.booking_id !== payment.booking_id ||
      committed.client_id !== payment.client_id ||
      committed.method !== payment.method ||
      committed.status !== payment.status ||
      committed.provider !== payment.provider ||
      committed.provider_reference !== payment.provider_reference ||
      committed.idempotency_key !== payment.idempotency_key ||
      committed.paid_at !== payment.paid_at ||
      committed.created_at !== payment.created_at
    ) {
      throw new AppError(
        409,
        "core_payment:commit_evidence_conflict"
      );
    }

    markReplay();
    return financialCommitHttpResponse(
      request,
      env,
      db,
      salonId,
      operationId,
      "payment",
      payload,
      fingerprint
    );
  }

  if (gate.action !== "proceed") {
    throw new AppError(
      409,
      "core_payment:execution_gate_invalid"
    );
  }

  const actorInfo = {
    uid: actorUid,
    email: ctx.identity?.claims?.email || ctx.user?.email || "",
    name: ctx.user?.display_name || ctx.identity?.claims?.name || "",
    role: ctx.role,
    userId,
    ip: ctx.requestMeta?.ip || "",
    userAgent: ctx.requestMeta?.userAgent || "",
    employeeId: ctx.employeeId || "",
  };

  const executionContext = Object.freeze({
    salonId,
    operationId,
    fingerprint,
    requestId,
    executionToken,
    actorUid,
  });

  // The repository owns completion evidence.
  //
  // Never finalize or abandon this operation outside its
  // financial batch based merely on an HTTP status code.
  //
  // Unknown outcomes remain fail closed.

  const data = await createPayment(
    db,
    salonId,
    body,
    actorInfo,
    executionContext
  );

  return financialCommitHttpResponse(
    request,
    env,
    db,
    salonId,
    operationId,
    "payment",
    {ok:true,data},
    fingerprint
  );
}

async function financialCommitHttpResponse(
  request,
  env,
  db,
  salonId,
  operationId,
  kind,
  payload,
  fingerprint
) {
  const data = payload.data;

  if (!data.booking_id) {
    return jsonResponse(request, env, 200, payload);
  }

  const reconciliation = await readFinancialReconciliationStatus(
    db,
    salonId,
    data.booking_id,
    { operationId, fingerprint, kind, entityId: data.id }
  );

  const pending = reconciliation.status !== "completed";

  // Preserve financial commit data, but keep mutable projection
  // status separate from the persisted atomic response.
  const {
    reconciliation_pending: previousPending,
    ...committedData
  } = data;

  return jsonResponse(
    request,
    env,
    pending ? 202 : 200,
    {
      ...payload,
      data: {
        ...committedData,
        ...(pending ? {
          reconciliation_pending: [
            reconciliation.effect || "booking_reconciliation"
          ],
        } : {}),
      },
      receipt: {
        operationId,
        salonId,
        bookingId: data.booking_id,
        entityId: data.id,
        kind,
        outcome: "applied",
      },
      reconciliation,
    }
  );
}

async function handleAuthorizedAtomicRefund(
  request,
  env,
  ctx,
  body,
  operationId,
  markReplay
) {
  requireRole(ctx.role);
  requirePermission(ctx, "finance.manage");

  const actorUid = cleanText(ctx.identity?.uid);
  const userId = cleanText(ctx.user?.id);
  const salonId = cleanText(ctx.salonId);

  if (
    ctx.guestAccess ||
    !actorUid ||
    !userId ||
    !salonId
  ) {
    throw new AppError(
      403,
      "core_refund:verified_actor_required"
    );
  }

  const configuredTenant = cleanText(env.SALON_ID);

  if (
    configuredTenant &&
    configuredTenant !== salonId
  ) {
    throw new AppError(
      403,
      "core_refund:execution_tenant_conflict"
    );
  }

  for (const suppliedTenant of [
    body?.salonId,
    body?.salon_id,
  ]) {
    if (
      suppliedTenant != null &&
      cleanText(suppliedTenant) !== salonId
    ) {
      throw new AppError(
        403,
        "core_refund:execution_tenant_conflict"
      );
    }
  }

  const requestId = normalizeRequestId(
    request.headers.get("X-Request-Id")
  );

  const executionToken = crypto.randomUUID();

  const fingerprint = await requestFingerprint(
    request,
    JSON.stringify({
      version: "atomic-refund-v1",
      salonId,
      actorUid,
      userId,
    })
  );

  const db = ctx.coreDb;

  const gate = await beginIdempotentOperation(
    db,
    salonId,
    operationId,
    fingerprint,
    requestId,
    executionToken
  );

  if (gate.action === "conflict") {
    throw new AppError(
      409,
      "core_api:idempotency_key_reused"
    );
  }

  if (gate.action === "in_progress") {
    throw new AppError(
      409,
      "core_api:idempotency_in_progress"
    );
  }

  if (gate.action === "replay") {
    let payload;

    try {
      payload = JSON.parse(gate.responseBody);
    } catch {
      throw new AppError(
        409,
        "core_refund:commit_evidence_invalid"
      );
    }

    const refund = payload?.data;
    if (
      gate.status !== 200 || payload?.ok !== true ||
      !refund || typeof refund !== "object" || Array.isArray(refund) ||
      !cleanText(refund.id) || refund.salon_id !== salonId ||
      refund.created_by_uid !== actorUid ||
      !Number.isSafeInteger(refund.amount_halalas) || refund.amount_halalas <= 0 ||
      refund.status !== "completed" || !refund.payment_id || !refund.invoice_id
    ) {
      throw new AppError(409, "core_refund:commit_evidence_invalid");
    }
    const committed = await dbFirst(
      db, "SELECT * FROM refunds WHERE salon_id = ? AND id = ?",
      [salonId, refund.id]
    );
    for (const field of [
      "id", "salon_id", "payment_id", "invoice_id", "booking_id", "client_id",
      "amount_halalas", "method", "reason", "status", "idempotency_key",
      "provider_reference", "created_by_uid", "refunded_at", "voided_at",
      "voided_by_uid", "created_at"
    ]) {
      if (!committed || !Object.hasOwn(refund, field) || !Object.is(committed[field], refund[field])) {
        throw new AppError(409, "core_refund:commit_evidence_conflict");
      }
    }

    markReplay();
    return financialCommitHttpResponse(
      request,
      env,
      db,
      salonId,
      operationId,
      "refund",
      payload,
      fingerprint
    );
  }

  if (gate.action !== "proceed") {
    throw new AppError(
      409,
      "core_refund:execution_gate_invalid"
    );
  }

  const actorInfo = {
    uid: actorUid,
    email: ctx.identity?.claims?.email || ctx.user?.email || "",
    name: ctx.user?.display_name || ctx.identity?.claims?.name || "",
    role: ctx.role,
    userId,
    ip: ctx.requestMeta?.ip || "",
    userAgent: ctx.requestMeta?.userAgent || "",
    employeeId: ctx.employeeId || "",
  };

  const executionContext = Object.freeze({
    salonId,
    operationId,
    fingerprint,
    requestId,
    executionToken,
    actorUid,
  });

  // The repository owns completion evidence.
  //
  // Never finalize or abandon this operation outside its
  // financial batch based merely on an HTTP status code.
  //
  // Unknown outcomes remain fail closed.

  const data = await createRefund(
    db,
    salonId,
    body,
    actorInfo,
    executionContext
  );

  return financialCommitHttpResponse(
    request,
    env,
    db,
    salonId,
    operationId,
    "refund",
    {ok:true,data},
    fingerprint
  );
}

async function handleAuthorizedAtomicPayrollSettlement(request, env, ctx, route, body, operationId, markReplay) {
  requireRole(ctx.role);
  requirePermission(ctx, "payroll.manage");
  const actorUid = cleanText(ctx.identity?.uid);
  const userId = cleanText(ctx.user?.id);
  const salonId = cleanText(ctx.salonId);
  if (ctx.guestAccess || !actorUid || !userId || !salonId) {
    throw new AppError(403, "core_api:execution_tenant_conflict");
  }
  const configuredTenant = cleanText(env.SALON_ID);
  if (!configuredTenant || configuredTenant !== salonId) {
    throw new AppError(403, "core_api:execution_tenant_conflict");
  }
  for (const value of [body?.salonId, body?.salon_id]) {
    if (value != null && (typeof value !== "string" || cleanText(value) !== salonId)) {
      throw new AppError(403, "core_api:execution_tenant_conflict");
    }
  }
  if (!normalizeOperationId(operationId) || normalizeOperationId(operationId) !== operationId) {
    throw new AppError(400, "core_api:invalid_idempotency_key");
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || body.operationId !== operationId) {
    throw new AppError(400, "core_payroll:historical_settlement_operation_mismatch");
  }
  const kind = route.name === "payroll-historical-settlement:void" ? "void" : "record";
  const targetId = kind === "void" ? requiredId(route.id, "settlementId") : null;
  const db = ctx.coreDb;
  const requestId = normalizeRequestId(request.headers.get("X-Request-Id"));
  const executionToken = crypto.randomUUID();
  const fingerprint = await requestFingerprint(request, JSON.stringify({
    version: "atomic-payroll-settlement-v1", salonId, actorUid, userId, kind, targetId, body,
  }));
  const execution = Object.freeze({salonId,operationId,actorUid,fingerprint,requestId,executionToken});
  const gate = await beginIdempotentOperation(db,salonId,operationId,fingerprint,requestId,executionToken);
  if (gate.action === "conflict") throw new AppError(409,"core_api:idempotency_key_reused");
  if (gate.action === "in_progress") throw new AppError(409,"core_api:idempotency_in_progress");
  if (gate.action === "replay") {
    const data = await readVerifiedPayrollSettlement(db,execution,gate,kind,targetId);
    markReplay();
    return jsonResponse(request,env,200,{ok:true,data});
  }
  if (gate.action !== "proceed") throw new AppError(409,"core_api:reconciliation_required");
  const existingProof = await readPayrollSettlementOperation(db,salonId,operationId);
  const existingRecord = await dbFirst(db,"SELECT id FROM payroll_historical_settlements WHERE salon_id = ? AND operation_id = ?",[salonId,operationId]);
  if (existingProof || existingRecord) throw new AppError(409,"core_api:reconciliation_required");
  const actorInfo = {
    uid:actorUid, email:ctx.identity?.claims?.email || ctx.user?.email || "",
    name:ctx.user?.display_name || ctx.identity?.claims?.name || "",
    role:ctx.role,userId,ip:ctx.requestMeta?.ip || "",
    userAgent:ctx.requestMeta?.userAgent || "",employeeId:ctx.employeeId || "",
  };
  const options = {externalAttendanceDb:env.ATTENDANCE_DB || null,settlementExecution:execution};
  const data = kind === "void"
    ? await voidPayrollHistoricalSettlement(db,salonId,targetId,body,actorInfo,options)
    : await recordPayrollHistoricalSettlement(db,salonId,body,actorInfo,options);
  const completed = await dbFirst(db,"SELECT state, request_fingerprint AS fingerprint, execution_token, response_status, response_body FROM core_idempotency_operations WHERE salon_id = ? AND operation_id = ?",[salonId,operationId]);
  if (!completed || completed.state !== "completed" || completed.fingerprint !== fingerprint || completed.execution_token !== executionToken) {
    throw new AppError(409,"core_api:reconciliation_required");
  }
  const verified = await readVerifiedPayrollSettlement(db,execution,{action:"replay",status:completed.response_status,responseBody:completed.response_body},kind,targetId);
  return jsonResponse(request,env,200,{ok:true,data:{...data,settlement:verified.settlement,replayed:false}});
}

function assertEmployeeRequestCreationIdempotency(request, body) {
  const camelCaseKey = cleanText(body.idempotencyKey);
  const snakeCaseKey = cleanText(body.idempotency_key);
  if (camelCaseKey && snakeCaseKey && camelCaseKey !== snakeCaseKey) {
    throw new AppError(400, "core_api:invalid_idempotency_key");
  }

  const bodyKey = camelCaseKey || snakeCaseKey;
  if (!request.headers.has("Idempotency-Key")) return;

  const headerKey = normalizeOperationId(
    request.headers.get("Idempotency-Key")
  );
  if (!headerKey || !bodyKey || headerKey !== bodyKey) {
    throw new AppError(400, "core_api:invalid_idempotency_key");
  }
}

export async function handleRequest(request, env, markReplay = () => {}) {
  const incomingUrl = new URL(request.url);
  if (
    incomingUrl.pathname === "/api/core/packages" ||
    incomingUrl.pathname.startsWith("/api/core/packages/") ||
    incomingUrl.pathname === "/api/packages" ||
    incomingUrl.pathname.startsWith("/api/packages/")
  ) {
    const rewrittenUrl = new URL(incomingUrl);
    if (rewrittenUrl.pathname.startsWith("/api/core/packages")) {
      rewrittenUrl.pathname = rewrittenUrl.pathname.replace(/^\/api\/core\/packages/, "/api/packages");
    }
    const forwarded = new Request(rewrittenUrl.toString(), request);
    return handleUnifiedPackagesRequest(forwarded, {
      ...env,
      PACKAGES_DB: env.CORE_DB,
      PACKAGES_UNIFIED_CORE: "true",
    }, markReplay);
  }

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders(request, env),
    });
  }

  const url = new URL(request.url);
  const route = match(url, request.method);
  if (!route) throw new AppError(404, "core_api:not_found");

  const lifecycleAction = bookingLifecycleAction(route, request.method);
  const bookingFingerprintRequest = lifecycleAction && request.headers.has("Idempotency-Key") ? request.clone() : null;
  const paymentFingerprintRequest =
    (route.name === "payments" || (route.name === "refunds" && !route.id)) &&
    request.method === "POST" &&
    request.headers.has("Idempotency-Key")
      ? request.clone()
      : null;

  // PAYROLL_ATOMIC_SETTLEMENT_ACTIVATION_V1
  const atomicSettlementRoute = request.method === "POST" && ["payroll-historical-settlements", "payroll-historical-settlement:void"].includes(route.name);
  const settlementFingerprintRequest = atomicSettlementRoute ? request.clone() : null;

  const rawContentRoute = route.name === "file:content";
  const policyCancellation =
    request.method === "DELETE" &&
    route.name === "hr-employee:attendance-policy" &&
    Boolean(route.policyId);

  const body =
    request.method === "GET" ||
    (request.method === "DELETE" && !policyCancellation) ||
    rawContentRoute
      ? {}
      : await readJson(request);
  const allowGuest = isPublicRoute(route, request.method);
  const ctx = await actor(request, env, body, allowGuest, {
    touchLogin: route.name === "auth:me",
    allowBlockedAccount: route.name === "auth:me",
  });
  ctx.request = request;
  const attendanceBindingTenant = cleanText(env.ATTENDANCE_DB_SALON_ID);
  if (env.ATTENDANCE_DB && attendanceBindingTenant && attendanceBindingTenant !== ctx.salonId) {
    throw new AppError(503, "core_attendance:binding_tenant_mismatch");
  }

  if (bookingFingerprintRequest) {
    return handleAtomicBooking(bookingFingerprintRequest, env, ctx, route, body, lifecycleAction, markReplay);
  }

  if (
    route.name === "payments" &&
    request.method === "POST"
  ) {
    const rawPaymentOperationId = cleanText(
      request.headers.get("Idempotency-Key")
    );

    if (request.headers.has("Idempotency-Key")) {
      const paymentOperationId =
        normalizeOperationId(rawPaymentOperationId);

      if (!paymentOperationId) {
        throw new AppError(
          400,
          "core_api:invalid_idempotency_key"
        );
      }

      return handleAuthorizedAtomicPayment(
        paymentFingerprintRequest,
        env,
        ctx,
        body,
        paymentOperationId,
        markReplay
      );
    }
  }
  if (
    route.name === "refunds" && !route.id &&
    request.method === "POST"
  ) {
    const rawRefundOperationId = cleanText(
      request.headers.get("Idempotency-Key")
    );

    if (request.headers.has("Idempotency-Key")) {
      const refundOperationId =
        normalizeOperationId(rawRefundOperationId);

      if (!refundOperationId) {
        throw new AppError(
          400,
          "core_api:invalid_idempotency_key"
        );
      }

      return handleAuthorizedAtomicRefund(
        paymentFingerprintRequest,
        env,
        ctx,
        body,
        refundOperationId,
        markReplay
      );
    }
  }
  if (route.name === "public:employee-avatar") {
    const profile = await getHrEmployeeAvatarProfile(ctx.coreDb, ctx.salonId, route.id);
    const avatarFileId = cleanText(profile.avatar_file_id);

    if (
      cleanText(profile.status).toLowerCase() !== "active" ||
      !avatarFileId
    ) {
      throw new AppError(404, "employee_avatar:not_found");
    }

    let profileIsPublic =
      Number(profile.show_on_about) === 1;

    if (!profileIsPublic) {
      try {
        const staff = await getStaff(ctx.coreDb, ctx.salonId, route.id);
        profileIsPublic = staffIsPubliclyBookable(staff);
      } catch (error) {
        if (!(error instanceof AppError) || error.status !== 404) {
          throw error;
        }
      }
    }

    if (!profileIsPublic) {
      throw new AppError(404, "employee_avatar:not_found");
    }

    const metadata = await getFileMetadata(
      ctx.coreDb,
      ctx.salonId,
      avatarFileId
    );

    const validAvatar =
      cleanText(metadata.id) === avatarFileId &&
      cleanText(metadata.employee_id) === cleanText(profile.id) &&
      cleanText(metadata.category) === "employee_profile_avatar" &&
      cleanText(metadata.status).toLowerCase() === "active" &&
      cleanText(metadata.content_type).toLowerCase().startsWith("image/");

    if (!validAvatar) {
      throw new AppError(404, "employee_avatar:not_found");
    }

    const response = await getFileContentFromMetadata(
      metadata,
      env
    );

    if (!(response instanceof Response)) {
      throw new AppError(404, "employee_avatar:not_found");
    }

    const headers = new Headers(response.headers);
    headers.set("Content-Disposition", "inline");
    headers.set(
      "Cache-Control",
      "public, max-age=300, stale-while-revalidate=86400"
    );

    for (const [key, value] of Object.entries(corsHeaders(request, env))) {
      headers.set(key, value);
    }

    return new Response(response.body, {
      status: response.status,
      headers,
    });
  }

  if (rawContentRoute) {
    const fileMetadata = await assertFileAccess(ctx, route.id, request.method === "PUT");
    const response = request.method === "PUT"
      ? await putFileContent(ctx.coreDb, ctx.salonId, route.id, request, env, {
          maxBytes: cleanText(fileMetadata.category) === "employee_request" ? 10 * 1024 * 1024 : 0,
        })
      : await getFileContent(ctx.coreDb, ctx.salonId, route.id, env);
    if (response instanceof Response) {
      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries(corsHeaders(request, env))) headers.set(key, value);
      return new Response(response.body, { status: response.status, headers });
    }
    return jsonResponse(request, env, 200, { ok: true, data: response });
  }
  let dispatchBody = body;

  if (
    [
      "inventory:consumption-confirm",
      "inventory:purchase-order-receive",
      "inventory:transfer",
      "payroll-historical-settlements",
      "payroll-historical-settlement:void",
    ].includes(route.name) &&
    String(request.method || "").toUpperCase() === "POST"
  ) {
    const rawHeaderOperationId = cleanText(
      request.headers.get("Idempotency-Key")
    );

    const headerOperationId = rawHeaderOperationId
      ? normalizeOperationId(rawHeaderOperationId)
      : "";

    const bodyOperationId = cleanText(
      body?.operationId ?? body?.operation_id
    );

    const normalizedBodyOperationId = bodyOperationId
      ? normalizeOperationId(bodyOperationId)
      : "";

    if (
      headerOperationId &&
      bodyOperationId &&
      headerOperationId !== normalizedBodyOperationId
    ) {
      throw new AppError(
        400,
        ["payroll-historical-settlements", "payroll-historical-settlement:void"].includes(route.name)
          ? "core_payroll:historical_settlement_operation_mismatch"
          : "inventory:operation_id_mismatch"
      );
    }

    // PAYROLL_SETTLEMENT_OPERATION_ID_VALIDATION_V2
    if (["payroll-historical-settlements", "payroll-historical-settlement:void"].includes(route.name)) {
      const identifiers = [body?.operationId, body?.operation_id]
        .filter(value => value !== undefined && value !== null);
      if ((rawHeaderOperationId && !headerOperationId) ||
          identifiers.some(value => typeof value !== "string" || !normalizeOperationId(value))) {
        throw new AppError(400, "core_api:invalid_idempotency_key");
      }
      const normalizedIdentifiers = identifiers.map(value => normalizeOperationId(value));
      if (new Set(normalizedIdentifiers).size > 1 ||
          (headerOperationId && normalizedIdentifiers.some(value => value !== headerOperationId))) {
        throw new AppError(400, "core_payroll:historical_settlement_operation_mismatch");
      }
    }

    if (headerOperationId) {
      dispatchBody = {
        ...body,
        operationId: headerOperationId,
      };

      delete dispatchBody.operation_id;
    }
  }

  if (atomicSettlementRoute) {
    requirePermission(ctx, "payroll.manage");
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new AppError(400, "core_api:invalid_idempotency_key");
    const rawHeader = request.headers.get("Idempotency-Key");
    const identifiers = [rawHeader, body.operationId, body.operation_id].filter(value => value != null);
    if (!identifiers.length || identifiers.some(value => typeof value !== "string" || !normalizeOperationId(value))) throw new AppError(400, "core_api:invalid_idempotency_key");
    const normalizedIds = identifiers.map(value => normalizeOperationId(value));
    if (new Set(normalizedIds).size !== 1) throw new AppError(400, "core_payroll:historical_settlement_operation_mismatch");
    const operationId = normalizedIds[0];
    const settlementBody = {...dispatchBody, operationId};
    delete settlementBody.operation_id;
    return handleAuthorizedAtomicPayrollSettlement(settlementFingerprintRequest, env, ctx, route, settlementBody, operationId, markReplay);
  }

  const result = await dispatch(
    ctx,
    route,
    request.method,
    dispatchBody,
    Object.fromEntries(url.searchParams.entries()),
    env
  );

  // Keep this read-only projection out of approval snapshots and write inputs.
  const projectedData = route.name === "payroll-entries" || route.name === "payroll-preview" ||
    route.name.startsWith("payroll-entry:")
    ? await withPayrollDeferralEvidence(ctx.coreDb, ctx.salonId, result)
    : result;
  const data = route.name === "payroll-entries" || route.name === "payroll-preview" || route.name.startsWith("payroll-entry:") ? withPayrollAccrualProjection(projectedData, ctx.salonId) : projectedData;
  const {pendingReconciliations}=await import('../../src/helpers/hr/reconciliationStatus.js');
  return jsonResponse(request, env, pendingReconciliations(data).length ? 202 : 200, { ok: true, data });
}

// CORE_REQUEST_OBSERVABILITY_V1
function normalizeRequestId(value) {
  const requestId = cleanText(value);

  if (
    requestId &&
    requestId.length <= 128 &&
    /^[A-Za-z0-9._:-]+$/.test(requestId)
  ) {
    return requestId;
  }

  return crypto.randomUUID();
}

function requestWithTraceHeaders(
  request,
  requestId
) {
  const headers = new Headers(request.headers);
  headers.set("X-Request-Id", requestId);

  return new Request(request, { headers });
}

function responseWithRequestId(
  response,
  requestId
) {
  const headers = new Headers(response.headers);
  headers.set("X-Request-Id", requestId);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function structuredRequestLog(fields) {
  console.log(
    JSON.stringify({
      event: "core_request_completed",
      ...fields,
    })
  );
}

function observeScheduledTask(task, promise) {
  const startedAt = Date.now();

  return Promise.resolve(promise).then(
    () => {
      console.log(JSON.stringify({
        event: "core_scheduled_task_completed",
        task,
        durationMs: Date.now() - startedAt,
        ok: true,
      }));
    },
    error => {
      console.error(JSON.stringify({
        event: "core_scheduled_task_completed",
        task,
        durationMs: Date.now() - startedAt,
        ok: false,
        errorType: String(error?.name || "Error").slice(0, 80),
      }));

      throw error;
    }
  );
}
export default {
  async fetch(request, env, executionCtx) {
    // The combined Core deployment may also serve the read-only attendance dashboard.
    // Reuse the attendance worker's authentication, permissions and tenant fence.
    if ([
          "/attendance/admin/dashboard",
          "/attendance/records",
          "/attendance/work-zones",
          "/attendance/monthly-summaries"
        ].includes(new URL(request.url).pathname) &&
        ["GET", "OPTIONS"].includes(request.method) &&
        cleanText(env.SALON_ID) &&
        cleanText(env.FIREBASE_PROJECT_ID) &&
        cleanText(env.ATTENDANCE_DB_SALON_ID) === cleanText(env.SALON_ID) &&
        env.CORE_DB && env.ATTENDANCE_DB) {
      const { default: attendanceWorker } = await import('../malikat-attendance-worker.js');
      return attendanceWorker.fetch(request, env);
    }
    const startedAt = Date.now();
    const requestId = normalizeRequestId(
      request.headers.get("X-Request-Id")
    );
    const rawOperationId = cleanText(
      request.headers.get("Idempotency-Key")
    );
    const operationId =
      rawOperationId
        ? normalizeOperationId(rawOperationId)
        : "";
    const tracedRequest = requestWithTraceHeaders(
      request,
      requestId
    );
    const method = String(
      tracedRequest.method || "GET"
    ).toUpperCase();
    const url = new URL(tracedRequest.url);
    // IDEMPOTENCY_CONFIGURED_TENANT_FENCE_V1
    // The generic replay ledger is only active when the Worker deployment
    // provides an explicit tenant authority. Never collapse an unconfigured
    // compatibility request into the shared "main" ledger namespace.
    const tenantId =
      cleanText(env.SALON_ID);

    let response;
    let fingerprint = "";
    const executionToken = crypto.randomUUID();
    let idempotencyActive = false;
    let replayed = false;
    let packageActor = null;

    try {
      const route = match(url, method);
      const lifecycleAction = route && bookingLifecycleAction(route, method);

      if (
        rawOperationId &&
        !operationId &&
        !usesEmployeeRequestDomainIdempotency(tracedRequest)
      ) {
        throw new AppError(
          400,
          "core_api:invalid_idempotency_key"
        );
      }

      if (
        tenantId &&
        !lifecycleAction &&
        !(method === "POST" && ["payroll-historical-settlements", "payroll-historical-settlement:void"].includes(route?.name)) &&
        (!route || !isPublicRoute(route, method)) &&
        !(method === "POST" && ["/api/core/payments", "/api/core/refunds"].includes(url.pathname)) &&
        !(method === "POST" &&
          /^\/api\/(?:core\/)?packages\/purchase\/*$/.test(url.pathname)) &&
        shouldUseIdempotency(
          tracedRequest,
          operationId
        )
      ) {
        packageActor = await authorizePackageReplay(tracedRequest, env);
        const genericBody = route && method !== "DELETE" ? await readJson(tracedRequest.clone()) : {};
        const genericActor = route && !packageActor ? await actor(tracedRequest, env, genericBody, false) : null;
        if (genericActor && genericActor.salonId !== tenantId) {
          throw new AppError(403, "core_api:execution_tenant_conflict");
        }
        const scopedActor = packageActor || (genericActor && {
          salonId: genericActor.salonId, actorUid: genericActor.identity.uid, userId: genericActor.user.id,
        });

        fingerprint =
          await requestFingerprint(
            tracedRequest,
            scopedActor ? JSON.stringify(scopedActor) : undefined
          );

        const gate =
          await beginIdempotentOperation(
            requireDb(env),
            packageActor?.salonId ?? tenantId,
            operationId,
            fingerprint,
            requestId, executionToken
          );

        if (gate.action === "conflict") {
          throw new AppError(
            409,
            "core_api:idempotency_key_reused"
          );
        }

        if (gate.action === "in_progress") {
          throw new AppError(
            409,
            "core_api:idempotency_in_progress"
          );
        }

        if (gate.action === "replay") {
          // Generic records lack the route-specific live authorization and durable domain proof.
          if (!packageActor) throw new AppError(409, "core_api:reconciliation_required");

          let payload;

          try {
            payload = JSON.parse(
              gate.responseBody
            );
          } catch {
            payload = {
              ok: false,
              error:
                "core_api:idempotency_replay_invalid",
            };
          }

          replayed = payload?.ok === true && gate.status < 300;
          response = jsonResponse(
            tracedRequest,
            env,
            gate.status,
            payload
          );
        } else {
          idempotencyActive = true;
        }
      }

      if (!response) {
        try {
          response =
            await handleRequest(
              tracedRequest,
              env,
              () => { replayed = true; }
            );
        } catch (error) {
          const normalized =
            normalizeError(error);

          response = jsonResponse(
            tracedRequest,
            env,
            normalized.status,
            {
              ok: false,
              error: normalized.code,
              message: normalized.message,
              ...(normalized.details !== undefined
                ? {
                    details:
                      normalized.details,
                  }
                : {}),
            }
          );
        }
      }

      if (
        idempotencyActive &&
        operationId &&
        fingerprint
      ) {
        const replayTenant = packageActor?.salonId ?? tenantId;
        if (response.status === 401) {
          await abandonIdempotentOperation(
            requireDb(env),
            replayTenant,
            operationId,
            fingerprint, executionToken
          );
        } else if (packageActor && response.status >= 400) {
          await abandonIdempotentOperation(
            requireDb(env),
            replayTenant,
            operationId,
            fingerprint, executionToken
          );
        } else {
          const contentType =
            cleanText(
              response.headers.get(
                "Content-Type"
              )
            ).toLowerCase();

          if (
            contentType.includes(
              "application/json"
            )
          ) {
            await completeIdempotentOperation(
              requireDb(env),
              replayTenant,
              operationId,
              fingerprint,
              requestId,
              response.status,
              await response.clone().text(), executionToken
            );
          }
        }
      }
    } catch (error) {
      const normalized =
        normalizeError(error);

      response = jsonResponse(
        tracedRequest,
        env,
        normalized.status,
        {
          ok: false,
          error: normalized.code,
          message: normalized.message,
          ...(normalized.details !== undefined
            ? {
                details:
                  normalized.details,
              }
            : {}),
        }
      );
    }

    const finalResponse =
      responseWithRequestId(
        response,
        requestId
      );

    structuredRequestLog({
      requestId,
      operationId: operationId || null,
      tenantId,
      method,
      path: url.pathname,
      status: finalResponse.status,
      durationMs:
        Date.now() - startedAt,
      replayed,
    });

    if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      executionCtx?.waitUntil(
        flushEmployeeWebPushOutbox(
          requireDb(env),
          tenantId || "main",
          env
        ).catch((error) => {
          console.warn("employee_web_push_flush_failed", {
            message: cleanText(error?.message || error?.name || "push_flush_failed").slice(0, 200),
          });
        })
      );
    }

    return finalResponse;
  },
  async scheduled(event, env, ctx) {
    const salonId = cleanText(env.SALON_ID) || "main";

    ctx.waitUntil(observeScheduledTask(
      "hr_payroll_recovery",
      import('./repositories/hr-payroll-operations.js')
        .then(({ recoverHrPayrollOperations }) =>
          recoverHrPayrollOperations(env.CORE_DB, {
            externalAttendanceDb: env.ATTENDANCE_DB || null,
          })
        )
    ));

    if (event?.cron === "*/5 * * * *") {
      if (cleanText(env.ATTENDANCE_CHECKOUT_REMINDERS_FROM)) {
        ctx.waitUntil(observeScheduledTask(
          "attendance_checkout_reminders",
          import("./repositories/attendance-checkout-reminders.js").then(({ runCheckoutReminders }) =>
            runCheckoutReminders(env.CORE_DB, env.ATTENDANCE_DB, salonId, {
              bindingSalonId: cleanText(env.ATTENDANCE_DB_SALON_ID),
              from: cleanText(env.ATTENDANCE_CHECKOUT_REMINDERS_FROM),
            }))
        ));
      }
      ctx.waitUntil(observeScheduledTask(
        "booking_reconciliation",
        import("./repositories/booking-reconciliation.js").then(({ recoverBookingReconciliation }) =>
          recoverBookingReconciliation(env.CORE_DB, salonId))
      ));
      ctx.waitUntil(observeScheduledTask(
        "weekly_rest_recovery",
        import('./repositories/weekly-rest-recovery.js')
          .then(({ recoverAssignedWeeklyRestWork }) =>
            recoverAssignedWeeklyRestWork(
              env.CORE_DB,
              salonId,
              env.ATTENDANCE_DB || null,
              {
                fromDate: env.WEEKLY_REST_RECOVERY_FROM_DATE,
              }
            )
          )
      ));
      ctx.waitUntil(Promise.all([
        observeScheduledTask(
          "attendance_window_check",
          markClosedCheckInWindowsAbsent(env.CORE_DB, env.ATTENDANCE_DB, salonId)
        ),
        observeScheduledTask(
          "employee_push_outbox",
          flushEmployeeWebPushOutbox(env.CORE_DB, salonId, env)
        ).catch(() => null),
      ]));
      return;
    }

    ctx.waitUntil((async () => {
      await Promise.all([
        observeScheduledTask(
          "package_expiry",
          expireClientPackagesD1({ ...env, PACKAGES_DB: env.CORE_DB })
        ),
        observeScheduledTask(
          "cashback_expiry",
          expireCashbackCredits(env.CORE_DB, salonId)
        ),
        observeScheduledTask(
          "overdue_employee_requests",
          notifyOverdueEmployeeRequests(env.CORE_DB, salonId)
        ),
      ]);

      await observeScheduledTask(
        "hourly_employee_push_outbox",
        flushEmployeeWebPushOutbox(env.CORE_DB, salonId, env)
      ).catch(() => null);
    })());
  },
};
