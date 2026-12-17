import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCommentDots } from "@fortawesome/free-solid-svg-icons";
import { CoreSettingsService } from "../services/CoreSettingsService";
import {
  loadAssistantCatalog,
  loadAssistantDay,
  loadAssistantOffers,
  type AssistantChoice,
  type AssistantService,
} from "../services/bookingAssistant";
import {
  assistantDateLabel, normalizeArabic, parseAssistantDate, type AssistantBooking,
} from "../helpers/bookingAssistant";
import { addDaysISO } from "../helpers/bookingDateUtils";
import { formatTime12 } from "../helpers/timeDisplay";
import { normalizeTimeToHHMM } from "../helpers/timeContract";

type Action =
  | { type: "send" | "route"; label: string; value: string }
  | { type: "section" | "category"; label: string; services: AssistantService[]; pricing: boolean; date?: string }
  | { type: "service"; label: string; service: AssistantService; date?: string }
  | { type: "day" | "changeStaff"; label: string; service: AssistantService; date: string }
  | { type: "staff"; label: string; service: AssistantService; date: string; staff: AssistantChoice }
  | { type: "booking"; label: string; suggestion: AssistantBooking }
  | { type: "more"; label: string; offset: number }
  | { type: "changeDate"; label: string; service: AssistantService };

type Message = { text: string; sender: "user" | "bot" };
type Reply = { text: string; actions: Action[]; service?: AssistantService; offset?: number };

const send = (label: string, value = label): Action => ({ type: "send", label, value });
const route = (label: string, value: string): Action => ({ type: "route", label, value });
const quickActions = [
  send("احجزي موعد", "أبي أحجز"),
  send("قائمة الأسعار"),
  send("العروض والخصومات"),
  send("طرق التواصل"),
];
const footerQuickActions = [...quickActions, send("المواعيد المتاحة"), send("إلغاء / إعادة البدء", "إلغاء")];
const welcome: Reply = {
  text: "أهلًا في صالون ملكات 👑\nأقدر أساعدك تختارين خدمة وتشوفين المواعيد المتاحة.",
  actions: quickActions,
};
const initialMessages: Message[] = [{ sender: "bot", text: welcome.text }];
const dateActions = ["اليوم", "بكرة", "بعد بكرة"].map((label) => send(label));
const pageSize = 6;
const changeDate = (service: AssistantService): Action => ({ type: "changeDate", label: "تغيير التاريخ", service });

function visibleActions(reply: Reply): Action[] {
  const offset = reply.offset || 0;
  const pinned = (action: Action) => action.type === "changeDate" || action.type === "changeStaff";
  const options = reply.actions.filter((action) => !pinned(action));
  const actions = options.slice(offset, offset + pageSize);
  if (offset + pageSize < options.length) {
    actions.push({ type: "more", label: "المزيد", offset: offset + pageSize });
  }
  if (offset) actions.push({ type: "more", label: "السابق", offset: offset - pageSize });
  return [...actions, ...reply.actions.filter(pinned)];
}

function serviceLabel(service: AssistantService) {
  return service.name + " · " + service.basePrice + " ريال · " + service.durationMin + " دقيقة";
}

function serviceMenu(services: AssistantService[], pricing: boolean, date?: string): Reply {
  return {
    text: pricing ? "هذي أسعار الخدمات حاليًا. اختاري خدمة عشان تشوفين مواعيدها." : "اختاري الخدمة المناسبة لك.",
    actions: services.map((service) => ({
      type: "service", service, label: serviceLabel(service), date,
    })),
  };
}

function catalogMenu(services: AssistantService[], pricing: boolean, date?: string, section = false): Reply {
  if (!services.length) return { text: "ما فيه خدمات متاحة للعرض حاليًا.", actions: [route("صفحة الخدمات", "/services")] };
  const groups = new Map<string, AssistantService[]>();
  for (const service of services) {
    const key = section ? service.categoryId || "" : service.sectionId;
    const group = groups.get(key) ?? [];
    group.push(service);
    groups.set(key, group);
  }
  if (section && groups.size === 1) return serviceMenu(services, pricing, date);
  return {
    text: section ? "اختاري التصنيف." : pricing ? "اختاري القسم لعرض الأسعار." : "اختاري القسم أو اكتبي اسم الخدمة.",
    actions: Array.from(groups.values(), (group) => ({
      type: section ? "category" : "section",
      label: section ? group[0].category : group[0].sectionTitle,
      services: group, pricing, date,
    })),
  };
}

