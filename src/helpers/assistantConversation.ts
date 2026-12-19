import { buildAIConversationMemory, type AIInterpreter } from "./assistantAIQA";
import {
  createAssistantContext, updateAssistantContext, hasAssistantBookingSelection, type AssistantContext,
} from "./assistantContext";
import {
  assistantSearchTokens, isAssistantDurationQuestion, isAssistantPriceQuestion,
  requestedDurationMinutes, bareDurationCandidate, resolveAssistantServices,
} from "./assistantLanguage";
import {
  alternativeSearchConsent, alternativeSearchMatches, applyConversationTurn,
  bookingReviewConsent, bookingReviewMatches, classifyConversationUtterance,
  createAssistantConversationMemory, type AssistantConversationMemory, type ConversationFacts,
  readBleachPreference, readBudgetHalalas, readHairLength, readTimePeriod, resolvePriceAcceptance, type PriceAcceptance,
} from "./assistantConversationContext";
import {
  assistantDateLabel, normalizeArabic, parseAssistantDate, readAssistantBooking, readDateReply, type AssistantBooking,
} from "./bookingAssistant";
import {
  findNextOpenings, matchingChoices, remainingSearchDays, type AlternativeSearch, type SearchPreferences,
} from "./assistantAlternatives";
import { todayISO } from "./bookingDateUtils";
import { catalogQuestion, narrowCatalog } from "./assistantCatalogQuestions";
import { formatTime12 } from "./timeDisplay";
import { normalizeTimeToHHMM } from "./timeContract";
import type { AssistantChoice, AssistantService } from "../services/bookingAssistant";

type Sources = Pick<typeof import("../services/bookingAssistant"),
  "loadAssistantCatalog" | "loadAssistantContact" | "loadAssistantDay" | "loadAssistantOffers" | "verifyAssistantBooking">;

// A date requested before choosing a service is only a menu option. Once
// selected, service, date, staff and time come exclusively from AssistantContext.
type ClockRequest = { time: string } | { ambiguous: string };
type Menu = { pricing: boolean; language?: Lang; maxPriceHalalas?: number; requestedDate?: string; offers?: boolean; clock?: ClockRequest };
export type AssistantAction =
  | { type: "send"; label: string; value: string }
  | { type: "route"; label: string; value: string }
  | { type: "section" | "category"; label: string; sectionId: string; id: string; menu: Menu }
  | { type: "service"; label: string; id: string; menu: Menu }
  | { type: "day"; label: string; date: string }
  | { type: "staff"; label: string; id: string }
  | { type: "booking"; label: string; time: string }
  | { type: "alternative"; label: string; date: string; staffId: string; time: string }
  | { type: "more"; label: string; offset: number }
  | { type: "changeDate" | "changeStaff"; label: string };

type Lang = ConversationFacts["language"] | null;
type Reply = {
  language?: Lang;
  text: string;
  actions: AssistantAction[];
  reviewReady?: boolean;
  showBudgetOptions?: number;
  budgetMenu?: number;
  dyeMenu?: boolean;
  dyeLengthLimit?: number;
  afternoonOnly?: boolean;
  agentPeriod?: SearchPreferences["period"];
  checkTomorrow?: boolean;
  priceAcceptance?: PriceAcceptance | null;
  offset?: number;
  pendingClock?: ClockRequest;
  search?: AlternativeSearch;
  offersNextSearch?: boolean;
  explanation?: string;
  variants?: string[];
};
type Message = { text: string; sender: "user" | "bot" };
type Turn = { context: AssistantContext; reply: Reply; booking?: AssistantBooking };
type Snapshot = {
  context: AssistantContext;
  memory: AssistantConversationMemory;
  reply: Reply;
  messages: Message[];
  pending: boolean;
  retry?: { button: AssistantAction; source: Reply };
};

const send = (label: string, value = label): AssistantAction => ({ type: "send", label, value });
const route = (label: string, value: string): AssistantAction => ({ type: "route", label, value });
const quickActions = [
  send("احجزي موعد", "أبي أحجز"), send("قائمة الأسعار"), send("العروض والخصومات"), send("طرق التواصل"),
];
export const footerQuickActions = [
  ...quickActions, send("المواعيد المتاحة"), send("إلغاء / إعادة البدء", "إلغاء"),
];
const welcome: Reply = {
  text: "أهلًا في صالون ملكات 👑\nأقدر أساعدك تختارين خدمة وتشوفين المواعيد المتاحة.",
  actions: [],
};
const dateActions = ["اليوم", "بكرة", "بعد بكرة"].map((label) => send(label));
const changeDate: AssistantAction = { type: "changeDate", label: "تغيير التاريخ" };
const changeStaff: AssistantAction = { type: "changeStaff", label: "تغيير المختصة" };
const pageSize = 6;

// Translate only interface controls and verified Core data. The agent writes the conversation.
function ui(lang: Lang, ar: string, en: string, fr: string) {
  return lang === "en" ? en : lang === "fr" ? fr : ar;
}
function displayDay(date: string, lang: Lang) {
  if (!lang || lang === "ar") return assistantDateLabel(date);
  return new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB", {
    weekday:"long", day:"numeric", month:"long", year:"numeric", timeZone:"Asia/Riyadh",
  }).format(new Date(date + "T12:00:00Z"));
}
function displayTime(time: string, lang: Lang) {
  if (!lang || lang === "ar") return formatTime12(time);
  if (lang === "fr") return time;
  const hour = Number(time.slice(0,2));
  return (hour % 12 || 12) + time.slice(2) + (hour < 12 ? " AM" : " PM");
}
function controls(reply: Reply, lang: Lang, retry?: AssistantAction): Reply {
  if (!lang || lang === "ar") return reply;
  return {...reply, language:lang, actions:reply.actions.map(action => {
    if (action === retry) return action;
    if (action.type === "changeDate") return {...action,label:ui(lang,action.label,"Change date","Changer de date")};
    if (action.type === "changeStaff") return {...action,label:ui(lang,action.label,"Change specialist","Changer de spécialiste")};
    return action;
  })};
}

export function visibleActions(reply: Reply): AssistantAction[] {
  const offset = reply.offset || 0;
  const pinned = (action: AssistantAction) => action.type === "changeDate" || action.type === "changeStaff";
  const options = reply.actions.filter((action) => !pinned(action));
  const actions = options.slice(offset, offset + pageSize);
  if (offset + pageSize < options.length) {
    actions.push({ type: "more", label: ui(reply.language,"المزيد","More","Suite"), offset: offset + pageSize });
  }
  if (offset) actions.push({ type: "more", label: ui(reply.language,"السابق","Previous","Précédent"), offset: offset - pageSize });
  return [...actions, ...reply.actions.filter(pinned)];
}

function serviceLabel(service: AssistantService, lang?: Lang) {
  if (lang === "en" || lang === "fr") {
    const price = new Intl.NumberFormat(lang === "fr" ? "fr-FR" : "en-GB",{maximumFractionDigits:2}).format(service.basePrice);
    return service.name + " · " + price + " SAR · " + service.durationMin + " min";
  }
  return service.name + " · " + service.basePrice + " ريال · " + service.durationMin + " دقيقة";
}

function serviceMenu(services: AssistantService[], menu: Menu): Reply {
  return {
    text: ui(menu.language,menu.pricing ? "هذي أسعار الخدمات حاليًا. اختاري خدمة عشان تشوفين مواعيدها." : "اختاري الخدمة المناسبة لك.",
      "Choose a service to see appointments.","Choisissez une prestation pour voir les créneaux."),
    actions: services.map((service) => ({
      type: "service", id: service.id, label: serviceLabel(service,menu.language), menu,
    })),
  };
}

function catalogMenu(services: AssistantService[], menu: Menu, section = false): Reply {
  if (!services.length) return {text:ui(menu.language,"ما فيه خدمات متاحة للعرض حاليًا.","No services to display.","Aucune prestation à afficher."),
    actions:[route(ui(menu.language,"صفحة الخدمات","Services","Prestations"),"/services")]};
  const groups = new Map<string, AssistantService>();
  for (const service of services) {
    const key = section ? service.categoryId || "" : service.sectionId;
    groups.set(key, service);
  }
  if (section && groups.size === 1) return serviceMenu(services, menu);
  return {
    text: ui(menu.language,section ? "اختاري التصنيف." : menu.pricing ? "اختاري القسم لعرض الأسعار." : "اختاري القسم أو اكتبي اسم الخدمة.",
      section ? "Choose a category." : "Choose a section or type a service.",
      section ? "Choisissez une catégorie." : "Choisissez une rubrique ou indiquez une prestation."),
    actions: Array.from(groups, ([id, service]) => ({
      type: section ? "category" : "section",
      label: section ? service.category : service.sectionTitle,
      id, sectionId: service.sectionId, menu,
    })),
  };
}

function datePrompt(service: AssistantService, lang?: Lang): Reply {
  if (lang === "en" || lang === "fr") {
    const days = lang === "fr" ? ["Aujourd’hui","Demain","Après-demain"] : ["Today","Tomorrow","Day after tomorrow"];
    return {text:serviceLabel(service,lang)+"\n"+ui(lang,"","Which day suits you?","Quel jour vous convient ?"),
      actions:days.map(label=>send(label))};
  }
  return { text: serviceLabel(service) + "\nأي يوم يناسبك؟", actions: dateActions };
}

function timePrompt(service: AssistantService, date: string, staff: AssistantChoice, canSwitch: boolean, lang?: Lang): Reply {
  const actions: AssistantAction[] = staff.times.map((time) => ({
    type: "booking", label: displayTime(time,lang), time,
  }));
  if (canSwitch) actions.push(changeStaff);
  return {
    text: serviceLabel(service,lang) + "\n" + staff.staffName + " · " + displayDay(date,lang) +
      ui(lang,"\nاختاري الوقت لمراجعة الموعد في صفحة الحجز. الموعد ما يتأكد إلا بعد إكمال الحجز.",
        "\nChoose a time to review. Your appointment is only confirmed once you complete the booking.",
        "\nChoisissez un horaire pour le vérifier. Le rendez-vous sera confirmé une fois la réservation terminée."),
    actions: [...actions, changeDate],
  };
}

function unavailableService(context: AssistantContext): Turn {
  return {
    context: updateAssistantContext(context, { type: "reset" }),
    reply: { text: "الخدمة ما عادت متاحة حاليًا. اختاري خدمة ثانية.", actions: quickActions },
  };
}

function unknownService(context: AssistantContext): Turn {
  return { context, reply: { text: "ما لقيت خدمة مطابقة. اكتبي اسم الخدمة أو اختاري من القائمة.", actions: quickActions } };
}

function noOpening(
  context: AssistantContext, service: AssistantService,
  reason?: "unassigned" | "closed" | "paused", preferences: SearchPreferences = {}, lang?: Lang,
): Turn {
  context = updateAssistantContext(context, { type: "clearStaff" });
  if (reason === "unassigned" || reason === "paused") {
    const explanation = reason === "unassigned"
      ? ui(lang,"ما فيه مختصة مرتبطة بالخدمة ومتاحة للحجز الإلكتروني حاليًا.","No specialist is available for online booking for this service.","Aucune spécialiste disponible en ligne pour cette prestation.")
      : ui(lang,"الحجز الإلكتروني متوقف مؤقتًا.","Online booking is temporarily paused.","La réservation en ligne est temporairement suspendue.");
    return { context, reply: {
      explanation, text: explanation + ui(lang," تقدرين تتواصلين مع الصالون أو تختارين خدمة ثانية."," Contact the salon or choose another service."," Contactez le salon ou choisissez une autre prestation."),
      actions: [send(ui(lang,"طرق التواصل","Contact the salon","Contacter le salon")),send(ui(lang,"تغيير الخدمة","Change service","Changer de prestation"))],
    } };
  }
  const date = context.date!;
  const time = preferences.time && displayTime(preferences.time,lang);
  const minutes = service.durationMin;
  const explanation = reason === "closed"
    ? ui(lang,"الحجز مقفل لهذا اليوم حسب جدول الصالون.","Bookings are closed for this day.","Les réservations sont fermées pour ce jour.")
    : time
      ? ui(lang,"الساعة " + time + " غير متاحة لهذا الطلب. مدة الخدمة " + minutes + " دقيقة.",
        time + " is unavailable for this " + minutes + "-minute service.",
        "Le créneau de " + time + " est indisponible pour cette prestation de " + minutes + " minutes.")
      : ui(lang,"ما ظهر وقت متاح يناسب طلبك ومدة الخدمة (" + minutes + " دقيقة).",
        "No matching slot for this " + minutes + "-minute service.",
        "Aucun créneau compatible avec cette prestation de " + minutes + " minutes.");
  return { context, reply: {
    text: service.name + " · " + displayDay(date,lang) + "\n" + explanation +
      ui(lang,"\nتبغين أشوف لك أقرب موعد في يوم ثاني؟","\nShould I check the next available day?","\nVoulez-vous voir le prochain jour disponible ?"),
    explanation, offersNextSearch:true, search: { after: date, preferences, explanation, remaining: remainingSearchDays },
    actions: [send(ui(lang,"شوفي أقرب موعد","Find the next opening","Prochain créneau disponible")), changeDate],
  } };
}

