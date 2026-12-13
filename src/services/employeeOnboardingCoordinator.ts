import { initializeApp, getApps } from "firebase/app";
import {
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  signOut,
  updateProfile,
  type Auth,
  type User,
} from "firebase/auth";

import { auth } from "./firebase";
import { CoreAccountService } from "./CoreAccountService";
import { CoreHrService } from "./CoreHrService";
import { CoreWorkforceService } from "./CoreWorkforceService";
import { normalizeEmployeeIdentityId } from "../helpers/employeeIdentityId";

export type EmployeeOnboardingRole =
  | "staff"
  | "reception"
  | "hr"
  | "accountant"
  | "admin";

export type PendingEmployeeOnboarding = {
  createLogin: boolean;
  displayName: string;
  email: string;
  phone: string;
  role: EmployeeOnboardingRole;
  password: string;
};

function cleanText(value: unknown) {
  return String(value || "").trim();
}

function normalizedEmail(value: unknown) {
  return cleanText(value).toLowerCase();
}

export function makeEmployeeTempPassword() {
  return `Hr${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}!`;
}

function getSecondaryAuth() {
  const options = (auth as any)?.app?.options;
  if (!options) throw new Error("تعذر تجهيز جلسة إنشاء حساب الدخول.");

  const name = "hr-unified-onboarding-auth-app";
  const app = getApps().find((item) => item.name === name) || initializeApp(options, name);
  return getAuth(app);
}

async function waitForPrimaryFirebaseSession(timeoutMs = 5000) {
  if (auth.currentUser) return auth.currentUser;

  return new Promise<User>((resolve, reject) => {
    let unsubscribe = () => {};
    const timer = window.setTimeout(() => {
      unsubscribe();
      reject(new Error("جلسة تسجيل الدخول غير جاهزة. سجل الخروج ثم ادخل من جديد."));
    }, timeoutMs);

    unsubscribe = onAuthStateChanged(
      auth,
      (user) => {
        if (!user) return;
        window.clearTimeout(timer);
        unsubscribe();
        resolve(user);
      },
      () => {
        window.clearTimeout(timer);
        unsubscribe();
        reject(new Error("تعذر التحقق من جلسة تسجيل الدخول."));
      },
    );
  });
}

async function findCoreAccountByEmail(email: string) {
  const normalized = normalizedEmail(email);
  if (!normalized) return null;
  const accounts = await CoreAccountService.list(false, "internal");
  const matches = accounts.filter(account => normalizedEmail(account.email) === normalized);
  if (matches.length > 1) throw new Error("employee_account_identity_conflict");
  return matches[0] || null;
}

function friendlyProvisioningError(error: unknown) {
  const code = cleanText((error as any)?.code).toLowerCase();
  const raw = cleanText((error as any)?.message)
    .replace(/^FirebaseError:\s*/i, "")
    .replace(/^FunctionsError:\s*/i, "");

  if (code.includes("email-already-in-use") || raw.includes("email-already-in-use")) {
    return new Error("هذا البريد مرتبط بحساب دخول موجود مسبقًا.");
  }
  if (code.includes("invalid-email") || raw.includes("invalid-email")) {
    return new Error("صيغة البريد الإلكتروني غير صحيحة.");
  }
  if (code.includes("weak-password") || raw.includes("weak-password")) {
    return new Error("كلمة المرور المؤقتة ضعيفة. استخدم 6 أحرف على الأقل.");
  }
  if (code.includes("network-request-failed") || raw.includes("network-request-failed")) {
    return new Error("تعذر الاتصال بخدمة تسجيل الدخول. تحقق من الاتصال ثم حاول مرة أخرى.");
  }
  if (raw) return new Error(raw);
  return new Error("تعذر إنشاء الموظفة وحساب الدخول.");
}

// A draft-scoped receipt survives retries, never a password, token or Firebase session.
const provisioned = new WeakMap<object, {
  actor: string; employeeId: string; email: string; uid: string;
}>();

