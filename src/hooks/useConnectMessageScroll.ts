import { useLayoutEffect, useRef, type UIEvent } from "react";

const FOLLOW_LATEST_THRESHOLD_PX = 48;

export function useConnectMessageScroll(conversationId: string, latestMessageId?: string) {
  const messageList = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);

  useLayoutEffect(() => {
    followLatest.current = true;
  }, [conversationId]);

  useLayoutEffect(() => {
    const list = messageList.current;
    if (list && followLatest.current) {
      list.scrollTop = list.scrollHeight;
    }
  }, [conversationId, latestMessageId]);

  const handleMessageScroll = (event: UIEvent<HTMLDivElement>) => {
    const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
    followLatest.current = scrollHeight - scrollTop - clientHeight <= FOLLOW_LATEST_THRESHOLD_PX;
  };

  return { messageList, handleMessageScroll };
}