async function suggestNextDay(
  api: Sources, context: AssistantContext, service: AssistantService, search: AlternativeSearch,
  active: () => boolean, lang?: Lang,
): Promise<Turn | undefined> {
  const result = await findNextOpenings(api.loadAssistantDay, service, search, active);
  if (!result) return;
  if (result.reason) return noOpening(context, service, result.reason,search.preferences,lang);
  if (result.slots) {
    const actions = result.slots.map(({ staffId, staffName, date, time }): AssistantAction => ({
      type: "alternative", staffId, date, time, label: displayTime(time,lang) + ui(lang," مع "," with "," avec ") + staffName,
    }));
    return { context, reply: {
      text: ui(lang,"لقيت لك ","","") + service.name + ui(lang," يوم "," · "," · ") + displayDay(result.date,lang) +
        ui(lang,"، ","\n","\n") + actions.map(a => a.label).join(ui(lang," أو "," or "," ou ")) +
        ui(lang,". وش يناسبك؟",". Which time works for you?"," Quel horaire vous convient ?"),
      actions: [...actions, changeDate],
    } };
  }
  const range = displayDay(result.start,lang) + ui(lang," إلى "," – "," – ") + displayDay(result.date,lang);
  const explanation = ui(lang,"ما لقيت موعد يناسب طلبك من ","No matching appointment for ","Aucun créneau correspondant pour la période du ") + range + ".";
  return { context, reply: {
    explanation, text: explanation + (result.remaining ? ui(lang," أكمّل البحث في الأيام اللي بعدها؟"," Search later days?"," Continuer la recherche ?") : ""),
    offersNextSearch:Boolean(result.remaining),
    search: result.remaining ? { ...search, after: result.date, remaining: result.remaining, explanation } : undefined,
    actions: result.remaining ? [send(ui(lang,"كملي البحث","Continue searching","Continuer la recherche")), changeDate] : [changeDate],
  } };
}

async function dayPrompt(
  api: Sources, context: AssistantContext, service: AssistantService,
  selection?: { id: string } | { name: string; explicit: boolean },
  requireStaffChoice = false,
  preferences: SearchPreferences = {}, lang?: Lang,
): Promise<Turn> {
  const date = context.date;
  if (!date || date < todayISO()) {
    return { context: updateAssistantContext(context, { type: "clearDate" }), reply: datePrompt(service,lang) };
  }
  const day = await api.loadAssistantDay(service, date);
  const { incomplete } = day;
  const choices = matchingChoices(day.choices, preferences);
  const label = displayDay(date,lang);
  const retry: AssistantAction = { type: "day", date, label: ui(lang,"إعادة التحقق","Check again","Vérifier à nouveau") };
  const matches = selection
    ? choices.filter((staff) => "id" in selection ? staff.staffId === selection.id
      : normalizeArabic(staff.staffName) === selection.name)
    : [];
  const current = choices.find((row) => row.staffId === context.staffId);
  if (incomplete && (!choices.length || (selection && !matches.length) ||
      (!selection && context.staffId && !current))) {
    throw new Error("assistant_availability_incomplete");
  }
  if (selection && "name" in selection && !selection.explicit && !matches.length) return unknownService(context);
  if (!choices.length) {
    if (selection && "name" in selection && selection.explicit) preferences = { ...preferences, staffName: selection.name };
    return noOpening(context, service, day.reason, preferences,lang);
  }

  const soleChoice = !requireStaffChoice && !incomplete && choices.length === 1 && (!context.staffId || current);
  const selected = selection ? (matches.length === 1 ? matches[0] : undefined)
    : soleChoice ? choices[0] : undefined;
  if (!current) context = updateAssistantContext(context, { type: "clearStaff" });
  else if (context.time && !current.times.includes(context.time)) {
    context = updateAssistantContext(context, { type: "clearTime" });
  }
  if (selected) {
    context = updateAssistantContext(context, { type: "staff", staffId: selected.staffId });
    return { context, reply: timePrompt(service, date, selected, choices.length > 1 || incomplete,lang) };
  }

  const actions: AssistantAction[] = (matches.length ? matches : choices).map((staff) => ({
    type: "staff", id: staff.staffId, label: staff.staffName + " · " + displayTime(staff.times[0],lang),
  }));
  const prompt = matches.length > 1
    ? ui(lang,"فيه أكثر من مختصة بنفس الاسم. اختاري من الأزرار.","Several specialists share this name. Choose one below.","Plusieurs spécialistes portent ce nom. Choisissez-en une.")
    : selection ? ui(lang,"ما لقيت المختصة ضمن المواعيد المتاحة. اختاري من القائمة.","This specialist is unavailable. Choose another.","Cette spécialiste est indisponible. Choisissez-en une autre.")
    : ui(lang,"هذا أول وقت متاح لكل مختصة. اختاري الاسم لعرض بقية الأوقات.","Choose a specialist to see all times. The first opening is shown for each.","Le premier créneau de chaque spécialiste est affiché. Choisissez un nom pour voir les autres horaires.");
  // While the user is being asked to choose, a typed time must not reuse
  // an earlier employee, even if the earlier employee is still available.
  return {
    context: updateAssistantContext(context, { type: "clearStaff" }),
    reply: {
      text: serviceLabel(service,lang) + "\n" + label + "\n" + prompt +
        (incomplete ? ui(lang,"\nتعذّر التحقق من بعض المواعيد.","\nSome slots could not be checked.","\nCertains créneaux n’ont pas pu être vérifiés.") : ""),
      actions: [...actions, ...(incomplete ? [retry] : []), changeDate],
    },
  };
}

async function selectTime(api: Sources, context: AssistantContext, time: string, handoff: boolean, lang?: Lang): Promise<Turn> {
  const next = updateAssistantContext(context, { type: "time", time });
  const suggestion = hasAssistantBookingSelection(next) && next.time === time
    ? readAssistantBooking({ assistantBooking: next }) : null;
  // Recheck even if this was an offered button. Only the whitelisted suggestion
  // may cross the route boundary. Booking independently verifies it on arrival.
  const verified = suggestion && await api.verifyAssistantBooking(suggestion);
  if (!suggestion || !verified) {
    const catalog = await api.loadAssistantCatalog();
    if (!catalog.some((row) => row.id === context.serviceId)) return unavailableService(context);
    return {
      context: updateAssistantContext(context, { type: "clearTime" }),
      reply: {
        text: ui(lang,"الوقت غير متاح. اختاري وقتًا ثانيًا من المواعيد المتاحة.","This time is no longer available. Please choose another.","Ce créneau est indisponible. Choisissez un autre horaire."),
        actions: [send(ui(lang,"المواعيد المتاحة","Available times","Créneaux disponibles")), changeDate],
      },
    };
  }
  return {
    context: next,
    reply: {
      text: serviceLabel(verified.service,lang) + "\n" + verified.employeeName + " · " +
        displayDay(suggestion.date,lang) + " · " + displayTime(time,lang) +
        ui(lang,"\nراجعي الموعد في صفحة الحجز. الموعد ما يتأكد إلا بعد إكمال الحجز.",
          "\nReview this appointment on the booking page. It is not confirmed yet.",
          "\nVérifiez le rendez-vous sur la page de réservation. Il n’est pas encore confirmé."),
      actions: [{ type: "booking", time, label: ui(lang,"مراجعة الموعد","Review appointment","Vérifier le rendez-vous") }, changeStaff, changeDate],
    },
    booking: handoff ? suggestion : undefined,
  };
}

async function applyClock(api: Sources, result: Turn, clock?: ClockRequest, lang?: Lang): Promise<Turn> {
  if (!clock || !result.context.date) return result;
  if (result.reply.search && "time" in clock) {
    const search = result.reply.search;
    return { ...result, reply: { ...result.reply, search: {
      ...search, preferences: { ...search.preferences, time: clock.time },
    } } };
  }
  if (!result.context.staffId) {
    if (!result.reply.actions.some(a => a.type === "staff")) return result;
    return { ...result, reply: { ...result.reply, pendingClock: clock } };
  }
  if ("time" in clock) return selectTime(api, result.context, clock.time, false,lang);
  const label = clock.ambiguous;
  return { context: updateAssistantContext(result.context, { type: "clearTime" }), reply: {
    text: "تقصدين الساعة " + label + " صباحًا أو مساءً؟",
    actions: [send(label + " صباحًا", label + " ص"), send(label + " مساءً", label + " م"), changeDate],
  } };
}

async function contactPrompt(api: Sources, lang?: Lang): Promise<Reply> {
  const value = await api.loadAssistantContact();
  const field = (raw: unknown) => typeof raw === "string" ? raw.trim() : "";
  const phone = field(value?.phone) || field(value?.mobile);
  const whatsapp = field(value?.whatsapp);
  const location = field(value?.locationText);
  const hours = field(value?.hoursText);
  const lines = [
    phone && ui(lang,"الجوال ","Phone ","Téléphone ") + phone, whatsapp && ui(lang,"واتساب ","WhatsApp ","WhatsApp ") + whatsapp, location, hours,
  ].filter(Boolean);
  const digits = normalizeArabic(whatsapp).replace(/\D/g, "").replace(/^00/, "").replace(/^05/, "9665");
  return {
    text: lines.length ? lines.join("\n") : ui(lang,"بيانات التواصل غير متاحة حاليًا.","Contact details are currently unavailable.","Les coordonnées sont indisponibles pour le moment."),
    actions: [
      ...(/^\d{8,15}$/.test(digits) ? [route(ui(lang,"فتح واتساب","Open WhatsApp","Ouvrir WhatsApp"), "https://wa.me/" + digits)] : []),
      route(ui(lang,"تواصلي معنا","Contact us","Nous contacter"), "/contact"),
    ],
  };
}

function offerPrompt(
  offers: Awaited<ReturnType<Sources["loadAssistantOffers"]>>, service?: AssistantService, selected?: AssistantService, lang?: Lang,
): Reply {
  const other = selected && service && selected.id !== service.id ? service : undefined;
  const note = other && selected ? "\nاختيارك الحالي للحجز هو " + selected.name + "." : "";
  const book: AssistantAction = other
    ? { type: "service", id: other.id, label: "احجزي " + other.name, menu: { pricing: false } }
    : send(ui(lang,"احجزي موعد","Book an appointment","Prendre rendez-vous"));
  if (!offers.length) return {
    text: service ? ui(lang,"ما عندي بيانات تؤكد وجود عرض خاص بخدمة " + service.name + ". تقدرين تشوفين العروض العامة.",
      "No verified offer for " + service.name + ". You can still browse general offers.",
      "Aucune offre vérifiée pour " + service.name + ". Consultez les offres générales.") + note
      : ui(lang,"ما فيه عروض عامة نشطة حاليًا.","No general offers are active.","Aucune offre générale en cours."),
    actions: [service ? send(ui(lang,"العروض والخصومات","General offers","Offres générales")) : send(ui(lang,"قائمة الأسعار","Price list","Tarifs")), ...(other ? [book] : [])],
  };
  const summary = offers.slice(0, 5).map((offer) =>
    "• " + offer.name + (offer.code ? ui(lang," · الكود "," · Code "," · Code ") + offer.code : "")
  );
  return {
    text: (service ? ui(lang,"عروض تذكر خدمة " + service.name + "، راجعي الشروط قبل الحجز.",
      "Offers mentioning " + service.name + ". Check the terms before booking.",
      "Offres mentionnant " + service.name + ". Consultez les conditions avant de réserver.")
      : ui(lang,"العروض العامة الحالية","Current offers","Offres en cours")) +
      "\n" + summary.join("\n") + note,
    actions: [route(ui(lang,"تفاصيل العروض","Offer details","Détails des offres"), "/offers"), book],
  };
}

function socialReply(query: string, previous: Reply): Reply | undefined {
  if (/^(السلام\s*(عليكم|علكيم|علكم|عليكو|عليك)|وعليكم\s*السلام)( ورحمه الله( وبركاته)?)?$/.test(query)) {
    return { ...previous, text: "وعليكم السلام 💜" };
  }
  if (/^(يا\s*هلا|هلا|اهلا|اهلين|مرحبا|hi|hello)( وسهلا)?$/.test(query)) {
    return { ...previous, text: /^(hi|hello)/.test(query) ? "Hello 💜" : query.startsWith("مرحبا") ? "مرحبًا 💜" : "أهلين 💜" };
  }
  if (/كيف حالك|كيفك|شلونك|اخبارك|how are you/.test(query)) return { ...previous, text: "بخير دامك بخير 💜" };
  if (/شكرا|يعطيك العافيه|مشكور|تسلم/.test(query)) return { ...previous, text: "العفو 💜" };
  if (/مع السلامه|باي|وداع|اشوفك|تصبح/.test(query)) return { text: "مع السلامة 💜", actions: [route("الصفحة الرئيسية", "/")] };
  if (/سيء|سيئ|مو زين|زفت|خايس|مضايق|ما عجبني|تجربه سيئه/.test(query)) {
    return { text: "آسفة للتجربة 💜 تواصلي معنا عشان نساعدك.", actions: [send("طرق التواصل")] };
  }
  if (/مين انتي|من انتي|وش انتي|من تكونين|انت مين|انتي مين|من انت|who are you|ساعدني|ساعديني|مساعده|help|ما فهمت|وش اقدر|ايش الخدمات|ملكات|malikat|queens/.test(query)) {
    return welcome;
  }
}