function datePrompt(service: AssistantService): Reply {
  return { text: serviceLabel(service) + "\nأي يوم يناسبك؟", service, actions: dateActions };
}

function timePrompt(service: AssistantService, date: string, staff: AssistantChoice, canSwitch = false): Reply {
  const actions: Action[] = staff.times.map((time) => ({
    type: "booking", label: formatTime12(time),
    suggestion: { serviceId: service.id, staffId: staff.staffId, date, time },
  }));
  if (canSwitch) actions.push({ type: "changeStaff", label: "تغيير المختصة", service, date });
  return {
    service,
    text: serviceLabel(service) + "\n" + staff.staffName + " · " + assistantDateLabel(date) +
      "\nاختاري الوقت لمراجعة الموعد في صفحة الحجز. الموعد ما يتأكد إلا بعد إكمال الحجز.",
    actions: [...actions, changeDate(service)],
  };
}

async function dayPrompt(service: AssistantService, date: string): Promise<Reply> {
  const { choices, incomplete } = await loadAssistantDay(service, date);
  const label = assistantDateLabel(date);
  const retry: Action = { type: "day", service, date, label: "إعادة التحقق" };
  if (!choices.length) {
    return {
      service,
      text: incomplete
        ? "تعذّر التحقق من المواعيد ليوم " + label + ". جربي مرة ثانية."
        : "ما لقينا موعد يناسب مدة " + service.name + " يوم " + label + ". اختاري تاريخ ثاني نتحقق منه.",
      actions: [
        ...(incomplete ? [retry] : []),
        ...[1, 2, 3].map((days): Action => {
          const next = addDaysISO(date, days);
          return { type: "day", date: next, service, label: assistantDateLabel(next) };
        }),
        changeDate(service),
      ],
    };
  }
  if (choices.length === 1 && !incomplete) return timePrompt(service, date, choices[0]);
  const actions: Action[] = choices.map((staff) => ({
    type: "staff", service, date, staff, label: staff.staffName + " · " + formatTime12(staff.times[0]),
  }));
  return {
    service,
    text: serviceLabel(service) + "\n" + label + "\nهذا أول وقت متاح لكل مختصة. اختاري الاسم لعرض بقية الأوقات." +
      (incomplete ? "\nتعذّر التحقق من بعض المواعيد." : ""),
    actions: [...actions, ...(incomplete ? [retry] : []), changeDate(service)],
  };
}

async function contactPrompt(): Promise<Reply> {
  const settings = await CoreSettingsService.get<Record<string, unknown>>("public");
  const value = settings?.value;
  const field = (raw: unknown) => typeof raw === "string" ? raw.trim() : "";
  const phone = field(value?.phone) || field(value?.mobile);
  const whatsapp = field(value?.whatsapp);
  const location = field(value?.locationText);
  const hours = field(value?.hoursText);
  const lines = [
    phone && "الجوال " + phone, whatsapp && "واتساب " + whatsapp, location, hours,
  ].filter(Boolean);
  const digits = normalizeArabic(whatsapp).replace(/\D/g, "").replace(/^00/, "").replace(/^05/, "9665");
  return {
    text: lines.length ? lines.join("\n") : "بيانات التواصل غير متاحة حاليًا.",
    actions: [
      ...(/^\d{8,15}$/.test(digits) ? [route("فتح واتساب", "https://wa.me/" + digits)] : []),
      route("تواصلي معنا", "/contact"),
    ],
  };
}

async function offerPrompt(): Promise<Reply> {
  const offers = await loadAssistantOffers();
  if (!offers.length) return { text: "ما فيه عروض عامة نشطة حاليًا.", actions: [send("قائمة الأسعار")] };
  const summary = offers.slice(0, 5).map((offer) =>
    "• " + offer.name + (offer.code ? " · الكود " + offer.code : "")
  );
  return {
    text: "العروض الحالية\n" + summary.join("\n"),
    actions: [route("تفاصيل العروض", "/offers"), send("احجزي موعد")],
  };
}

