import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Exercise the same session, public catalog, availability and handoff verifier
// as ChatBot. Only the browser session and Core transport are replaced.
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
const api = await import("../src/services/bookingAssistant.ts");
const { createAssistantConversation, footerQuickActions, visibleActions } = await import("../src/helpers/assistantConversation.ts");
const { createAssistantContext } = await import("../src/helpers/assistantContext.ts");
const { bookingReviewMatches } = await import("../src/helpers/assistantConversationContext.ts");
const { addDaysISO, todayISO } = await import("../src/helpers/bookingDateUtils.ts");
hooks.deregister();

const tomorrow = addDaysISO(todayISO(), 1);
const date = "2099-06-15";
const color = { ...createAssistantContext(), serviceId: "color" };
const complete = { ...color, date, staffId: "a", time: "15:00" };

function fixture() {
  CoreSettingsService.invalidate();
  const calls = [];
  const catalog = [
    { id: "color", name: "صبغة شعر", price_halalas: 25000, duration_minutes: 90, category_id: "dye" },
    { id: "roots", name: "صبغة جذور", price_halalas: 12000, duration_minutes: 40, category_id: "dye" },
    { id: "blowdry", name: "استشوار", price_halalas: 8050, duration_minutes: 30 },
    { id: "nails", name: "مانيكير", price_halalas: 6000, duration_minutes: 45, section_id: "hands" },
  ].map(row => ({ active: 1, section_id: "hair", ...row }));
  const staff = [
    { id: "a", name: "أمل", firebase_uid: "private-uid" },
    { id: "b", name: "سارة" },
  ].map(row => ({ active: 1, show_on_booking: 1, ...row }));
  const day = {
    active: true, showOnBooking: true, availableForDate: true, onLeave: false,
    scheduleWindows: [{ startTime: "12:00", endTime: "18:00" }],
    blockedRanges: [], takenTimes: [], lockedTimes: [],
  };
  const offers = [{ name: "عرض عام", code: "OPEN", active: 1, published: 1, status: "active" }];
  const settings = { slotStepMin: 15, bufferMin: 0 };
  const controls = {};
  useApi(async (path, { query, method } = {}) => {
    assert.ok(!method || method === "GET");
    calls.push([path, query]);
    if (controls[path]) await controls[path]();
    switch (path) {
      case "/api/core/sections": return [
        { id: "hair", name: "الشعر", active: 1 }, { id: "hands", name: "الأظافر", active: 1 },
      ];
      case "/api/core/categories": return [{ id: "dye", name: "الصبغات", active: 1, section_id: "hair" }];
      case "/api/core/services": return catalog;
      case "/api/core/settings/public": return { value: { whatsapp: "٠٥١٢٣٤٥٦٧٨", hoursText: "حتى المساء" } };
      case "/api/core/settings/app": return { value: { booking: structuredClone(settings) } };
      case "/api/core/discounts": return offers;
      case "/api/core/staff": return staff;
      case "/api/core/availability": return structuredClone({ ...day, date: query.date, staffId: query.staffId });
      default: throw new Error("Unexpected request " + path);
    }
  });

  const { submit, getSnapshot, reset } = createAssistantConversation(api);
  const reply = () => getSnapshot().reply;
  const context = () => getSnapshot().context;
  const action = (type, id) => {
    const option = reply().actions.find(a => a.type === type && (id === undefined || a.id === id || a.time === id));
    assert.ok(option, "expected " + type + " " + (id || "") + " in " + JSON.stringify(reply()));
    return option;
  };
  const chooseTime = async () => {
    await submit("أبي أحجز صبغة الشعر " + date);
    await submit("امل");
    await submit("٣:٠٠ م");
    assert.deepEqual(context(), complete);
  };
  return { submit, getSnapshot, reset, reply, context, action, chooseTime, calls, controls, catalog, staff, day, offers, settings };
}

test("conversation memory persists preferences across informational turns and records corrections", async () => {
  const { submit, getSnapshot } = fixture();
  await submit("ميزانيتي 500 ريال شعري طويل مع سحب لون بكرة الساعة 3 العصر");
  let memory = getSnapshot().memory;
  assert.equal(memory.budget.value, 50000);
  assert.equal(memory.attributes.hairLength.value, "long");
  assert.equal(memory.attributes.bleaching.value, "with");
  assert.equal(memory.date.value.exact, tomorrow);
  assert.equal(memory.time.value.period, "afternoon");

  await submit("كم سعر صبغة الشعر عندكم؟");
  memory = getSnapshot().memory;
  assert.equal(memory.topic, "pricing");
  assert.equal(memory.budget.value, 50000);
  assert.equal(memory.attributes.hairLength.value, "long");
  assert.equal(memory.attributes.bleaching.value, "with");
  assert.equal(memory.date.value.exact, tomorrow);

  await submit("ميزانيتي 300 ريال شعري قصير بدون سحب اللون");
  memory = getSnapshot().memory;
  assert.equal(memory.budget.value, 30000);
  assert.equal(memory.budget.status, "corrected");
  assert.equal(memory.attributes.hairLength.value, "short");
  assert.equal(memory.attributes.hairLength.status, "corrected");
  assert.equal(memory.attributes.bleaching.value, "without");
  assert.equal(memory.attributes.bleaching.status, "corrected");
});

test("inferred preferences and candidate services cannot override explicit preferences", async () => {
  fixture();
  const conversation = createAssistantConversation(api, async () => ({
    intents: ["other"],
    serviceIds: ["blowdry", "nails"],
    service: "استشوار",
    budget: "ميزانيتي 100 ريال",
    date: "2099-06-15",
    time: "4:00 مساء",
    staff: "سارة",
    hairLength: "قصير",
    bleaching: "بدون سحب اللون",
    reply: "حاضر",
  }));
  await conversation.submit("ميزانيتي 500 ريال شعري طويل مع سحب لون بكرة الساعة 3 العصر");
  const memory = conversation.getSnapshot().memory;
  assert.equal(memory.budget.value, 50000);
  assert.equal(memory.budget.source, "explicit");
  assert.equal(memory.attributes.hairLength.value, "long");
  assert.equal(memory.attributes.hairLength.source, "explicit");
  assert.equal(memory.attributes.bleaching.value, "with");
  assert.equal(memory.date.value.exact, tomorrow);
  assert.equal(memory.time.value.period, "afternoon");
  assert.deepEqual(memory.candidateServiceIds, ["blowdry", "nails"]);
  assert.equal(memory.requestedService.value.label, "استشوار");
  assert.equal(memory.requestedService.source, "inferred");
  assert.equal(memory.staff.source, "inferred");
});

test("scoped search consent is cleared by an informational topic change", async () => {
  const { submit, getSnapshot, day, calls } = fixture();
  day.scheduleWindows = [{ startTime: "12:00", endTime: "13:00" }];
  await submit("أبي أحجز صبغة شعر " + date);
  assert.equal(getSnapshot().reply.search.after, date);
  assert.equal(getSnapshot().memory.consent.action, "alternative_search");
  const futureSearches = () => calls.filter(([path, query]) =>
    path.endsWith("/availability") && query.date > date
  ).length;
  const before = futureSearches();

  await submit("كم سعر صبغة الشعر؟");
  assert.equal(getSnapshot().memory.consent, null);
  await submit("نعم");
  assert.equal(futureSearches(), before);
});

test("reset clears conversational memory and stale interpretation cannot restore it", async () => {
  fixture();
  const savedMemory = createAssistantConversation(api);
  await savedMemory.submit("ميزانيتي 500 ريال");
  assert.equal(savedMemory.getSnapshot().memory.budget.value, 50000);
  savedMemory.reset();
  assert.equal(savedMemory.getSnapshot().memory.budget.status, "unknown");

  const started = Promise.withResolvers();
  const result = Promise.withResolvers();
  const conversation = createAssistantConversation(api, async () => {
    started.resolve();
    return result.promise;
  });
  const stale = conversation.submit("هلا");
  await started.promise;
  conversation.reset();
  const reset = conversation.getSnapshot();
  result.resolve({
    intents: ["other"], serviceIds: ["blowdry"], budget: "ميزانيتي 100 ريال",
    date: "2099-06-15", staff: "سارة", reply: "رد متأخر",
  });
  assert.equal(await stale, null);
  assert.equal(conversation.getSnapshot(), reset);
  assert.equal(reset.memory.budget.status, "unknown");
  assert.deepEqual(reset.memory.candidateServiceIds, []);
});

test("booking review consent is scoped to the currently verified selection", async () => {
  fixture();
  const conversation = createAssistantConversation(api, async () => ({
    intents: ["booking"],
    serviceIds: ["color"],
    date,
    time: "3:00 pm",
    staff: "أمل",
  }));
  await conversation.submit("أبي أحجز صبغة شعر " + date + " الساعة 3 مساء مع أمل");
  const { getSnapshot } = conversation;
  const context = getSnapshot().context;
  const memory = getSnapshot().memory;
  assert.equal(memory.consent.action, "booking_review");
  assert.equal(memory.requestedService.value.serviceId, "color");
  assert.equal(memory.requestedService.source, "explicit");
  assert.equal(memory.staff.value.staffId, "a");
  assert.equal(memory.staff.source, "explicit");
  assert.equal(memory.time.value.exact, "15:00");
  assert.equal(memory.time.source, "explicit");
  assert.equal(memory.date.value.exact, date);
  assert.equal(memory.date.source, "explicit");
  assert.equal(bookingReviewMatches(memory, context), true);
  assert.equal(bookingReviewMatches(memory, { ...context, time: "16:00" }), false);

  conversation.reset();
  assert.equal(getSnapshot().memory.consent, null);
  assert.equal(getSnapshot().context.date, null);
});

test("natural Arabic price, contextual price and duration, booking, then Saudi availability follow-up", async () => {
  const { submit, reply, context, calls } = fixture();
  await submit("كم سعر صبغة الشعر عندكم؟");
  assert.deepEqual(context(), color);
  assert.match(reply().text, /صبغة شعر.*250 ريال/);
  await submit("كم سعرها؟");
  assert.match(reply().text, /صبغة شعر.*250 ريال/);
  await submit("كم مدتها؟");
  assert.match(reply().text, /صبغة شعر.*90 دقيقة/);
  await submit("أبي أحجز");
  assert.deepEqual(context(), color);
  assert.match(reply().text, /أي يوم/);
  assert.ok(!calls.some(([url]) => url.endsWith("/staff")));
  await submit("مين متوفرة بكرة؟");
  assert.deepEqual(context(), { ...color, date: tomorrow });
  assert.deepEqual(reply().actions.filter(a => a.type === "staff").map(a => a.id), ["a", "b"]);
  assert.equal(calls.find(([url]) => url.endsWith("/staff"))[1].serviceId, "color");
});

