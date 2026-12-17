import { normalizeArabic } from "./bookingAssistant";

export type SearchableAssistantService = {
  id: string;
  name: string;
  sectionTitle: string;
  category: string;
  durationMin?: number;
};

const aliases: Record<string, string> = {
  صبغات: "صبغه",
  صبغ: "صبغه",
  تلوين: "صبغه",
  اسعار: "سعر",
  مدتها: "مده",
  مدته: "مده",
  سعرها: "سعر",
  سعره: "سعر",
  حلاقه: "قص",
  سشوار: "استشوار",
  سيشوار: "استشوار",
  استيشوار: "استشوار",
  منكير: "مانيكير",
  مناكير: "مانيكير",
  مانكير: "مانيكير",
  بدكير: "باديكير",
  بديكير: "باديكير",
};

const stopWords = new Set([
  "كم", "وكم", "وسعرها", "ومدتها", "سعر", "بكم", "تكلفه", "تكلف", "تكلفتها", "حسابها", "يكلف", "قائمه", "اسعاركم",
  "عندكم", "عندكن", "عندك", "لديكم",
  "ابي", "ابغي", "ابغا", "اريد", "ودي", "اسوي", "اغير", "غيري", "تغيير", "الي", "بدل",
  "ممكن", "لو", "سمحتي", "سمحت", "فضلك", "لوسمحتي",
  "خدمه", "حجز", "احجز", "احجزي", "لي", "لها", "فيها", "عليها", "علي", "عليه", "هالخدمه", "للخدمه", "لهالخدمه",
  "موعد", "مواعيد", "اوقات", "متاح", "متاحه", "متوفر", "متوفره", "فاضيه", "مين", "متي", "اقرب",
  "يوم", "بكره", "غدا", "غد", "بعد", "جاي", "قادم", "تاريخ",
  "احد", "اثنين", "ثلاثاء", "اربعاء", "خميس", "جمعه", "سبت",
  "مده", "دقيقه", "ساعه", "تاخذ", "ياخذ", "تستغرق", "يستغرق", "وقت",
  "في", "فيه", "من", "عن", "هل", "وش", "ايش", "هي", "هذا", "هذي",
  "سلام", "عليكم", "مرحبا", "هلا", "اهلا",
  "عرض", "عروض", "خصم", "خصومات", "عروضكم", "وعروض", "وخصومات", "والخصومات",
  "تخفيض", "تخفيضات", "برومو", "كوبون", "offer", "offers", "discount", "discounts",
  "price", "pricing", "duration", "book", "booking", "reservation", "available", "slots", "timeslots",
  "today", "now", "day", "after", "tomorrow", "next", "sunday", "monday", "tuesday",
  "wednesday", "thursday", "friday", "saturday",
]);

function canonicalWord(word: string): string {
  const stripped =
    word.startsWith("ال") && word.length >= 4
      ? word.slice(2)
      : word;

  return Object.hasOwn(aliases, stripped) ? aliases[stripped] : stripped;
}

// A number only constrains duration when paired with a unit. Dates, prices
// and clock times must never be interpreted as a service length.
const durationPattern = /(?:^|\s)(?:لمده\s+)?(\d+)\s*(دقيقه|دقايق|دقائق|ساعه|ساعات)(?=$|[\s؟?،,.!])/;

export function requestedDurationMinutes(value: string): number | undefined {
  const match = durationPattern.exec(normalizeArabic(value));
  if (!match) return undefined;
  return Number(match[1]) * (match[2].startsWith("ساع") ? 60 : 1);
}

export function assistantSearchTokens(value: string): string[] {
  const words = normalizeArabic(value)
    .replace(durationPattern, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

  return [...new Set(
    words
      .map(canonicalWord)
      .filter(word =>
        word.length >= 2 &&
        !stopWords.has(word) &&
        !/^\d+$/.test(word)
      )
  )];
}

export function resolveAssistantServices<T extends SearchableAssistantService>(
  input: string,
  catalog: readonly T[],
): { kind: "none" | "exact" | "unique" | "ambiguous"; matches: T[] } {
  const query = assistantSearchTokens(input);

  if (!query.length) return { kind: "none", matches: [] };

  const minutes = requestedDurationMinutes(input);
  const ranked = catalog.flatMap(service => {
    if (minutes !== undefined) {
      const named = requestedDurationMinutes(service.name);
      if ((service.durationMin ?? named) !== minutes || (named !== undefined && named !== minutes)) return [];
    }
    const name = assistantSearchTokens(service.name);
    const category = assistantSearchTokens(service.category);
    const section = assistantSearchTokens(service.sectionTitle);

    const nameHits = query.filter(word => name.includes(word)).length;

    const matched = query.filter(word =>
      name.includes(word) ||
      category.includes(word) ||
      section.includes(word)
    ).length;

    if (matched !== query.length || nameHits === 0) return [];

    const exact =
      name.length === query.length &&
      query.every(word => name.includes(word));

    return [{ service, exact, nameHits, partial: nameHits < query.length && nameHits < name.length }];
  });

  // A section match must not make "صبغة جذور" compete with the exact
  // name "صبغة شعر". Ties, including equivalent spellings, need a choice.
  const exact = ranked.filter(row => row.exact);
  // A shared section alone cannot fill in a missing name when the exact
  // service disappears from the catalog.
  if (ranked.length === 1 && ranked[0].partial) return { kind: "none", matches: [] };
  const matches = (exact.length ? exact : ranked)
    .sort((a, b) => b.nameHits - a.nameHits)
    .map(row => row.service);
  if (!matches.length) return { kind: "none", matches };
  if (matches.length > 1) return { kind: "ambiguous", matches };
  return { kind: exact.length ? "exact" : "unique", matches };
}

export function matchAssistantServices<T extends SearchableAssistantService>(
  input: string,
  catalog: readonly T[],
): T[] {
  return resolveAssistantServices(input, catalog).matches;
}

export function isAssistantDurationQuestion(input: string): boolean {
  // "لمدة ٦٠ دقيقة" qualifies a service, even in a booking request.
  return /(?:مده|مدتها|مدته|كم تاخذ|كم ياخذ|كم تستغرق|كم يستغرق|كم دقيقه|كم ساعه|duration)/
    .test(normalizeArabic(input).replace(durationPattern, " "));
}

export function isAssistantPriceQuestion(input: string): boolean {
  return /(?:سعر|اسعار|بكم|تكلفه|تكلفتها|كم تكلف|كم يكلف|كم حسابها|price|pricing)/
    .test(normalizeArabic(input));
}
