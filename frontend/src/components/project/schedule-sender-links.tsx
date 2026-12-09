import { createEffect, onCleanup, onMount } from 'solid-js';
import { useNavigate } from '@tanstack/solid-router';
import { usePermissions } from '~/api/permissions';
import { SCHEDULE_ID_ATTRIBUTE } from './message-labels';

const LINK_ATTRIBUTE = 'data-message-sender-link';
const SENDER_ATTRIBUTE = 'data-message-sender';
const SCHEDULE_MESSAGE = `[data-component="user-message"][${SCHEDULE_ID_ATTRIBUTE}]`;

function schedulePath(scheduleId: string): string {
  return `/schedules/${encodeURIComponent(scheduleId)}`;
}

function isPlainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function ScheduleSenderLinks(props: { host: () => HTMLElement }) {
  const navigate = useNavigate();
  const { hasPermission } = usePermissions();
  const allowed = () => hasPermission('can_manage_schedules');
  let linkingFrame = 0;

  const link = () => {
    const host = props.host();
    for (const stale of host.querySelectorAll(`a[${LINK_ATTRIBUTE}]`)) {
      const message = stale.parentElement;
      const scheduleId = message?.getAttribute(SCHEDULE_ID_ATTRIBUTE);
      if (!allowed() || !scheduleId || stale.getAttribute('href') !== schedulePath(scheduleId)) stale.remove();
    }
    if (!allowed()) return;
    for (const message of host.querySelectorAll(SCHEDULE_MESSAGE)) {
      if (message.querySelector(`:scope > a[${LINK_ATTRIBUTE}]`)) continue;
      const scheduleId = message.getAttribute(SCHEDULE_ID_ATTRIBUTE) ?? '';
      const anchor = document.createElement('a');
      anchor.setAttribute(LINK_ATTRIBUTE, '');
      anchor.href = schedulePath(scheduleId);
      anchor.textContent = message.getAttribute(SENDER_ATTRIBUTE) ?? 'Schedule';
      message.append(anchor);
    }
  };

  const handleClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest(`a[${LINK_ATTRIBUTE}]`);
    if (!anchor || !isPlainClick(event)) return;
    event.preventDefault();
    event.stopPropagation();
    navigate({ href: anchor.getAttribute('href') ?? '/schedules' });
  };

  const observer = new MutationObserver(() => {
    if (linkingFrame) return;
    linkingFrame = requestAnimationFrame(() => {
      linkingFrame = 0;
      link();
    });
  });

  createEffect(link);

  onMount(() => {
    const host = props.host();
    host.addEventListener('click', handleClick, true);
    observer.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [SCHEDULE_ID_ATTRIBUTE],
    });
    onCleanup(() => {
      host.removeEventListener('click', handleClick, true);
      observer.disconnect();
      if (linkingFrame) cancelAnimationFrame(linkingFrame);
    });
  });

  return null;
}