test("a new service wins before date handling and unrelated old staff or time are discarded", async () => {
  const { chooseTime, submit, reply, context, calls } = fixture();
  await chooseTime();
  calls.length = 0;
  await submit("أبغى استشوار بكرة");
  assert.deepEqual(context(), { ...color, serviceId: "blowdry", date: tomorrow });
  assert.match(reply().text, /استشوار.*80.5 ريال/);
  assert.deepEqual(calls.filter(([p]) => p.endsWith("/staff")).map(([, q]) => q.serviceId), ["blowdry"]);
  await submit("بكم منكير؟");
  assert.deepEqual(context(), { ...color, serviceId: "nails" });
  assert.match(reply().text, /مانيكير.*60 ريال/);
  await submit("كم تاخذ صبغة الشعر؟");
  assert.deepEqual(context(), color);
  assert.match(reply().text, /صبغة شعر.*90 دقيقة/);
});

test("a service change without a date never borrows the last selected date", async () => {
  const { chooseTime, submit, context, reply, calls } = fixture();
  await chooseTime();
  calls.length = 0;
  await submit("أبي سشوار");
  assert.deepEqual(context(), { ...color, serviceId: "blowdry" });
  assert.match(reply().text, /أي يوم/);
  assert.ok(!calls.some(([path]) => path.endsWith("/availability")));
});

test("ambiguous terms and duplicate exact names require a choice, including with a prior service", async () => {
  const { submit, context, reply, calls, action, catalog } = fixture();
  await submit("بكم منكير؟");
  await submit("أبغى صبغة بكرة");
  assert.deepEqual(context(), createAssistantContext());
  assert.match(reply().text, /أكثر من خدمة/);
  assert.deepEqual(reply().actions.map(a => a.id), ["color", "roots"]);
  assert.ok(!calls.some(([path]) => path.endsWith("/staff")));
  await submit(action("service", "roots"));
  assert.deepEqual(context(), { ...color, serviceId: "roots", date: tomorrow });
  catalog.push({ ...catalog[0], id: "duplicate", name: "صبغة الشعر" });
  await submit("كم سعر صبغة الشعر عندكم؟");
  assert.deepEqual(context(), createAssistantContext());
  assert.deepEqual(reply().actions.map(a => a.id), ["color", "duplicate"]);
});

test("unknown service questions cannot price or book the previous service", async () => {
  const { submit, context, calls, reply } = fixture();
  await submit("صبغة شعر");
  for (const text of ["كم سعر السيارة؟", "أبغى بيتزا بكرة", "كم تاخذ بيتزا؟", "constructor", "أبي أحجز بيتزا"]) {
    await submit(text);
    assert.doesNotMatch(reply().text, /صبغة|250|ريال|دقيقة/);
    assert.deepEqual(context(), color);
  }
  assert.ok(!calls.some(([path]) => path.endsWith("/staff")));
});

test("an unrelated request after staff selection does not query availability for the old service", async () => {
  const { chooseTime, submit, context, reply, calls } = fixture();
  await chooseTime();
  calls.length = 0;
  for (const text of ["أبغى بيتزا", "كم سعر السيارة؟", "أبغى أحجز تنظيف أسنان بكرة"]) {
    await submit(text);
    assert.match(reply().text, /ما لقيت خدمة/);
    assert.deepEqual(context(), complete);
  }
  assert.ok(!calls.some(([path]) => path.endsWith("/staff")));
});

test("a date-first request follows the typed service through the catalog without becoming a selection early", async () => {
  const { submit, context, action } = fixture();
  await submit("مين متوفرة بكرة؟");
  assert.deepEqual(context(), createAssistantContext());
  await submit("الشعر");
  await submit(action("category", ""));
  await submit("استشوار");
  assert.deepEqual(context(), { ...color, serviceId: "blowdry", date: tomorrow });
});

test("greetings, thanks, contact, help and public offers preserve all selections", async () => {
  const { chooseTime, context, submit, reply, offers } = fixture();
  await chooseTime();
  for (const text of ["السلام عليكم", "شكرًا", "كيفك؟", "مين انتي؟", "ساعديني", "طرق التواصل"]) {
    await submit(text);
    assert.deepEqual(context(), complete);
  }
  assert.equal(reply().actions[0].value, "https://wa.me/966512345678");
  offers.push({ ...offers[0], code: "PRIVATE", target_scope: "specific" }, { ...offers[0], code: "DRAFT", published: 0 });
  await submit("العروض والخصومات");
  assert.match(reply().text, /OPEN/);
  assert.doesNotMatch(reply().text, /صبغة|PRIVATE|DRAFT/);
  assert.deepEqual(context(), complete);
  await submit("كم سعرها؟");
  assert.match(reply().text, /250 ريال/);
  assert.deepEqual(context(), complete);
});

test("a service offer needs explicit Core metadata and still respects publication and audience", async () => {
  const { submit, context, reply, offers } = fixture();
  await submit("صبغة شعر");
  for (const q of ["فيه خصم عليها؟", "فيه عروض على صبغة الشعر؟", "فيه عرض على الخدمة؟", "فيه خصم على منكير؟"]) {
    await submit(q);
    assert.match(reply().text, /ما عندي بيانات/);
    assert.doesNotMatch(reply().text, /OPEN/);
    assert.deepEqual(context(), color);
  }
  const specific = { ...offers[0], code: "DYE", applies_to: "services", service_ids_json: '["color"]' };
  offers.push(specific, { ...specific, code: "HIDDEN", target_client_ids_json: '["client"]' },
    { ...specific, code: "OTHER", service_ids_json: '["roots"]' });
  await submit("عليها عرض؟");
  assert.match(reply().text, /DYE/);
  assert.doesNotMatch(reply().text, /OPEN|HIDDEN|OTHER/);
  assert.deepEqual(context(), color);
});

test("price and duration are re-read from Core and stale menu labels cannot override them", async () => {
  const { submit, reply, action, catalog, context } = fixture();
  await submit("قائمة الأسعار");
  await submit(action("section", "hair"));
  await submit(action("category", "dye"));
  const button = action("service", "color");
  assert.match(button.label, /250 ريال/);
  catalog[0].price_halalas = 19875;
  catalog[0].duration_minutes = 60;
  await submit(button);
  assert.match(reply().text, /198.75 ريال.*60 دقيقة/);
  catalog[0].price_halalas = 20500;
  catalog[0].duration_minutes = 75;
  await submit("بكم؟");
  assert.match(reply().text, /205 ريال/);
  await submit("كم تاخذ وقت؟");
  assert.match(reply().text, /75 دقيقة/);
  assert.deepEqual(context(), color);
});

test("removed, inactive or hidden services are cleared instead of quoting stale selections", async () => {
  for (const change of [rows => rows.shift(), rows => { rows[0].active = 0; },
    rows => { rows[0].category_id = "hidden"; }, rows => { rows[0].duration_minutes = null; }]) {
    const { submit, catalog, context, reply } = fixture();
    await submit("صبغة شعر");
    change(catalog);
    await submit("كم سعرها؟");
    assert.deepEqual(context(), createAssistantContext());
    assert.match(reply().text, /ما عادت متاحة/);
    assert.doesNotMatch(reply().text, /250/);
  }
});

test("a removed exact service cannot silently become a different one in the same section", async () => {
  const { submit, catalog, context, reply } = fixture();
  await submit("صبغة شعر");
  catalog.shift();
  await submit("كم سعر صبغة الشعر عندكم؟");
  assert.deepEqual(context(), createAssistantContext());
  assert.doesNotMatch(reply().text, /جذور|120|250/);
});

test("changing the typed staff name invalidates the previous time and stale buttons", async () => {
  const { chooseTime, submit, context, action, getSnapshot } = fixture();
  await chooseTime();
  const old = action("booking");
  await submit("مع ساره");
  assert.deepEqual(context(), { ...complete, staffId: "b", time: null });
  const current = getSnapshot();
  assert.equal(await submit(old), null);
  assert.equal(getSnapshot(), current);
  await submit("١٥:١٥");
  assert.deepEqual(context(), { ...complete, staffId: "b", time: "15:15" });
  await submit("2099-06-16");
  assert.deepEqual(context(), { ...color, date: "2099-06-16" });
});

test("change staff and date buttons clear only their dependent selections", async () => {
  const { chooseTime, submit, context, action } = fixture();
  await chooseTime();
  await submit(action("changeStaff"));
  assert.deepEqual(context(), { ...color, date });
  await submit(action("staff", "b"));
  assert.deepEqual(context(), { ...color, date, staffId: "b" });
  await submit(action("changeDate"));
  assert.deepEqual(context(), color);
});

test("duplicate staff names require a choice and no time may be chosen before staff", async () => {
  const { submit, context, staff, reply } = fixture();
  staff[1].name = "امل";
  await submit("صبغة شعر " + date);
  await submit("أمل");
  assert.match(reply().text, /أكثر من مختصة/);
  assert.deepEqual(context(), { ...color, date });
  assert.equal(await submit("١٥:٠٠"), null);
  assert.deepEqual(context(), { ...color, date });
  assert.ok(!reply().actions.some(a => a.type === "booking"));
});

test("typed time requires review, then returns only reverified identifiers and no private fields", async () => {
  const { chooseTime, submit, context, reply, action, calls } = fixture();
  await chooseTime();
  assert.match(reply().text, /مراجعة|راجعي/);
  assert.doesNotMatch(JSON.stringify(reply()), /private-uid/);
  calls.length = 0;
  assert.deepEqual(await submit(action("booking")), complete);
  assert.ok(calls.some(([path]) => path.endsWith("/availability")));
  assert.ok(calls.some(([path]) => path.endsWith("/services")));
  assert.deepEqual(context(), complete);
});

test("typed times and buttons respect leave, locks and new closures with no employee substitution", async () => {
  const { chooseTime, submit, action, context, settings, day, reply } = fixture();
  await chooseTime();
  day.lockedTimes = ["15:45"];
  assert.equal(await submit(action("booking")), null);
  assert.equal(context().time, null);
  assert.match(reply().text, /غير متاح/);
  day.lockedTimes = [];
  day.blockedRanges = [{ startTime: "14:05", endTime: "14:20" }];
  assert.equal(await submit("14:00"), null);
  assert.equal(context().time, null);
  await submit("الساعة ٣ م");
  assert.deepEqual(context(), complete);
  settings.holidays = [{ date }];
  assert.equal(await submit(action("booking")), null);
  assert.equal(context().time, null);
  assert.ok(!reply().actions.some(a => a.type === "booking"));
});

test("a stale booking button for an inactive service cannot hand off", async () => {
  const { chooseTime, submit, action, context, catalog } = fixture();
  await chooseTime();
  catalog[0].active = 0;
  assert.equal(await submit(action("booking")), null);
  assert.deepEqual(context(), createAssistantContext());
});

test("API error rolls back an attempted service change and retry repeats the original request", async () => {
  const { chooseTime, submit, action, context, controls, reply } = fixture();
  await chooseTime();
  controls["/api/core/staff"] = () => { throw new Error("offline"); };
  await submit("أبغى استشوار بكرة");
  assert.deepEqual(context(), complete);
  assert.match(reply().text, /تعذّر/);
  delete controls["/api/core/staff"];
  await submit(action("send"));
  assert.deepEqual(context(), { ...color, serviceId: "blowdry", date: tomorrow });
});

