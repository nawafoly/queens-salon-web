import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Run the real catalog mapper, staff resolver, availability cache and slot
// helpers in Node. Replace only the browser's transport and session boundary.
const sources = new URL("../src/", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(sources) && specifier.startsWith(".") && !/\.[a-z]+$/.test(specifier)) {
      return next(specifier + ".ts", context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const mocks = {
      "services/firebase.ts": "export const auth = { currentUser: null }, getAuthSessionGeneration = () => 0;",
      "config/dataSourceFlags.ts": "export const requireCoreWorkerUrl = () => 'test';",
      "services/coreApiClient.ts": "export let coreApiRequest; export const useApi = (fn) => { coreApiRequest = fn; };",
    };
    const source = url.startsWith(sources) && mocks[url.slice(sources.length)];
    return source ? { shortCircuit: true, format: "module", source } : next(url, context);
  },
});
const { useApi } = await import("../src/services/coreApiClient.ts");
const { CoreSettingsService } = await import("../src/services/CoreSettingsService.ts");
const { parseAssistantDate, readAssistantBooking, isPublicAssistantOffer } =
  await import("../src/helpers/bookingAssistant.ts");
const { getSalonDateTimeParts } = await import("../src/helpers/bookingDateUtils.ts");
const { loadAssistantDay, loadAssistantCatalog, loadAssistantOffers, verifyAssistantBooking } =
  await import("../src/services/bookingAssistant.ts");
hooks.deregister();

const date = "2099-06-15";
const suggestion = { serviceId: "color", date, staffId: "a", time: "15:00" };
const service = { id: "color", durationMin: 90 };

function fixture() {
  const calls = [];
  const settings = { slotStepMin: 15, bufferMin: 0 };
  const catalog = [{
    id: "color", name: "صبغة شعر", active: 1, section_id: "hair", category_id: "dye",
    price_halalas: 25000, promo_active: 1, catalog_price_halalas: 30000, duration_minutes: 90,
  }];
  const staff = [{ id: "a", active: 1, show_on_booking: 1, name: "أمل", firebase_uid: "private-uid" }];
  const day = {
    date, staffId: "a", active: true, showOnBooking: true, availableForDate: true, onLeave: false,
    scheduleWindows: [{ startTime: "12:00", endTime: "18:00" }],
    blockedRanges: [], takenTimes: [], lockedTimes: [],
  };
  const offers = [];
  CoreSettingsService.invalidate();
  useApi(async (path, { query, method } = {}) => {
    assert.ok(!method || method === "GET");
    calls.push([path, query]);
    switch (path) {
      case "/api/core/sections": return [{ id: "hair", name: "الشعر", active: 1 }];
      case "/api/core/categories": return [{ id: "dye", name: "الصبغات", active: 1, section_id: "hair" }];
      case "/api/core/services": return catalog;
      case "/api/core/settings/app": return { value: { booking: structuredClone(settings) } };
      case "/api/core/discounts": return offers;
      case "/api/core/staff": return staff;
      case "/api/core/availability":
        if (query.staffId === "failed") throw new Error("offline");
        return structuredClone({ ...day, staffId: query.staffId });
      default: throw new Error("Unexpected request " + path);
    }
  });
  return { calls, settings, catalog, staff, day, offers };
}

test("assistant resolves Riyadh midnight, after tomorrow, weekdays and Arabic numerals", () => {
  const { dateISO } = getSalonDateTimeParts(new Date("2026-12-31T21:05:00Z"));
  assert.equal(dateISO, "2027-01-01");
  for (const text of ["بعد بكرة؟", "بعد بكره", "بعد غد", "day after tomorrow"]) {
    assert.equal(parseAssistantDate(text, dateISO), "2027-01-03");
  }
  assert.equal(parseAssistantDate("الجمعة الجاي", dateISO), "2027-01-08");
  assert.equal(parseAssistantDate("٢٩/٢/٢٠٢٨", dateISO), "2028-02-29");
  assert.equal(parseAssistantDate("۲/۱", "2026-12-31"), "2027-01-02");
  for (const text of ["31/2", "31/12/2026", "2027-02-29", "2030-13-01", "1/5/23"]) {
    assert.equal(parseAssistantDate(text, dateISO), null, text);
  }
});

test("assistant reads the active Core service and the current promotional price once", async () => {
  const { catalog } = fixture();
  for (const change of [{ active: 0 }, { category_id: "hidden" }, { section_id: "missing" },
    { id: "pkg:foo" }, { duration_minutes: 0 }, { price_halalas: null }]) {
    catalog.push({ ...catalog[0], ...change });
  }
  const services = await loadAssistantCatalog();
  assert.equal(services.length, 1);
  assert.equal(services[0].basePrice, 250);
  assert.equal(services[0].durationMin, 90);
});

