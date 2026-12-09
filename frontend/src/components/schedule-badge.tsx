import type { ParentProps } from 'solid-js';
import { Badge } from '~/components/ui/badge';

type BadgeVariant = 'secondary' | 'info' | 'success' | 'warning' | 'destructive';

export function ScheduleBadge(props: ParentProps<{ variant: BadgeVariant }>) {
  return (
    <Badge variant={props.variant} class="shrink-0 px-1.5">
      {props.children}
    </Badge>
  );
}

export function ScheduleKindBadge(props: { kind: 'app' | 'agent' }) {
  return (
    <ScheduleBadge variant={props.kind === 'agent' ? 'info' : 'secondary'}>
      {props.kind === 'agent' ? 'Agent' : 'App'}
    </ScheduleBadge>
  );
}
