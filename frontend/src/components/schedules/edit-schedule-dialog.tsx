import { Show, createEffect, createMemo, createSignal, type Component } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { ApiError, type Schedule, type UpdateScheduleDto } from '~/api/client';
import { CalendarClock, MessageSquare, MessageSquarePlus, Repeat } from '~/components/icons';
import { Button } from '~/components/ui/button';
import { CronPicker } from '~/components/ui/cron-picker';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '~/components/ui/dialog';
import { OptionCard, OptionCardGroup } from '~/components/ui/option-card';
import { Textarea } from '~/components/ui/textarea';
import { TextField, TextFieldDescription, TextFieldInput, TextFieldLabel } from '~/components/ui/text-field';
import { sentenceOf } from './run-story';
import { cronPhrase } from './schedule-phrase';

type EditField = 'prompt' | 'time' | 'session';

const FIELD_OF_REFUSAL: Record<string, EditField> = {
  prompt: 'prompt',
  cronPattern: 'time',
  runAt: 'time',
  session: 'session',
  sessionId: 'session',
};

function refusedFieldOf(refusal: Error): string | null {
  const field = refusal instanceof ApiError ? refusal.details.field : undefined;
  return typeof field === 'string' ? field : null;
}

function refusalField(refusal: Error): EditField | null {
  const field = refusedFieldOf(refusal);
  return field === null ? null : (FIELD_OF_REFUSAL[field] ?? null);
}

function refusalSentence(refusal: Error): string {
  const field = refusedFieldOf(refusal);
  if (field === 'prompt') return 'Write the Prompt the Agent should get.';
  if (field === 'runAt') {
    return /in the past/.test(refusal.message) ? 'Pick a time in the future.' : 'Enter a date and a time.';
  }
  if (field === 'cronPattern') {
    return /is not a cron pattern/.test(refusal.message)
      ? 'This pattern does not work. Check the minute, hour, day, month and weekday values.'
      : 'Choose when this Schedule runs.';
  }
  return sentenceOf(refusal.message);
}

function wallClockIn(instant: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}

function ChoiceCard(props: {
  selected: boolean;
  onSelect: () => void;
  icon: Component<{ class?: string }>;
  title: string;
  description: string;
}) {
  return (
    <OptionCard selected={props.selected} onSelect={props.onSelect}>
      <span class="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
        <Dynamic component={props.icon} class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        {props.title}
      </span>
      <span class="text-xs text-muted-foreground text-pretty">{props.description}</span>
    </OptionCard>
  );
}

function FieldRefusal(props: { refusal: Error | null; field: EditField | null }) {
  return (
    <Show when={props.refusal !== null && refusalField(props.refusal) === props.field ? props.refusal : null}>
      {(refusal) => (
        <p role="alert" class="text-xs text-destructive">
          {refusalSentence(refusal())}
        </p>
      )}
    </Show>
  );
}

