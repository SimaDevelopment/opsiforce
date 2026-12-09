import type { JSX } from 'solid-js';
import { useNavigate } from '@tanstack/solid-router';
import { openChatNextTime } from '~/components/project/use-opencode-connection';
import { cn } from '~/lib/cn';

function isPlainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function projectEnvironmentHref(projectId: string, projectEnvironmentId: string): string {
  return projectEnvironmentId === projectId
    ? `/projects/${projectId}`
    : `/projects/${projectId}?environment=${encodeURIComponent(projectEnvironmentId)}`;
}

export function ProjectEnvironmentLink(props: {
  projectId: string;
  projectEnvironmentId: string;
  sessionId?: string | null;
  class?: string;
  children: JSX.Element;
}) {
  const navigate = useNavigate();
  const href = () => projectEnvironmentHref(props.projectId, props.projectEnvironmentId);
  const openSession = () => {
    if (props.sessionId) openChatNextTime(props.projectEnvironmentId, props.sessionId);
  };
  return (
    <a
      href={href()}
      class={cn(
        'text-primary underline decoration-muted-foreground/40 underline-offset-2 hover:decoration-current',
        props.class
      )}
      onAuxClick={openSession}
      onClick={(event) => {
        openSession();
        if (!isPlainClick(event)) return;
        event.preventDefault();
        navigate({ href: href() });
      }}
    >
      {props.children}
    </a>
  );
}
