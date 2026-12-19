import { localAssistantInterpreter } from "../helpers/assistantAIQA";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCommentDots } from "@fortawesome/free-solid-svg-icons";
import {
  loadAssistantCatalog, loadAssistantContact, loadAssistantDay, loadAssistantOffers, verifyAssistantBooking,
} from "../services/bookingAssistant";
import {
  createAssistantConversation, footerQuickActions, isResetAction, visibleActions, type AssistantAction,
} from "../helpers/assistantConversation";
import "../styles/ChatBotControls.css";

const labels = {
  ar: {
    title: "صالون ملكات", subtitle: "مساعد الحجز", close: "إغلاق", clear: "مسح",
    clearChat: "مسح المحادثة", waiting: "لحظة، أتحقق لك…", send: "إرسال",
    show: "إظهار الاختصارات", hide: "إخفاء الاختصارات", message: "رسالتك",
    placeholder: "اكتبي سؤالك هنا…", shortcuts: [],
  },
  en: {
    title: "Malikat Salon", subtitle: "Booking assistant", close: "Close", clear: "Clear",
    clearChat: "Clear conversation", waiting: "One moment, checking…", send: "Send",
    show: "Show shortcuts", hide: "Hide shortcuts", message: "Your message",
    placeholder: "Ask a question…",
    shortcuts: ["Book an appointment", "Prices", "Offers", "Contact us", "Available times", "Start over"],
  },
  fr: {
    title: "Salon Malikat", subtitle: "Aide à la réservation", close: "Fermer", clear: "Effacer",
    clearChat: "Effacer la conversation", waiting: "Un instant, je vérifie…", send: "Envoyer",
    show: "Afficher les raccourcis", hide: "Masquer les raccourcis", message: "Votre message",
    placeholder: "Votre question…",
    shortcuts: ["Prendre rendez-vous", "Tarifs", "Offres", "Contact", "Disponibilités", "Recommencer"],
  },
};

// Only hide an exact list of catalog rows already visible as buttons.
// Keep the original messages intact for history and subsequent requests.
function displayText(text: string, actions: AssistantAction[]) {
  const rows = actions.filter(a => a.type === "service").map(a => a.label);
  if (!rows.length) return text;
  const suffix = "\n" + rows.join("\n");
  return text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}

function ActionLabel({ action }: { action: AssistantAction }) {
  if (action.type === "service") {
    const parts = action.label.split(" · ");
    if (parts.length >= 3) {
      return <>
        <strong dir="auto">{parts.slice(0, -2).join(" · ")}</strong>
        <span className="chatbot-service-details">{parts.slice(-2).join(" · ")}</span>
      </>;
    }
  }
  return <bdi>{action.label}</bdi>;
}

