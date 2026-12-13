import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Exercise the actual coordinator with fully isolated service boundaries.
function fixture() {
  const calls = [];
  const accounts = [];
  const services = {
    "firebase/app": { getApps: () => [], initializeApp: () => ({}) },
    "firebase/auth": {
      getAuth: () => ({}), signOut: async () => {}, updateProfile: async () => {},
      createUserWithEmailAndPassword: async () => {
        calls.push("provision");
        return { user: { uid: "isolated-login" } };
      },
    },
    "./firebase": { auth: { currentUser: { uid: "operator" }, app: { options: {} } } },
    "./CoreHrService": { CoreHrService: {
      saveEmployee: async input => { calls.push(input.id); return input; },
    } },
    "./CoreAccountService": { CoreAccountService: {
      list: async () => accounts,
      create: async input => {
        calls.push("account");
        if (calls.filter(value => value === "account").length === 1) throw new Error("interrupted");
        const account = { ...input, id: "account-id" };
        accounts.push(account);
        return account;
      },
      linkEmployee: async () => { calls.push("link"); },
    } },
    "./CoreWorkforceService": { CoreWorkforceService: { createNotification: async () => {} } },
    "../helpers/employeeIdentityId": { normalizeEmployeeIdentityId: value => value },
  };
  const source = readFileSync("src/services/employeeOnboardingCoordinator.ts", "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const api = {};
  new Function("require", "exports", outputText)(key => services[key], api);
  return { api, calls, accounts };
}

test("profile only bypasses login and keeps Core identity", async () => {
  const { api, calls } = fixture();
  await api.saveEmployeeWithOnboarding({ id: "core-only" });
  assert.deepEqual(calls, ["core-only"]);
});

test("retry after a partial account save reuses only this draft's verified identity", async () => {
  const { api, calls } = fixture();
  const attempt = {};
  const options = { createLogin: true, email: "local@example.invalid", password: api.makeEmployeeTempPassword() };
  const save = id => api.saveEmployeeWithOnboarding({ id }, options, attempt);
  await assert.rejects(save("core-a"), { code: "core_api:write_outcome_unknown" });
  await assert.rejects(save("core-b"), /reconciliation_required/);
  await save("core-a");
  assert.deepEqual(calls, ["provision", "core-a", "account", "core-a", "account", "link"]);
});

test("an existing login owned by another employee cannot be reassigned", async () => {
  const { api, calls, accounts } = fixture();
  const email = "linked@example.invalid";
  accounts.push({ email, status: "active", firebaseUid: "existing", employeeLink: { employeeId: "other" } });
  await assert.rejects(api.saveEmployeeWithOnboarding({ id: "new" }, {
    createLogin: true, email, password: api.makeEmployeeTempPassword(),
  }));
  assert.deepEqual(calls, []);
});

test("ambiguous or non-active accounts cannot be linked during provisioning", async () => {
  for (const status of ["pending", "deleted", "disabled", "active"]) {
    const { api, calls, accounts } = fixture();
    const email = "local@example.invalid";
    accounts.push({ email, status, firebaseUid: "existing" });
    if (status === "active") accounts.push({ email, status, firebaseUid: "other" });
    await assert.rejects(api.saveEmployeeWithOnboarding({ id: "new" }, {
      createLogin: true, email, password: api.makeEmployeeTempPassword(),
    }));
    assert.deepEqual(calls, []);
  }
});
