import { normalizeArabic } from "./bookingAssistant";

export type PreferenceStatus = "unknown" | "provided" | "corrected" | "cleared";
export type PreferenceSource = "unknown" | "explicit" | "inferred";
export type ConversationTopic =
  | "none"
  | "booking"
  | "catalog"
  | "pricing"
  | "availability"
  | "offers"
  | "contact"
  | "social";
export type ConversationIntent =
  | "unknown"
  | "book"
  | "price"
  | "duration"
  | "offers"
  | "contact"
  | "browse"
  | "refine"
  | "clarify"
  | "greeting"
  | "other";
export type HairLength = "very_short" | "short" | "medium" | "long" | "very_long";
export type BleachPreference = "with" | "without";
export type TimePeriod = "morning" | "afternoon" | "evening";

export type ScalarPreference<T> = Readonly<{
  status: PreferenceStatus;
  source: PreferenceSource;
  value: T | null;
}>;

export type RequestedServiceValue = Readonly<{
  serviceId: string | null;
  label: string | null;
}>;
export type DatePreferenceValue = Readonly<{
  exact: string | null;
  range: Readonly<{ start: string; end: string }> | null;
}>;
export type TimePreferenceValue = Readonly<{
  exact: string | null;
  period: TimePeriod | null;
}>;
export type StaffPreferenceValue = Readonly<{
  staffId: string | null;
  name: string | null;
}>;

export type AlternativeSearchConsent = Readonly<{
  action: "alternative_search";
  id: string;
  serviceId: string;
  date: string | null;
  staffId: string | null;
  staffName: string | null;
  time: string | null;
  afternoon: boolean;
  searchAfter: string;
}>;
export type BookingReviewConsent = Readonly<{
  action: "booking_review";
  id: string;
  serviceId: string;
  date: string;
  staffId: string;
  time: string;
}>;
export type AssistantConsent = AlternativeSearchConsent | BookingReviewConsent;

export type PriceAcceptance = Readonly<{
  serviceId: string;
  priceHalalas: number;
  budgetHalalas: number;
  status: "pending" | "accepted";
}>;

export type ConversationLanguage = "ar" | "en" | "fr";

export type RecommendationPreference =
  | "lower_price"
  | "sooner_availability"
  | "highest_rating"
  | "preferred_staff";

export type PendingClarification = Readonly<{
  id: string;
  kind:
    | "service"
    | "hair_length"
    | "bleaching"
    | "budget"
    | "date"
    | "time"
    | "staff"
    | "recommendation";
  options: readonly string[];
}>;

export type ClearablePreference =
  | "language"
  | "budget"
  | "requestedService"
  | "hairLength"
  | "bleaching"
  | "date"
  | "time"
  | "staff"
  | "recommendationPreferences";

export type AssistantConversationMemory = Readonly<{
  language: ScalarPreference<ConversationLanguage>;
  recommendationPreferences: ScalarPreference<readonly RecommendationPreference[]>;
  pendingClarification: PendingClarification | null;
  topic: ConversationTopic;
  intent: ConversationIntent;
  budget: ScalarPreference<number>;
  requestedService: ScalarPreference<RequestedServiceValue>;
  candidateServiceIds: readonly string[];
  attributes: Readonly<{
    hairLength: ScalarPreference<HairLength>;
    bleaching: ScalarPreference<BleachPreference>;
  }>;
  date: ScalarPreference<DatePreferenceValue>;
  time: ScalarPreference<TimePreferenceValue>;
  staff: ScalarPreference<StaffPreferenceValue>;
  priceAcceptance: PriceAcceptance | null;
  consent: AssistantConsent | null;
}>;

export type ConversationFacts = Partial<{
  language: ConversationLanguage;
  recommendationPreferences: readonly RecommendationPreference[];
  budgetHalalas: number;
  requestedService: RequestedServiceValue;
  hairLength: HairLength;
  bleaching: BleachPreference;
  date: DatePreferenceValue;
  time: TimePreferenceValue;
  staff: StaffPreferenceValue;
}>;

