import type { Component, ComponentProps, JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { UserRound } from '~/components/icons';
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip';
import { cn } from '~/lib/cn';

type TooltipPlacement = ComponentProps<typeof Tooltip>['placement'];

export function CreationFact(props: {
  icon: Component<{ class?: string }>;
  description: string;
  class?: string;
  placement?: TooltipPlacement;
  children: JSX.Element;
}) {
  return (
    <Tooltip placement={props.placement}>
      <TooltipTrigger as="span" class={cn('flex min-w-0 items-center gap-1.5 overflow-hidden', props.class)}>
        <Dynamic component={props.icon} class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span class="sr-only">{props.description}</span>
        <span class="truncate" aria-hidden="true">
          {props.children}
        </span>
      </TooltipTrigger>
      <TooltipContent>{props.description}</TooltipContent>
    </Tooltip>
  );
}

export function CreatorLabel(props: { name: string; class?: string; placement?: TooltipPlacement }) {
  return (
    <CreationFact
      icon={UserRound}
      description={`Created by ${props.name}`}
      class={props.class}
      placement={props.placement}
    >
      {props.name}
    </CreationFact>
  );
}
