import { useEffect, useMemo, useRef, useState } from "react";
import {
  LuLoaderCircle,
  LuLockKeyhole,
  LuMessageCircle,
  LuRefreshCw,
  LuSend,
  LuShieldCheck,
  LuUserRound,
} from "react-icons/lu";

import {
  ClientConnectService,
  type ConnectConversation,
  type ConnectResponder,
} from "../../services/ClientConnectService";
import { useConnectMessageScroll } from "../../hooks/useConnectMessageScroll";
import { useConnectThread } from "../../hooks/useConnectThread";

function dateTime(value: string) {
  if (!value) return "";
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return "";
  return new Intl.DateTimeFormat("ar-SA-u-nu-latn", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(parsed));
}

function statusLabel(status: string) {
  if (status === "review") return "تحت المراجعة";
  if (status === "restricted") return "مقيدة مؤقتًا";
  if (status === "closed") return "مغلقة";
  return "نشطة";
}

function responderDisplayName(responder: ConnectResponder) {
  return responder.responderName || (responder.responderKind === "team" ? "فريق ملكات" : "المختصة");
}

type Props = {
  enabled?: boolean;
};

export default function ClientConnectPanel({ enabled = true }: Props) {
  const [conversations, setConversations] = useState<ConnectConversation[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [body, setBody] = useState("");
  const [notice, setNotice] = useState("");
  const conversationListRequest = useRef(0);

  const selected = useMemo(
    () => conversations.find((item) => item.id === selectedId) || null,
    [conversations, selectedId]
  );
  const { messages, presence, loading: threadLoading, error: threadError, refresh: refreshThread, showSentMessage } =
    useConnectThread(selectedId, "client");
  const { messageList, handleMessageScroll } = useConnectMessageScroll(selectedId, messages.at(-1)?.id);
  const responderName = presence
    ? responderDisplayName(presence)
    : selected?.assignedStaffName || "فريق ملكات";
  const showPresence = selected?.status === "open" || selected?.status === "review";
  const onlineResponderNames = presence?.activeResponders?.map(responderDisplayName)
    ?? (presence?.online ? [responderName] : []);
  const someoneOnline = onlineResponderNames.length > 0;
  const presenceLabel = presence
    ? someoneOnline ? `${onlineResponderNames.join(" و")} داخل المحادثة` : `${responderName} خارج المحادثة`
    : "حالة التواجد غير متاحة";

  const loadConversations = async (background = false) => {
    const request = ++conversationListRequest.current;
    if (!background) {
      setLoading(true);
      setNotice("");
    }
    try {
      const rows = await ClientConnectService.listClientConversations();
      if (request !== conversationListRequest.current) return;
      setConversations(rows);
      setSelectedId((current) =>
        current && rows.some((row) => row.id === current)
          ? current
          : rows[0]?.id || ""
      );
    } catch (error) {
      if (!background && request === conversationListRequest.current) {
        setNotice(error instanceof Error ? error.message : "تعذر تحميل محادثاتك.");
      }
    } finally {
      if (!background) setLoading(false);
    }
  };

  useEffect(() => {
    void loadConversations();
  }, []);

  const openConversation = async () => {
    if (!enabled) {
      setNotice("MALIKAT Connect موقوف لهذا الحساب. تواصلي مع الإدارة إذا احتجتِ إعادة تفعيله.");
      return;
    }
    setSending(true);
    setNotice("");
    try {
      const conversation = await ClientConnectService.openClientConversation();
      await loadConversations();
      setSelectedId(conversation.id);
      setNotice("تم فتح محادثة ملكات الخاصة بك.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "تعذر فتح المحادثة.");
    } finally {
      setSending(false);
    }
  };

  const send = async () => {
    const text = body.trim();
    if (!enabled) {
      setNotice("MALIKAT Connect موقوف لهذا الحساب. لا يمكن إرسال رسائل جديدة.");
      return;
    }
    if (!selected || !text || sending) return;
    setSending(true);
    setNotice("");
    try {
      const result = await ClientConnectService.sendClientMessage(selected.id, text);
      if (result.blocked) {
        setConversations((rows) => rows.map((row) =>
          row.id === selected.id ? { ...row, status: result.conversationStatus } : row
        ));
        setNotice(
          result.userMessage ||
            "لم يتم إرسال الرسالة لأنها تحتوي على بيانات تواصل خارج منصة ملكات."
        );
        void loadConversations(true);
        return;
      }
      showSentMessage(result);
      setBody((current) => current === body ? "" : current);
      void loadConversations(true);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "تعذر إرسال الرسالة.");
    } finally {
      setSending(false);
    }
  };

  const sendDisabled =
    !enabled ||
    !selected ||
    selected.status === "restricted" ||
    selected.status === "closed" ||
    !body.trim() ||
    sending;

  return (
    <section className="malikat-connect-client" aria-label="محادثات ملكات">
      <header className="malikat-connect-client__hero">
        <div className="malikat-connect-client__hero-icon">
          <LuMessageCircle />
        </div>
        <div>
          <span>خدمة MALIKAT Connect</span>
          <h3>تواصلي مع مختصتك</h3>
          <p>
            المحادثة تبقى داخل ملكات لحماية خصوصيتك واستمرارية الخدمة حتى لو تغيرت المختصة.
          </p>
        </div>
        <button
          type="button"
          className="malikat-connect-icon-btn"
          onClick={() => void Promise.all([loadConversations(), refreshThread()])}
          disabled={loading}
          aria-label="تحديث المحادثات"
        >
          <LuRefreshCw className={loading ? "is-spinning" : ""} />
        </button>
      </header>

      <div className="malikat-connect-policy">
        <LuShieldCheck />
        <span>
          لا يمكن مشاركة أرقام الجوال أو البريد أو حسابات التواصل الخارجية داخل المحادثة.
        </span>
      </div>

      {!enabled ? (
        <div className="malikat-connect-restricted" role="status">
          <LuLockKeyhole />
          <span>
            MALIKAT Connect موقوف لهذا الحساب. يمكنك قراءة المحادثات السابقة، لكن لا يمكن فتح محادثة أو إرسال رسائل جديدة.
          </span>
        </div>
      ) : null}

      {notice || threadError ? (
        <div className="malikat-connect-notice" role="status">{notice || threadError}</div>
      ) : null}

      {loading && conversations.length === 0 ? (
        <div className="malikat-connect-empty">
          <LuLoaderCircle className="is-spinning" />
          <span>جاري تحميل المحادثات...</span>
        </div>
      ) : conversations.length === 0 ? (
        <div className="malikat-connect-empty">
          <LuUserRound />
          <strong>ابدئي محادثة مع ملكات</strong>
          <p>سيتم ربط المحادثة بمختصتك أو تحويلها إلى المختصة المناسبة من الإدارة.</p>
          {enabled ? (
            <button type="button" onClick={() => void openConversation()} disabled={sending}>
              {sending ? "جاري الفتح..." : "بدء المحادثة"}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="malikat-connect-client__workspace">
          {conversations.length > 1 ? (
            <div className="malikat-connect-client__threads" aria-label="المحادثات">
              {conversations.map((conversation) => (
                <button
                  key={conversation.id}
                  type="button"
                  className={conversation.id === selectedId ? "is-active" : ""}
                  onClick={() => setSelectedId(conversation.id)}
                >
                  <strong>{conversation.assignedStaffName || "فريق ملكات"}</strong>
                  <span>{conversation.lastMessagePreview || "محادثة ملكات"}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="malikat-connect-thread">
            <div className="malikat-connect-thread__head">
              <div>
                <strong>{responderName}</strong>
                <span>{selected ? statusLabel(selected.status) : ""}</span>
              </div>
              {showPresence ? (
                <span className="malikat-connect-presence" data-online={someoneOnline} role="status">
                  {presenceLabel}
                </span>
              ) : null}
              {selected?.status === "restricted" ? <LuLockKeyhole /> : <LuShieldCheck />}
            </div>

            <div className="malikat-connect-messages" ref={messageList} onScroll={handleMessageScroll} aria-live="polite">
              {threadLoading ? (
                <div className="malikat-connect-empty compact">
                  <LuLoaderCircle className="is-spinning" />
                  <span>جاري تحميل المحادثة...</span>
                </div>
              ) : messages.length ? (
                messages.map((message) => {
                  const mine = message.senderKind === "client";
                  const senderName = message.senderKind === "staff" ? message.senderStaffName || "المختصة" : "فريق ملكات";
                  const timestamp = message.createdAt ? dateTime(message.createdAt) : "";
                  return (
                    <article
                      key={message.id}
                      className={`malikat-connect-message ${mine ? "is-mine" : "is-staff"}`}
                    >
                      {!mine ? <strong className="malikat-connect-message__sender">{senderName}</strong> : null}
                      <div>{message.body}</div>
                      {mine || timestamp ? (
                        <small>
                          {mine ? "أنتِ" : ""}
                          {mine && timestamp ? " · " : ""}
                          {timestamp}
                        </small>
                      ) : null}
                    </article>
                  );
                })
              ) : (
                <div className="malikat-connect-empty compact">
                  <LuMessageCircle />
                  <span>ابدئي رسالتك الأولى.</span>
                </div>
              )}
            </div>

            {!enabled ? (
              <div className="malikat-connect-restricted">
                <LuLockKeyhole />
                <span>MALIKAT Connect موقوف لهذا الحساب. سجل المحادثة متاح للقراءة فقط.</span>
              </div>
            ) : selected?.status === "restricted" ? (
              <div className="malikat-connect-restricted">
                <LuLockKeyhole />
                <span>تم إيقاف الإرسال مؤقتًا حتى تنتهي مراجعة الإدارة.</span>
              </div>
            ) : selected?.status === "closed" ? (
              <div className="malikat-connect-restricted">
                <LuLockKeyhole />
                <span>هذه المحادثة مغلقة.</span>
              </div>
            ) : (
              <div className="malikat-connect-composer">
                <textarea
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder="اكتبي رسالتك هنا..."
                  rows={3}
                  maxLength={4000}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                />
                <button
                  type="button"
                  onClick={() => void send()}
                  disabled={sendDisabled}
                  aria-label={sending ? "جاري الإرسال" : "إرسال"}
                >
                  {sending ? <LuLoaderCircle className="is-spinning" /> : <LuSend />}
                  <span>{sending ? "جاري الإرسال..." : "إرسال"}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