test("incomplete Core responses neither claim a closed day nor erase a previous selection", async () => {
  const { chooseTime, submit, action, context, day, reply } = fixture();
  await chooseTime();
  delete day.blockedRanges;
  await submit("مين متوفرة بكرة؟");
  assert.match(reply().text, /تعذّر/);
  assert.deepEqual(context(), complete);
  day.blockedRanges = [];
  await submit(action("send"));
  assert.deepEqual(context(), { ...color, date: tomorrow });
});

test("concurrent text and quick actions cannot append duplicate messages or overwrite a turn", async () => {
  const { submit, getSnapshot, context, calls, controls } = fixture();
  const gate = Promise.withResolvers();
  controls["/api/core/services"] = () => gate.promise;
  const first = submit("كم سعر صبغة الشعر عندكم؟");
  assert.equal(getSnapshot().pending, true);
  await submit("بكم منكير؟");
  const prices = footerQuickActions.find(a => a.type === "send" && a.value === "قائمة الأسعار");
  assert.ok(prices);
  await submit(prices);
  assert.equal(getSnapshot().messages.length, 2);
  gate.resolve();
  await first;
  assert.equal(getSnapshot().pending, false);
  assert.deepEqual(context(), color);
  assert.equal(getSnapshot().messages.length, 3);
  assert.equal(calls.filter(([url]) => url.endsWith("/services")).length, 1);
});

test("reset invalidates a late success or failure even while another turn is pending", async () => {
  for (const reject of [true, false]) {
    const { submit, getSnapshot, context, controls } = fixture();
    await submit("صبغة شعر");
    const late = Promise.withResolvers();
    const lateStarted = Promise.withResolvers();
    const current = Promise.withResolvers();
    const currentStarted = Promise.withResolvers();
    controls["/api/core/services"] = () => {
      lateStarted.resolve();
      return late.promise;
    };
    const stale = submit("كم مدتها؟");
    await lateStarted.promise;
    await submit("إلغاء");
    assert.deepEqual(context(), createAssistantContext());
    assert.equal(getSnapshot().messages.length, 1);
    controls["/api/core/services"] = () => {
      currentStarted.resolve();
      return current.promise;
    };
    const next = submit("بكم منكير؟");
    await currentStarted.promise;
    if (reject) late.reject(new Error("offline"));
    else late.resolve();
    assert.equal(await stale, null);
    assert.equal(getSnapshot().pending, true);
    assert.deepEqual(context(), createAssistantContext());
    current.resolve();
    await next;
    assert.equal(context().serviceId, "nails");
    assert.equal(getSnapshot().messages.length, 3);
  }
});

test("clear chat cancels a pending verified navigation", async () => {
  const { submit, action, getSnapshot, chooseTime, reset, controls } = fixture();
  await chooseTime();
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  controls["/api/core/services"] = () => {
    started.resolve();
    return gate.promise;
  };
  const handoff = submit(action("booking"));
  await started.promise;
  reset();
  const cleared = getSnapshot();
  gate.resolve();
  assert.equal(await handoff, null);
  assert.equal(getSnapshot(), cleared);
  assert.deepEqual(cleared.context, createAssistantContext());
});

test("a single eligible staff member exposes pageable Core slots and secure one-click handoff", async () => {
  const { submit, context, staff, reply } = fixture();
  staff.pop();
  await submit("صبغة شعر " + date);
  assert.deepEqual(context(), { ...color, date, staffId: "a" });
  const more = visibleActions(reply()).find(a => a.type === "more");
  assert.ok(more);
  await submit(more);
  const button = visibleActions(reply()).find(a => a.type === "booking");
  assert.deepEqual(await submit(button), { ...complete, time: button.time });
});

test("a pending staff choice cannot reuse a previous employee for a typed time", async () => {
  const { chooseTime, staff, submit, reply, context, calls, action } = fixture();
  await chooseTime();
  staff.push({ ...staff[1], id: "c" });
  await submit("مع سارة");
  assert.deepEqual(reply().actions.filter(a => a.type === "staff").map(a => a.id), ["b", "c"]);
  calls.length = 0;
  await submit("١٥:١٥");
  assert.ok(!reply().actions.some(a => a.type === "booking"));
  assert.deepEqual(context(), { ...color, date });
  assert.equal(calls.length, 0);
  await submit(action("staff", "c"));
  await submit("١٥:١٥");
  assert.deepEqual(await submit(action("booking")), { ...complete, staffId: "c", time: "15:15" });
});

test("an unavailable named employee never silently falls back to the only remaining one", async () => {
  const { chooseTime, submit, context, reply, staff } = fixture();
  await chooseTime();
  staff.pop();
  await submit("أبي مع سارة");
  assert.match(reply().text, /المختصة/);
  assert.deepEqual(context(), { ...color, date });
  await submit("١٥:١٥");
  assert.ok(!reply().actions.some(a => a.type === "booking"));
});

test("a menu asking the client to choose staff has no implicit previous choice", async () => {
  const { chooseTime, submit, context, reply } = fixture();
  await chooseTime();
  await submit("المواعيد المتاحة");
  assert.equal(reply().actions.filter(a => a.type === "staff").length, 2);
  assert.deepEqual(context(), { ...color, date });
});

test("an invalid replacement date blocks a typed time until a new date and staff are chosen", async () => {
  const { chooseTime, submit, context, calls, reply } = fixture();
  await chooseTime();
  await submit("٣١/٢");
  assert.match(reply().text, /تاريخ/);
  calls.length = 0;
  await submit("١٥:١٥");
  assert.deepEqual(context(), color);
  assert.ok(!reply().actions.some(a => a.type === "booking"));
  assert.equal(calls.length, 0);
  await submit("بكرة");
  assert.deepEqual(context(), { ...color, date: tomorrow });
});

test("changing the service clears the old appointment while browsing prices alone preserves it", async () => {
  const { chooseTime, submit, context, reply } = fixture();
  await chooseTime();
  await submit("قائمة الأسعار");
  assert.deepEqual(context(), complete);
  await submit("أبي أغير الخدمة");
  assert.deepEqual(context(), createAssistantContext());
  await submit("١٥:١٥");
  assert.ok(!reply().actions.some(a => a.type === "booking"));
});

test("retrying a typed choice keeps the requested day through repeated failures", async () => {
  const { submit, controls, action, context, reply, calls } = fixture();
  await submit("أبغى صبغة بكرة");
  controls["/api/core/staff"] = () => { throw new Error("offline"); };
  await submit("صبغة شعر");
  assert.match(reply().text, /تعذّر/);
  await submit(action("send"));
  assert.match(reply().text, /تعذّر/);
  delete controls["/api/core/staff"];
  await submit(action("send"));
  assert.deepEqual(context(), { ...color, date: tomorrow });
  assert.ok(calls.some(([url, params]) => url.endsWith("/availability") && params.date === tomorrow));
});

test("retrying a typed section restores its menu instead of reinterpreting the word", async () => {
  const { submit, controls, action, context } = fixture();
  await submit("مين متوفرة بكرة؟");
  controls["/api/core/services"] = () => { throw new Error("offline"); };
  await submit("الشعر");
  delete controls["/api/core/services"];
  await submit(action("send"));
  await submit(action("category", ""));
  await submit("استشوار");
  assert.deepEqual(context(), { ...color, serviceId: "blowdry", date: tomorrow });
});

test("a duration in the request cannot be dropped to sell a different session", async () => {
  const { catalog, submit, context, calls, reply } = fixture();
  catalog.push({ ...catalog[0], id: "long", name: "مساج ٦٠ دقيقة", duration_minutes: 60 });
  await submit("كم سعر مساج ٣٠ دقيقة؟");
  assert.doesNotMatch(reply().text, /ريال/);
  await submit("أبي أحجز مساج ٣٠ دقيقة بكرة");
  assert.deepEqual(context(), createAssistantContext());
  assert.ok(!calls.some(([path]) => path.endsWith("/staff")));
  catalog.push({ ...catalog.at(-1), id: "short", name: "مساج ٣٠ دقيقة", duration_minutes: 30, price_halalas: 10500 });
  await submit("كم سعر مساج 30 دقيقة؟");
  assert.equal(context().serviceId, "short");
  assert.match(reply().text, /105 ريال/);
  await submit("أبي أحجز مساج ٦٠ دقيقة " + date);
  assert.deepEqual(context(), { ...color, serviceId: "long", date });
});

test("a combined contextual price and duration question does not reset an appointment", async () => {
  const { chooseTime, submit, context, reply } = fixture();
  await chooseTime();
  await submit("كم سعرها وكم مدتها؟");
  assert.match(reply().text, /صبغة شعر.*250 ريال.*90 دقيقة/);
  assert.deepEqual(context(), complete);
});

test("an offer inquiry about another service leaves the booking intact, regardless of eligibility", async () => {
  const { chooseTime, submit, context, reply, offers, action } = fixture();
  await chooseTime();
  await submit("فيه خصم على منكير؟");
  assert.deepEqual(context(), complete);
  offers.push({ ...offers[0], code: "NAILS", applies_to: "services", service_ids_json: '["nails"]' });
  await submit("فيه خصم على منكير؟");
  assert.match(reply().text, /NAILS/);
  assert.deepEqual(context(), complete);
  assert.match(reply().text, /صبغة شعر/);
  await submit(action("service", "nails"));
  assert.deepEqual(context(), { ...color, serviceId: "nails" });
});

test("choosing an ambiguous offer by button or name still asks for the offer", async () => {
  for (const typed of [true, false]) {
    const { submit, action, reply, offers } = fixture();
    offers.push({ ...offers[0], code: "DYE", applies_to: "services", service_ids_json: '["color"]' });
    await submit("فيه عرض على صبغة؟");
    await submit(typed ? "صبغة شعر" : action("service", "color"));
    assert.match(reply().text, /DYE/);
    assert.doesNotMatch(reply().text, /OPEN/);
  }
});

test("cancelling a pending handoff restores the menu and discards late success or failure", async () => {
  for (const fail of [true, false]) {
    const { controls } = fixture();
    const session = createAssistantConversation(api);
    const { getSnapshot, submit } = session;
    await submit("صبغة شعر " + date);
    await submit("أمل");
    const before = getSnapshot();
    const button = before.reply.actions.find(a => a.type === "booking");
    assert.ok(button);
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    controls["/api/core/services"] = () => {
      started.resolve();
      return gate.promise;
    };
    const request = submit(button);
    assert.ok(getSnapshot().pending);
    await started.promise;
    session.cancelHandoff();
    assert.deepEqual(getSnapshot(), before);
    delete controls["/api/core/services"];
    await submit("بكم منكير؟");
    const next = getSnapshot();
    if (fail) gate.reject(new Error("offline"));
    else gate.resolve();
    assert.equal(await request, null);
    assert.equal(getSnapshot(), next);
    assert.equal(next.context.serviceId, "nails");
  }
});

