import assert from "node:assert/strict";
import test from "node:test";

const sensitiveMessages = [
  "SELECT * FROM employee_employment; DROP TABLE employee_employment;",
  "D1_ERROR: SQLITE_CONSTRAINT: internal database failure",
  "Error: failure\n    at execute (F:\\internal\\worker\\index.js:55:9)",
  "F:\\internal\\workers\\core\\repositories\\employee-requests.js",
  "password=fake-secret-value",
  "Bearer fake-api-token-value",
  "Authorization: Bearer fake-authorization-value",
  "معلومة داخلية سرية: بيانات حساب وهمي وكلمة مرور تجريبية",
];

test("coreApiClient and employeeRequests expose only approved user-facing messages", async (t) => {
  const firebaseUrl = new URL("../src/services/firebase.ts", import.meta.url).href;
  const reconciliationUrl = new URL("../src/helpers/hr/reconciliationStatus.js", import.meta.url).href;
  const configUrl = new URL("../src/config/dataSourceFlags.ts", import.meta.url).href;

  t.mock.module(firebaseUrl, {
    namedExports: {
      auth: { currentUser: null },
      getAuthSessionGeneration: () => 0,
    },
  });
  t.mock.module(reconciliationUrl, {
    namedExports: {
      pendingResponseReconciliations: () => [],
      confirmedResponseReconciliations: () => [],
    },
  });
  t.mock.module(configUrl, {
    namedExports: {
      requireCoreWorkerUrl: () => "https://local-test.invalid",
    },
  });

  const [{ CoreApiError, coreApiRequest }, employeeRequests, messages] = await Promise.all([
    import("../src/services/coreApiClient.ts"),
    import("../src/services/employeeRequests.ts"),
    import("../src/services/coreErrorMessages.ts"),
  ]);
  let nextResponse;
  let fetchCalls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalls += 1;
    return nextResponse();
  });
  t.mock.method(console, "warn", () => {});

  const makeResponse = (status, payload, options = {}) => {
    const response = {
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
    };
    if (options.throwingJsonGetter) {
      Object.defineProperty(response, "json", {
        get() { throw new Error(sensitiveMessages[2]); },
      });
    } else if (options.rejectJson) {
      response.json = async () => { throw new Error(sensitiveMessages[2]); };
    }
    return response;
  };
  const requestError = async (status, payload, options) => {
    nextResponse = () => makeResponse(status, payload, options);
    try {
      await coreApiRequest("/api/test/error");
    } catch (error) {
      assert.ok(error instanceof CoreApiError);
      return error;
    }
    assert.fail("Expected coreApiRequest to reject.");
  };

  await t.test("known codes, unknown codes, status, code, and details", async () => {
    const details = {
      field: "leaveType",
      validation: "missing",
      internalDiagnostic: sensitiveMessages[0],
    };
    const known = await requestError(400, {
      ok: false,
      error: "core_leave:leave_type_required",
      message: sensitiveMessages[0],
      details,
    });
    assert.equal(known.status, 400);
    assert.equal(known.code, "core_leave:leave_type_required");
    assert.equal(known.message, messages.getCoreErrorMessage(known.code));
    assert.equal(known.details, details);
    assert.equal(
      employeeRequests.employeeRequestErrorMessage(known),
      messages.getCoreErrorMessage(known.code)
    );

    const unknown = await requestError(409, {
      ok: false,
      error: "core_unknown:synthetic_code",
      message: sensitiveMessages[1],
      details,
    });
    assert.equal(unknown.status, 409);
    assert.equal(unknown.code, "core_unknown:synthetic_code");
    assert.equal(unknown.message, messages.localizedCoreApiMessage(409, unknown.code, ""));
    assert.equal(unknown.details, details);
    assert.equal(
      employeeRequests.employeeRequestErrorMessage(unknown),
      messages.localizedCoreApiMessage(409, unknown.code, "")
    );
    assert.equal(
      employeeRequests.employeeRequestExecutionErrorLabel(unknown.code),
      "تعذر تنفيذ الطلب."
    );
    for (const secret of sensitiveMessages) {
      assert.equal(known.message.includes(secret), false);
      assert.equal(unknown.message.includes(secret), false);
    }

    const inheritedCode = await requestError(400, {
      ok: false,
      error: "constructor",
      message: sensitiveMessages[7],
    });
    assert.equal(inheritedCode.code, "constructor");
    assert.equal(inheritedCode.message, messages.localizedCoreApiMessage(400, "constructor", ""));
  });

  await t.test("all requested HTTP statuses produce CoreApiError with preserved status and code", async () => {
    const expectedMessages = {
      400: "تعذر تنفيذ الإجراء لأن بعض البيانات غير صحيحة أو ناقصة. راجع الحقول المطلوبة.",
      401: "انتهت جلسة الدخول. سجّل الدخول مرة أخرى.",
      403: "ليست لديك صلاحية لتنفيذ هذه العملية.",
      404: "تعذر تنفيذ الطلب لسبب غير محدد من الخدمة الأساسية.",
      408: "انتهت مهلة الاتصال بالخدمة الأساسية.",
      409: "تعذر تنفيذ الإجراء بسبب تعارض في البيانات. راجع حالة العنصر وحدّثه ثم أعد المحاولة.",
      422: "تعذر تنفيذ الإجراء لأن بعض البيانات غير صحيحة أو ناقصة. راجع الحقول المطلوبة.",
      429: "تعذر تنفيذ الطلب لسبب غير محدد من الخدمة الأساسية.",
      500: "الخدمة الأساسية غير متاحة مؤقتًا.",
      503: "الخدمة الأساسية غير متاحة مؤقتًا.",
    };

    for (const [statusText, expectedMessage] of Object.entries(expectedMessages)) {
      const status = Number(statusText);
      const error = await requestError(status, {
        ok: false,
        error: `core_unknown:http_${status}`,
        message: sensitiveMessages[status % sensitiveMessages.length],
        details: { status },
      });
      assert.equal(error.status, status);
      assert.equal(error.code, `core_unknown:http_${status}`);
      assert.equal(error.message, expectedMessage);
      assert.deepEqual(error.details, { status });
      assert.equal(
        employeeRequests.employeeRequestErrorMessage(error),
        expectedMessage
      );
    }
  });

  await t.test("missing, malformed and accessor-backed payloads use safe status fallbacks", async () => {
    const cases = [
      [400, null],
      [404, undefined],
      [422, "malformed"],
      [400, []],
      [400, { get error() { throw new Error(sensitiveMessages[4]); } }],
      [500, { get message() { throw new Error(sensitiveMessages[5]); } }],
      [503, { get details() { throw new Error(sensitiveMessages[6]); } }],
      [400, new Proxy({}, { getOwnPropertyDescriptor() { throw new Error(sensitiveMessages[7]); } })],
    ];

    for (const [status, payload] of cases) {
      const error = await requestError(status, payload);
      assert.equal(error.status, status);
      assert.equal(error.code, `core_api:http_${status}`);
      assert.equal(error.message, messages.localizedCoreApiMessage(status, error.code, ""));
      assert.equal(error.details, undefined);
      for (const secret of sensitiveMessages) {
        assert.equal(error.message.includes(secret), false);
      }
    }

    const invalidJson = await requestError(400, undefined, { rejectJson: true });
    assert.equal(invalidJson.code, "core_api:http_400");
    assert.equal(invalidJson.message, messages.localizedCoreApiMessage(400, invalidJson.code, ""));

    const throwingJsonGetter = await requestError(503, undefined, { throwingJsonGetter: true });
    assert.equal(throwingJsonGetter.code, "core_api:http_503");
    assert.equal(throwingJsonGetter.message, messages.localizedCoreApiMessage(503, throwingJsonGetter.code, ""));

    for (const payload of [
      { get ok() { throw new Error(sensitiveMessages[0]); } },
      { ok: true, get data() { throw new Error(sensitiveMessages[1]); } },
      new Proxy({}, { getOwnPropertyDescriptor() { throw new Error(sensitiveMessages[2]); } }),
    ]) {
      const error = await requestError(200, payload);
      assert.equal(error.status, 200);
      assert.equal(error.code, "core_api:invalid_response");
      assert.equal(error.message, messages.getCoreErrorMessage("core_api:invalid_response"));
      for (const secret of sensitiveMessages) {
        assert.equal(error.message.includes(secret), false);
      }
    }

    const invalidSuccessJson = await requestError(200, undefined, { rejectJson: true });
    assert.equal(invalidSuccessJson.status, 200);
    assert.equal(invalidSuccessJson.code, "core_api:invalid_response");
    assert.equal(invalidSuccessJson.message, messages.getCoreErrorMessage("core_api:invalid_response"));
  });

  await t.test("employee request helpers reject runtime messages and unsafe codes", () => {
    const fallback = "تعذر إرسال الطلب.";
    const maliciousError = new Error(sensitiveMessages[2]);
    assert.equal(employeeRequests.employeeRequestErrorMessage(maliciousError, fallback), fallback);
    assert.equal(employeeRequests.employeeRequestErrorMessage(null, fallback), fallback);
    assert.equal(employeeRequests.employeeRequestErrorMessage(undefined, fallback), fallback);
    assert.equal(employeeRequests.employeeRequestErrorMessage({}, fallback), fallback);
    assert.equal(employeeRequests.employeeRequestErrorMessage(Object.create({ code: "core_leave:leave_type_required" }), fallback), fallback);
    assert.equal(employeeRequests.employeeRequestErrorMessage({ code: "core_leave:leave_type_required" }, fallback), "يرجى اختيار نوع الإجازة.");
    assert.equal(employeeRequests.employeeRequestErrorMessage({ get code() { throw new Error(sensitiveMessages[3]); } }, fallback), fallback);
    assert.equal(employeeRequests.employeeRequestErrorMessage(new Proxy({}, { getOwnPropertyDescriptor() { throw new Error(sensitiveMessages[4]); } }), fallback), fallback);

    const malformedCoreError = new Proxy(
      new CoreApiError(400, "core_leave:leave_type_required", "safe"),
      { getPrototypeOf() { throw new Error(sensitiveMessages[5]); } }
    );
    assert.equal(employeeRequests.employeeRequestErrorMessage(malformedCoreError, fallback), fallback);
    assert.equal(employeeRequests.employeeRequestExecutionErrorLabel("__proto__"), "تعذر تنفيذ الطلب.");
    assert.equal(employeeRequests.employeeRequestExecutionErrorLabel("core_unknown:fake"), "تعذر تنفيذ الطلب.");

    for (const secret of sensitiveMessages) {
      assert.equal(employeeRequests.employeeRequestErrorMessage(new Error(secret), fallback), fallback);
      assert.equal(employeeRequests.employeeRequestExecutionErrorLabel(secret), "تعذر تنفيذ الطلب.");
    }
  });

  assert.ok(fetchCalls >= 14);
});