const isGreeting = (qRaw: string) =>
  /(السلام\s*(عليكم|عليكم|علكيم|علكم|عليكم|عليكو|عليك)|وعليكم\s*السلام|يا\s*هلا|ياهلا|هلا|اهلا|اهلين|مرحبا|hi|hello)/i.test(
    normalizeArabic(qRaw.toLowerCase())
  );

const resolveGreetingReply = (qRaw: string) => {
  const q = normalizeArabic(qRaw.toLowerCase());
  if (/(السلام\s*(عليكم|عليكم|علكيم|علكم|عليكم|عليكو|عليك)|وعليكم\s*السلام)/i.test(q)) return "وعليكم السلام 💜";
  if (/(يا\s*هلا|ياهلا|هلا|اهلا|اهلين)/i.test(q)) return "أهلين 💜";
  if (/مرحبا/i.test(q)) return "مرحبًا 💜";
  if (/(hi|hello)/i.test(qRaw.toLowerCase())) return "Hello 💜";
  return "أهلًا وسهلًا 💜";
};

const isHowAreYou = (qRaw: string) =>
  /(كيف حالك|كيفك|شلونك|اخبارك|how are you)/i.test(normalizeArabic(qRaw.toLowerCase()));

const isBotIdentity = (qRaw: string) =>
  /(مين انتي|من انتي|وش انتي|من تكونين|انت مين|انتي مين|من انت|من انتي|who are you)/i.test(normalizeArabic(qRaw.toLowerCase()));

const isThanks = (qRaw: string) =>
  /(شكرا|شكراً|يعطيك العافيه|مشكور|تسلم|الله يعطيك العافيه)/i.test(
    normalizeArabic(qRaw.toLowerCase())
  );

const isBye = (qRaw: string) => /(مع السلامه|باي|وداع|اشوفك|تصبح)/i.test(normalizeArabic(qRaw.toLowerCase()));

const isComplaint = (qRaw: string) =>
  /(سيء|سيئ|مو زين|زفت|خايس|مضايق|ما عجبني|تجربه سيئه)/i.test(normalizeArabic(qRaw.toLowerCase()));

const isSalonBrandMention = (qRaw: string) =>
  /(صالون ملكات|ملكات|malikat salon|malikat|queens salon|queens)/i.test(normalizeArabic(qRaw.toLowerCase()));

const isBookingIntent = (qRaw: string) =>
  /(ابي احجز|ابغى احجز|احجزي موعد|احجز|حجز|ابي موعد|ابغى موعد|book|booking|reservation)/i.test(
    normalizeArabic(qRaw.toLowerCase())
  );

const isPricingIntent = (qRaw: string) =>
  /(قائمه الاسعار|عرض قائمه الاسعار|الاسعار|اسعاركم|بكم|سعر|price|pricing)/i.test(
    normalizeArabic(qRaw.toLowerCase())
  );

const isOffersIntent = (qRaw: string) =>
  /(العروض|عروض|الخصومات|خصومات|تخفيضات|تخفيض|برومو|كوبون|offer|offers|discount)/i.test(
    normalizeArabic(qRaw.toLowerCase())
  );

const isContactIntent = (qRaw: string) =>
  /(تواصل|اتصال|رقم|واتس|واتساب|whatsapp|موقع|عنوان|وينكم|اوقات الدوام)/i.test(
    normalizeArabic(qRaw.toLowerCase())
  );

const isAvailabilityIntent = (qRaw: string) =>
  /(مواعيد|موعد|اوقات متاحه|وقت متاح|available|slots|timeslots)/i.test(
    normalizeArabic(qRaw.toLowerCase())
  );

const isResetIntent = (qRaw: string) =>
  /(الغاء|إلغاء|كنسل|cancel|stop|خلاص|ابدا من جديد|restart|reset)/i.test(
    normalizeArabic(qRaw.toLowerCase())
  );

const isHelpIntent = (qRaw: string) =>
  /(ساعدني|ساعديني|مساعده|مساعدة|help|ما فهمت|وش اقدر|ايش الخدمات)/i.test(
    normalizeArabic(qRaw.toLowerCase())
  );