export function EditScheduleDialog(props: {
  schedule: Schedule | null;
  saving: boolean;
  refusal: Error | null;
  onClose: () => void;
  onSave: (dto: UpdateScheduleDto) => void;
}) {
  const [prompt, setPrompt] = createSignal('');
  const [session, setSession] = createSignal<'same' | 'new'>('same');
  const [timeForm, setTimeForm] = createSignal<'repeats' | 'once'>('repeats');
  const [cron, setCron] = createSignal('');
  const [runAt, setRunAt] = createSignal('');

  const open = createMemo(() => !!props.schedule);
  const isAgent = () => props.schedule?.kind === 'agent';
  const storedRunAt = () => {
    const s = props.schedule;
    return s?.runAt ? wallClockIn(s.runAt, s.timeZone) : '';
  };

  createEffect(() => {
    const s = props.schedule;
    if (!s) return;
    setPrompt(s.prompt ?? '');
    setSession(s.session ?? 'same');
    setTimeForm(s.runAt ? 'once' : 'repeats');
    setCron(s.cronPattern ?? '0 9 * * *');
    setRunAt(storedRunAt());
  });

  const edit = (s: Schedule): UpdateScheduleDto => ({
    ...(isAgent() && prompt() !== s.prompt ? { prompt: prompt() } : {}),
    ...(isAgent() && session() !== s.session ? { session: session() } : {}),
    ...(timeForm() === 'repeats' && (s.runAt !== null || cron() !== s.cronPattern) ? { cronPattern: cron() } : {}),
    ...(timeForm() === 'once' && (s.runAt === null || runAt() !== storedRunAt()) ? { runAt: runAt() } : {}),
  });

  return (
    <Dialog
      open={open()}
      onOpenChange={(o) => {
        if (!o && !props.saving) props.onClose();
      }}
    >
      <DialogContent class="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogTitle>Edit Schedule: {props.schedule?.name}</DialogTitle>
        <DialogDescription>
          {isAgent()
            ? 'Change what the Agent is told, when it runs and which Session it uses.'
            : 'Change when this Schedule runs.'}
        </DialogDescription>
        <form
          id="edit-schedule"
          class="space-y-5 mt-2"
          onSubmit={(event) => {
            event.preventDefault();
            const s = props.schedule;
            if (s) props.onSave(edit(s));
          }}
        >
          <Show when={isAgent()}>
            <div class="space-y-1.5">
              <label for="edit-schedule-prompt" class="text-xs font-medium">
                Prompt
              </label>
              <Textarea
                id="edit-schedule-prompt"
                rows={5}
                value={prompt()}
                onInput={(event) => setPrompt(event.currentTarget.value)}
              />
              <FieldRefusal refusal={props.refusal} field="prompt" />
            </div>
          </Show>

          <ScheduleTimeFields
            schedule={props.schedule}
            form={timeForm()}
            cron={cron()}
            runAt={runAt()}
            refusal={props.refusal}
            onForm={setTimeForm}
            onCron={setCron}
            onRunAt={setRunAt}
          />

          <Show when={isAgent()}>
            <div class="space-y-1.5">
              <span class="text-xs font-medium">Session</span>
              <OptionCardGroup label="Session" class="grid-cols-2">
                <ChoiceCard
                  selected={session() === 'same'}
                  onSelect={() => setSession('same')}
                  icon={MessageSquare}
                  title="Same Session"
                  description="Every run continues one conversation."
                />
                <ChoiceCard
                  selected={session() === 'new'}
                  onSelect={() => setSession('new')}
                  icon={MessageSquarePlus}
                  title="New Session each run"
                  description="Every run starts a new conversation."
                />
              </OptionCardGroup>
              <FieldRefusal refusal={props.refusal} field="session" />
            </div>
          </Show>

          <FieldRefusal refusal={props.refusal} field={null} />
        </form>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={props.onClose}>
            Cancel
          </Button>
          <Button size="sm" type="submit" form="edit-schedule" loading={props.saving}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ScheduleTimeFields(props: {
  schedule: Schedule | null;
  form: 'repeats' | 'once';
  cron: string;
  runAt: string;
  refusal: Error | null;
  onForm: (form: 'repeats' | 'once') => void;
  onCron: (cron: string) => void;
  onRunAt: (runAt: string) => void;
}) {
  return (
    <div class="space-y-1.5">
      <span class="text-xs font-medium">When</span>
      <OptionCardGroup label="When" class="grid-cols-2">
        <ChoiceCard
          selected={props.form === 'repeats'}
          onSelect={() => props.onForm('repeats')}
          icon={Repeat}
          title="Repeats"
          description="Runs again and again on a pattern."
        />
        <ChoiceCard
          selected={props.form === 'once'}
          onSelect={() => props.onForm('once')}
          icon={CalendarClock}
          title="Once"
          description="Runs one time, then is Done."
        />
      </OptionCardGroup>
      <Show
        when={props.form === 'once'}
        fallback={
          <>
            <CronPicker cronString={props.cron} setCronString={props.onCron} view="advanced" disableExplainerText />
            <p class="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Repeat class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {cronPhrase(props.cron)}, in the Schedule’s timezone, {props.schedule?.timeZone}.
            </p>
          </>
        }
      >
        <TextField value={props.runAt} onChange={props.onRunAt}>
          <TextFieldLabel>Run at</TextFieldLabel>
          <TextFieldInput type="datetime-local" />
          <TextFieldDescription>
            <Show
              when={props.schedule?.status === 'done'}
              fallback={`In the Schedule’s timezone, ${props.schedule?.timeZone}.`}
            >
              This Schedule is Done. Set a new time, in {props.schedule?.timeZone}, to run it again.
            </Show>
          </TextFieldDescription>
        </TextField>
      </Show>
      <FieldRefusal refusal={props.refusal} field="time" />
    </div>
  );
}