function normalizedText(value: string) {
  return normalizeArabic(value).replace(/[؟?،,!\s]+/g, " ").trim();
}

export function isResetAction(action: AssistantAction): boolean {
  return action.type === "send" &&
    /^(الغاء|كنسل|cancel|stop|خلاص|ابدا من جديد|نبدا من جديد|اعاده البدء|مسح المحادثه|restart|reset|غير الموضوع|موضوع ثاني|خلينا نغير|نغير الموضوع|مو هذا|شي ثاني|موضوع اخر|change topic|something else)$/
      .test(normalizedText(action.value));
}

function typedTime(query: string) {
  const value = normalizeArabic(query)
    .replace(/^(?:لا\s+)?(?:(?:ابي|ابغي|ابغا|اريد|ودي|خليها|خلي)\s+)?/, "")
    .replace(/^(?:الساعه|ساعه)\s*/, "")
    .replace(/\s*(?:صباحا?|الفجر|الصبح)$/, " ص")
    .replace(/\s*(?:مساء?|العصر|المغرب|الليل|الظهر|ظهرا)$/, " م")
    .trim();

  const spoken = /^(\d{1,2})(?:\s+و?(نص|نصف|ربع))?\s*(ص|م|am|pm)?$/.exec(value);

  if (spoken && spoken[3]) {
    const hour = Number(spoken[1]);
    if (hour < 1 || hour > 12) return undefined;

    const minute = spoken[2] === "ربع" ? "15"
      : spoken[2] ? "30" : "00";

    return normalizeTimeToHHMM(
      `${hour}:${minute} ${spoken[3]}`
    );
  }

  return normalizeTimeToHHMM(value);
}

function explicitClock(text: string, strict = false) {
  const query = normalizedText(text);
  const marker = /(?:^|\s)(?:الساعه|ساعه)\s+(\d{1,2}(?::[0-5]\d)?(?:\s+و?(?:نص|نصف|ربع))?\s*(?:صباحا?|مساء?|العصر|المغرب|الليل|الظهر|ظهرا|الفجر|الصبح|ص|م|am|pm)?)(?=\s|$)/.exec(query);
  if (strict) {
    // Recover only a single, unambiguous literal clock in an availability query.
    // The agent remains responsible for intent, ranges, corrections and exclusions.
    const literal = marker?.[1].trim() ?? query;
    // typedTime accepts 05:00 as 24-hour input. Without a daypart the
    // customer's intended half-day is ambiguous, so do not infer it here.
    if (!/(?:صباحا?|مساء?|العصر|المغرب|الليل|الظهر|ظهرا|الفجر|الصبح|ص|م|am|pm)$/.test(literal) &&
        !/^(?:00|1[3-9]|2[0-3]):[0-5]\d$/.test(literal)) return;
    const rest = marker ? query.replace(marker[0]," ") : "";
    if (/\d|(?:^|\s)(?:قبل|بعد|بين|من|الي|غير|الا|مو|مش|لا|ما|بدون|حول|تقريبا|او)(?:\s|$)/.test(rest)) return;
  }
  return marker ? typedTime(marker[1]) : typedTime(strict ? query : text);
}

async function answer(api: Sources, action: AssistantAction, previous: Snapshot): Promise<Turn> {
  let { context } = previous;
  const lang = previous.reply.language;
  const rawQuery = action.type === "send" ? normalizedText(action.value) : "";

  // Only an explicit clock marker can occur in the middle of a service request.
  const embeddedClock = /(?:^|\s)الساعه\s+(\d{1,2}(?::[0-5]\d)?(?:\s+و?(?:نص|نصف|ربع))?\s*(?:صباحا?|مساء?|العصر|المغرب|الليل|الظهر|ظهرا|الفجر|الصبح|ص|م|am|pm)?)(?=\s|$)/.exec(rawQuery);
  const standalone = /^(?:لا\s+)?(?:(?:ابي|ابغي|ابغا|اريد|ودي|خليها|خلي)\s+)?(?:الساعه|ساعه)\s+/.test(rawQuery);
  const remainder = embeddedClock ? (rawQuery.slice(0, embeddedClock.index) + " " + rawQuery.slice(embeddedClock.index + embeddedClock[0].length)).trim() : rawQuery;
  const compound = embeddedClock && !typedTime(rawQuery) && !(standalone && !assistantSearchTokens(remainder).length && !parseAssistantDate(remainder));
  let requestedClock: ClockRequest | undefined;
  if (compound && embeddedClock) {
    const value = embeddedClock[1].trim();
    const ambiguous = /^(0?[1-9]|1[0-2])(?::([0-5]\d)|\s+و?(نص|نصف|ربع))?$/.exec(value);
    const time = typedTime(value);
    if (ambiguous) requestedClock = { ambiguous: Number(ambiguous[1]) + ":" + (ambiguous[2] ?? (ambiguous[3] === "ربع" ? "15" : ambiguous[3] ? "30" : "00")) };
    else if (time) requestedClock = { time };
  }
  const query = requestedClock ? remainder : rawQuery;
  const ambiguousClock = /^(?:لا\s+)?(?:(?:ابي|ابغي|ابغا|اريد|ودي|خليها|خلي)\s+)?(?:الساعه|ساعه)\s+(0?[1-9]|1[0-2])(?::([0-5]\d)|\s+و?(نص|نصف|ربع))?$/.exec(query);

  if (ambiguousClock && context.serviceId && context.date && context.staffId) {
    const hour = Number(ambiguousClock[1]);
    const minute = ambiguousClock[2] ??
      (ambiguousClock[3] === "ربع" ? "15" : ambiguousClock[3] ? "30" : "00");
    const label = hour + ":" + minute;

    return {
      context: updateAssistantContext(context, { type: "clearTime" }),
      reply: {
        text: "تقصدين الساعة " + label + " صباحًا أو مساءً؟",
        actions: [
          send(label + " صباحًا", label + " ص"),
          send(label + " مساءً", label + " م"),
          changeDate,
        ],
      },
    };
  }

  const clock = typedTime(query);
  if (action.type === "booking") {
    return selectTime(api, context, action.time, true,lang);
  }

  if (clock && context.staffId) {
    return selectTime(api, context, clock, false);
  }
  if (clock || /^\d+:/.test(query)) {
    const text = !context.serviceId ? "اختاري الخدمة أولًا."
      : !context.date ? "اختاري تاريخًا صحيحًا أولًا."
      : !context.staffId ? "اختاري المختصة أولًا."
      : "اختاري وقتًا من المواعيد المعروضة.";
    return { context, reply: { ...previous.reply, text } };
  }
  if (/تواصل|اتصال|رقم (?:الجوال|الهاتف|التواصل)|واتس|whatsapp|موقع|عنوان|وينكم|اوقات الدوام|ساعات العمل/.test(query)) {
    return { context, reply: await contactPrompt(api) };
  }

  const pricing = isAssistantPriceQuestion(query);
  const correction = /^(?:لا )?(?:ابي|ابغي|ابغا|خليها|غيري|لا)\s/.test(query);
  const relative = /(?:اطول|اقصر|الاقصر|الاطول|غيري المده)/.test(query);
  const duration = isAssistantDurationQuestion(query) && !relative;
  const booking = /احجز|حجز|موعد|مواعيد|متاح|متوفر|فاضيه|book|reservation|available|slots/.test(query);
  const offers = /عروض|(?:^|\s)(?:ال)?عرض(?:\s|$)|خصم|خصومات|تخفيض|برومو|كوبون|offer|discount/.test(query);
  const terms = assistantSearchTokens(query);
  const specificOffer = offers && /عليها|عليه|لها|لهالخدمه|للخدمه|هالخدمه|علي الخدمه/.test(query);
  const priceList = !terms.length && /قائمه الاسعار|^الاسعار$|^اسعاركم$/.test(query);
  if (offers && !specificOffer && !terms.length && !priceList) {
    return { context, reply: offerPrompt(await api.loadAssistantOffers()) };
  }
  if (query && !offers && !pricing && !duration && !booking) {
    const social = socialReply(query, previous.reply);
    if (social) return { context, reply: social };
  }

  // Read the current public catalog for every choice, including buttons and
  // follow-ups. Never infer a selected service from the last displayed reply.
  const catalog = await api.loadAssistantCatalog();
  const group = action.type === "section" || action.type === "category" ? action
    : previous.reply.actions.find((option) =>
      (option.type === "section" || option.type === "category") && normalizeArabic(option.label) === query);
  if (group?.type === "section" || group?.type === "category") {
    const limit = group.menu.maxPriceHalalas;
    const rows = catalog.filter((row) => row.sectionId === group.sectionId &&
      (group.type === "section" || (row.categoryId || "") === group.id) &&
      (limit === undefined || Math.round(row.basePrice * 100) <= limit));
    if (!rows.length && limit !== undefined) return {context,reply:emptyBudgetMenu(limit,group.menu.language)};
    const reply = group.type === "category" && rows.length ? serviceMenu(rows, group.menu) : catalogMenu(rows, group.menu, true);
    return { context, reply: limit === undefined ? reply : {...reply,budgetMenu:limit} };
  }
  const changingService = /^(ابي |ابغي |ابغا )?(اغير|تغيير|غيري) الخدمه$/.test(query);
  if (priceList || changingService) {
    return { context: changingService ? createAssistantContext() : context, reply: catalogMenu(catalog, { pricing }) };
  }

  const current = catalog.find(row => row.id === context.serviceId);
  const numeric = requestedDurationMinutes(query) ?? bareDurationCandidate(query);
  const contextual = current && (relative || (numeric !== undefined && !terms.length && correction));
  const family = current ? assistantSearchTokens(current.name) : [];
  const variants = contextual ? catalog.filter(row => {
    const words = assistantSearchTokens(row.name);
    return row.sectionId === current.sectionId && row.categoryId === current.categoryId &&
      words.length === family.length && family.every(word => words.includes(word)) &&
      (relative ? /اطول/.test(query) ? row.durationMin > current.durationMin : /اقصر/.test(query) ? row.durationMin < current.durationMin : row.durationMin !== current.durationMin : row.durationMin === numeric);
  }) : [];
  if (contextual && !variants.length) return { context: createAssistantContext(), reply: { text: "ما لقيت مدة بديلة مطابقة. اختاري الخدمة من القائمة.", actions: quickActions } };
  const match = contextual ? { kind: variants.length > 1 ? "ambiguous" : "unique", matches: variants } : resolveAssistantServices(query, catalog);
  const requestedDate = action.type === "day" ? action.date : parseAssistantDate(query);
  if (match.kind === "ambiguous") {
    const reply = serviceMenu(match.matches, { pricing, requestedDate: requestedDate ?? undefined, offers, clock: requestedClock });
    return {
      context: offers ? context : createAssistantContext(),
      reply: { ...reply, text: "فيه أكثر من خدمة تطابق طلبك. أي وحدة تقصدين؟" },
    };
  }
  const explicit = action.type === "service" ? catalog.find((row) => row.id === action.id) : match.matches[0];
  const selected = catalog.find((row) => row.id === context.serviceId);
  if (action.type === "service" && !explicit) return unavailableService(context);
  const selectionLimit = action.type === "service"
    ? action.menu.maxPriceHalalas ?? previous.reply.budgetMenu : undefined;
  if (action.type === "service" && explicit && selectionLimit !== undefined &&
      Math.round(explicit.basePrice * 100) > selectionLimit) {
    return {
      context: updateAssistantContext(context, { type: "clearTime" }),
      reply: { text: ui(lang,"تغيّر السعر وصار أعلى من المبلغ المحدد. ","The new price exceeds your limit. ","Le nouveau prix dépasse votre limite. ") + serviceLabel(explicit,lang),
        actions: [send(ui(lang,"وش تنصحيني يناسب ميزانيتي؟","What fits my budget?","Que proposez-vous dans mon budget ?"))] },
    };
  }
  if (!explicit && context.serviceId && !selected) return unavailableService(context);

  const service = explicit ?? selected;
  const minutes = requestedDurationMinutes(query) ?? bareDurationCandidate(query);
  if (minutes !== undefined && ((!explicit && terms.length > 0) || (service && service.durationMin !== minutes))) {
    // A failed replacement must not let a subsequent time reuse the old slot.
    // An informational question alone leaves the booking intact.
    return {
      context: pricing || duration || offers ? context : createAssistantContext(),
      reply: { text: "ما لقيت الخدمة بالمدة المطلوبة. اختاري خدمة من القائمة.", actions: quickActions },
    };
  }

  const switchingStaff = action.type === "changeStaff" || /^(ابي |ابغي |ابغا )?(اغير|تغيير|غيري) المختصه$/.test(query);
  if (!explicit && terms.length && !switchingStaff) {
    const name = query.replace(/^(?:ابي |ابغي |ابغا )?(?:مع |المختصه )/, "");
    if (selected && context.date && !requestedDate && !pricing && !duration && !booking && !offers &&
        !/^(ابي|ابغي|ابغا|ودي|اريد) /.test(name)) {
      const result = await dayPrompt(api, context, selected, { name, explicit: name !== query });
      const pending = previous.reply.actions.some(a => a.type === "staff") ? previous.reply.pendingClock : undefined;
      return result.reply.text.startsWith("ما لقيت خدمة مطابقة") ? result : applyClock(api, result, requestedClock ?? pending);
    }
    return unknownService(context);
  }
  if (!service) {
    return { context, reply: catalogMenu(catalog, { pricing, requestedDate: requestedDate ?? undefined, clock: requestedClock }) };
  }
  const menuChoice = action.type === "service" ? action : previous.reply.actions.find((option) =>
    explicit && ("menu" in option) && (option.type !== "service" || option.id === explicit.id));
  const menu = menuChoice && "menu" in menuChoice ? menuChoice.menu : undefined;
  if (offers || (menu?.offers && !pricing && !duration && !booking && !requestedDate)) {
    // Eligibility alone must never replace a service the client has already chosen.
    const reply = offerPrompt(await api.loadAssistantOffers(service), service, selected);
    if (!selected) context = updateAssistantContext(context, { type: "service", serviceId: service.id });
    return { context, reply };
  }
  const quotedPrice = /(?:^|\s)(?:ب\s*)?(\d+(?:[.,]\d{1,2})?)\s*(?:ريال(?:ات)?|sar)(?!\p{L})/iu.exec(query);
  if (quotedPrice && Number(quotedPrice[1].replace(",", ".")) !== Number(service.basePrice)) {
    return { context: pricing || duration ? context : createAssistantContext(), reply: { text: "السعر الحالي من النظام: " + serviceLabel(service) + "\nهل يناسبك السعر؟", actions: [{ type: "service", id: service.id, label: "متابعة بالسعر الحالي", menu: { pricing: false, requestedDate: requestedDate ?? undefined, clock: requestedClock } }, ...quickActions] } };
  }
  if (explicit) context = updateAssistantContext(context, { type: "service", serviceId: explicit.id });

  if (action.type === "changeDate" || /تغيير التاريخ|غيري التاريخ|اغير التاريخ/.test(query)) {
    return { context: updateAssistantContext(context, { type: "clearDate" }), reply: datePrompt(service,lang) };
  }
  if (!requestedDate && /\d+[/-]\d/.test(query)) {
    return {
      context: updateAssistantContext(context, { type: "clearDate" }),
      reply: { text: "اكتبي تاريخ ميلادي صحيح من اليوم وطالع، مثل ٢٥/١٢.", actions: dateActions },
    };
  }
  const date = requestedDate ?? menu?.requestedDate;
  if (date) context = updateAssistantContext(context, { type: "date", date });
  if (pricing || duration) {
    const details = [pricing && service.basePrice + " ريال", duration && service.durationMin + " دقيقة"].filter(Boolean);
    return {
      context,
      reply: { text: [service.name, ...details].join(" · "), actions: [quickActions[0], send("المواعيد المتاحة")] },
    };
  }
  if (switchingStaff) context = updateAssistantContext(context, { type: "clearStaff" });
  const result = await dayPrompt(
    api, context, service,
    action.type === "staff" ? { id: action.id } : undefined,
    switchingStaff,
    action.type === "staff" ? { afternoon: previous.reply.afternoonOnly, period: previous.reply.agentPeriod } : {}, lang,
  );

  const pending = action.type === "staff" ? previous.reply.pendingClock : undefined;
  return applyClock(api, result, requestedClock ?? menu?.clock ?? pending,lang);
}

