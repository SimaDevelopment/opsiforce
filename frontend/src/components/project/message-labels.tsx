import { createEffect, createMemo, onCleanup, onMount, untrack } from 'solid-js';
import { useGlobal } from '@opencode/app/runtime/server/runtime';
import { ServerConnection } from '@opencode/app';

const USER_MESSAGE_ROW = '[data-timeline-row="UserMessage"][data-message-id]';
const USER_MESSAGE = '[data-component="user-message"]';
const USER_MESSAGE_META = '[data-slot="user-message-meta"]';
const SENDER_ATTRIBUTE = 'data-message-sender';
const SENDER_INITIAL_ATTRIBUTE = 'data-message-sender-initial';
const SENDER_KIND_ATTRIBUTE = 'data-message-sender-kind';
export const SCHEDULE_ID_ATTRIBUTE = 'data-message-schedule-id';
const SENT_ATTRIBUTE = 'data-message-sent';

const sentFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

interface PromptSender {
  kind?: unknown;
  id?: unknown;
  name?: string;
}

interface UserMessageLabels {
  sender?: string;
  initial?: string;
  fromSchedule: boolean;
  scheduleId?: string;
  sent: string;
}

export interface MessageLabelsProps {
  server: ServerConnection.Any;
  host: () => HTMLElement;
}

function initialOf(name: string | undefined) {
  if (!name) return undefined;
  for (const { segment } of graphemes.segment(name)) return segment.toUpperCase();
  return undefined;
}

function senderLabelsOf(sender: PromptSender | undefined) {
  const name = sender?.name || undefined;
  if (sender?.kind !== 'schedule') return { sender: name, initial: initialOf(name), fromSchedule: false };
  const scheduleId = typeof sender.id === 'string' && sender.id !== '' ? sender.id : undefined;
  return { sender: name && `Schedule: ${name}`, fromSchedule: true, scheduleId };
}

function setLabel(element: Element | null, attribute: string, value: string | undefined) {
  if (!element) return;
  if (value === undefined) element.removeAttribute(attribute);
  else if (element.getAttribute(attribute) !== value) element.setAttribute(attribute, value);
}

export function MessageLabels(props: MessageLabelsProps) {
  const global = useGlobal();
  const key = ServerConnection.key(untrack(() => props.server));
  let labellingFrame = 0;

  const userMessageLabels = createMemo(() => {
    const labels = new Map<string, UserMessageLabels>();
    const data = global.serverCtx(key)?.data;
    if (!data) return labels;
    for (const session of data.session.list()) {
      for (const message of data.session.message.list(session.id)) {
        if (message.type !== 'user') continue;
        const sender = (message.metadata?.opsiforce as { sender?: PromptSender } | undefined)?.sender;
        labels.set(message.id, {
          ...senderLabelsOf(sender),
          sent: sentFormat.format(new Date(message.time.created)),
        });
      }
    }
    return labels;
  });

  const label = () => {
    const labels = userMessageLabels();
    for (const row of props.host().querySelectorAll(USER_MESSAGE_ROW)) {
      const labelsOfRow = labels.get(row.getAttribute('data-message-id') ?? '');
      const message = row.querySelector(USER_MESSAGE);
      setLabel(message, SENDER_ATTRIBUTE, labelsOfRow?.sender);
      setLabel(message, SENDER_INITIAL_ATTRIBUTE, labelsOfRow?.initial);
      setLabel(message, SENDER_KIND_ATTRIBUTE, labelsOfRow?.fromSchedule ? 'schedule' : undefined);
      setLabel(message, SCHEDULE_ID_ATTRIBUTE, labelsOfRow?.scheduleId);
      setLabel(row.querySelector(USER_MESSAGE_META), SENT_ATTRIBUTE, labelsOfRow?.sent);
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