test("full leave, hidden staff, off days and missing shifts generate no suggestions", async () => {
  for (const state of [{ onLeave: true }, { active: false }, { showOnBooking: false },
    { scheduleWindows: [] }, { availableForDate: false }]) {
    const { day } = fixture();
    Object.assign(day, state);
    assert.deepEqual((await loadAssistantDay(service, date)).choices, []);
  }
});

test("90-minute service must fit before partial leave, with buffer, including off-grid leave", async () => {
  const { day, calls, settings } = fixture();
  day.blockedRanges = [{ startTime: "14:00", endTime: "15:00" }];
  day.takenTimes = ["14:00", "14:15", "14:30", "14:45"];
  const { choices: [result] } = await loadAssistantDay(service, date);
  assert.ok(result.times.includes("12:30"));
  assert.ok(!result.times.includes("12:45"));
  assert.ok(!result.times.includes("14:45"));
  assert.ok(result.times.includes("15:00"));
  assert.ok(result.times.includes("16:30"));
  assert.equal(result.times.includes("16:45"), false);
  assert.deepEqual(Object.keys(result).sort(), ["staffId", "staffName", "times"]);
  assert.deepEqual(calls.find(([path]) => path.endsWith("staff"))[1], { active: true, serviceId: "color" });
  CoreSettingsService.invalidate();
  settings.bufferMin = 5;
  day.takenTimes = [];
  day.blockedRanges = [{ startTime: "14:02", endTime: "14:06" }];
  const { choices: [buffered] } = await loadAssistantDay(service, date);
  assert.ok(buffered.times.includes("12:15"));
  assert.ok(!buffered.times.includes("12:30"));
  assert.ok(!buffered.times.includes("14:00"));
  assert.ok(buffered.times.includes("14:15"));
  assert.ok(!buffered.times.includes("16:30"));
});

test("requires the whole service to fit a single HR window and respects existing five-minute locks", async () => {
  const { day } = fixture();
  day.scheduleWindows = [{ startTime: "09:00", endTime: "11:00" }, { startTime: "13:00", endTime: "15:00" }];
  day.lockedTimes = ["10:35"];
  assert.deepEqual((await loadAssistantDay(service, date)).choices[0].times, ["09:00", "13:00", "13:15", "13:30"]);
});

test("closed days make no availability request, partial closures affect only overlapping starts", async () => {
  const { settings, calls } = fixture();
  settings.bookingHourOverrides = [{ mode: "closed", fromDate: date, toDate: date }];
  assert.deepEqual((await loadAssistantDay(service, date)).choices, []);
  assert.equal(calls.some(([url]) => url.endsWith("/availability")), false);
  CoreSettingsService.invalidate();
  settings.bookingHourOverrides.push({ mode: "hours", fromDate: date, toDate: date });
  settings.closures = [{ from: date + "T13:30", to: date + "T15:00" }];
  const { choices: [result] } = await loadAssistantDay(service, date);
  assert.ok(result.times.includes("12:00") && result.times.includes("15:00"));
  assert.equal(result.times.includes("12:15"), false);
});

test("failure and inconsistent days never become open slots or a false fully booked answer", async (t) => {
  const { staff, day } = fixture();
  t.mock.method(console, "error", () => {});
  staff.push({ ...staff[0], id: "failed" });
  const partial = await loadAssistantDay(service, date);
  assert.deepEqual(partial.choices.map((row) => row.staffId), ["a"]);
  assert.equal(partial.incomplete, true);
  day.date = "2099-06-16";
  assert.deepEqual(await loadAssistantDay(service, date), { choices: [], incomplete: true });
  staff.shift();
  assert.deepEqual(await loadAssistantDay(service, date), { choices: [], incomplete: true });
});

test("handoff whitelists identifiers and rejects malformed or already passed appointments", () => {
  const now = getSalonDateTimeParts(new Date(date + "T11:00:00Z"));
  const read = (extra) => readAssistantBooking({ assistantBooking: { ...suggestion, ...extra } }, now);
  assert.deepEqual(read({ price: 1, locked: true, name: "bad", employeeUid: "ignored" }), suggestion);
  for (const extra of [{ time: "14:00" }, { time: "25:00" }, { serviceId: "__proto__" }, { date: "2099-06-14" },
    { date: "2099-06-31" }, { staffId: "" }, { serviceId: "offer:x" }, { serviceId: "pkg:x" }]) {
    assert.equal(read(extra), null);
  }
});