const isTopicSwitchIntent = (qRaw: string) =>
  /(غير الموضوع|موضوع ثاني|خلينا نغير|نغير الموضوع|مو هذا|شي ثاني|موضوع اخر|change topic|something else)/i.test(
    normalizeArabic(qRaw.toLowerCase())
  );

async function answer(action: Action, previous: Reply): Promise<Reply> {
  switch (action.type) {
    case "section": return catalogMenu(action.services, action.pricing, action.date, true);
    case "category": return serviceMenu(action.services, action.pricing, action.date);
    case "service": return action.date ? dayPrompt(action.service, action.date) : datePrompt(action.service);
    case "changeDate": return datePrompt(action.service);
    case "changeStaff":
    case "day": return dayPrompt(action.service, action.date);
    case "staff": return timePrompt(action.service, action.date, action.staff, true);
    case "more": return { ...previous, offset: action.offset };
    case "booking": return { text: "راجعي الموعد في صفحة الحجز.", actions: [action] };
    case "route": return previous;
  }

  const text = action.value.trim();
  const query = normalizeArabic(text);
  if (isResetIntent(text) || isTopicSwitchIntent(text)) {
    return { text: "نبدأ من جديد. وش تحبين تختارين؟", actions: quickActions };
  }
  if (isOffersIntent(text)) return offerPrompt();
  if (isContactIntent(text)) return contactPrompt();

  const date = parseAssistantDate(text);
  const pricing = isPricingIntent(text);
  if (previous.service && date && !pricing) return dayPrompt(previous.service, date);
  const clock = normalizeTimeToHHMM(query);
  const matches = previous.actions.filter((option) => {
    switch (option.type) {
      case "staff": return normalizeArabic(option.staff.staffName) === query;
      case "booking": return option.suggestion.time === clock;
      case "section":
      case "category": return normalizeArabic(option.label) === query;
      case "service": return normalizeArabic(option.service.name) === query;
      default: return false;
    }
  });
  if (matches.length === 1) return answer(matches[0], previous);
  if (matches.length > 1) return { ...previous, text: "فيه أكثر من اختيار بنفس الاسم. اختاري من الأزرار.", actions: matches };

  if (isGreeting(text) && !isBookingIntent(text) && !pricing && !date) {
    return { ...previous, text: resolveGreetingReply(text) };
  }
  if (isHowAreYou(text)) return { ...previous, text: "بخير دامك بخير 💜" };
  if (isBotIdentity(text) || isHelpIntent(text) || isSalonBrandMention(text)) return welcome;
  if (isThanks(text)) return { ...previous, text: "العفو 💜" };
  if (isBye(text)) return { text: "مع السلامة 💜", actions: [route("الصفحة الرئيسية", "/")] };
  if (isComplaint(text)) return { text: "آسفة للتجربة 💜 تواصلي معنا عشان نساعدك.", actions: [send("طرق التواصل")] };

  if (previous.service && !pricing && !isBookingIntent(text)) {
    if (clock) return { ...previous, text: "اختاري وقت من الأوقات المعروضة أو اكتبي تاريخ ثاني." };
    return { ...datePrompt(previous.service), text: "اختاري يوم أو اكتبي تاريخ ميلادي صحيح من اليوم وطالع، مثل ٢٥/١٢." };
  }

  const selection = previous.actions.find((option) => "services" in option);
  const selectedDate = previous.actions.find((option) => option.type === "service")?.date;
  const scoped = previous.actions.flatMap((option) =>
    option.type === "section" || option.type === "category" ? option.services :
    option.type === "service" ? [option.service] : []
  );
  const browse = pricing || isBookingIntent(text) || isAvailabilityIntent(text);
  const catalog = !browse && scoped.length ? scoped : await loadAssistantCatalog();
  const search = query.replace(/(ابغي|ابي|بكم|كم سعر|سعر|احجز|حجز|موعد|اليوم|بعد بكره|بكره|غدا|[؟?])/g, " ").trim();
  const found = search.length >= 2 ? catalog.filter((service) => {
    const name = normalizeArabic(service.name);
    return name.includes(search) || (name.length >= 3 && search.includes(name));
  }) : [];
  const requestDate = date || (!browse && (selection?.date ?? selectedDate)) || undefined;
  if (found.length === 1 && !pricing && !selection?.pricing) {
    return requestDate ? dayPrompt(found[0], requestDate) : datePrompt(found[0]);
  }
  if (found.length) return serviceMenu(found, pricing || !!selection?.pricing, requestDate);
  if (browse || date) return catalogMenu(catalog, pricing, date ?? undefined);
  return { ...previous, text: "ما عرفت طلبك بالضبط. اختاري من الأزرار أو اكتبي اسم الخدمة." };
}