export type ConversationClassification = Readonly<{
  topic: ConversationTopic;
  intent: ConversationIntent;
}>;

export type ConversationInterpretationSource = "gemini" | "legacy";

export type ConversationTurnUpdate = Readonly<{
  interpretationSource?: ConversationInterpretationSource;
  clearPreferences?: readonly ClearablePreference[];
  pendingClarification?: PendingClarification | null;
  serviceChanged?: boolean;
  text: string;
  topic?: ConversationClassification | null;
  explicit?: ConversationFacts;
  inferred?: ConversationFacts;
  candidateServiceIds?: readonly string[];
  priceAcceptance?: PriceAcceptance | null;
  consent?: AssistantConsent | null;
}>;

const maxHalalas = 100_000_000;
const informationalTopics = new Set<ConversationTopic>(["pricing", "contact", "offers", "social"]);

function unknown<T>(): ScalarPreference<T> {
  return { status: "unknown", source: "unknown", value: null };
}

export function createAssistantConversationMemory(): AssistantConversationMemory {
  return {
    language: unknown(),
    recommendationPreferences: unknown(),
    pendingClarification: null,
    topic: "none",
    intent: "unknown",
    budget: unknown(),
    requestedService: unknown(),
    candidateServiceIds: [],
    attributes: { hairLength: unknown(), bleaching: unknown() },
    date: unknown(),
    time: unknown(),
    staff: unknown(),
    priceAcceptance: null,
    consent: null,
  };
}