test("cancelling before the Core request starts restores the menu and skips stale work", async () => {
  const { calls, controls } = fixture();
  const session = createAssistantConversation(api);
  const { getSnapshot, submit } = session;
  await submit("صبغة شعر " + date);
  await submit("أمل");
  const before = getSnapshot();
  const button = before.reply.actions.find(a => a.type === "booking");
  assert.ok(button);

  calls.length = 0;
  const request = submit(button);
  assert.ok(getSnapshot().pending);
  session.cancelHandoff();
  assert.deepEqual(getSnapshot(), before);
  assert.equal(await request, null);
  assert.deepEqual(getSnapshot(), before);
  assert.equal(controls["/api/core/services"], undefined);
  assert.equal(calls.length, 0);
});

test("an unavailable replacement duration cannot leave the previous booking ready for a typed time", async () => {
  for (const request of ["أبي أحجز مساج ٣٠ دقيقة بكرة", "أبي أحجز ٣٠ دقيقة بكرة"]) {
    const { chooseTime, catalog, submit, context, reply, calls } = fixture();
    catalog.push({ ...catalog[0], id: "long", name: "مساج ٦٠ دقيقة", duration_minutes: 60 });
    await chooseTime();
    await submit("كم سعر مساج ٣٠ دقيقة؟");
    assert.deepEqual(context(), complete);
    assert.doesNotMatch(reply().text, /ريال/);
    await submit(request);
    assert.deepEqual(context(), createAssistantContext());
    calls.length = 0;
    await submit("١٥:١٥");
    assert.equal(calls.length, 0);
    assert.ok(!reply().actions.some(a => a.type === "booking"));
  }
});

test("a duration qualifier in a booking request still opens Core availability", async () => {
  const { catalog, submit, context, reply } = fixture();
  catalog.push({ ...catalog[0], id: "long", name: "مساج ٦٠ دقيقة", duration_minutes: 60 });
  await submit("أبي أحجز مساج لمدة ٦٠ دقيقة بكرة");
  assert.deepEqual(context(), { ...color, serviceId: "long", date: tomorrow });
  assert.deepEqual(reply().actions.filter(a => a.type === "staff").map(a => a.id), ["a", "b"]);
});

test("an explicit staff change requires a choice even if only the prior employee remains", async () => {
  const { chooseTime, submit, staff, context, reply, action } = fixture();
  await chooseTime();
  staff.pop();
  await submit(action("changeStaff"));
  assert.deepEqual(context(), { ...color, date });
  await submit("١٥:١٥");
  assert.ok(!reply().actions.some(a => a.type === "booking"));
  await submit(action("staff", "a"));
  assert.equal(context().staffId, "a");
});

 test("Saudi spoken duration variants select actual catalog rows", async () => {
  for (const [phrase, minutes] of [["٣٠",30],["60",60],["نص ساعة",30],["نصف ساعة",30],["ساعة",60],["ساعة ونص",90],["ساعتين",120],["ربع ساعة",15],["ساعة إلا ربع",45]]) {
    const { catalog, submit, context } = fixture();
    for (const n of [15,30,45,60,90,120]) catalog.push({...catalog[0], id: `massage-${n}`, name: `مساج ${n} دقيقة`, duration_minutes:n});
    await submit(`أبي أحجز مساج ${phrase} بكرة`);
    assert.equal(context().serviceId, `massage-${minutes}`, phrase);
  }
});


test("Saudi spoken appointment times preserve booking context", async () => {
  const { chooseTime, submit, context } = fixture();
  await chooseTime();
  await submit("ابي الساعة ٣ العصر");
  assert.deepEqual(context(), complete);
  await submit("لا ابي الساعة ٤ ونص العصر");
  assert.deepEqual(context(), { ...complete, time: "16:30" });
});

test("ambiguous appointment time requires clarification", async () => {
  const { chooseTime, submit, context, reply } = fixture();
  await chooseTime();
  await submit("لا ابي الساعة ٤");
  assert.deepEqual(context(), { ...complete, time: null });
  assert.match(reply().text, /صباحًا أو مساءً/);
  const pm = reply().actions.find(a =>
    a.type === "send" && a.value === "4:00 م"
  );
  assert.ok(pm);
  await submit(pm);
  assert.deepEqual(context(), { ...complete, time: "16:00" });
});

test("explicit price phrase preserves service matching", async () => {
  const { submit, context, reply } = fixture();
  await submit("ابي صبغة شعر بـ٢٥٠ ريال");
  assert.equal(context().serviceId, "color");
  assert.match(reply().text, /250 ريال/);
});

test("combined service date and spoken time reaches verified review", async () => {
  const { submit, staff, context, reply } = fixture();
  staff.pop();
  const result = await submit(
    "ابي صبغة شعر يوم " + date + " الساعة ٣ العصر"
  );
  assert.equal(result, null);
  assert.deepEqual(context(), complete);
  assert.ok(reply().actions.some(a =>
    a.type === "booking" && a.time === "15:00"
  ));
});

test("combined unavailable time cannot produce booking handoff", async () => {
  const { submit, staff, context, reply } = fixture();
  staff.pop();
  const result = await submit(
    "ابي صبغة شعر يوم " + date + " الساعة ١١ الليل"
  );
  assert.equal(result, null);
  assert.equal(context().time, null);
  assert.match(reply().text, /غير متاح/);
  assert.ok(!reply().actions.some(a => a.type === "booking"));
});

test("compound time survives explicit staff selection without early booking", async () => {
  for (const typed of [true, false]) {
    const { submit, context, action, reply } = fixture();
    await submit("ابي صبغة شعر يوم " + date + " الساعة ٣ العصر");
    assert.deepEqual(context(), { ...color, date });
    assert.ok(!reply().actions.some(a => a.type === "booking"));
    assert.equal(await submit(typed ? "امل" : action("staff", "a")), null);
    assert.deepEqual(context(), complete);
    assert.match(reply().text, /راجعي/);
  }
});
test("compound clock before service or date is extracted", async () => {
  for (const text of ["الساعة ٣ العصر ابي صبغة شعر يوم " + date, "ابي صبغة شعر الساعة ٣ العصر يوم " + date]) {
    const { submit, staff, context } = fixture();
    staff.pop();
    await submit(text);
    assert.deepEqual(context(), complete);
  }
});
test("ambiguous compound clock asks for period after staff choice", async () => {
  const { submit, context, action, reply } = fixture();
  await submit("ابي صبغة شعر يوم " + date + " الساعة ٣");
  await submit(action("staff", "a"));
  assert.deepEqual(context(), { ...complete, time: null });
  assert.match(reply().text, /صباحًا أو مساءً/);
  await submit(reply().actions.find(a => a.type === "send" && a.value === "3:00 م"));
  assert.deepEqual(context(), complete);
});
test("changing date discards pending compound clock", async () => {
  const { submit, context, action } = fixture();
  await submit("ابي صبغة شعر يوم " + date + " الساعة ٣ العصر");
  await submit(action("changeDate"));
  await submit(date);
  await submit(action("staff", "a"));
  assert.deepEqual(context(), { ...complete, time: null });
});
test("quoted price mismatch requires acceptance of current Core price", async () => {
  const { submit, context, action, reply, staff } = fixture();
  staff.pop();
  await submit("ابي صبغة شعر بـ٢٠٠ ريال يوم " + date + " الساعة ٣ العصر");
  assert.deepEqual(context(), createAssistantContext());
  assert.match(reply().text, /250 ريال/);
  assert.ok(!reply().actions.some(a => a.type === "booking"));
  await submit(action("service", "color"));
  assert.deepEqual(context(), complete);
});

test("replays all 15 chat turns including the next-day search without booking", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-17T17:00:00Z") });
  const { catalog, calls, settings } = fixture();
  const lengths = ["قصير جداً", "قصير", "متوسط", "طويل", "طويل جداً"];
  catalog.splice(0, 1, ...lengths.flatMap(length => ["", " مع سحب لون"].map(extra => ({
    id: "dynamic-" + length + extra, name: "صبغه  شعر " + length + extra, section_id: "hair", category_id: "dye",
    price_halalas: 45000, duration_minutes: 90, active: 1,
  }))));
  settings.holidays = [{ date: "2026-12-18" }];
  const aiTurns = [];
  const chat = createAssistantConversation(api, async text => {
    aiTurns.push(text);
    if (text !== "هلا") return null;
    return { intents: ["greeting"], reply: "أهلاً" };
  });
  const ask = async q => { assert.equal(await chat.submit(q), null); return chat.getSnapshot().reply; };
  assert.match((await ask("هلا")).text, /أهلاً/);
  assert.match((await ask("ايه ابغى خدمه")).text, /قسم/);
  assert.match((await ask("خدمه للشعر")).text, /الشعر/);
  const menu = await ask("صبغه");
  assert.match(menu.text, /طول/);
  assert.equal(menu.actions.length, 6);
  assert.match((await ask("صبغة شعر طويل")).text, /أي يوم/);
  assert.equal(chat.getSnapshot().context.serviceId, "dynamic-طويل");
  for (const q of ["ممكن بكرا", "اللي هو بكرا", "غدا", "تاريخ 12/18", "18", "يوم 18 من شهر 12"]) {
    assert.match((await ask(q)).text, /أقرب موعد/, q);
    assert.equal(chat.getSnapshot().context.date, "2026-12-18");
  }
  const why = await ask("طيب ليش مافي ؟");
  assert.match(why.text, /جدول الصالون/);
  const results = await ask("ايه من الافضل ايوا");
  assert.match(results.text, /19\/12\/2026/);
  assert.equal(results.actions.filter(a => a.type === "alternative").length, 2);
  assert.equal(results.reviewReady, undefined);
  assert.equal(chat.getSnapshot().context.date, "2026-12-18");
  assert.equal(chat.getSnapshot().context.time, null);
  assert.match((await ask("ايوا شوفي يوم مناسب او متاح")).text, /خيارات/);
  assert.deepEqual(calls.filter(([p]) => p.endsWith("/availability")).map(([, q]) => q.date), ["2026-12-19", "2026-12-19"]);
  const sections = await ask("ايش الخدمات المتوفره طيب");
  assert.match(sections.text, /الأظافر/);
  assert.deepEqual(chat.getSnapshot().context, createAssistantContext());
  assert.deepEqual(aiTurns, [
    "هلا",
    "ايه ابغى خدمه",
    "خدمه للشعر",
    "صبغه",
    "صبغة شعر طويل",
    "ممكن بكرا",
    "اللي هو بكرا",
    "غدا",
    "تاريخ 12/18",
    "18",
    "يوم 18 من شهر 12",
    "طيب ليش مافي ؟",
    "ايه من الافضل ايوا",
    "ايوا شوفي يوم مناسب او متاح",
    "ايش الخدمات المتوفره طيب"
  ]);
});

test("narrow current catalog by hair length and then bleach without guessing a service ID", async () => {
  const { catalog, submit, context, reply } = fixture();
  catalog.splice(0, 2, ...["صبغة شعر قصير", "صبغة شعر طويل", "صبغه شعر طويل مع سحب لون", "صبغة شعر طويل جداً"].map((name, i) =>
    ({ ...catalog[0], name, id: "variant-" + i })));
  await submit("صبغه");
  await submit("طويل");
  assert.match(reply().text, /سحب لون/);
  assert.equal(context().serviceId, null);
  await submit("بدون سحب لون");
  assert.equal(context().serviceId, "variant-1");
});

