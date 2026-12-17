import { normalizeArabic } from "./bookingAssistant";

export type SearchableAssistantService = {
  id: string;
  name: string;
  sectionTitle: string;
  category: string;
};

const aliases: Record<string, string> = {
  صبغات: "صبغه",
  صبغ: "صبغه",
  تلوين: "صبغه",
  اسعار: "سعر",
  الاسعار: "سعر",
  مدتها: "مده",
  مدته: "مده",
  سعرها: "سعر",
  سعره: "سعر",
  حلاقه: "قص",
  سشوار: "استشوار",
  سيشوار: "استشوار",
  منكير: "مانيكير",
  بدكير: "باديكير",
};

const stopWords = new Set([
  "كم", "سعر", "بكم", "تكلفه", "تكلف",
  "عندكم", "عندكن", "عندك", "لديكم",
  "ابي", "ابغي", "ابغى", "اريد", "ودي",
  "ممكن", "لو", "سمحتي", "سمحت",
  "خدمه", "الخدمه", "حجز", "احجز",
  "موعد", "مواعيد", "متاح", "متاحه",
  "اليوم", "بكره", "غدا", "بعد",
  "مده", "دقيقه", "ساعه",
  "في", "من", "عن", "هل", "وش",
  "ايش", "هي", "هذا", "هذي",
  "السلام", "عليكم", "مرحبا", "هلا",
  "عرض", "عروض", "خصم", "خصومات",
]);

function canonicalWord(word: string): string {
  const stripped =
    word.startsWith("ال") && word.length > 4
      ? word.slice(2)
      : word;

  return aliases[stripped] ?? stripped;
}

export function assistantSearchTokens(value: string): string[] {
  const words = normalizeArabic(value)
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

export function matchAssistantServices<T extends SearchableAssistantService>(
  input: string,
  catalog: readonly T[],
): T[] {
  const query = assistantSearchTokens(input);

  if (!query.length) return [];

  const ranked = catalog.flatMap(service => {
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

    const score =
      (exact ? 100 : 0) +
      nameHits * 20 +
      matched * 5;

    return [{ service, score }];
  });

  return ranked
    .sort((a, b) => b.score - a.score)
    .map(row => row.service);
}

export function isAssistantDurationQuestion(input: string): boolean {
  return /(?:مده|مدتها|مدته|كم تاخذ|كم ياخذ|كم تستغرق|كم يستغرق|كم دقيقه|كم ساعه)/
    .test(normalizeArabic(input));
}

export function isAssistantPriceQuestion(input: string): boolean {
  return /(?:سعر|اسعار|بكم|تكلفه|كم تكلف|كم حسابها)/
    .test(normalizeArabic(input));
}