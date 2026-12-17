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

const ChatBot: React.FC = () => {
  const [floatingOpen, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [hintsOpen, setHintsOpen] = useState(false);
  const [conversation] = useState(() => createAssistantConversation({
    loadAssistantCatalog, loadAssistantContact, loadAssistantDay, loadAssistantOffers, verifyAssistantBooking,
  }, localAssistantInterpreter()));
  const { messages, pending, reply } = useSyncExternalStore(conversation.subscribe, conversation.getSnapshot);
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
  const [chatViewportHeight, setChatViewportHeight] = useState("100dvh");
  const [chatKeyboardInset, setChatKeyboardInset] = useState("0px");

  useEffect(() => {
    if (open) messagesEndRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [messages, open, pending, reply]);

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
    void handleAction({ type: "send", value: text, label: text }, true);
  };

  const handleCloseChat = () => {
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
    if (floatingOpen) conversation.cancelHandoff();
    setOpen((s) => !s);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isChatPage) {
        conversation.cancelHandoff();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [conversation, isChatPage]);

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
                  <div dir="auto" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", textAlign: "start" }}>{message.text}</div>
                  {!pending && index === messages.length - 1 && message.sender === "bot" && visibleActions(reply).length > 0 && (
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
                    disabled={pending && !isResetAction(a)}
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
                 dir="auto"
                readOnly={pending}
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
                disabled={pending}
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