test("ambiguous dates offer both readings and bare numbers need a known month", async () => {
  const { submit, reply, context, getSnapshot } = fixture();
  await submit("صبغة شعر");
  await submit("١٨");
  assert.match(reply().text, /شهر/);
  await submit("١٢/٠٥/٢٠٩٩");
  assert.deepEqual(reply().actions.map(a => a.date), ["2099-05-12", "2099-12-05"]);
  assert.equal(context().date, null);
  assert.equal(getSnapshot().memory.date.status, "unknown");
  await submit(reply().actions[1]);
  assert.equal(context().date, "2099-12-05");
  assert.equal(getSnapshot().memory.date.value.exact, "2099-12-05");
});

test("memory clears an incompatible exact time when period changes", async () => {
  const { createAssistantConversationMemory, applyConversationTurn } =
    await import("../src/helpers/assistantConversationContext.ts");

  let memory = createAssistantConversationMemory();

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: { time: { exact: "15:00", period: "afternoon" } },
  });

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: { time: { exact: null, period: "morning" } },
  });

  assert.equal(memory.time.value.exact, null);
  assert.equal(memory.time.value.period, "morning");
});

test("memory does not retain the previous staff ID after a name correction", async () => {
  const { createAssistantConversationMemory, applyConversationTurn } =
    await import("../src/helpers/assistantConversationContext.ts");

  let memory = createAssistantConversationMemory();

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: { staff: { staffId: "staff-a", name: "Staff A" } },
  });

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: { staff: { staffId: null, name: "Staff B" } },
  });

  assert.equal(memory.staff.value.staffId, null);
  assert.equal(memory.staff.value.name, "Staff B");
});

test("service changes clear incompatible attributes but preserve budget and date", async () => {
  const { createAssistantConversationMemory, applyConversationTurn } =
    await import("../src/helpers/assistantConversationContext.ts");

  let memory = createAssistantConversationMemory();

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: {
      requestedService: { serviceId: "color", label: "Hair color" },
      hairLength: "long",
      bleaching: "with",
      budgetHalalas: 30000,
      date: { exact: "2099-06-15", range: null },
      staff: { staffId: "staff-a", name: "Staff A" },
    },
    candidateServiceIds: ["color-long", "color-bleach"],
  });

  memory = applyConversationTurn(memory, {
    text: "",
    serviceChanged: true,
    explicit: {
      requestedService: { serviceId: "nails", label: "Manicure" },
    },
  });

  assert.equal(memory.requestedService.value.serviceId, "nails");
  assert.equal(memory.attributes.hairLength.value, null);
  assert.equal(memory.attributes.bleaching.value, null);
  assert.equal(memory.staff.value, null);
  assert.deepEqual(memory.candidateServiceIds, []);
  assert.equal(memory.budget.value, 30000);
  assert.equal(memory.date.value.exact, "2099-06-15");
});

test("service refinement preserves relevant attributes and preferences", async () => {
  const { createAssistantConversationMemory, applyConversationTurn } =
    await import("../src/helpers/assistantConversationContext.ts");

  let memory = createAssistantConversationMemory();

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: {
      requestedService: { serviceId: "color", label: "Hair color" },
      hairLength: "long",
      bleaching: "without",
      budgetHalalas: 30000,
    },
    candidateServiceIds: ["color-long"],
  });

  memory = applyConversationTurn(memory, {
    text: "",
    serviceChanged: false,
    explicit: {
      requestedService: { serviceId: "color-long", label: "Long hair color" },
    },
  });

  assert.equal(memory.attributes.hairLength.value, "long");
  assert.equal(memory.attributes.bleaching.value, "without");
  assert.equal(memory.budget.value, 30000);
});

test("memory preserves explicit language against inferred language", async () => {
  const { createAssistantConversationMemory, applyConversationTurn } =
    await import("../src/helpers/assistantConversationContext.ts");

  let memory = createAssistantConversationMemory();

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: { language: "ar" },
  });

  memory = applyConversationTurn(memory, {
    text: "",
    inferred: { language: "en" },
  });

  assert.equal(memory.language.value, "ar");

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: { language: "en" },
  });

  assert.equal(memory.language.value, "en");
  assert.equal(memory.language.status, "corrected");
});

test("memory validates and deduplicates recommendation preferences", async () => {
  const { createAssistantConversationMemory, applyConversationTurn } =
    await import("../src/helpers/assistantConversationContext.ts");

  let memory = createAssistantConversationMemory();

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: {
      recommendationPreferences: [
        "lower_price",
        "lower_price",
        "highest_rating",
        "invalid",
      ],
    },
  });

  assert.deepEqual(memory.recommendationPreferences.value, [
    "lower_price",
    "highest_rating",
  ]);

  memory = applyConversationTurn(memory, {
    text: "",
    inferred: {
      recommendationPreferences: ["sooner_availability"],
    },
  });

  assert.deepEqual(memory.recommendationPreferences.value, [
    "lower_price",
    "highest_rating",
  ]);
});

test("clearing budget preserves other preferences and blocks inference", async () => {
  const { createAssistantConversationMemory, applyConversationTurn } =
    await import("../src/helpers/assistantConversationContext.ts");

  let memory = createAssistantConversationMemory();

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: {
      budgetHalalas: 30000,
      language: "ar",
      date: { exact: "2099-06-15", range: null },
    },
  });

  memory = applyConversationTurn(memory, {
    text: "",
    clearPreferences: ["budget"],
  });

  assert.equal(memory.budget.value, null);
  assert.equal(memory.budget.status, "cleared");
  assert.equal(memory.language.value, "ar");
  assert.equal(memory.date.value.exact, "2099-06-15");

  memory = applyConversationTurn(memory, {
    text: "",
    inferred: { budgetHalalas: 50000 },
  });

  assert.equal(memory.budget.value, null);

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: { budgetHalalas: 40000 },
  });

  assert.equal(memory.budget.value, 40000);
});

test("clearing a service removes dependent preferences", async () => {
  const { createAssistantConversationMemory, applyConversationTurn } =
    await import("../src/helpers/assistantConversationContext.ts");

  let memory = createAssistantConversationMemory();

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: {
      requestedService: { serviceId: "color", label: "Hair color" },
      hairLength: "long",
      bleaching: "with",
      budgetHalalas: 30000,
      staff: { staffId: "staff-a", name: "Staff A" },
    },
    candidateServiceIds: ["color-long"],
    pendingClarification: {
      id: "hair-1",
      kind: "hair_length",
      options: ["short", "long"],
    },
  });

  memory = applyConversationTurn(memory, {
    text: "",
    clearPreferences: ["requestedService"],
  });

  assert.equal(memory.requestedService.value, null);
  assert.equal(memory.attributes.hairLength.value, null);
  assert.equal(memory.attributes.bleaching.value, null);
  assert.equal(memory.staff.value, null);
  assert.equal(memory.pendingClarification, null);
  assert.equal(memory.consent, null);
  assert.deepEqual(memory.candidateServiceIds, []);
  assert.equal(memory.budget.value, 30000);
});

test("pending clarification survives informational turns until resolved", async () => {
  const { createAssistantConversationMemory, applyConversationTurn } =
    await import("../src/helpers/assistantConversationContext.ts");

  let memory = createAssistantConversationMemory();

  memory = applyConversationTurn(memory, {
    text: "",
    pendingClarification: {
      id: "hair-1",
      kind: "hair_length",
      options: ["short", "long", "long", ""],
    },
  });

  assert.deepEqual(memory.pendingClarification.options, ["short", "long"]);

  memory = applyConversationTurn(memory, {
    text: "",
    topic: "pricing",
  });

  assert.equal(memory.pendingClarification.id, "hair-1");

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: { hairLength: "long" },
    pendingClarification: null,
  });

  assert.equal(memory.pendingClarification, null);
  assert.equal(memory.attributes.hairLength.value, "long");
});

test("service transition and reset remove obsolete clarification", async () => {
  const { createAssistantConversationMemory, applyConversationTurn } =
    await import("../src/helpers/assistantConversationContext.ts");

  let memory = createAssistantConversationMemory();

  memory = applyConversationTurn(memory, {
    text: "",
    explicit: {
      language: "ar",
      recommendationPreferences: ["lower_price"],
    },
    pendingClarification: {
      id: "hair-1",
      kind: "hair_length",
      options: ["short", "long"],
    },
  });

  memory = applyConversationTurn(memory, {
    text: "",
    serviceChanged: true,
  });

  assert.equal(memory.pendingClarification, null);
  assert.equal(memory.language.value, "ar");

  memory = createAssistantConversationMemory();

  assert.equal(memory.language.value, null);
  assert.equal(memory.recommendationPreferences.value, null);
  assert.equal(memory.pendingClarification, null);
});


test("V3 Gemini memory isolation ignores undeclared text preferences", async () => {
  fixture();

  const conversation = createAssistantConversation(api, async () => ({
    intents: ["greeting"],
    serviceIds: [],
    reply: "هلا وسهلا",
    explicitPreferences: [],
  }));

  await conversation.submit("شعري طويل وسعر الصبغة 500 ريال");

  const memory = conversation.getSnapshot().memory;

  assert.equal(memory.topic, "social");
  assert.equal(memory.budget.value, null);
  assert.equal(memory.attributes.hairLength.value, null);
});

test("V3 explicit budget survives Gemini misclassification", async () => {
  fixture();

  const conversation = createAssistantConversation(api, async () => ({
    intents: ["greeting"],
    serviceIds: [],
    reply: "هلا وسهلا",
    explicitPreferences: [],
  }));

  assert.equal(
    await conversation.submit("ميزانيتي 500 ريال"),
    null
  );

  let memory = conversation.getSnapshot().memory;

  assert.equal(memory.budget.value, 50000);
  assert.equal(memory.budget.source, "explicit");
  assert.equal(memory.budget.status, "provided");

  assert.equal(
    await conversation.submit("خلي ميزانيتي 300 ريال"),
    null
  );

  memory = conversation.getSnapshot().memory;

  assert.equal(memory.budget.value, 30000);
  assert.equal(memory.budget.source, "explicit");
  assert.equal(memory.budget.status, "corrected");

  await conversation.submit("سعر الصبغة 700 ريال");

  memory = conversation.getSnapshot().memory;

  assert.equal(memory.budget.value, 30000);
  assert.equal(memory.budget.source, "explicit");
  assert.equal(memory.consent, null);
});

test("V3 Gemini explicit budget correction updates memory", async () => {
  fixture();

  let budget = 500;

  const conversation = createAssistantConversation(api, async () => ({
    intents: ["booking"],
    serviceIds: [],
    budget: String(budget),
    explicitPreferences: ["budget"],
    reply: "حاضر",
  }));

  await conversation.submit("ميزانيتي 500 ريال");

  assert.equal(
    conversation.getSnapshot().memory.budget.value,
    50000
  );

  budget = 300;

  await conversation.submit("ميزانيتي 300 ريال");

  const memory = conversation.getSnapshot().memory;

  assert.equal(memory.budget.value, 30000);
  assert.equal(memory.budget.source, "explicit");
  assert.equal(memory.budget.status, "corrected");
});

