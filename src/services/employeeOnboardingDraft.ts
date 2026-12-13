import type { EmployeeOnboardingRole } from "./employeeOnboardingCoordinator";

const EMPLOYEE_ONBOARDING_DRAFT_KEY = "malikat.hr.employeeOnboardingDraft";

export type EmployeeOnboardingDraft = {
  applicationId: string;
  displayName: string;
  email: string;
  phone: string;
  role: EmployeeOnboardingRole;
  bio: string;
  source: "recruitment" | "manual";
  createLogin?: boolean;
  employeeId?: string;
};

function cleanText(value: unknown) {
  return String(value || "").trim();
}

function normalizeRole(value: unknown): EmployeeOnboardingRole {
  const role = cleanText(value).toLowerCase();
  if (role === "reception" || role === "hr" || role === "accountant" || role === "admin") {
    return role;
  }
  return "staff";
}


function draftKey(actor: string, applicationId: string) {
  if (!cleanText(actor)) throw new Error("employee_draft_session_required");
  return EMPLOYEE_ONBOARDING_DRAFT_KEY + ".v2." + JSON.stringify([actor, applicationId]);
}

// Explicit allowlist. Never persist passwords, authentication state or payroll fields.
function normalizeDraft(value: Partial<EmployeeOnboardingDraft>): EmployeeOnboardingDraft {
  const applicationId = cleanText(value.applicationId);
  const id = cleanText(value.employeeId);
  return {
    applicationId,
    displayName: cleanText(value.displayName),
    email: cleanText(value.email).toLowerCase(),
    phone: cleanText(value.phone),
    role: normalizeRole(value.role),
    bio: cleanText(value.bio),
    source: applicationId ? "recruitment" : "manual",
    createLogin: typeof value.createLogin === "boolean" ? value.createLogin : undefined,
    employeeId: /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id) ? id : undefined,
  };
}

export function writeEmployeeOnboardingDraft(input: EmployeeOnboardingDraft, actor: string) {
  const draft = normalizeDraft(input);
  window.sessionStorage.setItem(draftKey(actor, draft.applicationId), JSON.stringify(draft));
}

export function readEmployeeOnboardingDraft(applicationId: string, actor: string) {
  try {
    const raw = window.sessionStorage.getItem(draftKey(actor, applicationId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.applicationId !== applicationId ||
        parsed.source !== (applicationId ? "recruitment" : "manual")) return null;
    return normalizeDraft(parsed);
  } catch {
    return null;
  }
}

export function clearEmployeeOnboardingDraft(applicationId: string, actor: string, employeeId: string) {
  if (employeeId && readEmployeeOnboardingDraft(applicationId, actor)?.employeeId === employeeId) {
    window.sessionStorage.removeItem(draftKey(actor, applicationId));
  }
}
