import { createEffect, createMemo, onCleanup, onMount, untrack } from 'solid-js';
import { useGlobal } from '@opencode/app/runtime/server/runtime';
import type { ServerConnection } from '@opencode/app';

const USER_MESSAGE_ROW = '[data-timeline-row="UserMessage"][data-message-id]';
const USER_MESSAGE = '[data-component="user-message"]';
const SENDER_ATTRIBUTE = 'data-message-sender';

export interface MessageSendersProps {
  server: ServerConnection.Any;
  host: () => HTMLElement;
  currentUserId: () => string | undefined;
}

export function MessageSenders(props: MessageSendersProps) {
  const data = useGlobal().ensureServerCtx(untrack(() => props.server)).data;
  let labellingFrame = 0;

  const otherSenderNames = createMemo(() => {
    const currentUserId = props.currentUserId();
    const names = new Map<string, string>();
    if (!currentUserId) return names;
    for (const session of data.session.list()) {
      for (const message of data.session.message.list(session.id)) {
        if (message.type !== 'user') continue;
        const sender = (message.metadata?.opsiforce as { sender?: { id: string; name: string } } | undefined)?.sender;
        if (sender?.name && sender.id !== currentUserId) names.set(message.id, sender.name);
      }
    }
    return names;
  });

  const label = () => {
    const names = otherSenderNames();
    for (const row of props.host().querySelectorAll(USER_MESSAGE_ROW)) {
      const name = names.get(row.getAttribute('data-message-id') ?? '');
      const message = row.querySelector(USER_MESSAGE);
      if (name) message?.setAttribute(SENDER_ATTRIBUTE, name);
      else message?.removeAttribute(SENDER_ATTRIBUTE);
    }
  };

  const observer = new MutationObserver(() => {
    if (labellingFrame) return;
    labellingFrame = requestAnimationFrame(() => {
      labellingFrame = 0;
      label();
    });
  });

  createEffect(label);

  onMount(() => {
    observer.observe(props.host(), { childList: true, subtree: true });
    onCleanup(() => {
      observer.disconnect();
      if (labellingFrame) cancelAnimationFrame(labellingFrame);
    });
  });

  return null;
}