test("V3 Gemini inferred budget cannot override explicit budget", async () => {
  fixture();

  let interpretation = null;

  const conversation = createAssistantConversation(
    api,
    async () => interpretation
  );

  await conversation.submit("ميزانيتي 500 ريال");

  interpretation = {
    intents: ["greeting"],
    serviceIds: [],
    budget: "100",
    explicitPreferences: [],
    reply: "حاضر",
  };

  await conversation.submit("هلا");

  const memory = conversation.getSnapshot().memory;

  assert.equal(memory.budget.value, 50000);
  assert.equal(memory.budget.source, "explicit");
});

test("V3 Gemini false explicit budget declaration cannot override memory", async () => {
  fixture();

  let interpretation = null;

  const conversation = createAssistantConversation(
    api,
    async () => interpretation
  );

  await conversation.submit("ميزانيتي 500 ريال");

  interpretation = {
    intents: ["greeting"],
    serviceIds: [],
    budget: "100",
    explicitPreferences: ["budget"],
    reply: "حاضر",
  };

  await conversation.submit("هلا");

  const memory = conversation.getSnapshot().memory;

  assert.equal(memory.budget.value, 50000);
  assert.equal(memory.budget.source, "explicit");
});

test("V3 unavailable Gemini preserves legacy preference extraction", async () => {
  fixture();

  const conversation = createAssistantConversation(
    api,
    async () => null
  );

  await conversation.submit(
    "ميزانيتي 300 ريال شعري طويل بدون سحب اللون"
  );

  const memory = conversation.getSnapshot().memory;

  assert.equal(memory.budget.value, 30000);
  assert.equal(memory.attributes.hairLength.value, "long");
  assert.equal(memory.attributes.bleaching.value, "without");
});

function budgetChat() {
  const { catalog, settings, calls } = fixture();
  catalog[0].name = "صبغة شعر طويل";
  catalog[0].price_halalas = 70000;
  catalog.push({ ...catalog[0], id: "short", name: "صبغة شعر قصير", price_halalas: 20000 });
  const chat = createAssistantConversation(api, async text => ({
    intents: [text.includes("بكرة") ? "booking" : "other"],
    service: "صبغة", serviceIds: [], reply: "اقتراح وهمي",
  }));
  const ask = async text => {
    assert.equal(await chat.submit(text), null);
    return chat.getSnapshot();
  };
  return { ask, catalog, calls, settings };
}

test("budget corrections preserve dye, afternoon and separate price consent from review", async () => {
  const { ask, calls } = budgetChat();
  assert.match((await ask("أبغى أصبغ شعري")).reply.text, /طول/);
  assert.equal((await ask("شعري طويل وبدون سحب لون")).context.serviceId, "color");
  assert.match((await ask("ميزانيتي 500 ريال")).reply.text, /500/);
  const corrected = await ask("خلي ميزانيتي 300 ريال");
  assert.equal(corrected.memory.budget.value, 30000);
  assert.equal(corrected.memory.priceAcceptance.status, "pending");
  const day = await ask("أبغى بكرة العصر");
  assert.equal(day.context.date, tomorrow);
  assert.equal(day.memory.time.value.period, "afternoon");
  assert.equal(calls.some(([path]) => path.endsWith("/availability")), false);
  const accepted = await ask("ايوا");
  assert.equal(accepted.memory.priceAcceptance.status, "accepted");
  assert.equal(accepted.memory.consent, null);
  assert.ok(accepted.reply.actions.some(a => a.type === "staff"));
  assert.doesNotMatch(accepted.reply.text, /يناسبك السعر/);
  assert.ok(calls.some(([path, q]) => path.endsWith("/availability") && q.date === tomorrow));
});

test("recommendations use current catalog prices, hair length and scoped yes", async () => {
  const { ask, catalog } = budgetChat();
  await ask("أبغى أصبغ شعري");
  await ask("2. شعري طويل وبدون سحب لون");
  await ask("ميزانيتي 300 ريال");
  const menu = await ask("وش تنصحيني يناسب ميزانيتي؟");
  assert.equal(menu.context.serviceId, "color");
  assert.deepEqual(menu.reply.actions.map(a => a.id), ["blowdry", "nails"]);
  assert.match(menu.reply.actions[0].label, /80\.5 ريال/);
  assert.match((await ask("في صبغه ب 300")).reply.text, /خدمات ثانية/);
  catalog.find(s => s.id === "blowdry").price_halalas = 30100;
  const accepted = await ask("ايوا");
  assert.deepEqual(accepted.reply.actions.map(a => a.id), ["nails"]);
  assert.equal(accepted.memory.priceAcceptance?.status, "pending");
  assert.equal((await ask("ايوا")).memory.consent, null);
});

test("price change requires fresh acceptance", async () => {
  const { ask, catalog } = budgetChat();
  await ask("أبغى أصبغ شعري");
  await ask("شعري طويل وبدون سحب لون");
  await ask("ميزانيتي 300 ريال");
  catalog[0].price_halalas = 75000;
  const result = await ask("ايوا");
  assert.match(result.reply.text, /750/);
  assert.equal(result.memory.priceAcceptance.status, "pending");
});

test("closed afternoon offers scoped alternative search after price approval", async () => {
  const { ask, settings } = budgetChat();
  settings.holidays = [{date: tomorrow}];
  await ask("أبغى أصبغ شعري");
  await ask("شعري طويل وبدون سحب لون");
  await ask("ميزانيتي 300 ريال");
  await ask("أبغى بكرة العصر");
  const first = await ask("ايوا");
  assert.equal(first.memory.consent.action, "alternative_search");
  const second = await ask("ايوا");
  assert.ok(second.reply.actions.some(a => a.type === "alternative" && a.time === "15:00"));
  assert.equal(second.context.time, null);
});

test("selecting a specialist retains the afternoon window", async () => {
  const { ask } = budgetChat();
  await ask("أبغى أصبغ شعري");
  await ask("شعري طويل وبدون سحب لون");
  const day = await ask("أبغى بكرة العصر");
  const staff = day.reply.actions.find(a => a.type === "staff");
  assert.ok(staff);
  const result = await ask(staff);
  const times = result.reply.actions.filter(a => a.type === "booking");
  assert.ok(times.length);
  assert.ok(times.every(a => a.time >= "15:00" && a.time < "18:00"));
});

test("a hypothetical question does not approve a pending price", async () => {
  const { ask, calls } = budgetChat();
  await ask("أبغى أصبغ شعري");
  await ask("شعري طويل وبدون سحب لون");
  await ask("ميزانيتي 300 ريال");
  const question = await ask("وإذا ما فيه موعد بكرة؟");
  assert.match(question.reply.text, /نتحقق/);
  const answer = await ask("ايوا");
  assert.equal(answer.reply.priceAcceptance.status, "pending");
  assert.equal(answer.context.date, tomorrow);
  assert.equal(calls.some(([path]) => path.endsWith("/availability")), false);
});

test("budget option whose price rose cannot silently replace the selected service", async () => {
  const { ask, catalog } = budgetChat();
  await ask("أبغى أصبغ شعري");
  await ask("شعري طويل وبدون سحب لون");
  await ask("ميزانيتي 300 ريال");
  const menu = await ask("طيب شي يناسب ميزانيتي");
  const choice = menu.reply.actions.find(a => a.id === "blowdry");
  assert.ok(choice);
  catalog.find(row => row.id === "blowdry").price_halalas = 35000;
  const result = await ask(choice);
  assert.match(result.reply.text, /350 ريال/);
  assert.equal(result.context.serviceId, "color");
  assert.equal(result.memory.requestedService.value.serviceId, "color");
});

test("live Saudi budget conversation keeps service across bare numbers and short advice", async () => {
  const { ask } = budgetChat();
  await ask("هلا");
  assert.match((await ask("ابغى اصبغ شعري")).reply.text, /طول/);
  await ask("شعري طويل وبدون سحب لون");
  assert.equal((await ask("ميزانيتي 500")).memory.budget.value, 50000);
  const corrected = await ask("خلي ميزانيتي 300");
  assert.equal(corrected.memory.budget.value, 30000);
  assert.equal(corrected.context.serviceId, "color");
  const advice = await ask("وش تنصحي");
  assert.deepEqual(advice.reply.actions.map(a => a.id), ["blowdry", "nails"]);
  assert.equal(advice.context.serviceId, "color");
  assert.equal(advice.memory.consent, null);
});

for (const question of ["في صبغه ب 300", "في عندكم صبغة ب 300 ريال ؟", "عندكم صبغة بـ٣٠٠؟"]) {
  test("dye limit without catalog ids: " + question, async () => {
    const { ask } = budgetChat();
    await ask("ابغى اصبغ شعري");
    await ask("شعري طويل وبدون سحب لون");
    await ask("ميزانيتي 300");
    const answer = await ask(question);
    assert.match(answer.reply.text, /ما لقيت صبغة/);
    assert.equal(answer.context.serviceId, "color");
    assert.equal(answer.memory.budget.value, 30000);
    assert.deepEqual((await ask("ايوا")).reply.actions.map(a => a.id), ["blowdry", "nails"]);
  });
}

test("dye price question includes exact boundary and excludes unsuitable lengths", async () => {
  const { ask, catalog } = budgetChat();
  await ask("ابغى اصبغ شعري");
  await ask("شعري طويل وبدون سحب لون");
  await ask("ميزانيتي 500");
  catalog[0].price_halalas = 30000;
  const result = await ask("في عندكم صبغة ب 300 ريال ؟");
  assert.deepEqual(result.reply.actions.map(a => a.id), ["color"]);
  assert.match(result.reply.actions[0].label, /300 ريال/);
  assert.equal(result.memory.budget.value, 50000);
});

test("yes follows one-off price limit without replacing the saved budget or accepting price", async () => {
  const { ask } = budgetChat();
  await ask("ابغى اصبغ شعري");
  await ask("شعري طويل وبدون سحب لون");
  await ask("ميزانيتي 500");
  await ask("في عندكم صبغة ب 80 ريال ؟");
  const result = await ask("ايوا");
  assert.deepEqual(result.reply.actions.map(a => a.id), ["nails"]);
  assert.equal(result.memory.budget.value, 50000);
  assert.equal(result.memory.priceAcceptance.status, "pending");
  assert.equal(result.memory.consent, null);
});

function realDyeMenu() {
  const session = budgetChat();
  const { catalog } = session;
  catalog.splice(1, 2);
  for (const [id, name, price, duration] of [
    ["brow", "صبغة حواجب", 30, 15],
    ["brows", "تشقير وصبغة حواجب", 60, 35],
    ["roots", "صبغة جذور", 150, 45],
    ["synthetic", "صبغة شعر — اختبار فقط", 250, 90],
    ["xs", "صبغة شعر قصير جداً", 300, 60],
  ]) catalog.push({ ...catalog[0], id, name, price_halalas: price * 100, duration_minutes: duration });
  return session;
}