const ChatBot: React.FC = () => {
  const [floatingOpen, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [hintsOpen, setHintsOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const floatingScrollRestoreRef = useRef<number | null>(null);

  const location = useLocation();
  const navigate = useNavigate();
  const isChatPage = location.pathname.startsWith("/chat");

  const hideFloatingChatPaths = [
    "/offers",
    "/booking",
    "/checkout",
    "/pay",
    "/payment-callback",
    "/success",
    "/success-internal",
    "/track",
    "/login",
    "/forgot-password",
  ];

  const shouldHideFloatingChat =
    !isChatPage &&
    hideFloatingChatPaths.some(
      (path) =>
        location.pathname === path ||
        location.pathname.startsWith(`${path}/`)
    );

  const open = isChatPage || (floatingOpen && !shouldHideFloatingChat);
  const [reply, setReply] = useState<Reply>(welcome);
  const [pending, setPending] = useState(false);
  const requestId = useRef(0);
  const [chatViewportHeight, setChatViewportHeight] = useState("100dvh");
  const [chatKeyboardInset, setChatKeyboardInset] = useState("0px");

  useEffect(() => {
    if (open) messagesEndRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [messages, open, pending, reply]);

  useEffect(() => {
    // The conversation lives only in memory. Retire any old persisted history.
    try { localStorage.removeItem("chatbot_history_v1"); } catch { /* Storage is optional. */ }
  }, []);

  const handleClearChat = () => {
    requestId.current++;
    setPending(false);
    setReply(welcome);
    setInput("");
    setHintsOpen(false);
    setMessages(initialMessages);
  };

  const handleAction = async (action: Action) => {
    if (action.type === "booking" || action.type === "route") {
      if (action.type === "route" && action.value.startsWith("https://wa.me/")) {
        window.open(action.value, "_blank", "noopener,noreferrer");
        return;
      }
      handleClearChat();
      setOpen(false);
      if (action.type === "booking") {
        navigate("/booking", { state: { assistantBooking: action.suggestion } });
      } else {
        navigate(action.value);
      }
      return;
    }
    if (action.type === "more") {
      setReply({ ...reply, offset: action.offset });
      return;
    }
    const id = ++requestId.current;
    setPending(true);
    setMessages((prev) => [...prev, { sender: "user", text: action.label }]);
    let next: Reply;
    try {
      next = await answer(action, reply);
    } catch {
      next = {
        text: "تعذّر تحميل البيانات الآن. جربي مرة ثانية.",
        actions: [{ ...action, label: "إعادة المحاولة" }, route("صفحة الحجز", "/booking")],
        service: reply.service,
      };
    }
    if (id !== requestId.current) return;
    setPending(false);
    setReply(next);
    setMessages((prev) => [...prev, { sender: "bot", text: next.text }]);
  };

  const handleSend = () => {
    const text = input.trim();
    if (!text) return;
    setInput("");
    void handleAction(send(text));
  };

  const handleCloseChat = () => {
    if (isChatPage) {
      navigate("/");
      return;
    }
    setOpen(false);
  };

  const forcePageTopOnMobile = () => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    const mainContent = document.querySelector<HTMLElement>(".main-content");
    if (mainContent) mainContent.scrollTop = 0;
  };

  const prepareForMobileInputFocus = () => {
    if (isChatPage || !open) return;
    if (!window.matchMedia("(max-width: 760px)").matches) return;

    if (floatingScrollRestoreRef.current === null) {
      floatingScrollRestoreRef.current = Math.max(
        window.scrollY,
        document.documentElement.scrollTop || 0,
        document.body.scrollTop || 0
      );
    }

    document.body.style.top = "0";
    forcePageTopOnMobile();
    window.requestAnimationFrame(forcePageTopOnMobile);
  };

  const handleInputTouchStart = () => {
    prepareForMobileInputFocus();
    if (!window.matchMedia("(max-width: 760px)").matches) return;

    window.setTimeout(() => {
      const el = inputRef.current;
      if (!el) return;
      if (document.activeElement !== el) {
        el.focus({ preventScroll: true });
      }
    }, 0);
  };

  const toggleFloatingChat = () => {
    if (isChatPage) return;
    setOpen((s) => !s);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isChatPage) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isChatPage]);

  useEffect(() => {
    const mobileQuery = window.matchMedia("(max-width: 768px)");

    const syncMobileChatState = () => {
      const mobileFloatingChatOpen =
        open &&
        !isChatPage &&
        mobileQuery.matches;

      document.documentElement.classList.toggle(
        "mobile-floating-chat-open",
        mobileFloatingChatOpen
      );
    };

    syncMobileChatState();
    mobileQuery.addEventListener("change", syncMobileChatState);

    return () => {
      mobileQuery.removeEventListener("change", syncMobileChatState);
      document.documentElement.classList.remove(
        "mobile-floating-chat-open"
      );
    };
  }, [isChatPage, open]);

  useEffect(() => {
    if (!isChatPage) return;
    const y = window.scrollY;
    document.body.style.position = "fixed";
    document.body.style.top = `-${y}px`;
    document.body.style.left = "0";
    document.body.style.right = "0";
    document.body.style.width = "100%";
    document.body.style.overflow = "hidden";
    return () => {
      const top = document.body.style.top;
      document.body.style.position = "";
      document.body.style.top = "";
      document.body.style.left = "";
      document.body.style.right = "";
      document.body.style.width = "";
      document.body.style.overflow = "";
      const restoreY = top ? Math.abs(parseInt(top, 10)) : y;
      window.scrollTo(0, restoreY || 0);
    };
  }, [isChatPage]);

  useEffect(() => {
    if (isChatPage || !open) return;
    if (!window.matchMedia("(max-width: 760px)").matches) return;

    const y =
      floatingScrollRestoreRef.current ??
      Math.max(window.scrollY, document.documentElement.scrollTop || 0, document.body.scrollTop || 0);
    floatingScrollRestoreRef.current = y;
    document.body.style.position = "fixed";
    document.body.style.top = `-${y}px`;
    document.body.style.left = "0";
    document.body.style.right = "0";
    document.body.style.width = "100%";
    document.body.style.overflow = "hidden";

    return () => {
      const top = document.body.style.top;
      document.body.style.position = "";
      document.body.style.top = "";
      document.body.style.left = "";
      document.body.style.right = "";
      document.body.style.width = "";
      document.body.style.overflow = "";
      const restoreY =
        floatingScrollRestoreRef.current ??
        (top ? Math.abs(parseInt(top, 10)) : y);
      window.scrollTo(0, restoreY || 0);
      floatingScrollRestoreRef.current = null;
    };
  }, [isChatPage, open]);

  useEffect(() => {
    if (!open) return;

    let rafId: number | null = null;
    const updateChatViewportHeight = () => {
      let topOffset = 0;
      if (isChatPage) {
        document.querySelectorAll<HTMLElement>(".topbar, .navbar").forEach((el) => {
          const rect = el.getBoundingClientRect();
          topOffset = Math.max(topOffset, rect.bottom);
        });
      }
      const safeOffset = Math.max(0, Math.round(topOffset));
      const vv = window.visualViewport;
      const visibleViewportHeight = vv ? vv.height + vv.offsetTop : window.innerHeight;
      const keyboardInset = Math.max(0, Math.round(window.innerHeight - visibleViewportHeight));
      const usableHeight = Math.max(240, Math.floor(visibleViewportHeight - safeOffset));
      setChatViewportHeight(`${usableHeight}px`);
      setChatKeyboardInset(`${keyboardInset}px`);
    };

    const scheduleUpdate = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(updateChatViewportHeight);
    };

    scheduleUpdate();
    const delayed = window.setTimeout(updateChatViewportHeight, 80);
    window.addEventListener("resize", scheduleUpdate);
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("orientationchange", scheduleUpdate);
    window.addEventListener("focusin", scheduleUpdate);
    window.addEventListener("focusout", scheduleUpdate);
    window.visualViewport?.addEventListener("resize", scheduleUpdate);
    window.visualViewport?.addEventListener("scroll", scheduleUpdate);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.clearTimeout(delayed);
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("orientationchange", scheduleUpdate);
      window.removeEventListener("focusin", scheduleUpdate);
      window.removeEventListener("focusout", scheduleUpdate);
      window.visualViewport?.removeEventListener("resize", scheduleUpdate);
      window.visualViewport?.removeEventListener("scroll", scheduleUpdate);
    };
  }, [isChatPage, open]);

  const chatRootStyle: CSSProperties | undefined = isChatPage || open
    ? ({
        "--chatbot-page-height": chatViewportHeight,
        "--chatbot-viewport-height": chatViewportHeight,
        "--chatbot-keyboard-inset": chatKeyboardInset,
      } as CSSProperties)
    : undefined;

  return (
    <div className={`chatbot ${open ? "open" : ""} ${isChatPage ? "chatbot-page" : ""}`} style={chatRootStyle}>
      {!isChatPage && !shouldHideFloatingChat && (
        <button className="chatbot-toggle" type="button" onClick={toggleFloatingChat} aria-label="مساعد ملكات">
          <FontAwesomeIcon icon={faCommentDots} />
        </button>
      )}

      {open && (
        <div className={`chatbot-panel ${isChatPage ? "chatbot-panel-page" : ""}`}>
          <div className="chatbot-header">
            <button className="chatbot-close" type="button" onClick={handleCloseChat} aria-label="إغلاق">
              ✕
            </button>
            <div className="chatbot-title">
              صالون ملكات
              <span className="chatbot-sub">مساعد الحجز</span>
            </div>
            <button className="chatbot-clear" type="button" onClick={handleClearChat} aria-label="مسح المحادثة">
              مسح
            </button>
          </div>

          <div className="chatbot-body" role="log" aria-label="محادثة مساعد ملكات">
            {messages.map((message, index) => (
              <div key={index} className={`chatbot-msg ${message.sender}`}>
                <div className="bubble">
                  <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{message.text}</div>
                  {!pending && index === messages.length - 1 && message.sender === "bot" && (
                    <div className="chatbot-actions">
                      {visibleActions(reply).map((action, i) => (
                        <button key={i} className="chatbot-action" type="button"
                          onClick={() => void handleAction(action)}>
                          {action.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {pending && <div className="chatbot-msg bot"><div className="bubble" role="status">لحظة، أتحقق لك…</div></div>}
            <div ref={messagesEndRef} />
          </div>

          <div className="chatbot-footer">
            <div className={`chatbot-hints-wrap ${hintsOpen ? "open" : ""}`}>
              <div className="chatbot-hints">
                {footerQuickActions.map((a, i) => (
                  <button
                    key={`hint_${i}`}
                    className="chatbot-hint"
                    type="button"
                    onClick={() => {
                      handleAction(a);
                      setHintsOpen(false);
                    }}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="chatbot-input-row">
              <button
                className={`chatbot-plus ${hintsOpen ? "open" : ""}`}
                type="button"
                onClick={() => setHintsOpen((v) => !v)}
                aria-expanded={hintsOpen}
                aria-label={hintsOpen ? "إخفاء الاختصارات" : "إظهار الاختصارات"}
              >
                <span className="chatbot-plus-glyph" aria-hidden="true">
                  {hintsOpen ? "×" : "+"}
                </span>
              </button>
              <input
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                aria-label="رسالتك"
                placeholder="اكتبي سؤالك هنا..."
                onTouchStart={handleInputTouchStart}
                onMouseDown={prepareForMobileInputFocus}
                onFocus={() => {
                  prepareForMobileInputFocus();
                  if (window.matchMedia("(max-width: 760px)").matches) {
                    forcePageTopOnMobile();
                    window.requestAnimationFrame(forcePageTopOnMobile);
                  }
                  // Keep the latest message visible when the keyboard opens on mobile.
                  window.setTimeout(() => {
                    if (window.matchMedia("(max-width: 760px)").matches) {
                      forcePageTopOnMobile();
                    }
                    messagesEndRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
                  }, 80);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleSend();
                }}
              />
              <button
                className="chatbot-send chatbot-send--arrow"
                type="button"
                onClick={handleSend}
                aria-label="إرسال"
              >
                ↑
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ChatBot;