const acceptSearch = /^(?:ايه|ايوا|ايوه|نعم|تمام|اكيد|من الافضل|كملي|كملي البحث|yes|yes please|oui)(?: (?:ايه|ايوا|ايوه|من الافضل|كملي|لو سمحتي))*$/;
const requestSearch = /^(?:(?:طيب|ايه|ايوا|ايوه|نعم) )?(?:(?:شوفي|شوف|ابحثي|دوري|ابي|ابغي)(?: لي)? )?(?:اقرب موعد(?: متاح)?|يوم (?:ثاني|مناسب|متاح)(?: او متاح)?|موعد (?:ثاني|مناسب|متاح)|(?:ايش|وش) (?:اللي )?متاح|next available(?: appointment)?)$/;

// The meaning of "yes" depends on the last question issued by the application.
// Short replies must not inherit dates, staff or consent from generated text.
async function followUp(
  api: Sources, action: AssistantAction, previous: Snapshot, active: () => boolean,
): Promise<Turn | undefined> {
  const { context, reply } = previous;
  if (action.type === "alternative") {
    if (!context.serviceId || action.date < todayISO()) return unavailableService(context);
    const dated = updateAssistantContext(context, { type: "date", date: action.date });
    const selected = updateAssistantContext(dated, { type: "staff", staffId: action.staffId });
    const turn = await selectTime(api, selected, action.time, false,previous.reply.language);
    if (hasAssistantBookingSelection(turn.context)) {
      turn.reply.reviewReady = true;
      turn.reply.text += ui(previous.reply.language,"\nتبغين ننتقل لصفحة مراجعة الحجز؟","\nWould you like to review it?","\nVoulez-vous le vérifier ?");
    }
    return turn;
  }
  if (action.type !== "send") return;
  const query = normalizedText(action.value).replace(/[.]+$/, "").trim();
  const menu = catalogQuestion(query);
  if (menu) {
    const catalog = await api.loadAssistantCatalog();
    const filtered = typeof menu === "object" ? catalog.filter(s =>
      [s.sectionTitle, s.category, s.name].some(v => assistantSearchTokens(v).includes(menu.area))
    ) : catalog;
    const items = filtered.length ? filtered : catalog;
    const display = catalogMenu(items, { pricing: false });
    if (items.length) {
      const labels = display.actions.map(a => a.label);
      display.text = (menu === "generic" ? "أكيد، أي قسم يهمك؟" : "هذي الأقسام المتوفرة حاليًا") +
        "\n" + labels.join("، ") + (menu === "generic" ? "" : "\nوش تحبين تستكشفين؟");
    }
    return { context: createAssistantContext(), reply: display };
  }
  if (reply.explanation && /^(?:طيب )?(?:ليش|ليه|وش السبب)(?: ما ?فيه?)?$/.test(query)) {
    return { context, reply: { ...reply, text: reply.explanation +
      (reply.search ? " تبغين أشوف لك أقرب موعد في يوم ثاني؟" : "") } };
  }
  const search = reply.search;
  const suggestions = reply.actions.filter(a => a.type === "alternative");
  if (suggestions.length) {
    const index = /^(?:الخيار )?الاول[يى]?$/.test(query) ? 0 : /^(?:الخيار )?الثانيه?$/.test(query) ? 1 : -1;
    const time = typedTime(query);
    const matches = time ? suggestions.filter(a => a.time === time) : [];
    const chosen = suggestions[index] ?? (matches.length === 1 ? matches[0] : undefined);
    if (chosen) return followUp(api, chosen, previous, active);
    if (requestSearch.test(query) || acceptSearch.test(query) || matches.length > 1) {
      return { context, reply: { ...reply, text: "أي موعد من هذي الخيارات يناسبك؟" } };
    }
  }
  if (search && context.serviceId && (acceptSearch.test(query) || requestSearch.test(query))) {
    if (!alternativeSearchMatches(previous.memory, {
      serviceId: context.serviceId,
      date: context.date,
      searchAfter: search.after,
      staffId: search.preferences.staffId ?? null,
      staffName: search.preferences.staffName ?? null,
      time: search.preferences.time ?? null,
      afternoon: Boolean(search.preferences.afternoon),
    })) return;
    const selected = (await api.loadAssistantCatalog()).find(s => s.id === context.serviceId);
    if (!selected) return unavailableService(context);
    return suggestNextDay(api, context, selected, search, active);
  }
  if (search && /^(?:لا|لا شكرا|خلاص شكرا|مو الحين|no|non)$/.test(query)) {
    return { context: updateAssistantContext(context, { type: "clearDate" }),
      reply: { text: "تمام، إذا حبيتي نختار يوم ثاني اكتبيه لي.", actions: dateActions } };
  }
  if (context.serviceId) {
    const serviceId = context.serviceId;
    const afternoon = / العصر$/.test(query);
    const dateReply = readDateReply(query.replace(/ العصر$/, ""), context.date);
    if (dateReply) {
      const cleared = updateAssistantContext(context, { type: "clearDate" });
      if (dateReply.options) {
        const actions = dateReply.options.map((date): AssistantAction => ({ type: "day", date, label: assistantDateLabel(date) }));
        return { context: cleared, reply: { text: "تقصدين " + actions.map(a => a.label).join(" أو ") + "؟", actions } };
      }
      const requestedDate = dateReply.date;
      if (typeof requestedDate !== "string" || !requestedDate) {
        const question = dateReply.question;
        if (typeof question !== "string") return;
        return { context: cleared, reply: { text: question, actions: dateActions } };
      }
      const selected = (await api.loadAssistantCatalog()).find(s => s.id === serviceId);
      if (!selected) return unavailableService(context);
      const dated = updateAssistantContext(cleared, { type: "date", date: requestedDate });
      return dayPrompt(api, dated, selected, undefined, false, afternoon ? { afternoon } : search?.preferences);
    }
  }
  if (reply.variants || /(?:صبغ|تلوين|شعر|قصير|متوسط|طويل)/.test(query)) {
    if (isAssistantPriceQuestion(query) || isAssistantDurationQuestion(query) || parseAssistantDate(query) ||
        /\d|عروض|عرض|خصم|الساعه/.test(query)) return;
    const catalog = await api.loadAssistantCatalog();
    const narrowed = narrowCatalog(query, catalog, reply.variants);
    if (narrowed && "options" in narrowed) {
      return { context: createAssistantContext(), reply: {
        text: narrowed.text + " " + narrowed.options.join("، "),
        variants: narrowed.serviceIds, actions: narrowed.options.map(label => send(label)),
      } };
    }
    if (narrowed && "choices" in narrowed && narrowed.choices !== undefined) {
      return { context: createAssistantContext(), reply: serviceMenu(narrowed.choices, { pricing: false }) };
    }
    if (narrowed && "selected" in narrowed) {
      const row = catalog.find(s => s.id === narrowed.selected);
      if (!row) return unavailableService(context);
      return { context: updateAssistantContext(createAssistantContext(), { type: "service", serviceId: row.id }),
        reply: datePrompt(row) };
    }
    if (reply.variants) {
      const direct = resolveAssistantServices(query, catalog);
      if (direct.kind === "exact" && reply.variants.includes(direct.matches[0].id)) {
        const service = direct.matches[0];
        return { context: updateAssistantContext(createAssistantContext(), { type: "service", serviceId: service.id }),
          reply: datePrompt(service) };
      }
    }
  }
}