test("live catalog never substitutes brow, roots, test or very short dye for long hair", async () => {
  const { ask, catalog } = realDyeMenu();
  await ask("ابغى اصبغ شعري");
  await ask("شعري طويل وبدون سحب لون");
  await ask("ميزانيتي 300");
  catalog.push({ ...catalog[0], id: "bleach", name: "صبغة شعر طويل مع سحب لون", price_halalas: 26000 });
  const result = await ask("في صبغة ب 300 ريال");
  assert.match(result.reply.text, /ما لقيت صبغة/);
  assert.equal(result.reply.actions.length, 0);
  const options = await ask("ايوا");
  assert.deepEqual(options.reply.actions.map(a => a.id), ["nails"]);
  assert.equal(options.context.serviceId, "color");
});

test("fresh dye budget question asks for length and carries its ceiling into the answer", async () => {
  const { ask } = realDyeMenu();
  const prompt = await ask("في صبغة ب 300 ريال");
  assert.match(prompt.reply.text, /طول شعرك/);
  assert.equal(prompt.reply.actions.length, 0);
  const result = await ask("شعري قصير جداً");
  assert.deepEqual(result.reply.actions.map(a => a.id), ["xs"]);
  assert.equal(result.memory.budget.value, null);
  assert.equal(result.context.serviceId, null);
});

test("test-only service is not sent in the assistant catalog", async () => {
  realDyeMenu();
  const rows = await api.loadAssistantCatalog();
  assert.ok(!rows.some(row => row.id === "synthetic"));
  assert.ok(rows.some(row => row.id === "brow"));
});

test("agent protocol owns conversation, keeps preferences before selection and renders Core options", async () => {
  const {catalog} = fixture();
  catalog[0].name = "صبغة شعر طويل";
  catalog[0].price_halalas = 70000;
  catalog.push({...catalog[0],id:"light",name:"صبغة شعر طويل مع سحب لون",price_halalas:95000});
  const interpret = async () => assert.fail("legacy interpreter reached");
  const plans = [
    {action:"reply",reply:"يا هلا!",clarification:"none"},
    {action:"reply",reply:"وش طول شعرك؟",requestedService:"صبغة شعر",clarification:"hair_length"},
    {action:"reply",reply:"مع سحب لون أو بدون؟",hairLength:"long",clarification:"bleaching"},
    {action:"show_services",reply:"الصبغات المناسبة أعلى من ميزانيتك، تبغين بدائل؟",budgetHalalas:50000,maxPriceHalalas:50000,serviceIds:[],clarification:"recommendation"},
    {action:"show_services",reply:"أكيد، هذي خيارات تناسبك.",serviceIds:["blowdry","nails"],maxPriceHalalas:50000,clarification:"none"},
  ];
  interpret.agent = async (text,history,rows,memory) => {
    if (text === "ميزانيتي 500") {
      assert.equal(memory.hairLength.value,"long");
      assert.equal(memory.pendingClarification.kind,"bleaching");
      assert.equal(rows.find(s=>s.id==="color").priceHalalas,70000);
    }
    if (text === "ايه") assert.equal(memory.budget.value,50000);
    return {protocol:"agent-v1",...plans.shift()};
  };
  const chat=createAssistantConversation(api,interpret);
  for (const q of ["igh","ابغى اصبغ شعري","شعري طويل","ميزانيتي 500","ايه"]) assert.equal(await chat.submit(q),null);
  const result=chat.getSnapshot();
  assert.equal(result.memory.budget.value,50000);
  assert.equal(result.memory.attributes.hairLength.value,"long");
  assert.equal(result.memory.pendingClarification,null);
  assert.equal(result.context.serviceId,null);
  assert.match(result.reply.text,/80.5 ريال/);
  assert.deepEqual(result.reply.actions.map(a=>a.id),["blowdry","nails"]);
});

test("agent availability reads Core, respects budget and requires verified handoff button", async () => {
  const {catalog,calls}=fixture(); catalog[0].price_halalas=70000;
  const interpret = async()=>assert.fail("legacy interpreter called");
  const plans=[
    {action:"check_availability",reply:"بشيك",serviceId:"color",date,period:"afternoon",budgetHalalas:30000},
    {action:"check_availability",reply:"تمام",acceptPrice:true},
  ];
  interpret.agent=async()=>({protocol:"agent-v1",...plans.shift()});
  const chat=createAssistantConversation(api,interpret);
  assert.equal(await chat.submit("صبغة بكرة العصر وميزانيتي 300"),null);
  assert.match(chat.getSnapshot().reply.text,/700 ريال/);
  assert.equal(calls.some(([p])=>p.endsWith("/availability")),false);
  assert.equal(await chat.submit("يناسبني"),null);
  const state=chat.getSnapshot();
  assert.equal(state.memory.priceAcceptance.status,"accepted");
  assert.ok(state.reply.actions.some(a=>a.type==="staff"));
  const staff=state.reply.actions.find(a=>a.type==="staff");
  assert.equal(await chat.submit(staff),null);
  const options=chat.getSnapshot().reply.actions.filter(a=>a.type==="booking");
  assert.ok(options.length);
  assert.ok(options.every(a=>a.time>="15:00"&&a.time<"18:00"));
  const handoff=await chat.submit(options[0]);
  assert.equal(handoff.serviceId,"color");
  assert.equal(handoff.date,date);
});

test("agent failure explicitly reports unavailable and never runs legacy interpreter",async()=>{
  fixture();
  const interpret=async()=>assert.fail("legacy interpreter reached");
  interpret.agent=async()=>({intents:["booking"]});
  const chat=createAssistantConversation(api,interpret);
  assert.equal(await chat.submit("هلا"),null);
  assert.match(chat.getSnapshot().reply.text,/ما قدرت أتصل بالمساعد الذكي/);
  assert.equal(chat.getSnapshot().context.serviceId,null);
});

test("reset invalidates in-flight agent result",async()=>{
  fixture();
  let release, started;
  const begun=new Promise(resolve=>{started=resolve;});
  const interpret=async()=>assert.fail();
  interpret.agent=async()=>new Promise(resolve=>{release=resolve;started();});
  const chat=createAssistantConversation(api,interpret);
  const turn=chat.submit("test");
  await begun;
  chat.reset();
  release({protocol:"agent-v1",action:"reply",reply:"stale"});
  assert.equal(await turn,null);
  assert.equal(chat.getSnapshot().messages.length,1);
});

test("agent checks availability of the sole prior verified option without repeating the service",async()=>{
  for (const target of [undefined,"color"]) {
    const {calls}=fixture();
    const interpret=async()=>assert.fail("legacy interpreter reached");
    const plans=[
      {action:"show_services",reply:"هذي الخدمة",serviceIds:["color"],requestedService:"صبغة شعر"},
      {action:"check_availability",reply:"بشيك",date,period:"afternoon",...(target ? {availabilityServiceId:target} : {})},
    ];
    interpret.agent=async()=>({protocol:"agent-v1",...plans.shift()});
    const chat=createAssistantConversation(api,interpret);
    assert.equal(await chat.submit("ودي أصبغ"),null);
    assert.equal(chat.getSnapshot().context.serviceId,null);
    assert.deepEqual(chat.getSnapshot().memory.candidateServiceIds,["color"]);
    assert.equal(await chat.submit("بكرة العصر"),null);
    const state=chat.getSnapshot();
    assert.ok(calls.some(([p,q])=>p==="/api/core/staff" && q.serviceId==="color"));
    assert.ok(calls.some(([p,q])=>p==="/api/core/availability" && q.date===date));
    assert.equal(state.context.serviceId,"color");
    assert.equal(state.memory.requestedService.value.serviceId,null);
    assert.ok(state.reply.actions.some(a=>a.type==="staff"));
    assert.equal(state.memory.consent,null);
  }
});

test("agent does not guess from multiple prior services or restore a cleared service",async()=>{
  for (const options of [
    {ids:["color","roots"],clearPreferences:[]},
    {ids:["color"],clearPreferences:["requestedService"]},
  ]) {
    const {calls}=fixture();
    const interpret=async()=>assert.fail("legacy interpreter reached");
    const plans=[
      {action:"show_services",reply:"خيارات",serviceIds:options.ids},
      {action:"check_availability",reply:"بشيك",date,clearPreferences:options.clearPreferences},
    ];
    interpret.agent=async()=>({protocol:"agent-v1",...plans.shift()});
    const chat=createAssistantConversation(api,interpret);
    await chat.submit("وش عندكم");
    assert.equal(await chat.submit("بكرة"),null);
    assert.equal(chat.getSnapshot().context.serviceId,null);
    assert.equal(calls.some(([p])=>p==="/api/core/staff"),false);
  }
});

test("agent searches beyond a declined day with openings and keeps the requested period", async () => {
  const {staff,calls}=fixture();
  staff.length=1;
  const interpret=async()=>assert.fail("legacy interpreter reached");
  const plans=[
    {action:"show_services",reply:"تفاصيل الخدمة",serviceIds:["color"]},
    {action:"check_availability",reply:"بشيك",date:tomorrow,period:"afternoon"},
    {action:"search_next",reply:"بشيك",period:"afternoon"},
  ];
  interpret.agent=async()=>({protocol:"agent-v1",...plans.shift()});
  const chat=createAssistantConversation(api,interpret);
  await chat.submit("أبغى صبغة");
  await chat.submit("بكرة العصر");
  assert.ok(chat.getSnapshot().reply.actions.some(a=>a.type==="booking"));
  calls.length=0;
  assert.equal(await chat.submit("ما يناسبني بكرة شوفي لي أقرب يوم ثاني متاح بنفس الفترة"),null);
  const nextDay=addDaysISO(tomorrow,1);
  assert.deepEqual(calls.filter(([p])=>p==="/api/core/availability").map(([,q])=>q.date),[nextDay]);
  const state=chat.getSnapshot();
  const slots=state.reply.actions.filter(a=>a.type==="alternative");
  assert.equal(slots.length,2);
  assert.ok(slots.every(s=>s.date===nextDay && s.time>="15:00" && s.time<"18:00"));
  assert.equal(state.context.serviceId,"color");
  assert.equal(state.context.time,null);
  assert.equal(state.memory.consent,null);
});

test("agent does not carry a declined day search across a service change or unrelated reply",async()=>{
  for (const changed of [true,false]) {
    const {calls}=fixture();
    const interpret=async()=>assert.fail("legacy interpreter reached");
    const plans=[
      {action:"check_availability",reply:"المواعيد",serviceId:"color",date:tomorrow,period:"afternoon"},
      ...(changed?[]:[{action:"reply",reply:"يا هلا"}]),
      {action:"search_next",reply:"بحث",...(changed?{serviceId:"roots"}:{})},
    ];
    interpret.agent=async()=>({protocol:"agent-v1",...plans.shift()});
    const chat=createAssistantConversation(api,interpret);
    await chat.submit("صبغة بكرة العصر");
    assert.ok(chat.getSnapshot().reply.actions.some(a=>a.type==="staff"));
    if(!changed) await chat.submit("شكراً");
    calls.length=0;
    assert.equal(await chat.submit("أقرب موعد"),null);
    assert.ok(calls.every(([p,q])=>p!=="/api/core/availability" || q.date===tomorrow));
    assert.equal(chat.getSnapshot().reply.actions.some(a=>a.type==="alternative"),false);
  }
});