function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isClock(value: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function validToken(value: string) {
  return value === value.trim() && value.length > 0 && value.length <= 128 &&
    !/[/\\?#]/.test(value) && !["__proto__", "prototype", "constructor"].includes(value);
}

function cleanIds(values: readonly string[]) {
  const ids: string[] = [];
  for (const id of values) {
    if (!validToken(id) || ids.includes(id)) continue;
    ids.push(id);
    if (ids.length === 40) break;
  }
  return ids;
}

function sameValue<T>(left: T, right: T) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function assign<T>(
  current: ScalarPreference<T>,
  value: T,
  source: "explicit" | "inferred",
): ScalarPreference<T> {
  if (source === "inferred" && current.source === "explicit" && current.status !== "unknown") {
    return current;
  }
  if (current.value !== null && sameValue(current.value, value)) {
    if (current.source === "explicit" || current.source === source) return current;
    return { ...current, source };
  }
  const correcting = current.status === "provided" || current.status === "corrected";
  return { status: correcting ? "corrected" : "provided", source, value };
}

function cleared<T>(): ScalarPreference<T> {
  return {
    status: "cleared",
    source: "explicit",
    value: null,
  };
}

function clearConversationPreference(
  memory: AssistantConversationMemory,
  preference: ClearablePreference,
): AssistantConversationMemory {
  switch (preference) {
    case "language":
      return { ...memory, language: cleared() };

    case "budget":
      return { ...memory, budget: cleared() };

    case "requestedService":
      return {
        ...memory,
        requestedService: cleared(),
        candidateServiceIds: [],
        attributes: {
          hairLength: cleared(),
          bleaching: cleared(),
        },
        staff: cleared(),
        pendingClarification: null,
        consent: null,
      };

    case "hairLength":
      return {
        ...memory,
        attributes: {
          ...memory.attributes,
          hairLength: cleared(),
        },
      };

    case "bleaching":
      return {
        ...memory,
        attributes: {
          ...memory.attributes,
          bleaching: cleared(),
        },
      };

    case "date":
      return { ...memory, date: cleared(), consent: null };

    case "time":
      return { ...memory, time: cleared(), consent: null };

    case "staff":
      return { ...memory, staff: cleared(), consent: null };

    case "recommendationPreferences":
      return { ...memory, recommendationPreferences: cleared() };

    default:
      return memory;
  }
}

function updateFacts(
  memory: AssistantConversationMemory,
  facts: ConversationFacts | undefined,
  source: "explicit" | "inferred",
): AssistantConversationMemory {
  if (!facts) return memory;
  let next = memory;

  if (facts.language && ["ar", "en", "fr"].includes(facts.language)) {
    next = {
      ...next,
      language: assign(next.language, facts.language, source),
    };
  }

  if (Array.isArray(facts.recommendationPreferences)) {
    const allowed = new Set<RecommendationPreference>([
      "lower_price",
      "sooner_availability",
      "highest_rating",
      "preferred_staff",
    ]);

    const preferences = [...new Set(
      facts.recommendationPreferences.filter(value => allowed.has(value))
    )];

    if (preferences.length > 0) {
      next = {
        ...next,
        recommendationPreferences: assign(
          next.recommendationPreferences,
          preferences,
          source,
        ),
      };
    }
  }

  if (facts.budgetHalalas !== undefined && Number.isSafeInteger(facts.budgetHalalas) &&
      facts.budgetHalalas > 0 && facts.budgetHalalas <= maxHalalas) {
    next = { ...next, budget: assign(next.budget, facts.budgetHalalas, source) };
  }
  if (facts.requestedService) {
    const requestedService = {
      serviceId: facts.requestedService.serviceId && validToken(facts.requestedService.serviceId)
        ? facts.requestedService.serviceId : null,
      label: facts.requestedService.label?.trim().slice(0, 120) || null,
    };
    if (requestedService.serviceId || requestedService.label) {
      const current = next.requestedService;
      const updated = assign(current, requestedService, source);
      next = {
        ...next,
        requestedService: updated,
        candidateServiceIds: source === "explicit" || updated !== current
          ? [] : next.candidateServiceIds,
      };
    }
  }
  if (facts.hairLength) {
    next = { ...next, attributes: {
      ...next.attributes,
      hairLength: assign(next.attributes.hairLength, facts.hairLength, source),
    } };
  }
  if (facts.bleaching) {
    next = { ...next, attributes: {
      ...next.attributes,
      bleaching: assign(next.attributes.bleaching, facts.bleaching, source),
    } };
  }
  if (facts.date) {
    const exact = facts.date.exact && isCalendarDate(facts.date.exact) ? facts.date.exact : null;
    const range = facts.date.range && isCalendarDate(facts.date.range.start) &&
      isCalendarDate(facts.date.range.end) && facts.date.range.start <= facts.date.range.end
      ? facts.date.range : null;
    if ((exact || range) && !(exact && range)) {
      next = { ...next, date: assign(next.date, { exact, range }, source) };
    }
  }
  if (facts.time) {
    const exact = facts.time.exact && isClock(facts.time.exact) ? facts.time.exact : null;
    const period = facts.time.period ?? null;
    const current = next.time.value;
    if (exact || period) {
      next = { ...next, time: assign(next.time, {
        exact: exact ?? (period ? null : current?.exact ?? null),
        period: period ?? (exact ? null : current?.period ?? null),
      }, source) };
    }
  }
  if (facts.staff) {
    const staffId = facts.staff.staffId && validToken(facts.staff.staffId) ? facts.staff.staffId : null;
    const name = facts.staff.name?.trim().slice(0, 80) || null;
    if (staffId || name) {
      const current = next.staff.value;
      next = { ...next, staff: assign(next.staff, {
        staffId: staffId ?? (name && name !== current?.name ? null : current?.staffId ?? null),
        name: name ?? (staffId && staffId !== current?.staffId ? null : current?.name ?? null),
      }, source) };
    }
  }
  return next;
}

export function readBudgetHalalas(text: string): number | null {
  const normalized = normalizeArabic(text);
  const match = /(?:ميزاني(?:تي|ه)|بحدود|حدود|اقل من|حد(?:ي|ه) الاقصى)\s+(\d{1,7})(?:\s*(ريال(?:ات)?|هلله|هللات))?/.exec(normalized);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount) || amount < 1) return null;
  const halalas = (match[2] ?? "").startsWith("هلل") ? amount : amount * 100;
  return halalas <= maxHalalas ? halalas : null;
}