// Only consume complete, scoped follow-ups. Compound requests still go to the interpreter.
async function catalogFollowUp(
  api: Sources, previous: Snapshot, catalog: AssistantService[], message: string,
): Promise<Turn | undefined> {
  const query = normalizedText(message).replace(/\.$/, "");
  const { memory, reply } = previous;
  const context = updateAssistantContext(previous.context, { type: "clearTime" });
  const selected = catalog.find(row => row.id === context.serviceId);
  const yes = /^(?:ايه|ايوا|ايوه|نعم|تمام|اكيد|yes|oui)$/.test(query);
  const budget = memory.budget.value;
  const colorService = (row: AssistantService) => /صبغ|تلوين/.test(normalizeArabic(row.name));
  const dye = (row: AssistantService) => colorService(row) &&
    !/حواجب|حاجب|رموش|جذور|brows?|roots?/i.test(normalizeArabic(row.name)) &&
    /شعر|قصير|طويل|متوسط/.test(normalizeArabic(row.name));
  const book = (row: AssistantService) => handleAIBooking(api, previous,
    { intents: ["booking"], serviceIds: [row.id] }, catalog, message);

  const dyeLimit = /^(?:هل )?(?:فيه?(?: عندكم)?|عندكم) صبغه(?: شعر)? ب\s*(\d{1,7})(?:\s*ريال)?$/.exec(query);
  const lengthAnswer = reply.dyeLengthLimit &&
    /^(?:شعري? )?(?:قصير|متوسط|طويل)(?: جدا)?(?: و?(?:مع|بدون) سحب (?:ال)?لون)?$/.test(query)
    ? readHairLength(query) : null;
  const dyeOnly = Boolean(dyeLimit || lengthAnswer) || (yes && reply.dyeMenu === true) ||
    (/^(?:في )?(?:ال)?صبغات$/.test(query) && budget !== null);
  const shortAdvice = /^(?:طيب )?(?:وش|ايش|بوش) (?:تنصحي|تنصحين|تنصحيني|تقترحي|تقترحين)(?: لي| فيه| فيها)?$/.test(query);
  const recommend = (shortAdvice && budget !== null) ||
    /^(?:طيب )?(?:(?:وش|ايش) )?(?:تنصحي|تنصحين|تنصحيني|تقترحين|شي|شيء|خدمات|خيارات|بدائل|وريني)(?: لي)? (?:ضمن |يناسب |تناسب )?ميزانيتي$/.test(query);
  const declinePrice = reply.priceAcceptance?.status === "pending" &&
    /^(?:لا|غاليه?|ما يناسبني|لا ما يناسبني)$/.test(query);
  const browse = budget !== null && /^(?:ايش|وش) عندك(?:م)?$/.test(query);
  const repeatLimit = yes ? reply.budgetMenu : undefined;
  if (dyeOnly || recommend || browse || declinePrice || repeatLimit || (yes && reply.showBudgetOptions)) {
    // A one-off price query should not overwrite the customer’s saved budget.
    const limit = lengthAnswer ? reply.dyeLengthLimit : dyeLimit ? Number(dyeLimit[1]) * 100 :
      repeatLimit ?? (yes ? reply.showBudgetOptions : undefined) ?? budget;
    if (!limit) return { context, reply: { text: "كم ميزانيتك بالريال؟", actions: [] } };
    const selectedDye = selected && dye(selected) ? selected : undefined;
    const length = lengthAnswer ?? memory.attributes.hairLength.value ??
      (selectedDye && memory.attributes.hairLength.status !== "cleared" ? readHairLength(selectedDye.name) : null);
    const bleach = readBleachPreference(query) ?? memory.attributes.bleaching.value;
    if (dyeOnly && !length && catalog.some(row => dye(row) && readHairLength(row.name))) {
      return { context, reply: {
        text: "وش طول شعرك عشان أشوف لك صبغة بحدود " + limit / 100 + " ريال؟",
        actions: [], dyeLengthLimit: limit,
      } };
    }
    const rows = catalog.filter(row => {
      if (Math.round(row.basePrice * 100) > limit || (dyeOnly && !dye(row))) return false;
      const size = readHairLength(row.name);
      if (length && size && size !== length) return false;
      if (colorService(row) && (dyeOnly || length || selectedDye)) {
        if (!dye(row) || (length && !size)) return false;
      }
      return !dye(row) || !bleach || (readBleachPreference(row.name) ?? "without") === bleach;
    }).sort((a, b) => Number(b.sectionId === selected?.sectionId) -
      Number(a.sectionId === selected?.sectionId) || a.basePrice - b.basePrice);
    if (!rows.length) {
      const offer = dyeOnly ? limit : undefined;
      return { context, reply: {
        text: "ما لقيت " + (dyeOnly ? "صبغة" : "خدمة") + " تناسب طلبك بحدود " +
          limit / 100 + " ريال." + (offer ? " تبغين تشوفين خدمات ثانية بنفس الحد؟" : ""),
        actions: [], showBudgetOptions: offer,
      } };
    }
    return { context, reply: {
      ...serviceMenu(rows, { pricing: false }),
      text: repeatLimit ? "اضغطي على اسم الخدمة عشان تشوفين المواعيد." :
        "هذي خيارات بحدود " + limit / 100 + " ريال. اختاري الخدمة اللي تناسبك.",
      budgetMenu: limit, dyeMenu: dyeOnly,
    } };
  }
  if (selected && /^(?:و)?اذا ما ?فيه? موعد (?:بكرا|بكره)$/.test(query)) {
    if (reply.search && reply.search.after === parseAssistantDate(query)) {
      return { context, reply: { ...reply, text: reply.search.explanation +
        " تبغين أشوف لك أقرب موعد في يوم ثاني؟" } };
    }
    return { context, reply: {
      text: "إذا ما لقينا موعد بكرة، أقدر أبحث لك في الأيام اللي بعدها. تبغين نتحقق من بكرة؟",
      actions: [], checkTomorrow: true,
    } };
  }
  if (yes && reply.checkTomorrow && selected) {
    return handleAIBooking(api, previous, { intents: ["booking"], serviceIds: [selected.id],
      date: "بكرة" }, catalog, message);
  }

  if (/^(?:ابغي|ابغا|ابي|ودي) (?:اصبغ شعري|صبغه شعر)$/.test(query)) {
    const rows = catalog.filter(dye);
    const sizes = rows.filter(row => readHairLength(row.name));
    if (sizes.length) return { context: createAssistantContext(), reply: {
      text: "وش طول شعرك عشان أحدد لك خيارات الصبغة؟", variants: sizes.map(row => row.id), actions: [],
    } };
    if (rows.length) return { context: createAssistantContext(), reply: serviceMenu(rows, { pricing: false }) };
  }
  const length = readHairLength(query);
  const bleach = readBleachPreference(query);
  if (reply.variants && catalog.some(row => reply.variants?.includes(row.id) && dye(row)) &&
      (length || bleach) &&
      /^(?:\d+\. )?(?:(?:شعري |شعر )?(?:طويل|قصير|متوسط)(?: جدا)?(?: و?)?)?(?:(?:مع|بدون) سحب (?:ال)?لون)?$/.test(query)) {
    const rows = catalog.filter(row => reply.variants?.includes(row.id) && dye(row) &&
      (!length || readHairLength(row.name) === length) &&
      (!bleach || (readBleachPreference(row.name) ?? "without") === bleach));
    if (!rows.length) return { context, reply: {
      text: "ما لقيت صبغة تطابق هالمواصفات. وش الطول أو نوع الصبغة اللي تبغين تغيّرينه؟",
      variants: reply.variants, actions: [],
    } };
    if (rows.length === 1) return book(rows[0]);
    return { context, reply: {
      ...serviceMenu(rows, { pricing: false }), variants: rows.map(row => row.id),
      text: !length ? "وش طول شعرك؟" : "أي نوع صبغة يناسبك؟",
    } };
  }

  const budgetOnly = /^(?:ا )?(?:خلي )?ميزانيتي \d{1,7}(?:\s*(?:ريال|هلله|هللات))?$/.test(query);
  const dayOnly = /^(?:(?:ابي|ابغي|ابغا|ممكن) )?(?:اليوم|بكره|بكرا|غدا|بعد بكره)(?: العصر)?$/.test(query);
  if (context.serviceId && ((budgetOnly && readBudgetHalalas(message)) || dayOnly)) {
    return selected ? book(selected) : unavailableService(context);
  }
}

async function handleAIBooking(
  api: Sources,
  previous: Snapshot,
  result: unknown,
  catalog: AssistantService[],
  message: string,
): Promise<Turn | undefined> {
  if (!result || typeof result !== "object") return;

  const ai = result as {
    intents?: string[];
    serviceIds?: string[];
    date?: string;
    time?: string;
    staff?: string;
    budget?: string;
    cancelSelection?: boolean;
    service?: string;
  };

  if (!Array.isArray(ai.intents) ||
      !ai.intents.includes("booking") ||
      ai.intents.includes("unclear")) return;

  let context = previous.context;

  const ids = Array.isArray(ai.serviceIds) ? ai.serviceIds : [];
  const matches = catalog.filter(s => ids.includes(s.id));

  if (ids.some(id => !catalog.some(s => s.id === id))) return;

  if (matches.length > 1) {
    return {
      context: createAssistantContext(),
      reply: {
        ...serviceMenu(matches, { pricing: false }),
        text: "عندنا أكثر من خدمة تناسب طلبك. أي وحدة تقصدين؟",
      },
    };
  }

  const service = matches[0] ??
    (!ai.service ? catalog.find(s => s.id === context.serviceId) : undefined);

  if (!service) {
    return {
      context: createAssistantContext(),
      reply: {
        text: "أكيد، وش الخدمة اللي تبغين تحجزينها؟",
        actions: [],
      },
    };
  }

  if (context.serviceId !== service.id) {
    context = updateAssistantContext(context, {
      type: "service",
      serviceId: service.id,
    });
  }

  const writtenDate = parseAssistantDate(message);
  if (ai.date || writtenDate) {
    const date = writtenDate ?? parseAssistantDate(ai.date ?? "");

    if (!date || date < todayISO()) {
      return {
        context: updateAssistantContext(context, {
          type: "clearDate",
        }),
        reply: {
          text: "أي تاريخ تقصدين بالضبط؟",
          actions: [],
        },
      };
    }

    if (context.date !== date) {
      context = updateAssistantContext(context, {
        type: "date",
        date,
      });
    }
  }

  const budgetHalalas =
    readBudgetHalalas(message) ?? previous.memory.budget.value;

  const priceHalalas = Math.round(service.basePrice * 100);
  const previousAcceptance = previous.memory.priceAcceptance;

  const priceYes =
    /^(?:ايه|ايوا|ايوه|نعم|موافقه|يناسبني|ايوا يناسبني السعر|نعم يناسبني السعر|yes|oui)$/i
      .test(normalizedText(message));

  const pendingPriceQuestion =
    previous.reply.priceAcceptance?.status === "pending" &&
    previousAcceptance?.status === "pending" &&
    previous.reply.priceAcceptance.serviceId === service.id &&
    previous.reply.priceAcceptance.priceHalalas === priceHalalas &&
    previous.reply.priceAcceptance.budgetHalalas === budgetHalalas;

  const priceAcceptance = resolvePriceAcceptance(
    previousAcceptance,
    {
      serviceId: service.id,
      priceHalalas,
      budgetHalalas,
    },
    Boolean(priceYes && pendingPriceQuestion),
  );

  if (priceAcceptance?.status === "pending") {
    return {
      context: updateAssistantContext(context, { type: "clearTime" }),
      reply: {
        text: "ميزانيتك " + priceAcceptance.budgetHalalas / 100 +
          " ريال، وسعر " + service.name + " هو " +
          service.basePrice + " ريال. هل يناسبك السعر؟",
        actions: [],
        priceAcceptance,
      },
    };
  }

  if (!context.date) {
    return {
      context,
      reply: { ...datePrompt(service), priceAcceptance },
    };
  }

  const preferences: SearchPreferences = {};

  if (ai.staff) {
    preferences.staffName = normalizeArabic(ai.staff);
  }

  const requestedPeriod =
    readTimePeriod(message) ??
    (ai.time ? readTimePeriod(ai.time) : null) ??
    previous.memory.time.value?.period;

  if (requestedPeriod === "afternoon") {
    preferences.afternoon = true;
  }

  let clock: ClockRequest | undefined;

  if (ai.time && !(preferences.afternoon && !/\d/.test(normalizeArabic(ai.time)))) {
    const raw = normalizeArabic(ai.time).trim();

    const time = /^(?:0?[1-9]|1[0-2])(?::[0-5]\d)?$/.test(raw)
      ? undefined
      : typedTime(raw);

    if (!time) {
      return {
        context: updateAssistantContext(context, { type: "clearTime" }),
        reply: {
          text: "ممكن تحددين الوقت بالضبط، صباح أو مساء؟",
          actions: [],
        },
      };
    }

    preferences.time = time;
    clock = { time };
  }

  const selection = preferences.staffName
    ? { name: preferences.staffName, explicit: true }
    : undefined;

  const dayResult = await dayPrompt(
    api,
    context,
    service,
    selection,
    false,
    preferences
  );

  const clockResult = await applyClock(api, dayResult, clock);
  const verified = {
    ...clockResult,
    reply: { ...clockResult.reply, priceAcceptance, afternoonOnly: preferences.afternoon },
  };

  if (
    clock &&
    hasAssistantBookingSelection(verified.context) &&
    verified.reply.actions.some(a => a.type === "booking")
  ) {
    return {
      ...verified,
      reply: {
        ...verified.reply,
        reviewReady: true,
        text: verified.reply.text +
          "\nهل تبغين ننتقل لصفحة مراجعة الحجز؟",
      },
    };
  }

  return verified;
}

function emptyBudgetMenu(limit: number, lang?: Lang): Reply {
  return {
    text: ui(lang,"ما ظهرت خدمات في هالقائمة بسعر " + limit / 100 + " ريال أو أقل.",
      "No services in this list cost " + limit/100 + " SAR or less.",
      "Aucune prestation de cette liste ne coûte " + limit/100 + " SAR ou moins."),
    actions: [route(ui(lang,"صفحة الخدمات","Services","Prestations"), "/services")],
  };
}