const ChatBot: React.FC = () => {
  const [floatingOpen, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [hintsOpen, setHintsOpen] = useState(false);
  const [{ conversation, agentEnabled }] = useState(() => {
    const interpreter = localAssistantInterpreter();
    const conversation = createAssistantConversation({
      loadAssistantCatalog, loadAssistantContact, loadAssistantDay, loadAssistantOffers, verifyAssistantBooking,
    }, interpreter);
    return { conversation, agentEnabled: Boolean(interpreter?.agent) };
  });
  const { messages, pending, reply, memory } = useSyncExternalStore(conversation.subscribe, conversation.getSnapshot);
  const language = reply.language ?? memory.language.value ?? "ar";
  const copy = labels[language];
  const direction = language === "ar" ? "rtl" : "ltr";
  const actions = pending ? [] : visibleActions(reply);
  // The agent appends the first page of service labels to the history once.
  const firstPage = reply.offset ? visibleActions({ ...reply, offset: 0 }) : actions;
  const bodyRef = useRef<HTMLDivElement>(null);
  const hintsRef = useRef<HTMLDivElement>(null);
  const shortcutsRef = useRef<HTMLButtonElement>(null);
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
  const [chatViewportHeight, setChatViewportHeight] = useState("100dvh");
  const [chatKeyboardInset, setChatKeyboardInset] = useState("0px");

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const latest = body?.lastElementChild;
    if (!open || !body || !latest) return;
    // Let the container clamp short replies to the bottom. Start tall menus
    // at the question, so the first options stay in view.
    const start = latest.getBoundingClientRect().top - body.getBoundingClientRect().top;
    body.scrollTop += start - 10;
  }, [messages, open, pending, reply]);

  useLayoutEffect(() => {
    if (hintsOpen && open) {
      hintsRef.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    }
  }, [hintsOpen, open]);

  useEffect(() => {
    // The conversation lives only in memory. Retire any old persisted history.
    try { localStorage.removeItem("chatbot_history_v1"); } catch { /* Storage is optional. */ }
    // Invalidate a pending handoff if the chat unmounts during verification.
    return conversation.reset;
  }, [conversation]);

  // The floating panel can close or change routes without unmounting.
  useLayoutEffect(() => conversation.cancelHandoff, [conversation, location.key]);

  const handleClearChat = () => {
    conversation.reset();
    setInput("");
    setHintsOpen(false);
  };

  const handleAction = async (action: AssistantAction, typed = false) => {
    if (isResetAction(action)) {
      handleClearChat();
      return;
    }
    if (conversation.getSnapshot().pending) return;
    if (action.type === "route") {
      if (action.value.startsWith("https://wa.me/")) {
        window.open(action.value, "_blank", "noopener,noreferrer");
        return;
      }
      setOpen(false);
      navigate(action.value);
      return;
    }
    const suggestion = await conversation.submit(typed && action.type === "send" ? action.value : action);
    if (suggestion) {
      handleClearChat();
      setOpen(false);
      navigate("/booking", { state: { assistantBooking: suggestion } });
    }
  };

  const handleSend = () => {
    const text = input.trim();
    if (!text || conversation.getSnapshot().pending) return;
    setInput("");
    setHintsOpen(false);
    void handleAction({ type: "send", value: text, label: text }, true);
  };

  const handleCloseChat = () => {
    setHintsOpen(false);
    conversation.cancelHandoff();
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
    if (floatingOpen) {
      setHintsOpen(false);
      conversation.cancelHandoff();
    }
    setOpen((s) => !s);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !open || e.isComposing) return;
      if (hintsOpen) {
        setHintsOpen(false);
        shortcutsRef.current?.focus({ preventScroll: true });
      } else if (!isChatPage) {
        conversation.cancelHandoff();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [conversation, hintsOpen, isChatPage, open]);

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
        <button className="chatbot-toggle" type="button" onClick={toggleFloatingChat} aria-label={copy.subtitle} aria-expanded={open}>
          <FontAwesomeIcon icon={faCommentDots} />
        </button>
      )}

      {open && (
        <div lang={language} className={`chatbot-panel ${isChatPage ? "chatbot-panel-page" : ""}`}>
          <div className="chatbot-header">
            <button className="chatbot-close" type="button" onClick={handleCloseChat} aria-label={copy.close}>
              ✕
            </button>
            <div className="chatbot-title">
              {copy.title}
              <span className="chatbot-sub">{copy.subtitle}</span>
            </div>
            <button className="chatbot-clear" type="button" onClick={handleClearChat} aria-label={copy.clearChat}>
              {copy.clear}
            </button>
          </div>

          <div ref={bodyRef} className="chatbot-body" role="log" aria-label={copy.subtitle}>
            {messages.map((message, index) => {
              const active = index === messages.length - 1 && message.sender === "bot" && actions.length > 0;
              const text = active ? displayText(message.text, firstPage) : message.text;
              return (
                <div key={index} className={`chatbot-msg ${message.sender}`}>
                  <div className={active ? "bubble has-actions" : "bubble"}>
                    {text && <div dir="auto" className="chatbot-text">{text}</div>}
                    {active && (
                      <div className="chatbot-actions" dir={direction}>
                        {actions.map((action, i) => (
                          <button key={i} className="chatbot-action" type="button" data-kind={action.type}
                            onClick={() => {
                              setHintsOpen(false);
                              void handleAction(action);
                            }}>
                            <ActionLabel action={action} />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {pending && (
              <div className="chatbot-msg bot">
                <div className="bubble" role="status"><span dir={direction}>{copy.waiting}</span></div>
              </div>
            )}
          </div>

          <div className="chatbot-footer">
            {hintsOpen && (
              <div className="chatbot-hints-wrap open" dir={direction}>
                <div ref={hintsRef} className="chatbot-hints">
                  {footerQuickActions.map((action, i) => {
                    const label = copy.shortcuts[i] ?? action.label;
                    const reset = isResetAction(action);
                    return (
                      <button key={i} className="chatbot-hint" type="button"
                        disabled={pending && !reset}
                        onClick={() => {
                          setHintsOpen(false);
                          shortcutsRef.current?.focus({ preventScroll: true });
                          // Use the current language for the agent. Keep legacy commands and reset intact.
                          void handleAction(agentEnabled && !reset && language !== "ar" && action.type === "send"
                            ? { ...action, label, value: label }
                            : action);
                        }}>
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="chatbot-input-row">
              <button
                ref={shortcutsRef}
                className={`chatbot-plus ${hintsOpen ? "open" : ""}`}
                type="button"
                onClick={() => setHintsOpen((v) => !v)}
                aria-expanded={hintsOpen}
                aria-label={hintsOpen ? copy.hide : copy.show}
              >
                <span className="chatbot-plus-glyph" aria-hidden="true">
                  {hintsOpen ? "×" : "+"}
                </span>
              </button>
              <input
                ref={inputRef}
                dir={input ? "auto" : direction}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                aria-label={copy.message}
                placeholder={copy.placeholder}
                onTouchStart={handleInputTouchStart}
                onMouseDown={prepareForMobileInputFocus}
                onFocus={() => {
                  setHintsOpen(false);
                  prepareForMobileInputFocus();
                  if (window.matchMedia("(max-width: 760px)").matches) {
                    forcePageTopOnMobile();
                    window.requestAnimationFrame(forcePageTopOnMobile);
                  }
                  const body = bodyRef.current;
                  const atEnd = body && body.scrollHeight - body.clientHeight - body.scrollTop < 24;
                  // Follow the keyboard only if the reader was at the bottom.
                  window.setTimeout(() => {
                    if (window.matchMedia("(max-width: 760px)").matches) {
                      forcePageTopOnMobile();
                    }
                    if (body && atEnd && body === bodyRef.current && document.activeElement === inputRef.current) {
                      body.scrollTop = body.scrollHeight;
                    }
                  }, 80);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing || e.repeat) return;
                  e.preventDefault();
                  handleSend();
                }}
              />
              <button
                className="chatbot-send chatbot-send--arrow"
                type="button"
                onClick={handleSend}
                disabled={pending || !input.trim()}
                aria-label={copy.send}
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
