import { Match, Show, Switch, type JSX } from 'solid-js';
import type { Schedule } from '~/api/client';
import { moment, relativeTime } from '~/lib/relative-time';
import { ProjectEnvironmentLink } from './environment-links';
import { SchedulePhrase } from './schedule-labels';
import { projectTitle } from './schedule-filters';

export function DetailSection(props: { title: string; children: JSX.Element }) {
  return (
    <section class="rounded-xl border border-border bg-card p-4" aria-label={props.title}>
      <h2 class="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{props.title}</h2>
      {props.children}
    </section>
  );
}

function Fact(props: { label: string; children: JSX.Element }) {
  return (
    <div class="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 py-1 text-sm">
      <dt class="text-muted-foreground">{props.label}</dt>
      <dd class="min-w-0 break-words text-foreground">{props.children}</dd>
    </div>
  );
}

export function ScheduleWhen(props: { schedule: Schedule; now: number }) {
  return (
    <DetailSection title="When">
      <SchedulePhrase schedule={props.schedule} class="mb-2 text-sm text-foreground" />
      <dl>
        <Show
          when={props.schedule.runAt}
          fallback={
            <Fact label="Pattern">
              <code class="font-mono text-xs">{props.schedule.cronPattern}</code>
            </Fact>
          }
        >
          {(runAt) => <Fact label="Runs at">{moment(runAt())}</Fact>}
        </Show>
        <Fact label="Timezone">{props.schedule.timeZone}</Fact>
        <Switch>
          <Match when={props.schedule.doneAt}>{(doneAt) => <Fact label="Done">{moment(doneAt())}</Fact>}</Match>
          <Match when={props.schedule.status === 'paused'}>
            <Fact label="Next run">None while Paused</Fact>
          </Match>
          <Match when={props.schedule.nextRunAt}>
            {(next) => (
              <Fact label="Next run">
                {moment(next())} <span class="text-muted-foreground">({relativeTime(next(), props.now)})</span>
              </Fact>
            )}
          </Match>
        </Switch>
      </dl>
    </DetailSection>
  );
}

function AgentRecipient(props: { schedule: Schedule }) {
  return (
    <Switch fallback={<>Sends a Prompt to one Session, started at its first run</>}>
      <Match when={props.schedule.session === 'new'}>Sends a Prompt to a new Session each run</Match>
      <Match when={props.schedule.sessionId}>
        {(sessionId) => (
          <>
            Sends a Prompt to{' '}
            <ProjectEnvironmentLink
              projectId={props.schedule.projectId}
              projectEnvironmentId={props.schedule.projectEnvironmentId}
              sessionId={sessionId()}
            >
              its Session
            </ProjectEnvironmentLink>
          </>
        )}
      </Match>
    </Switch>
  );
}

function bodyText(body: unknown): string | null {
  if (body === null || body === undefined) return null;
  return typeof body === 'string' ? body : JSON.stringify(body, null, 2);
}

export function ScheduleDoes(props: { schedule: Schedule }) {
  return (
    <DetailSection title="What it does">
      <Show
        when={props.schedule.kind === 'agent'}
        fallback={
          <>
            <p class="text-sm text-foreground">
              Calls{' '}
              <code class="font-mono text-xs">
                {props.schedule.method ?? 'POST'} {props.schedule.targetPath}
              </code>{' '}
              on the App in {props.schedule.environmentName ?? 'its Environment'}
            </p>
            <Show when={bodyText(props.schedule.body)}>
              {(body) => (
                <pre class="mt-3 max-h-80 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs text-foreground">
                  {body()}
                </pre>
              )}
            </Show>
          </>
        }
      >
        <p class="text-sm text-foreground">
          <AgentRecipient schedule={props.schedule} />
        </p>
        <p class="mt-3 whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 text-sm text-foreground">
          {props.schedule.prompt}
        </p>
      </Show>
    </DetailSection>
  );
}

export function ScheduleWhere(props: { schedule: Schedule }) {
  return (
    <DetailSection title="Where">
      <dl>
        <Fact label="Project">
          <ProjectEnvironmentLink
            projectId={props.schedule.projectId}
            projectEnvironmentId={props.schedule.projectEnvironmentId}
          >
            {projectTitle({ title: props.schedule.projectTitle })}
            <Show when={props.schedule.environmentName}>{(name) => <> · {name()}</>}</Show>
          </ProjectEnvironmentLink>
        </Fact>
      </dl>
    </DetailSection>
  );
}
