import { normalizeArabic } from "./bookingAssistant";
import { assistantSearchTokens, resolveAssistantServices } from "./assistantLanguage";
import type { AssistantService } from "../services/bookingAssistant";

type Options = { text: string; options: string[]; serviceIds: string[] };
const lengths = ["قصير جدا", "قصير", "متوسط", "طويل", "طويل جدا"];
const hairLength = (name: string) => /(?:^|\s)(قصير(?: جدا)?|متوسط|طويل(?: جدا)?)(?=\s|$)/.exec(normalizeArabic(name))?.[1];
const bleach = (name: string) => /(?:^|\s)مع سحب (?:ال)?لون(?:\s|$)/.test(normalizeArabic(name));

// Derive the list of lengths and choices from active rows, not a fixed menu.
export function narrowCatalog(query: string, catalog: AssistantService[], pending?: string[]) {
  const length = hairLength(query);
  const bleachChoice = /^(مع|بدون) سحب (?:ال)?لون$/.exec(query);
  const roots = /^(?:صبغه )?(?:ال)?جذور$/.test(query);
  const followup = pending && (bleachChoice || roots ||
    (length && /^(?:(?:شعري|شعر|ابي) )?(?:قصير|متوسط|طويل)(?: جدا)?$/.test(query)));
  const direct = resolveAssistantServices(query, catalog);
  let rows = followup ? catalog.filter(s => pending.includes(s.id)) : direct.matches;
  if (!followup && (rows.length < 2 || direct.kind === "exact")) return;
  if (followup && length) rows = rows.filter(s => hairLength(s.name) === length);
  if (bleachChoice && pending) rows = rows.filter(s => bleach(s.name) === (bleachChoice[1] === "مع"));
  if (roots && pending) rows = rows.filter(s => assistantSearchTokens(s.name).includes("جذور"));
  if (followup && rows.length <= 1) return { selected: rows[0]?.id ?? null };
  const options = lengths.filter(item => rows.some(row => hairLength(row.name) === item));
  if (rows.some(row => assistantSearchTokens(row.name).includes("جذور"))) options.push("جذور");
  const question = (text: string, options: string[]): Options => ({ text, options, serviceIds: rows.map(s => s.id) });
  if (options.length > 1 && rows.every(s => hairLength(s.name) || assistantSearchTokens(s.name).includes("جذور"))) {
    return question("وش طول شعرك؟", options);
  }
  if (rows.some(s => bleach(s.name)) && rows.some(s => !bleach(s.name))) {
    return question("تبغينها مع سحب لون أو بدونه؟", ["مع سحب لون", "بدون سحب لون"]);
  }
  if (followup) return { choices: rows };
}

export function catalogQuestion(query: string) {
  if (/^(?:(?:ايه|ايوه|ايوا|نعم|طيب) )?(?:(?:ابي|ابغي|ابغا|ودي|ممكن) )?(?:احجز )?خدمه$/.test(query)) return "generic";
  if (/^(?:طيب )?(?:ايش|وش|ايه|اعرضي|وريني) (?:عندكم )?(?:ال)?خدمات(?:كم)?(?: (?:ال)?متوفره| (?:ال)?متاحه| عندكم| طيب)*$/.test(query)) return "list";
  const area = /^(?:(?:ابي|ابغي|ابغا|ودي) )?خدم(?:ه|ات) (?:لل|ل)([\p{L} ]+)$/u.exec(query);
  if (area) return { area: area[1] };
}