// Agent turns use a separate path. Model output never goes through the legacy
// natural-language router. Booking state changes only via existing Core tools.
async function runAgentTurn(
  api: Sources, agent: NonNullable<AIInterpreter["agent"]>, previous: Snapshot,
  pending: Snapshot, text: string, active: () => boolean,
): Promise<{ memory: AssistantConversationMemory; turn: Turn } | undefined> {
  const catalog = await api.loadAssistantCatalog();
  if (!active()) return;
  // This reference expires with the menu. Offering a day never selects a slot.
  const alternatives = previous.reply.actions.filter(a => a.type === "alternative");
  const lastOfferedDate = previous.context.serviceId && alternatives.length > 0 &&
    alternatives.every(a => a.date === alternatives[0].date) && alternatives[0].date >= todayISO()
    ? alternatives[0].date : undefined;
  const raw = await agent(text, previous.messages.slice(-8).map(m => ({
    role: m.sender === "user" ? "user" : "assistant", text: m.text.slice(0,500),
  })), catalog.map(s => ({
    id: s.id, name: s.name, category: s.category, section: s.sectionTitle,
    priceHalalas: Math.round(s.basePrice * 100), durationMin: s.durationMin,
    hairLength: readHairLength(s.name),
    bleaching: readBleachPreference(s.name) ??
      (readHairLength(s.name) && /صبغ|تلوين/.test(normalizeArabic(s.name)) ? "without" : null),
  })), buildAIConversationMemory(previous.memory, lastOfferedDate));
  if (!active()) return;
  // Reject old protocol and malformed results rather than silently falling back.
  if (!raw || typeof raw !== "object") throw new Error("assistant_agent_unavailable");
  const plan = raw as {
    protocol?: string; action?: string; reply?: string; serviceIds?: string[]; serviceId?: string;
    availabilityServiceId?: string; catalogSection?: string;
    language?: ConversationFacts["language"]; newTopic?: boolean;
    dateReference?: "last_offer" | "previous_request";
    requestedService?: string; hairLength?: ConversationFacts["hairLength"];
    bleaching?: ConversationFacts["bleaching"]; budgetHalalas?: number; date?: string;
    time?: string; period?: import("./assistantConversationContext").TimePeriod;
    staff?: string; clearPreferences?: import("./assistantConversationContext").ClearablePreference[];
    clarification?: import("./assistantConversationContext").PendingClarification["kind"] | "none";
    maxPriceHalalas?: number; acceptPrice?: boolean; recommendation?: boolean;
    serviceInfo?: boolean;
  };
  if (plan.protocol !== "agent-v1" || !["reply","browse_catalog","show_services","check_availability","search_next","offers","contact"].includes(plan.action ?? "") ||
    typeof plan.reply !== "string" || !plan.reply.trim() || plan.reply.length > 800) throw new Error("assistant_agent_invalid");
  if ((plan.language !== undefined && !["ar","en","fr"].includes(plan.language)) ||
      (plan.newTopic !== undefined && typeof plan.newTopic !== "boolean")) throw new Error("assistant_agent_context");
  // Work on a new snapshot. A provider or Core failure must leave the original turn intact.
  if (plan.newTopic === true || plan.action === "browse_catalog") {
    previous = {...previous,context:createAssistantContext(),reply:{text:"",actions:[]},
      memory:{...createAssistantConversationMemory(),
        language:previous.memory.language,budget:previous.memory.budget,
        recommendationPreferences:previous.memory.recommendationPreferences}};
  }
  const ids = plan.serviceIds ?? [];
  if (!Array.isArray(ids) || ids.some(id => !catalog.some(s => s.id === id))) throw new Error("assistant_agent_ids");
  const selected = catalog.find(s => s.id === plan.serviceId);
  if (plan.serviceId !== undefined && !selected) throw new Error("assistant_agent_selection");
  const availabilityAction = plan.action === "check_availability" || plan.action === "search_next";
  const availabilityTarget = catalog.find(s => s.id === plan.availabilityServiceId);
  if (plan.availabilityServiceId !== undefined &&
    (!availabilityAction || !availabilityTarget || (selected && selected.id !== availabilityTarget.id))) {
    throw new Error("assistant_agent_availability_target");
  }
  const facts: ConversationFacts = {};
  const allowedClear = ["language","budget","requestedService","hairLength","bleaching","date","time","staff","recommendationPreferences"] as const;
  const clears = Array.isArray(plan.clearPreferences) ? allowedClear.filter(k => plan.clearPreferences?.includes(k)) : [];
  if (Number.isSafeInteger(plan.budgetHalalas) && plan.budgetHalalas! > 0 && plan.budgetHalalas! <= 100_000_000) facts.budgetHalalas = plan.budgetHalalas;
  if (plan.language && !clears.includes("language")) facts.language = plan.language;
  const lang = clears.includes("language") ? "ar" : facts.language ?? previous.memory.language.value ?? "ar";
  if (plan.action === "browse_catalog") {
    const section = plan.catalogSection;
    const limit = plan.maxPriceHalalas ?? (clears.includes("budget") ? undefined : facts.budgetHalalas);
    if (selected || ids.length || plan.acceptPrice ||
        (section !== undefined && (typeof section !== "string" || !section.trim() ||
          !catalog.some(row => row.sectionTitle === section))) ||
        (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0 || limit > 100_000_000))) {
      throw new Error("assistant_agent_directory");
    }
    // The agent chooses the scope. Only current Core rows can create menu actions.
    const rows = catalog.filter(row =>
      (section === undefined || row.sectionTitle === section) &&
      (limit === undefined || Math.round(row.basePrice * 100) <= limit));
    const oneSection = section !== undefined && rows.length > 0 &&
      rows.every(row => row.sectionId === rows[0].sectionId);
    const menu = catalogMenu(rows,{pricing:false,language:lang,maxPriceHalalas:limit},oneSection);
    const reply: Reply = rows.length
      ? {...menu,text:plan.reply.trim(),budgetMenu:limit}
      : limit === undefined ? menu : emptyBudgetMenu(limit,lang);
    // Preserve durable preferences, never carry an appointment or consent into a new directory.
    const memory = applyConversationTurn(previous.memory,{
      text,interpretationSource:"gemini",topic:{topic:"catalog",intent:"browse"},
      explicit:facts,clearPreferences:clears,
      candidateServiceIds:reply.actions.flatMap(a => a.type === "service" ? [a.id] : []),
    });
    return {memory,turn:{context:createAssistantContext(),reply}};
  }
  if (plan.hairLength && ["very_short","short","medium","long","very_long"].includes(plan.hairLength)) facts.hairLength = plan.hairLength;
  if (plan.bleaching && ["with","without"].includes(plan.bleaching)) facts.bleaching = plan.bleaching;
  if (plan.date && /^\d{4}-\d{2}-\d{2}$/.test(plan.date) && parseAssistantDate(plan.date) === plan.date) facts.date = {exact:plan.date,range:null};
  const clock = plan.time && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(plan.time) ? plan.time : null;
  const period = plan.period && ["morning","afternoon","evening"].includes(plan.period) ? plan.period : null;
  const literalClock = plan.action === "check_availability" && !clears.includes("time") &&
    plan.clarification !== "time" ? explicitClock(text,true) : undefined;
  const exact = literalClock || clock;
  if (exact || period) facts.time = {exact,period};
  if (typeof plan.staff === "string" && plan.staff.trim() && plan.staff.length <= 80) facts.staff = {staffId:null,name:plan.staff.trim()};
  if (selected) facts.requestedService = {serviceId:selected.id,label:selected.name};
  else if (typeof plan.requestedService === "string" && plan.requestedService.trim()) {
    facts.requestedService = {serviceId:null,label:plan.requestedService.slice(0,120)};
  }
  const priorId = previous.context.serviceId ?? previous.memory.requestedService.value?.serviceId;
  const serviceChanged = Boolean(priorId && facts.requestedService &&
    facts.requestedService.serviceId !== priorId);
  // Resolve the day before updating either memory or the booking context.
  // An echoed search date alone cannot undo a later, verified offer.
  const offeredDay = plan.newTopic ? undefined : lastOfferedDate;
  const targetId = (availabilityTarget ?? selected)?.id ?? previous.context.serviceId;
  let inferredDay: string | undefined;
  if (plan.action === "check_availability" && offeredDay && !serviceChanged &&
      targetId === previous.context.serviceId && plan.clarification !== "date" &&
      !clears.some(k => k === "date" || k === "requestedService" || k === "hairLength" || k === "bleaching")) {
    const originalDay = previous.context.date ?? previous.memory.date.value?.exact;
    // In a relative reference, اليوم is part of the reference, not today's date.
    const query = normalizedText(text);
    const calendarText = query.replace(/(?:^|\s)ب?نفس (?:ال)?يوم(?=\s|$)/g, " ");
    const sameDay = calendarText !== query;
    const namedDay = parseAssistantDate(calendarText);
    const refinesTime = Boolean(exact || period);
    const echo = !plan.date || plan.date === originalDay || plan.date === offeredDay;
    if (namedDay && (refinesTime || plan.dateReference) &&
        (!plan.date || plan.date === namedDay || echo) &&
        !/(?:^|\s)(?:مو|مش|غير|عدا|الا|ما|بدون|not|except)(?:\s|$)/.test(calendarText)) {
      facts.date = {exact:namedDay,range:null};
    } else if (plan.dateReference === "previous_request" && originalDay && !sameDay) {
      facts.date = {exact:originalDay,range:null};
    } else if (plan.dateReference === "last_offer" || (refinesTime && (sameDay || echo))) {
      inferredDay = offeredDay;
      delete facts.date;
    }
  }
  const pendingClarification = plan.clarification && plan.clarification !== "none"
    ? {id:"agent-" + pending.messages.length,kind:plan.clarification,options:[]}
    : null;
  let memory = applyConversationTurn(previous.memory,{
    text, interpretationSource:"gemini",
    explicit:facts, clearPreferences:clears, serviceChanged,
    candidateServiceIds:plan.action === "show_services" ? ids : undefined,
    pendingClarification,
    topic: plan.action === "show_services" ? {topic:"catalog",intent:"browse"}
      : plan.action === "check_availability" || plan.action === "search_next" ? {topic:"availability",intent:"book"}
      : plan.action === "offers" ? {topic:"offers",intent:"offers"}
      : plan.action === "contact" ? {topic:"contact",intent:"contact"} : null,
  });
  if (inferredDay) {
    // A read-only follow-up moves the search focus without granting consent.
    memory = {...memory, date:{status:"provided",source:"inferred",value:{exact:inferredDay,range:null}}};
  }
  let context = previous.context;
  if (serviceChanged || clears.includes("requestedService") || clears.includes("hairLength") || clears.includes("bleaching")) context = createAssistantContext();
  if (selected && !clears.includes("requestedService")) context = updateAssistantContext(context,{type:"service",serviceId:selected.id});
  // A read-only search target is not an explicit customer preference. If the
  // immediately preceding verified menu offered exactly one service, a request
  // to check availability can use it without requiring the customer to repeat it.
  // Never choose the first item from an ambiguous menu or restore a cleared service.
  if (availabilityAction && !clears.includes("requestedService")) {
    const offered = previous.reply.actions.filter(a => a.type === "service");
    const sole = offered.length === 1 && previous.memory.candidateServiceIds.length === 1 &&
      offered[0].id === previous.memory.candidateServiceIds[0]
      ? catalog.find(s => s.id === offered[0].id) : undefined;
    const target = availabilityTarget ??
      (!context.serviceId && !facts.requestedService && !clears.some(k =>
        k === "hairLength" || k === "bleaching" || k === "budget") ? sole : undefined);
    if (target) context = updateAssistantContext(context,{type:"service",serviceId:target.id});
  }
  if (clears.includes("date")) context = updateAssistantContext(context,{type:"clearDate"});
  if (clears.includes("staff")) context = updateAssistantContext(context,{type:"clearStaff"});
  if (clears.includes("time") || previous.reply.reviewReady) context = updateAssistantContext(context,{type:"clearTime"});
  const resolvedDay = inferredDay ?? facts.date?.exact;
  if (resolvedDay && !clears.includes("date")) context = updateAssistantContext(context,{type:"date",date:resolvedDay});
  if (facts.staff && facts.staff.name !== previous.memory.staff.value?.name) context = updateAssistantContext(context,{type:"clearStaff"});
  if (facts.time && (facts.time.exact !== previous.memory.time.value?.exact || facts.time.period !== previous.memory.time.value?.period)) context = updateAssistantContext(context,{type:"clearTime"});
  const service = catalog.find(s => s.id === context.serviceId);
  const infoActions = plan.action === "reply" && plan.serviceInfo === true
    ? [route(ui(lang,"تواصلي مع الصالون","Contact the salon","Contacter le salon"),"/contact")]
    : [];
  let turn: Turn = {context,reply:{text:plan.reply.trim(),actions:infoActions}};
  if (plan.action === "show_services") {
    let limit = plan.maxPriceHalalas;
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0 || limit > 100_000_000)) throw new Error("assistant_agent_limit");
    // Recheck the final budget after corrections. A price comparison can show an
    // expensive service without turning that price into an accepted budget.
    if (plan.recommendation === true && memory.budget.value !== null) {
      limit = Math.min(limit ?? memory.budget.value, memory.budget.value);
    }
    const byId = new Map(catalog.map(row => [row.id,row] as const));
    const rankedIds = [...new Set(ids)];
    const rows = rankedIds.flatMap(id => {
      const row = byId.get(id);
      return row && (limit === undefined || Math.round(row.basePrice * 100) <= limit) ? [row] : [];
    });
    // The next question must refer to the same ordered options the UI actually shows.
    const visibleIds = new Set(rows.map(row => row.id));
    memory = {...memory,candidateServiceIds:memory.candidateServiceIds.filter(id => visibleIds.has(id))};
    const hidden = rows.length < rankedIds.length;
    const summary = hidden && limit !== undefined
      ? (rows.length ? ui(lang,"هذي الخيارات بحدود " + limit / 100 + " ريال.","Options up to " + limit/100 + " SAR.","Options à " + limit/100 + " SAR maximum.") : emptyBudgetMenu(limit,lang).text)
      : plan.reply.trim();
    turn = {context,reply:{
      ...serviceMenu(rows,{pricing:false,language:lang,maxPriceHalalas:limit,requestedDate:memory.date.value?.exact ?? undefined}),
      text:summary + (rows.length ? "\n"+rows.slice(0,6).map(row=>serviceLabel(row,lang)).join("\n") : ""),
      budgetMenu:limit,
    }};
  } else if (plan.action === "contact") {
    turn = {context,reply:await contactPrompt(api,lang)};
  } else if (plan.action === "offers") {
    turn = {context,reply:offerPrompt(await api.loadAssistantOffers(service),service,undefined,lang)};
  } else if (plan.action === "check_availability" || plan.action === "search_next") {
    if (!service) {
      turn = {context,reply:{text:ui(lang,"حددي الخدمة اللي تبغين نشوف مواعيدها أول.","Which service should I check?","Pour quelle prestation souhaitez-vous voir les disponibilités ?"),actions:[]}};
    } else {
      const price = Math.round(service.basePrice*100);
      const budget = memory.budget.value;
      const scoped = previous.reply.priceAcceptance;
      const priceAcceptance = resolvePriceAcceptance(memory.priceAcceptance,{
        serviceId:service.id,priceHalalas:price,budgetHalalas:budget,
      }, Boolean(plan.acceptPrice === true && scoped?.status === "pending" &&
        scoped.serviceId === service.id && scoped.priceHalalas === price && scoped.budgetHalalas === budget));
      if (priceAcceptance?.status === "pending") {
        const amount = priceAcceptance.budgetHalalas / 100;
        turn = {context,reply:{text:serviceLabel(service,lang)+"\n"+ui(lang,
          "ميزانيتك "+amount+" ريال. هل يناسبك السعر الحالي؟",
          "Your budget is "+amount+" SAR. Is the listed price acceptable?",
          "Votre budget est de "+amount+" SAR. Ce tarif vous convient-il ?"),actions:[],priceAcceptance}};
      } else {
        const date = context.date ?? memory.date.value?.exact;
        if (date && date >= todayISO()) context = updateAssistantContext(context,{type:"date",date});
        const time = memory.time.value;
        const windowPeriod = time?.exact ? undefined : time?.period ?? undefined;
        const staff = memory.staff.value?.name;
        const preferences: SearchPreferences = {
          afternoon:windowPeriod === "afternoon",
          period:windowPeriod,
          time:time?.exact ?? undefined,
          staffName:staff ? normalizeArabic(staff) : undefined,
        };
        const priorSearch = previous.reply.search;
        const sameDayAndService = previous.context.serviceId === service.id &&
          previous.context.date === context.date && !serviceChanged && !clears.length;
        let search: AlternativeSearch | undefined;
        if (plan.action === "search_next" && sameDayAndService) {
          if (priorSearch && !facts.date && !facts.time && !facts.staff &&
            alternativeSearchMatches(previous.memory,{
              serviceId:service.id,date:context.date,searchAfter:priorSearch.after,
              staffId:priorSearch.preferences.staffId ?? null,staffName:priorSearch.preferences.staffName ?? null,
              time:priorSearch.preferences.time ?? null,afternoon:Boolean(priorSearch.preferences.afternoon),
            })) {
            search = priorSearch;
          } else if (!priorSearch && context.date && context.date >= todayISO() &&
            !previous.reply.reviewReady && !previous.context.time &&
            previous.reply.actions.some(a => a.type === "booking" || a.type === "staff")) {
            // The previous day had openings. Only an explicit search_next action
            // may start a new, read-only search after that displayed day.
            if (!staff && memory.staff.source === "explicit" && memory.staff.value?.staffId) {
              preferences.staffId = memory.staff.value.staffId;
            }
            search = {after:context.date,preferences,remaining:remainingSearchDays,explanation:""};
          }
        }
        if (search) {
          const result = await suggestNextDay(api,updateAssistantContext(context,{type:"clearStaff"}),service,search,active,lang);
          if (!result || !active()) return;
          turn = result;
        } else if (!context.date || context.date < todayISO()) {
          turn = {context:updateAssistantContext(context,{type:"clearDate"}),reply:datePrompt(service,lang)};
        } else {
          const result = await dayPrompt(api,context,service,staff ? {name:normalizeArabic(staff),explicit:true} : undefined,false,preferences,lang);
          if (!active()) return;
          turn = await applyClock(api,result,time?.exact ? {time:time.exact} : undefined,lang);
          turn.reply = {...turn.reply,afternoonOnly:preferences.afternoon,agentPeriod:preferences.period};
        }
        turn.reply = {...turn.reply,priceAcceptance};
      }
    }
  }
  if (!active()) return;
  // The AI may ask for consent; it can never hand off a booking itself.
  if (turn.booking) throw new Error("assistant_agent_handoff");
  memory = applyConversationTurn(memory,{
    text:"",interpretationSource:"gemini",priceAcceptance:turn.reply.priceAcceptance,
    consent:turn.reply.search && turn.context.serviceId ? alternativeSearchConsent({
      serviceId:turn.context.serviceId,date:turn.context.date,searchAfter:turn.reply.search.after,
      staffId:turn.reply.search.preferences.staffId ?? null,staffName:turn.reply.search.preferences.staffName ?? null,
      time:turn.reply.search.preferences.time ?? null,afternoon:Boolean(turn.reply.search.preferences.afternoon),
    }) : null,
  });
  return {memory,turn};
}