export function readHairLength(text: string): HairLength | null {
  const match = /(?:^|\s)(طويل جدا|قصير جدا|متوسط|طويل|قصير)(?=\s|$)/.exec(normalizeArabic(text));
  if (!match) return null;
  switch (match[1]) {
    case "قصير جدا": return "very_short";
    case "قصير": return "short";
    case "متوسط": return "medium";
    case "طويل جدا": return "very_long";
    case "طويل": return "long";
    default: return null;
  }
}

export function readBleachPreference(text: string): BleachPreference | null {
  const normalized = normalizeArabic(text);
  if (/بدون سحب (?:ال)?لون/.test(normalized)) return "without";
  if (/مع سحب (?:ال)?لون/.test(normalized)) return "with";
  return null;
}

export function readTimePeriod(text: string): TimePeriod | null {
  const normalized = normalizeArabic(text);
  if (/(?:^|\s)(?:الفجر|الصبح|صباحا|صباح)(?:\s|$)/.test(normalized)) return "morning";
  if (/(?:^|\s)العصر(?:\s|$)/.test(normalized)) return "afternoon";
  if (/(?:^|\s)(?:المغرب|مساء|مسا|الليل)(?:\s|$)/.test(normalized)) return "evening";
  return null;
}

export function classifyConversationUtterance(text: string): ConversationClassification | null {
  const normalized = normalizeArabic(text).replace(/[؟?،,!\s]+/g, " ").trim();
  if (!normalized) return null;
  if (/تواصل|اتصال|رقم (?:الجوال|الهاتف|التواصل)|واتس|whatsapp|موقع|عنوان|وينكم|اوقات الدوام|ساعات العمل/.test(normalized)) {
    return { topic: "contact", intent: "contact" };
  }
  if (/عروض|(?:^|\s)(?:ال)?عرض(?:\s|$)|خصم|خصومات|تخفيض|برومو|كوبون|offer|discount/.test(normalized)) {
    return { topic: "offers", intent: "offers" };
  }
  if (/(?:سعر|اسعار|بكم|تكلفه|تكلفتها|كم تكلف|كم يكلف|كم حسابها|price|pricing)/.test(normalized)) {
    return { topic: "pricing", intent: "price" };
  }
  if (/(?:مده|مدتها|مدته|كم تاخذ|كم ياخذ|كم تستغرق|كم يستغرق|كم دقيقه|كم ساعه|duration)/.test(normalized)) {
    return { topic: "booking", intent: "duration" };
  }
  if (/^(?:(?:ايه|ايوه|ايوا|نعم|طيب) )?(?:(?:ابي|ابغي|ابغا|ودي|ممكن) )?(?:احجز )?خدمه$/.test(normalized) ||
      /^(?:طيب )?(?:ايش|وش|ايه|اعرضي|وريني) (?:عندكم )?(?:ال)?خدمات(?:كم)?(?: (?:ال)?متوفره| (?:ال)?متاحه| عندكم| طيب)*$/.test(normalized)) {
    return { topic: "catalog", intent: "browse" };
  }
  if (readHairLength(normalized) || readBleachPreference(normalized)) {
    return { topic: "booking", intent: "refine" };
  }
  if (readBudgetHalalas(normalized) !== null || readTimePeriod(normalized)) {
    return { topic: "booking", intent: "refine" };
  }
  if (/احجز|حجز|موعد|مواعيد|متاح|متوفر|فاضيه|book|reservation|available|slots/.test(normalized)) {
    return { topic: "availability", intent: "book" };
  }
  if (/^(?:السلام عليكم|وعليكم السلام|يا هلا|هلا|اهلا|اهلين|مرحبا|hi|hello|شكرا|يعطيك العافيه|مين انتي|من انتي|help|merci|bonjour)(?:\b| |$)/.test(normalized)) {
    return { topic: "social", intent: "greeting" };
  }
  return null;
}