test("agent skips a day without matching times and never hands off a proposed slot",async()=>{
  const {calls,staff,day}=fixture();
  staff.length=1;
  const interpret=async()=>assert.fail("legacy interpreter reached");
  const plans=[
    {action:"check_availability",reply:"المواعيد",serviceId:"color",date:tomorrow,period:"afternoon"},
    {action:"search_next",reply:"بحث",availabilityServiceId:"color"},
  ];
  interpret.agent=async()=>({protocol:"agent-v1",...plans.shift()});
  const chat=createAssistantConversation({...api,loadAssistantDay:async(s,d)=>{
    day.scheduleWindows=[{startTime:"09:00",endTime:d===addDaysISO(tomorrow,1)?"12:00":"18:00"}];
    return api.loadAssistantDay(s,d);
  }},interpret);
  await chat.submit("صبغة بكرة العصر");
  calls.length=0;
  assert.equal(await chat.submit("أبغى أقرب يوم ثاني"),null);
  assert.deepEqual(calls.filter(([p])=>p==="/api/core/availability").map(([,q])=>q.date),
    [addDaysISO(tomorrow,1),addDaysISO(tomorrow,2)]);
  const choice=chat.getSnapshot().reply.actions.find(a=>a.type==="alternative");
  assert.ok(choice && choice.date===addDaysISO(tomorrow,2) && choice.time==="15:00");
  assert.equal(chat.getSnapshot().context.staffId,null);
  assert.equal(await chat.submit(choice),null);
  assert.equal(chat.getSnapshot().context.date,choice.date);
  assert.equal(chat.getSnapshot().reply.reviewReady,true);
});

async function agentClockAfterAlternative({endTime="19:00",plan={},text="طيب عندها الساعة 5 العصر بنفس اليوم؟"}={}) {
  const {staff,catalog,day,settings,calls}=fixture();
  staff.length=1;
  catalog[0].duration_minutes=120;
  day.scheduleWindows=[{startTime:"12:00",endTime}];
  settings.slotStepMin=5;
  const offeredDay=addDaysISO(tomorrow,1);
  const plans=[
    {action:"check_availability",serviceId:"color",date:tomorrow,period:"afternoon"},
    {action:"search_next"},
    {action:"check_availability",staff:"أمل",period:"afternoon",...plan},
  ];
  const interpret=async()=>assert.fail("legacy interpreter reached");
  const sent=[];
  interpret.agent=async(_text,_history,_catalog,memory)=>{
    sent.push(memory);
    return {protocol:"agent-v1",reply:"بشيك",...plans.shift()};
  };
  const chat=createAssistantConversation(api,interpret);
  await chat.submit("صبغة بكرة العصر");
  await chat.submit("شوفي أقرب يوم ثاني");
  const choices=chat.getSnapshot().reply.actions.filter(a=>a.type==="alternative");
  assert.equal(choices.length,2);
  assert.ok(choices.every(a=>a.date===offeredDay));
  calls.length=0;
  assert.equal(await chat.submit(text),null);
  return {state:chat.getSnapshot(),offeredDay,calls,sent,chat,plans};
}

test("agent exact clock survives a period-only plan after a suggested day",async()=>{
  const {state,offeredDay,calls}=await agentClockAfterAlternative({plan:{date:addDaysISO(tomorrow,1)}});
  assert.equal(state.memory.time.value.exact,"17:00");
  assert.deepEqual(state.context,{serviceId:"color",date:offeredDay,staffId:"a",time:"17:00"});
  assert.deepEqual(state.reply.actions.filter(a=>a.type==="booking").map(a=>a.time),["17:00"]);
  assert.match(state.reply.text,/05:00 م/);
  assert.equal(state.memory.consent,null);
  assert.ok(calls.filter(([p])=>p.endsWith("/availability")).length>=2);
});

test("agent exact clock checks the uniquely suggested day when the model omits date",async()=>{
  const {state,offeredDay,calls}=await agentClockAfterAlternative({plan:{time:"17:00"}});
  assert.equal(state.context.date,offeredDay);
  assert.equal(state.context.time,"17:00");
  assert.ok(calls.filter(([p])=>p.endsWith("/availability")).every(([,q])=>q.date===offeredDay));
});

test("agent exact clock unavailable for full service duration never lists other starts as matches",async()=>{
  const {state,offeredDay}=await agentClockAfterAlternative({endTime:"18:55",text:"عندها الساعة ٥ العصر؟"});
  assert.equal(state.context.date,offeredDay);
  assert.equal(state.context.time,null);
  assert.equal(state.reply.search?.preferences.time,"17:00");
  assert.match(state.reply.text,/05:00 م/);
  assert.ok(!state.reply.actions.some(a=>a.type==="booking"));
});

test("agent exact clock fallback does not guess from ranges, exclusions or ambiguous hours",async()=>{
  for (const text of ["بعد الساعة 5 العصر","الساعة 5 العصر أو 6؟","الساعة 5:00؟","أي وقت العصر","غير الساعة 5 العصر"]) {
    const {state}=await agentClockAfterAlternative({text,plan:{date:addDaysISO(tomorrow,1)}});
    assert.equal(state.memory.time.value.exact,null,text);
    assert.equal(state.context.time,null,text);
    assert.ok(state.reply.actions.filter(a=>a.type==="booking").length>1,text);
  }
});

test("agent exact clock uses explicit date and minutes instead of previous alternatives",async()=>{
  const newDay=addDaysISO(tomorrow,3);
  const {state}=await agentClockAfterAlternative({
    text:"الساعة ٤:٣٥ العصر",plan:{date:newDay,time:"04:35"},
  });
  assert.equal(state.context.date,newDay);
  assert.equal(state.context.time,"16:35");
  assert.match(state.reply.text,/04:35 م/);
  assert.equal(state.memory.consent,null);
});

test("agent exact clock respects explicit removal of the time constraint",async()=>{
  const {state}=await agentClockAfterAlternative({
    text:"الغوا شرط الساعة 5 العصر",plan:{date:addDaysISO(tomorrow,1),clearPreferences:["time"]},
  });
  assert.equal(state.memory.time.status,"cleared");
  assert.equal(state.context.time,null);
  assert.ok(state.reply.actions.filter(a=>a.type==="booking").length>1);
});

test("agent offered date wins over a stale date echoed with an exact time",async()=>{
  const {state,offeredDay,calls,sent,chat,plans}=await agentClockAfterAlternative({
    plan:{date:tomorrow,time:"17:00",availabilityServiceId:"color"}
  });
  assert.deepEqual(state.context,{serviceId:"color",staffId:"a",time:"17:00",date:offeredDay});
  assert.equal(state.memory.date.value.exact,offeredDay);
  assert.equal(state.memory.consent,null);
  const reads=calls.filter(([p])=>p.endsWith("/availability"));
  assert.ok(reads.length>=2 && reads.every(([,q])=>q.date===offeredDay));
  assert.equal(sent[2].date.value.exact,tomorrow);
  assert.equal(sent[2].lastOfferedDate,offeredDay);
  assert.equal(sent[1].lastOfferedDate,undefined);
  plans.push({action:"check_availability",time:"16:00"});
  calls.length=0;
  assert.equal(await chat.submit("طيب الساعة ٤ العصر؟"),null);
  assert.equal(sent[3].lastOfferedDate,undefined);
  assert.equal(sent[3].date.value.exact,offeredDay);
  assert.equal(chat.getSnapshot().context.date,offeredDay);
  assert.equal(chat.getSnapshot().context.time,"16:00");
});

test("agent offered date is used when a time-only follow-up omits the date",async()=>{
  const {state,offeredDay}=await agentClockAfterAlternative({text:"الساعة ٥ العصر؟"});
  assert.equal(state.memory.date.value.exact,offeredDay);
  assert.equal(state.context.date,offeredDay);
  assert.equal(state.memory.consent,null);
});

test("agent offered date can be replaced by an explicit return to the original day",async()=>{
  for(const [text,plan] of [
    ["رجعيها لبكرة، بكرة الساعة 5 العصر",{date:tomorrow}],
    [tomorrow+" الساعة 5 العصر",{date:tomorrow}],
    ["ارجعي للتاريخ الأول الساعة 5 العصر",{dateReference:"previous_request"}],
    ["بكرة الساعة 5 العصر",{dateReference:"last_offer",date:addDaysISO(tomorrow,1)}],
  ]){
    const {state}=await agentClockAfterAlternative({text,plan:{time:"17:00",...plan}});
    assert.equal(state.context.date,tomorrow,text);
    assert.equal(state.memory.date.value.exact,tomorrow,text);
  }
});

test("agent offered date reference survives a period-only query with an incorrect date",async()=>{
  const {state,offeredDay}=await agentClockAfterAlternative({
    text:"طيب بنفس اليوم العصر؟",plan:{dateReference:"last_offer",date:tomorrow}
  });
  assert.equal(state.context.date,offeredDay);
  assert.equal(state.context.time,null);
  assert.equal(state.memory.date.value.exact,offeredDay);
});

test("agent offered date is never used after clearing the day or changing service",async()=>{
  const cleared=await agentClockAfterAlternative({plan:{date:tomorrow,clearPreferences:["date"]}});
  assert.equal(cleared.state.context.date,null);
  assert.equal(cleared.state.memory.date.status,"cleared");
  assert.ok(!cleared.calls.some(([p])=>p.endsWith("/availability")));
  const changed=await agentClockAfterAlternative({plan:{serviceId:"roots",date:tomorrow}});
  assert.equal(changed.state.context.serviceId,"roots");
  assert.equal(changed.state.context.date,tomorrow);
});

test("agent offered date with no full slot never falls back to the declined day",async()=>{
  const {state,offeredDay,calls}=await agentClockAfterAlternative({endTime:"18:55",plan:{date:tomorrow}});
  assert.equal(state.context.date,offeredDay);
  assert.equal(state.reply.search.after,offeredDay);
  assert.equal(state.reply.search.preferences.time,"17:00");
  assert.ok(calls.filter(([p])=>p.endsWith("/availability")).every(([,q])=>q.date===offeredDay));
  assert.ok(!state.reply.actions.some(a=>a.type==="booking"));
});

test("agent offered date is not today or the rejected day when the user refers to the same day",async()=>{
  for(const [text,plan] of [
    ["الساعة 5 العصر بنفس اليوم؟",{date:todayISO()}],
    ["الساعة 5 العصر نفس اليوم؟",{date:tomorrow,dateReference:"previous_request"}],
    ["مو بكرة، نفس اليوم الساعة 5 العصر؟",{date:tomorrow,time:"17:00",dateReference:"last_offer"}],
  ]){
    const {state,offeredDay}=await agentClockAfterAlternative({text,plan});
    assert.equal(state.context.date,offeredDay,text);
    assert.equal(state.memory.date.value.exact,offeredDay);
    assert.equal(state.memory.date.source,"inferred");
  }
});