function initialSnapshot(): Snapshot {
  return {
    context: createAssistantContext(), memory: createAssistantConversationMemory(),
    reply: welcome, pending: false,
    messages: [{ sender: "bot", text: welcome.text }],
  };
}

export function createAssistantConversation(api: Sources, interpret?: AIInterpreter) {
  let state = initialSnapshot();
  let beforeHandoff: Snapshot | undefined;
  const listeners = new Set<() => void>();
  function publish(next: Snapshot) {
    state = interpret?.agent && !next.pending
      ? {...next,reply:controls(next.reply,next.memory.language.value,next.retry?.button)} : next;
    listeners.forEach((notify) => notify());
  }
  function reset() {
    beforeHandoff = undefined;
    publish(initialSnapshot());
  }

  function cancelHandoff() {
    if (!beforeHandoff) return;
    const previous = beforeHandoff;
    beforeHandoff = undefined;
    publish(previous);
  }

  async function submit(input: string | AssistantAction): Promise<AssistantBooking | null> {
    const action = typeof input === "string" ? send(input.trim()) : input;
    if (isResetAction(action)) {
      reset();
      return null;
    }
    if (state.pending || !action.label || action.type === "route") return null;
    if (action.type === "more") {
      publish({ ...state, reply: { ...state.reply, offset: action.offset } });
      return null;
    }
    if (action.type !== "send" && !state.reply.actions.includes(action)) return null;

    const previous = state;
    // Lock synchronously before the first await. A reset replaces this snapshot
    // and invalidates both the success and error paths, even during a new turn.
    const pending: Snapshot = {
      ...previous, pending: true, messages: [...previous.messages, { sender: "user", text: action.label }],
    };
    if (action.type === "booking") beforeHandoff = previous;
    publish(pending);
    // A typed response can depend on the original menu, including a date.
    // Replay only that menu, and always re-read current Core data.
    const source = previous.retry?.button === action ? previous.retry.source : previous.reply;
    if (interpret?.agent && action.type === "send") {
      try {
        const result = await runAgentTurn(api,interpret.agent,previous,pending,action.value,() => state === pending);
        if (!result || state !== pending) return null;
        beforeHandoff = undefined;
        publish({context:result.turn.context,memory:result.memory,reply:result.turn.reply,pending:false,
          messages:[...pending.messages,{sender:"bot",text:result.turn.reply.text}]});
      } catch {
        if (state !== pending) return null;
        const lang = previous.memory.language.value;
        const retryButton = send(ui(lang,"إعادة المحاولة","Try again","Réessayer"),action.value);
        const reply = {text:ui(lang,"ما قدرت أتصل بالمساعد الذكي الآن. جربي مرة ثانية بعد قليل.","The assistant is temporarily unavailable. Please try again.","L’assistant est temporairement indisponible. Réessayez dans un instant."),
          actions:[retryButton,route(ui(lang,"صفحة الحجز","Booking","Réservation"),"/booking")]};
        publish({...previous,pending:false,reply,messages:[...pending.messages,{sender:"bot",text:reply.text}],retry:{button:retryButton,source}});
      }
      return null;
    }
    let retry: Snapshot["retry"];
    let next: Turn;
    let inferredFacts: ConversationFacts = {};
    let aiClassification: ReturnType<typeof classifyConversationUtterance> = null;
    let clearedPreferences: import("./assistantConversationContext").ClearablePreference[] = [];
    let explicitFacts: ConversationFacts = {};
    let inferredCandidateServiceIds: string[] | undefined;
    try {
      const useAI =
        Boolean(interpret) &&
        typeof input === "string" &&
        action.type === "send" &&
        action.value.length <= 500;

      let resolved = useAI
        ? undefined
        : await followUp(
            api,
            action,
            { ...previous, reply: source },
            () => state === pending
          );
      if (state !== pending) return null;
      const pendingPrice = previous.reply.priceAcceptance;
      const storedPrice = previous.memory.priceAcceptance;

      const contextualPriceYes =
        action.type === "send" &&
        pendingPrice?.status === "pending" &&
        storedPrice?.status === "pending" &&
        pendingPrice.serviceId === storedPrice.serviceId &&
        pendingPrice.priceHalalas === storedPrice.priceHalalas &&
        pendingPrice.budgetHalalas === storedPrice.budgetHalalas &&
        /^(?:ايه|ايوا|ايوه|نعم|موافقه|يناسبني|ايوا يناسبني السعر|نعم يناسبني السعر|yes|oui)$/i
          .test(normalizedText(action.value));

      if (contextualPriceYes && pendingPrice && action.type === "send") {
        const catalog = await api.loadAssistantCatalog();

        if (state !== pending) return null;

        resolved = await handleAIBooking(
          api,
          previous,
          {
            intents: ["booking"],
            serviceIds: [pendingPrice.serviceId],
          },
          catalog,
          action.value,
        );

        if (state !== pending) return null;
      }

      if (!resolved && useAI && interpret && action.type === "send") {
        const history = previous.messages.slice(-8).map(m => ({ role: m.sender === "user" ? "user" as const : "assistant" as const, text: m.text.slice(0, 500) }));
        const catalog = await api.loadAssistantCatalog();
        if (state !== pending) return null;
        let result: unknown;
        try { result = await interpret(
          action.value,
          history,
          catalog.map(s => ({
            id: s.id,
            name: s.name,
            category: s.category,
            section: s.sectionTitle,
          })),
          buildAIConversationMemory(previous.memory)
        ); } catch { result = null; }
        if (state !== pending) return null;
        const query = normalizedText(action.value);
        if (previous.reply.search && (acceptSearch.test(query) || requestSearch.test(query))) {
          resolved = await followUp(api, action, previous, () => state === pending);
        } else {
          resolved = await catalogFollowUp(api, previous, catalog, action.value);
        }
        if (state !== pending) return null;
        const ai = (resolved ? null : result) as {intents?: string[]; serviceIds?: string[]; service?: string; date?: string; time?: string; staff?: string; budget?: string | number; hairLength?: string; bleaching?: string; language?: string; recommendationPreferences?: unknown; explicitPreferences?: unknown; clearPreferences?: unknown; reviewConsent?: boolean; cancelSelection?: boolean; reply?: string} | null;
        const intents = ai?.intents;
        if (ai && Array.isArray(intents) && intents.length) {
          const ids = ai.serviceIds ?? [];
          const matches = Array.isArray(ids) ? catalog.filter(s => ids.includes(s.id)) : [];
          const validIds = Array.isArray(ids) && ids.every(id => matches.some(s => s.id === id));
          if (validIds) {
              if (!intents.includes("unclear") && !intents.includes("other")) {
                if (intents.includes("booking")) {
                  aiClassification = {
                    topic: "availability",
                    intent: "book",
                  };
                } else if (intents.includes("price")) {
                  aiClassification = {
                    topic: "pricing",
                    intent: "price",
                  };
                } else if (intents.includes("duration")) {
                  aiClassification = {
                    topic: "booking",
                    intent: "duration",
                  };
                } else if (intents.includes("offers")) {
                  aiClassification = {
                    topic: "offers",
                    intent: "offers",
                  };
                } else if (intents.includes("contact")) {
                  aiClassification = {
                    topic: "contact",
                    intent: "contact",
                  };
                } else if (intents.includes("greeting")) {
                  aiClassification = {
                    topic: "social",
                    intent: "greeting",
                  };
                }
              }
            if (ids.length > 1) inferredCandidateServiceIds = ids;
            if (matches.length === 1) {
              inferredFacts.requestedService = { serviceId: matches[0].id, label: matches[0].name };
              if (normalizedText(action.value).includes(normalizeArabic(matches[0].name))) {
                explicitFacts.requestedService = { serviceId: matches[0].id, label: matches[0].name };
              }
            } else if (typeof ai.service === "string" && ai.service.trim()) {
              inferredFacts.requestedService = { serviceId: null, label: ai.service.trim() };
            }
          }
          const budgetText = typeof ai.budget === "string"
            ? normalizeArabic(ai.budget).trim()
            : "";

          const numericBudget = typeof ai.budget === "number"
            ? ai.budget
            : /^\d{1,7}$/.test(budgetText)
              ? Number(budgetText)
              : null;

          const budgetHalalas = numericBudget !== null
            ? numericBudget * 100
            : readBudgetHalalas(budgetText) ??
              (/^\d{1,7}\s*(?:ريال(?:ات)?|هلله|هللات)$/.test(budgetText)
                ? readBudgetHalalas("ميزانيتي " + budgetText)
                : null);

          const inferredBudget =
            budgetHalalas !== null &&
            Number.isSafeInteger(budgetHalalas) &&
            budgetHalalas > 0 &&
            budgetHalalas <= 100_000_000
              ? budgetHalalas
              : null;
          if (inferredBudget) inferredFacts.budgetHalalas = inferredBudget;
          const inferredDate = typeof ai.date === "string" ? parseAssistantDate(ai.date) : null;
          if (inferredDate) inferredFacts.date = { exact: inferredDate, range: null };
          if (typeof ai.time === "string") {
            const exact = typedTime(ai.time);
            const period = exact ? null : readTimePeriod(ai.time);
            if (exact || period) inferredFacts.time = { exact: exact ?? null, period };
          }
          if (typeof ai.staff === "string" && ai.staff.trim()) {
            inferredFacts.staff = { staffId: null, name: ai.staff.trim() };
            if (normalizedText(action.value).includes(normalizeArabic(ai.staff))) {
              explicitFacts.staff = { staffId: null, name: ai.staff.trim() };
            }
          }
          if (typeof ai.hairLength === "string") {
            const hairLength =
              ai.hairLength === "very_short" ||
              ai.hairLength === "short" ||
              ai.hairLength === "medium" ||
              ai.hairLength === "long" ||
              ai.hairLength === "very_long"
                ? ai.hairLength
                : readHairLength(ai.hairLength);
            if (hairLength) inferredFacts.hairLength = hairLength;
          }
          if (typeof ai.bleaching === "string") {
            const bleaching =
              ai.bleaching === "with" ||
              ai.bleaching === "without"
                ? ai.bleaching
                : readBleachPreference(ai.bleaching);
            if (bleaching) inferredFacts.bleaching = bleaching;
          }
          if (
            ai.language === "ar" ||
            ai.language === "en" ||
            ai.language === "fr"
          ) {
            inferredFacts.language = ai.language;
          }

          if (Array.isArray(ai.recommendationPreferences)) {
            const preferences = ai.recommendationPreferences.filter(
              (value): value is "lower_price" |
                "sooner_availability" |
                "highest_rating" |
                "preferred_staff" =>
                  value === "lower_price" ||
                  value === "sooner_availability" ||
                  value === "highest_rating" ||
                  value === "preferred_staff"
            );

            if (preferences.length) {
              inferredFacts.recommendationPreferences =
                [...new Set(preferences)];
            }
          }

          if (validIds && Array.isArray(ai.explicitPreferences)) {
            const declared = new Set(ai.explicitPreferences);

            if (
              declared.has("date") &&
              inferredFacts.date?.exact &&
              parseAssistantDate(action.value) === inferredFacts.date.exact
            ) {
              explicitFacts.date = inferredFacts.date;
            }

            if (declared.has("time") && inferredFacts.time) {
              const exact = typedTime(action.value);
              const period = readTimePeriod(action.value);

              if (
                (exact && exact === inferredFacts.time.exact) ||
                (!inferredFacts.time.exact &&
                  period && period === inferredFacts.time.period)
              ) {
                explicitFacts.time = inferredFacts.time;
              }
            }

            if (
              declared.has("staff") &&
              inferredFacts.staff?.name &&
              normalizedText(action.value).includes(
                normalizeArabic(inferredFacts.staff.name)
              )
            ) {
              explicitFacts.staff = inferredFacts.staff;
            }

            if (
              declared.has("budget") &&
              inferredFacts.budgetHalalas !== undefined &&
              readBudgetHalalas(action.value) === inferredFacts.budgetHalalas
            ) {
              explicitFacts.budgetHalalas = inferredFacts.budgetHalalas;
            }

            if (
              declared.has("hairLength") &&
              inferredFacts.hairLength &&
              readHairLength(action.value) === inferredFacts.hairLength
            ) {
              explicitFacts.hairLength = inferredFacts.hairLength;
            }

            if (
              declared.has("bleaching") &&
              inferredFacts.bleaching &&
              readBleachPreference(action.value) === inferredFacts.bleaching
            ) {
              explicitFacts.bleaching = inferredFacts.bleaching;
            }
          }

          const review = previous.reply.actions.find(a => a.type === "booking");
          const explicitYes = /^(?:ايه|ايوه|نعم|تمام|موافقه|كملي|ايه كملي|نعم كملي|yes|yes please|oui|oui merci)$/i.test(normalizedText(action.value));
          if (Array.isArray(ai.clearPreferences)) {
            const allowed = [
              "language", "budget", "requestedService",
              "hairLength", "bleaching", "date", "time",
              "staff", "recommendationPreferences"
            ] as const;

            clearedPreferences = allowed.filter(
              value => ai.clearPreferences instanceof Array &&
                ai.clearPreferences.includes(value)
            );
          }

          if (clearedPreferences.length > 0) {
            let context = previous.context;

            if (clearedPreferences.some(value =>
              value === "requestedService" ||
              value === "hairLength" ||
              value === "bleaching"
            )) {
              context = updateAssistantContext(context, {type:"reset"});
            } else {
              if (clearedPreferences.includes("date")) {
                context = updateAssistantContext(context, {type:"clearDate"});
              }
              if (clearedPreferences.includes("staff")) {
                context = updateAssistantContext(context, {type:"clearStaff"});
              }
              if (clearedPreferences.includes("time")) {
                context = updateAssistantContext(context, {type:"clearTime"});
              }
            }

            resolved = {
              context,
              reply: {
                text: "تم تعديل تفضيلاتك. وش يناسبك الحين؟",
                actions: []
              }
            };
          } else if (ai.cancelSelection === true) {
            resolved = {context:updateAssistantContext(previous.context,{type:"clearDate"}),reply:{text:"تمام، ألغيت اختيار الموعد. أي يوم يناسبك؟",actions:[]}};
          } else if (ai.reviewConsent === true && explicitYes && previous.reply.reviewReady && review?.type === "booking" && hasAssistantBookingSelection(previous.context) && previous.context.time === review.time && bookingReviewMatches(previous.memory, previous.context) && intents.length === 1 && intents[0] === "booking" && !ai.budget && validIds && matches.every(s => s.id === previous.context.serviceId)) {
            resolved = await selectTime(api,previous.context,review.time,true);
            if (state !== pending) return null;
          } else if (validIds && !intents.includes("unclear") && !intents.includes("other")) {
            const parts: Reply[] = [];
            const service = matches.length === 1 ? matches[0] : !ai.service ? catalog.find(s => s.id === previous.context.serviceId) : undefined;
            if (intents.includes("price") || intents.includes("duration")) {
              const rows = matches.length ? matches : service ? [service] : [];
              parts.push({text:rows.length ? rows.slice(0,6).map(s => s.name + ": " + [intents.includes("price") ? s.basePrice + " ريال" : "",intents.includes("duration") ? s.durationMin + " دقيقة" : ""].filter(Boolean).join("، ")).join("\n") : "أي خدمة تبغين تعرفين تفاصيلها؟",actions:[]});
            }
            if (intents.includes("offers")) {
              const offers = await api.loadAssistantOffers(service);
              if (state !== pending) return null;
              parts.push(offerPrompt(offers,service));
            }
            if (intents.includes("contact")) {
              const contact = await contactPrompt(api);
              if (state !== pending) return null;
              parts.push(contact);
            }
            if (intents.includes("booking")) {
              resolved = await handleAIBooking(api,previous,ai,catalog,action.value);
              if (state !== pending) return null;
            }
            if (parts.length) {
              const tail = resolved?.reply;
              resolved = {context:resolved?.context ?? previous.context,reply:{...tail,text:[...parts.map(p=>p.text),...(tail?[tail.text]:[])].join("\n\n"),actions:[...parts.flatMap(p=>p.actions),...(tail?.actions ?? [])],reviewReady:tail?.reviewReady}};
            }
          }
          if (!resolved) resolved = {context:previous.reply.reviewReady ? updateAssistantContext(previous.context,{type:"clearTime"}) : previous.context,reply:{text:typeof ai.reply === "string" && ai.reply.trim() && ai.reply.length <= 600 && intents.every(i=>["greeting","other","unclear"].includes(i)) ? ai.reply.trim() : "ممكن توضحين لي طلبك أكثر؟",actions:[]}};
        }
      }
      if (state !== pending) return null;
      if (!resolved && useAI) {
        const safeSource = {
          ...source,
          reviewReady: false,
          actions: source.actions.filter(a => a.type !== "booking"),
        };

        const safeContext = previous.reply.reviewReady
          ? updateAssistantContext(previous.context, {type:"clearTime"})
          : previous.context;

        resolved = await followUp(
          api,
          action,
          {
            ...previous,
            context: safeContext,
            reply: safeSource,
            memory: {
              ...previous.memory,
              consent:
                previous.memory.consent?.action === "alternative_search"
                  ? previous.memory.consent
                  : null,
            },
          },
          () => state === pending
        );

        if (state !== pending) return null;
      }

      if (resolved) next = resolved;
      else {
        const fallback = interpret && typeof input === "string" ? {...previous,context:previous.reply.reviewReady ? updateAssistantContext(previous.context,{type:"clearTime"}) : previous.context,reply:{...source,reviewReady:false,actions:source.actions.filter(a=>a.type!=="booking")}} : {...previous,reply:source};
        next = await answer(api,action,fallback);
      }
      if (state !== pending) return null;
      if (next.booking) beforeHandoff = previous;

    } catch {
      const button = { ...action, label: "إعادة المحاولة" };
      retry = { button, source };
      next = {
        context: previous.context,
        reply: {
          text: "تعذّر تحميل البيانات الآن. جربي مرة ثانية.",
          actions: [button, route("صفحة الحجز", "/booking")],
        },
      };
    }
    if (state !== pending) return null;
    if (state === pending && !next.booking) beforeHandoff = undefined;
    const text = typeof input === "string" ? input.trim() : action.label;
    const explicit: ConversationFacts = { ...explicitFacts };
    const dateOptions = next.reply.actions.some(option => option.type === "day");
    const explicitDate = action.type === "day" ? action.date : dateOptions ? null : parseAssistantDate(text);
    if (explicitDate) explicit.date = { exact: explicitDate, range: null };
    const explicitTime = action.type === "booking" || action.type === "alternative"
      ? action.time : explicitClock(text);
    if (explicitTime) explicit.time = { exact: explicitTime, period: null };
    if (action.type === "service" && next.context.serviceId === action.id) {
      explicit.requestedService = { serviceId: action.id, label: action.label };
    } else if (next.context.serviceId && next.context.serviceId !== previous.context.serviceId &&
        !inferredFacts.requestedService) {
      explicit.requestedService = { serviceId: next.context.serviceId, label: null };
    }
    if (action.type === "staff") {
      explicit.staff = { staffId: action.id, name: action.label };
    } else if (next.context.staffId && next.context.staffId !== previous.context.staffId &&
        (!inferredFacts.staff || explicit.staff)) {
      explicit.staff = { staffId: next.context.staffId, name: explicit.staff?.name ?? null };
    }
    if (action.type === "alternative") {
      explicit.date = { exact: action.date, range: null };
      explicit.staff = { staffId: action.staffId, name: null };
    }
    if (next.context.date && next.context.date !== previous.context.date && !inferredFacts.date) {
      explicit.date = { exact: next.context.date, range: null };
    }
    if (next.context.time && next.context.time !== previous.context.time && !inferredFacts.time) {
      explicit.time = { exact: next.context.time, period: null };
    }
    const candidateServiceIds = next.reply.variants ?? inferredCandidateServiceIds;
    const reviewContext = next.context;
    const consent = next.reply.search && next.context.serviceId &&
      (interpret?.agent ? next.reply.offersNextSearch : /تبغين أشوف لك أقرب موعد/.test(next.reply.text))
      ? alternativeSearchConsent({
        serviceId: next.context.serviceId,
        date: next.context.date,
        searchAfter: next.reply.search.after,
        staffId: next.reply.search.preferences.staffId ?? null,
        staffName: next.reply.search.preferences.staffName ?? null,
        time: next.reply.search.preferences.time ?? null,
        afternoon: Boolean(next.reply.search.preferences.afternoon),
      })
      : next.reply.reviewReady &&
        reviewContext.serviceId && reviewContext.date &&
        reviewContext.staffId && reviewContext.time
        ? bookingReviewConsent({
          serviceId: reviewContext.serviceId,
          date: reviewContext.date,
          staffId: reviewContext.staffId,
          time: reviewContext.time,
        })
        : null;
    const previousServiceId =
      previous.context.serviceId ??
      previous.memory.requestedService.value?.serviceId;

    const nextServiceId = next.context.serviceId;

    const isServiceRefinement = Boolean(
      nextServiceId &&
      previous.memory.candidateServiceIds.includes(nextServiceId)
    );

    const serviceChanged = Boolean(
      previousServiceId &&
      nextServiceId &&
      previousServiceId !== nextServiceId &&
      !isServiceRefinement
    );

    const memory = applyConversationTurn(previous.memory, {
      clearPreferences: clearedPreferences,
      serviceChanged,
      text,
      interpretationSource: aiClassification ? "gemini" : "legacy",
      topic: aiClassification ?? classifyConversationUtterance(text),
      explicit,
      inferred: inferredFacts,
      candidateServiceIds,
      priceAcceptance: next.reply.priceAcceptance,
      consent,
    });
    publish({
      context: next.context, memory, reply: next.reply, pending: false, retry,
      messages: [...pending.messages, { sender: "bot", text: next.reply.text }],
    });
    return next.booking ?? null;
  }

  return {
    getSnapshot: () => state,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    reset, submit, cancelHandoff,
  };
}