test("handoff always re-reads the chosen slot and catalog and never substitutes another employee", async () => {
  const { staff, day, catalog, calls } = fixture();
  await loadAssistantDay(service, date);
  const validated = await verifyAssistantBooking(suggestion);
  assert.equal(validated.employeeName, "أمل");
  assert.equal(validated.service.basePrice, 250);
  day.takenTimes = ["15:45"];
  assert.equal(await verifyAssistantBooking(suggestion), null);
  assert.equal(calls.filter(([path]) => path.endsWith("/availability")).length, 3);
  day.takenTimes = [];
  staff[0].id = "b";
  assert.equal(await verifyAssistantBooking(suggestion), null);
  staff[0].id = "a";
  catalog[0].active = 0;
  assert.equal(await verifyAssistantBooking(suggestion), null);
});

test("only public, published, current Core offers are presented", async () => {
  const { offers } = fixture();
  const offer = { name: "عرض عام", code: "OPEN", active: 1, published: 1, status: "active" };
  for (const change of [{}, { published: 0 }, { active: 0 }, { status: "draft" },
    { target_scope: "specific" }, { target_client_ids_json: '["private"]' }, { deleted_at: date },
    { starts_at: date }, { ends_at: "2000-01-01" }, { usage_limit: 1, used_count: 1 }]) {
    offers.push({ ...offer, ...change });
  }
  assert.deepEqual(await loadAssistantOffers(), [{ name: "عرض عام", code: "OPEN" }]);
  const timed = { ...offer, targetScope: "all", targetClientIds: [], endsAt: "2027-02-01" };
  assert.ok(isPublicAssistantOffer(timed, new Date("2027-02-01T20:59:59Z")));
  assert.ok(!isPublicAssistantOffer(timed, new Date("2027-02-01T21:00:00Z")));
});

test("handoff refreshes salon settings after a closure is announced during a chat", async () => {
  const { settings } = fixture();
  assert.equal((await loadAssistantDay(service, date)).choices.length, 1);
  settings.holidays = [{ date }];
  assert.equal(await verifyAssistantBooking(suggestion), null);
});

test("missing schedule details never open a slot or allow a handoff", async () => {
  for (const key of ["blockedRanges", "lockedTimes", "takenTimes"]) {
    const { day } = fixture();
    delete day[key];
    assert.deepEqual(await loadAssistantDay(service, date), { choices: [], incomplete: true });
    await assert.rejects(verifyAssistantBooking(suggestion), /assistant_availability_incomplete/);
  }
});

test("the first start after an off-grid break follows Core slot alignment and fits the shift", async () => {
  const { day } = fixture();
  day.scheduleWindows = [{ startTime: "12:07", endTime: "12:15" }, { startTime: "14:06", endTime: "16:00" }];
  const { choices } = await loadAssistantDay(service, date);
  assert.deepEqual(choices[0].times, ["14:15", "14:30"]);
  assert.equal(await verifyAssistantBooking({ ...suggestion, time: "14:06" }), null);
});

test("relative and numeric date spellings follow the Riyadh calendar", () => {
  for (const [now, next] of [
    ["2026-12-17T16:00:00Z", "2026-12-18"],
    ["2026-12-17T21:01:00Z", "2026-12-19"],
    ["2026-12-31T20:59:00Z", "2027-01-01"],
  ]) {
    const {dateISO} = getSalonDateTimeParts(new Date(now));
    for (const q of ["ممكن بكرا", "اللي هو بكرا", "بكرة", "بكره", "غدًا", "غدا"]) {
      assert.equal(parseAssistantDate(q, dateISO), next, q);
    }
  }
  for (const q of ["تاريخ 12/18", "18/12", "١٢/١٨", "١٨/١٢", "يوم 18 من شهر 12"]) {
    assert.equal(parseAssistantDate(q, "2026-12-17"), "2026-12-18", q);
  }
  assert.equal(parseAssistantDate("بعد بكرا", "2026-12-30"), "2027-01-01");
});

test("no public assignment and a closed day are not a failed or fully booked schedule", async () => {
  const { staff, calls, settings } = fixture();
  staff.length = 0;
  assert.equal((await loadAssistantDay(service, date)).reason, "unassigned");
  assert.equal(calls.some(([p]) => p.endsWith("/availability")), false);
  CoreSettingsService.invalidate("app");
  settings.holidays = [{ date }];
  assert.equal((await loadAssistantDay(service, date)).reason, "closed");
});
