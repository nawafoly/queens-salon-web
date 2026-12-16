import { useEffect, useRef, useState, type RefObject } from "react";
import { captureAuthSession } from "../services/authSessionGuard";
import {
  ClientConnectService,
  type ConnectMessage,
  type ConnectResponderPresence,
} from "../services/ClientConnectService";

const PRESENCE_HEARTBEAT_MS = 10_000;
const THREAD_REFRESH_MS = 8_000;

type ThreadState = {
  conversationId: string;
  messages: ConnectMessage[];
  presence: ConnectResponderPresence | null;
  loading: boolean;
  error: string;
};

function emptyThread(conversationId: string): ThreadState {
  return { conversationId, messages: [], presence: null, loading: Boolean(conversationId), error: "" };
}

export function useConnectThread(conversationId: string, audience: "client" | "staff") {
  const [thread, setThread] = useState<ThreadState>(() => emptyThread(conversationId));
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    setThread(emptyThread(conversationId));
    if (!conversationId) return;
    let session: ReturnType<typeof captureAuthSession>;
    try {
      session = captureAuthSession();
    } catch {
      setThread({ ...emptyThread(conversationId), loading: false, error: "سجّلي الدخول لعرض المحادثة." });
      return;
    }
    let disposed = false;
    let pending: Promise<void> | null = null;

    const fetchThread = () => {
      if (disposed || !session.isCurrent()) return Promise.resolve();
      if (pending) return pending;

      pending = (async () => {
        try {
          const result = audience === "client"
            ? await ClientConnectService.readClientThread(conversationId)
            : { messages: await ClientConnectService.listStaffMessages(conversationId), presence: null };
          if (!disposed && session.isCurrent()) {
            setThread({ conversationId, ...result, loading: false, error: "" });
          }
        } catch (error: unknown) {
          if (!disposed && session.isCurrent()) {
            setThread((current) => ({
              ...current,
              presence: null,
              loading: false,
              error: error instanceof Error ? error.message : "تعذر تحميل المحادثة.",
            }));
          }
        } finally {
          pending = null;
        }
      })();
      return pending;
    };

    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible" && navigator.onLine) void fetchThread();
    };

    refreshRef.current = async () => {
      // A refresh after sending must start after any earlier read has finished.
      await pending;
      await fetchThread();
    };
    refreshWhenVisible();
    const timer = window.setInterval(refreshWhenVisible, THREAD_REFRESH_MS);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("online", refreshWhenVisible);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("online", refreshWhenVisible);
    };
  }, [conversationId, audience]);

  const current = thread.conversationId === conversationId ? thread : emptyThread(conversationId);
  return { ...current, refresh: () => refreshRef.current() };
}

export function useConnectResponderPresence(conversationId: string, messageList: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const target = messageList.current;
    if (!conversationId || !target) return;

    let authSession: ReturnType<typeof captureAuthSession>;
    try {
      authSession = captureAuthSession();
    } catch {
      return;
    }

    let visible = false;
    let disposed = false;
    let sessionId = "";
    let pendingSession = "";

    const endPresence = () => {
      const previous = sessionId;
      sessionId = "";
      if (previous && navigator.onLine && authSession.isCurrent()) {
        void ClientConnectService.setStaffPresence(conversationId, previous, false).catch(() => {});
      }
    };

    const heartbeat = () => {
      if (disposed) return;
      if (!visible || document.visibilityState !== "visible" || !navigator.onLine || !authSession.isCurrent()) {
        endPresence();
        return;
      }
      sessionId ||= crypto.randomUUID();
      const current = sessionId;
      if (pendingSession === current) return;
      pendingSession = current;
      void ClientConnectService.setStaffPresence(conversationId, current, true)
        .catch(() => {})
        .finally(() => {
          if (pendingSession === current) pendingSession = "";
        });
    };

    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRatio >= 0.1;
      heartbeat();
    }, { threshold: 0.1 });
    observer.observe(target);
    const timer = window.setInterval(heartbeat, PRESENCE_HEARTBEAT_MS);
    document.addEventListener("visibilitychange", heartbeat);
    window.addEventListener("online", heartbeat);
    window.addEventListener("offline", endPresence);
    window.addEventListener("pagehide", endPresence);
    window.addEventListener("pageshow", heartbeat);
    return () => {
      disposed = true;
      observer.disconnect();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", heartbeat);
      window.removeEventListener("online", heartbeat);
      window.removeEventListener("offline", endPresence);
      window.removeEventListener("pagehide", endPresence);
      window.removeEventListener("pageshow", heartbeat);
      endPresence();
    };
  }, [conversationId, messageList]);
}