export function applyConversationTurn(
  memory: AssistantConversationMemory,
  input: ConversationTurnUpdate,
): AssistantConversationMemory {
  const useLegacyParser = input.interpretationSource !== "gemini";
  const classification = input.topic ??
    (useLegacyParser ? classifyConversationUtterance(input.text) : null);
  let next: AssistantConversationMemory = {
    ...memory,
    ...(classification && { topic: classification.topic, intent: classification.intent }),
    consent: null,
  };

  if (input.serviceChanged) {
    next = {
      ...next,
      requestedService: unknown(),
      candidateServiceIds: [],
      attributes: {
        hairLength: unknown(),
        bleaching: unknown(),
      },
      staff: unknown(),
      consent: null,
    };
  }

  const explicit: ConversationFacts = { ...input.explicit };
  const budgetHalalas = readBudgetHalalas(input.text);
  if (budgetHalalas !== null) explicit.budgetHalalas = budgetHalalas;

  if (useLegacyParser) {

    if (!informationalTopics.has(classification?.topic ?? memory.topic)) {
      const hairLength = readHairLength(input.text);
      const bleaching = readBleachPreference(input.text);
      const period = readTimePeriod(input.text);

      if (hairLength) explicit.hairLength = hairLength;
      if (bleaching) explicit.bleaching = bleaching;
      if (period) explicit.time = {
        exact: explicit.time?.exact ?? null,
        period,
      };
    }
  }

  next = updateFacts(next, explicit, "explicit");
  next = updateFacts(next, input.inferred, "inferred");
  if (input.candidateServiceIds !== undefined) {
    next = { ...next, candidateServiceIds: cleanIds(input.candidateServiceIds) };
  }
  if (input.serviceChanged) {
    next = { ...next, pendingClarification: null };
  }

  if (input.pendingClarification === null) {
    next = { ...next, pendingClarification: null };
  } else if (input.pendingClarification) {
    const clarification = input.pendingClarification;

    const allowedKinds = new Set<PendingClarification["kind"]>([
      "service",
      "hair_length",
      "bleaching",
      "budget",
      "date",
      "time",
      "staff",
      "recommendation",
    ]);

    if (
      typeof clarification.id === "string" &&
      clarification.id.trim().length > 0 &&
      clarification.id.length <= 200 &&
      allowedKinds.has(clarification.kind) &&
      Array.isArray(clarification.options)
    ) {
      const options = [...new Set(
        clarification.options
          .filter(value =>
            typeof value === "string" &&
            value.trim().length > 0 &&
            value.length <= 200
          )
          .map(value => value.trim())
      )].slice(0, 40);

      next = {
        ...next,
        pendingClarification: {
          id: clarification.id.trim(),
          kind: clarification.kind,
          options,
        },
      };
    }
  }

  for (const preference of input.clearPreferences ?? []) {
    next = clearConversationPreference(next, preference);
  }

  const priceScopeChanged =
    input.serviceChanged ||
    memory.budget.value !== next.budget.value ||
    memory.requestedService.value?.serviceId !==
      next.requestedService.value?.serviceId ||
    input.clearPreferences?.some(value =>
      value === "budget" ||
      value === "requestedService" ||
      value === "hairLength" ||
      value === "bleaching"
    );

  if (priceScopeChanged) {
    next = { ...next, priceAcceptance: null };
  }

  if (input.priceAcceptance !== undefined) {
    const acceptance = input.priceAcceptance;

    next = {
      ...next,
      priceAcceptance:
        acceptance &&
        acceptance.budgetHalalas === next.budget.value &&
        acceptance.serviceId === next.requestedService.value?.serviceId &&
        !input.clearPreferences?.some(value =>
          value === "budget" ||
          value === "requestedService" ||
          value === "hairLength" ||
          value === "bleaching"
        )
          ? acceptance
          : null,
    };
  }

  if (input.consent && !input.clearPreferences?.length) {
    next = { ...next, consent: input.consent };
  }
  return next;
}

