import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync("src/services/employeeOnboardingDraft.ts", "utf8");
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function reload(store) {
  const api = {};
  const sessionStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key),
  };
  new Function("window", "exports", code)({ sessionStorage }, api);
  return api;
}

for (const applicationId of ["", "candidate"]) {
  test("fresh module restores only allowlisted fields for " + (applicationId || "manual creation"), () => {
    const store = new Map();
    const employeeId = crypto.randomUUID();
    const input = {
      applicationId, employeeId, displayName: "موظفة تجريبية", bio: "وصف تجريبي",
      phone: "123", email: "local@example.invalid", role: "staff", createLogin: false,
      source: applicationId ? "recruitment" : "manual",
    };
    reload(store).writeEmployeeOnboardingDraft({ ...input, password: crypto.randomUUID(), payroll: 1 }, "actor");
    const after = reload(store);
    assert.deepEqual(after.readEmployeeOnboardingDraft(applicationId, "actor"), input);
    assert.equal(after.readEmployeeOnboardingDraft(applicationId, "different"), null);
    assert.equal(after.readEmployeeOnboardingDraft("another", "actor"), null);
    assert.doesNotMatch([...store.values()][0], /password|payroll/);
    after.clearEmployeeOnboardingDraft(applicationId, "actor", crypto.randomUUID());
    assert.equal(store.size, 1);
    after.clearEmployeeOnboardingDraft(applicationId, "actor", employeeId);
    assert.equal(store.size, 0);
  });
}

test("storage errors are surfaced without losing a previous draft", () => {
  const store = new Map();
  reload(store).writeEmployeeOnboardingDraft({ applicationId: "", displayName: "before" }, "actor");
  store.set = () => { throw new Error("quota"); };
  assert.throws(() => reload(store).writeEmployeeOnboardingDraft({ applicationId: "", displayName: "after" }, "actor"), /quota/);
  assert.equal(reload(store).readEmployeeOnboardingDraft("", "actor").displayName, "before");
});