export async function saveEmployeeWithOnboarding(
  input: Record<string, unknown>,
  onboarding?: PendingEmployeeOnboarding,
  attempt: object = {},
) {
  const originalSaveEmployee = CoreHrService.saveEmployee.bind(CoreHrService);
  const employeeInput = input;

  const receipt = provisioned.get(attempt);
  if (!onboarding?.createLogin) {
    if (receipt) throw new Error("employee_account_reconciliation_required");
    return originalSaveEmployee(employeeInput);
  }

  if (!onboarding.email || !onboarding.email.includes("@")) {
    throw new Error("البريد الإلكتروني الصحيح مطلوب لإنشاء حساب الدخول.");
  }
  if (!onboarding.password || onboarding.password.length < 6) {
    throw new Error("كلمة المرور المؤقتة يجب أن تكون 6 أحرف على الأقل.");
  }

  const actor = await waitForPrimaryFirebaseSession();

  const requestedEmployeeId = normalizeEmployeeIdentityId(input.id || input.employeeId);
  if (!requestedEmployeeId) throw new Error("employee_identity_required");
  const email = normalizedEmail(onboarding.email);
  if (receipt && (receipt.actor !== actor.uid || receipt.employeeId !== requestedEmployeeId || receipt.email !== email)) {
    throw new Error("employee_account_reconciliation_required");
  }
  const existingCoreAccount = await findCoreAccountByEmail(email);
  if (auth.currentUser?.uid !== actor.uid) throw new Error("employee_session_changed");

  // A retry can legitimately arrive here after the previous attempt already
  // created/linked the account but the outer Employee Master verification
  // failed later. Reuse only when the account is unlinked or already points
  // to this exact canonical employee id. Never hijack another employee's
  // account merely because the email matches.
  if (existingCoreAccount) {
    const existingLinkedEmployeeId = normalizeEmployeeIdentityId(
      existingCoreAccount.employeeLink?.employeeId,
    );
    const existingFirebaseUid = cleanText(
      existingCoreAccount.firebaseUid || existingCoreAccount.uid,
    );

    if (existingCoreAccount.status !== "active") {
      throw new Error("يوجد حساب غير نشط بنفس البريد. فعّل الحساب أو راجعه قبل ربطه بملف الموظفة.");
    }

    if (
      existingLinkedEmployeeId &&
      requestedEmployeeId &&
      existingLinkedEmployeeId !== requestedEmployeeId
    ) {
      throw new Error("يوجد حساب في النظام بنفس البريد وهو مرتبط بملف موظفة آخر. استخدم بريدًا آخر أو راجع الربط الحالي.");
    }

    if (receipt && receipt.uid !== existingFirebaseUid) throw new Error("employee_account_identity_conflict");
    if (!existingFirebaseUid) {
      throw new Error("يوجد حساب في النظام بنفس البريد لكنه لا يملك هوية دخول صالحة للربط. راجع الحساب من إدارة الحسابات.");
    }

    const employeeId = requestedEmployeeId;

    try {
      const employee = await originalSaveEmployee({
        ...employeeInput,
        id: employeeId,
        employeeId,
        firebaseUid: existingFirebaseUid,
        status: cleanText(input.status) || "active",
        employmentStatus: cleanText(input.employmentStatus) || "active",
        employmentSource: cleanText(input.employmentSource) || "salon",
        includeInEmployeeManagement: input.includeInEmployeeManagement ?? true,
      });
      const savedEmployeeId =
        normalizeEmployeeIdentityId((employee as any)?.id) || employeeId;

      // Always rewrite the link through the canonical id. This is intentional:
      // older partial attempts may have persisted a percent-encoded employee
      // id even though it resolves to the same employee. Re-linking converges
      // the stored relation instead of leaving a latent %D8/%25D8 identity.
      await CoreAccountService.linkEmployee(existingCoreAccount.id, savedEmployeeId).catch(error => {
        throw Object.assign(friendlyProvisioningError(error), { code: "core_api:write_outcome_unknown" });
      });

      await CoreWorkforceService.createNotification({
        targetUid: existingFirebaseUid,
        targetEmployeeId: savedEmployeeId,
        type: "system",
        title: existingLinkedEmployeeId
          ? "تم تأكيد ربط حساب الموظفة"
          : "تم ربط حساب الموظفة",
        body: "تم ربط حساب الدخول بملفك الوظيفي.",
        route: "/employee/overview",
      }).catch(() => {});

      return employee;
    } catch (error) {
      if ((error as any)?.code === "core_api:write_outcome_unknown") throw error;
      throw friendlyProvisioningError(error);
    }
  }

  let secondary: Auth | null = null;
  let firebaseUid = receipt?.uid || "";

  let savedEmployeeId = "";

  try {
    if (!firebaseUid) {
      secondary = getSecondaryAuth();
      await signOut(secondary);
      const { user } = await createUserWithEmailAndPassword(secondary, email, onboarding.password);
      firebaseUid = user.uid;
      provisioned.set(attempt, { actor: actor.uid, employeeId: requestedEmployeeId, email, uid: firebaseUid });
      await updateProfile(user, {
        displayName: onboarding.displayName || cleanText(input.name),
      }).catch(() => {});
    }
    if (auth.currentUser?.uid !== actor.uid) throw new Error("employee_session_changed");
    const employeeId = requestedEmployeeId;

    const employee = await originalSaveEmployee({
      ...employeeInput,
      id: employeeId,
      employeeId,
      firebaseUid,
      status: cleanText(input.status) || "active",
      employmentStatus: cleanText(input.employmentStatus) || "active",
      employmentSource: cleanText(input.employmentSource) || "salon",
      includeInEmployeeManagement: input.includeInEmployeeManagement ?? true,
    });
    savedEmployeeId = normalizeEmployeeIdentityId((employee as any)?.id) || employeeId;

    const account = await CoreAccountService.create({
      firebaseUid,
      displayName: onboarding.displayName || cleanText(input.name),
      email: onboarding.email,
      phone: onboarding.phone || undefined,
      role: onboarding.role,
      status: "active",
    });

    await CoreAccountService.linkEmployee(account.id, savedEmployeeId);

    await CoreWorkforceService.createNotification({
      targetUid: firebaseUid,
      targetEmployeeId: savedEmployeeId,
      type: "system",
      title: "تم إنشاء حساب الموظفة",
      body: "تم إنشاء حساب الدخول وربطه بملفك الوظيفي.",
      route: "/employee/overview",
    }).catch(() => {});

    return employee;
  } catch (error) {
    // The account or link may already be committed after a lost response.
    // Never compensate by deleting identity data or changing employment.
    if (savedEmployeeId || firebaseUid) {
      throw Object.assign(friendlyProvisioningError(error), {
        code: "core_api:write_outcome_unknown",
      });
    }
    throw friendlyProvisioningError(error);
  } finally {
    if (secondary) await signOut(secondary).catch(() => {});
  }
}
