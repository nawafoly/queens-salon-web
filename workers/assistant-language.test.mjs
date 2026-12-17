import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const sources = new URL("../src/", import.meta.url).href;

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (
      context.parentURL?.startsWith(sources) &&
      specifier.startsWith(".") &&
      !/\.[a-z]+$/.test(specifier)
    ) {
      return next(specifier + ".ts", context);
    }

    return next(specifier, context);
  },
});

const {
  assistantSearchTokens,
  matchAssistantServices,
  resolveAssistantServices,
  isAssistantDurationQuestion,
  isAssistantPriceQuestion,
} = await import("../src/helpers/assistantLanguage.ts");

hooks.deregister();

const catalog = [
  {
    id: "color",
    name: "صبغة شعر",
    sectionTitle: "الشعر",
    category: "الصبغات",
  },
  {
    id: "roots",
    name: "صبغة جذور",
    sectionTitle: "الشعر",
    category: "الصبغات",
  },
  {
    id: "blowdry",
    name: "استشوار",
    sectionTitle: "الشعر",
    category: "تصفيف الشعر",
  },
  {
    id: "manicure",
    name: "مانيكير",
    sectionTitle: "الأظافر",
    category: "العناية بالأظافر",
  },
  {
    id: "pedicure",
    name: "باديكير",
    sectionTitle: "الأظافر",
    category: "العناية بالأظافر",
  },
  {
    id: "cut",
    name: "قص شعر",
    sectionTitle: "الشعر",
    category: "قص الشعر",
  },
];

const ids = (input) =>
  matchAssistantServices(input, catalog).map(service => service.id);

test("extracts service terms from natural Arabic questions", () => {
  assert.deepEqual(
    assistantSearchTokens("كم سعر صبغة الشعر عندكم؟"),
    ["صبغه", "شعر"]
  );
});

test("recognizes direct service price questions", () => {
  assert.equal(ids("كم سعر صبغة الشعر عندكم؟")[0], "color");
});

test("recognizes Saudi booking phrases", () => {
  assert.equal(ids("أبغى أحجز صبغة شعر")[0], "color");
  assert.equal(ids("أبي أحجز صبغة شعر")[0], "color");
});

test("recognizes service synonyms", () => {
  assert.equal(ids("صبغات الشعر")[0], "color");
  assert.equal(ids("بكم السشوار؟")[0], "blowdry");
  assert.equal(ids("كم سعر منكير؟")[0], "manicure");
  assert.equal(ids("بكم بدكير؟")[0], "pedicure");
});

test("recognizes duration questions", () => {
  for (const input of [
    "كم مدتها؟",
    "كم مدة صبغة الشعر؟",
    "كم تستغرق؟",
    "كم تاخذ وقت؟",
    "كم دقيقة؟",
  ]) {
    assert.equal(isAssistantDurationQuestion(input), true, input);
  }
});

test("recognizes price questions", () => {
  for (const input of [
    "كم سعرها؟",
    "بكم؟",
    "كم تكلفة الخدمة؟",
    "كم حسابها؟",
  ]) {
    assert.equal(isAssistantPriceQuestion(input), true, input);
  }
});

test("context-only questions do not invent service matches", () => {
  assert.deepEqual(ids("كم سعرها؟"), []);
  assert.deepEqual(ids("كم مدتها؟"), []);
});

test("unrelated requests never suggest arbitrary services", () => {
  assert.deepEqual(ids("كم سعر السيارة؟"), []);
  assert.deepEqual(ids("أبغى بيتزا"), []);
});

test("ambiguous color requests never suggest nail services", () => {
  const results = ids("صبغة");

  assert.ok(results.includes("color"));
  assert.ok(results.includes("roots"));
  assert.ok(!results.includes("manicure"));
  assert.ok(!results.includes("pedicure"));
});

test("specific service requests rank exact names first", () => {
  assert.equal(ids("صبغة جذور")[0], "roots");
  assert.equal(ids("قص شعر")[0], "cut");
});

test("empty inputs never return arbitrary matches", () => {
  assert.deepEqual(ids(""), []);
  assert.deepEqual(ids("؟"), []);
  assert.deepEqual(ids("123"), []);
});

test("prototype names never become service matches", () => {
  for (const input of [
    "constructor",
    "__proto__",
    "toString",
  ]) {
    assert.deepEqual(ids(input), []);
  }
});

test("aliases ignore inherited keys even when other service words match", () => {
  assert.deepEqual(assistantSearchTokens("constructor"), ["constructor"]);
  assert.deepEqual(ids("constructor صبغة شعر"), []);
});

test("exact names outrank section hits but equal and partial matches require clarification", () => {
  const resolve = (query, rows = catalog) => resolveAssistantServices(query, rows);
  assert.equal(resolve("كم تاخذ صبغة الشعر؟").kind, "exact");
  assert.equal(resolve("جذور").kind, "unique");
  assert.equal(resolve("صبغة").kind, "ambiguous");
  assert.equal(resolve("بكم منكير؟", [...catalog, { ...catalog[3], id: "second" }]).kind, "ambiguous");
  assert.equal(resolve("صبغة شعر", [catalog[1]]).kind, "none");
  assert.equal(resolve("مين متوفرة بكرة؟").kind, "none");
});