export function alternativeSearchConsent(scope: {
  serviceId: string;
  date: string | null;
  searchAfter: string;
  staffId: string | null;
  staffName: string | null;
  time: string | null;
  afternoon: boolean;
}): AlternativeSearchConsent | null {
  if (!validToken(scope.serviceId) || !isCalendarDate(scope.searchAfter)) return null;
  if (scope.date !== null && !isCalendarDate(scope.date)) return null;
  if (scope.staffId !== null && !validToken(scope.staffId)) return null;
  if (scope.time !== null && !isClock(scope.time)) return null;
  const staffName = scope.staffName?.trim().slice(0, 80) || null;
  const id = [
    scope.serviceId, scope.date ?? "", scope.searchAfter, scope.staffId ?? "",
    staffName ?? "", scope.time ?? "", scope.afternoon ? "afternoon" : "",
  ].map(encodeURIComponent).join("|");
  return {
    action: "alternative_search",
    id: "alternative_search:" + id,
    serviceId: scope.serviceId,
    date: scope.date,
    staffId: scope.staffId,
    staffName,
    time: scope.time,
    afternoon: scope.afternoon,
    searchAfter: scope.searchAfter,
  };
}

export function bookingReviewConsent(scope: {
  serviceId: string;
  date: string;
  staffId: string;
  time: string;
}): BookingReviewConsent | null {
  if (!validToken(scope.serviceId) || !validToken(scope.staffId) ||
      !isCalendarDate(scope.date) || !isClock(scope.time)) return null;
  const id = [scope.serviceId, scope.date, scope.staffId, scope.time].map(encodeURIComponent).join("|");
  return {
    action: "booking_review",
    id: "booking_review:" + id,
    ...scope,
  };
}

export function alternativeSearchMatches(
  memory: AssistantConversationMemory,
  scope: Parameters<typeof alternativeSearchConsent>[0],
) {
  const expected = alternativeSearchConsent(scope);
  return Boolean(expected && memory.consent?.action === "alternative_search" &&
    memory.consent.id === expected.id);
}

export function bookingReviewMatches(
  memory: AssistantConversationMemory,
  scope: { serviceId: string | null; date: string | null; staffId: string | null; time: string | null },
) {
  if (!scope.serviceId || !scope.date || !scope.staffId || !scope.time) return false;
  const expected = bookingReviewConsent({
    serviceId: scope.serviceId,
    date: scope.date,
    staffId: scope.staffId,
    time: scope.time,
  });
  return Boolean(expected && memory.consent?.action === "booking_review" &&
    memory.consent.id === expected.id);
}


export function resolvePriceAcceptance(
  previous: PriceAcceptance | null,
  scope: {
    serviceId: string;
    priceHalalas: number;
    budgetHalalas: number | null;
  },
  explicitAcceptance = false,
): PriceAcceptance | null {
  const { serviceId, priceHalalas, budgetHalalas } = scope;

  if (
    !validToken(serviceId) ||
    !Number.isSafeInteger(priceHalalas) ||
    priceHalalas < 0 ||
    budgetHalalas === null ||
    !Number.isSafeInteger(budgetHalalas) ||
    budgetHalalas <= 0 ||
    budgetHalalas > maxHalalas ||
    priceHalalas <= budgetHalalas
  ) {
    return null;
  }

  const sameScope =
    previous?.serviceId === serviceId &&
    previous.priceHalalas === priceHalalas &&
    previous.budgetHalalas === budgetHalalas;

  const accepted = sameScope && (
    previous.status === "accepted" ||
    (previous.status === "pending" && explicitAcceptance)
  );

  return {
    serviceId,
    priceHalalas,
    budgetHalalas,
    status: accepted ? "accepted" : "pending",
  };
}