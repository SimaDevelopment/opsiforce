import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import type { UserSelection } from '@opsiforce/external-service-sdk/forms';
import {
  isMissingUser,
  userName,
  useTenantUsers,
  useResolvedUsers,
  type TenantUser,
  type ResolvedUser,
} from '~/api/external-service-users';
import { useCurrentUser } from '~/api/user';
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover';
import { AlertTriangle, Check, LoaderCircle, Plus, Search, UserRound, X } from '~/components/icons';
import { cn } from '~/lib/cn';
import { INVALID_INPUT_CLASS } from './form-styles';

type PickerMode = UserSelection['mode'];

const SEARCH_DELAY_MS = 250;

const MODES: readonly { mode: PickerMode; label: string }[] = [
  { mode: 'all', label: 'Everyone' },
  { mode: 'selected', label: 'Specific people' },
];

function isUserSelection(value: unknown): value is UserSelection {
  if (typeof value !== 'object' || value === null) return false;
  const selection = value as { mode?: unknown; userIds?: unknown };
  if (selection.mode === 'all') return true;
  return (
    selection.mode === 'selected' &&
    Array.isArray(selection.userIds) &&
    selection.userIds.every((id) => typeof id === 'string')
  );
}

function chosenIdsOf(value: unknown): string[] {
  return isUserSelection(value) && value.mode === 'selected' ? [...value.userIds] : [];
}

export function UserPicker(props: {
  id: string;
  label: string;
  value: unknown;
  onChange: (value: UserSelection) => void;
  readOnly: boolean;
  invalid?: boolean;
}) {
  const mode = (): PickerMode => (isUserSelection(props.value) ? props.value.mode : 'selected');
  const ids = () => chosenIdsOf(props.value);
  const [remembered, setRemembered] = createSignal<string[]>(ids());
  createEffect(
    on(
      () => props.value,
      () => {
        if (mode() === 'selected') setRemembered(ids());
      },
      { defer: true }
    )
  );

  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [searched, setSearched] = createSignal('');
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(
      query,
      (text) => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => setSearched(text.trim()), SEARCH_DELAY_MS);
      },
      { defer: true }
    )
  );
  onCleanup(() => clearTimeout(searchTimer));

  const currentUser = useCurrentUser();
  const me = () => currentUser.data?.id;
  const resolved = useResolvedUsers(ids);
  const found = useTenantUsers(searched, open);
  const [picked, setPicked] = createSignal<ReadonlyMap<string, TenantUser>>(new Map());

  const known = createMemo(() => {
    const users = new Map<string, ResolvedUser>(picked());
    const current = currentUser.data;
    if (current) users.set(current.id, { id: current.id, displayName: current.displayName, email: current.email });
    for (const user of resolved.data ?? []) users.set(user.id, user);
    return users;
  });

  const write = (userIds: string[]) => props.onChange({ mode: 'selected', userIds });
  const switchTo = (next: PickerMode) => {
    if (next === mode() && isUserSelection(props.value)) return;
    props.onChange(next === 'all' ? { mode: 'all' } : { mode: 'selected', userIds: remembered() });
  };
  const add = (user: TenantUser) => {
    setPicked((users) => new Map(users).set(user.id, user));
    if (!ids().includes(user.id)) write([...ids(), user.id]);
  };
  const toggle = (user: TenantUser) => {
    if (ids().includes(user.id)) remove(user.id);
    else add(user);
  };
  const remove = (id: string) => write(ids().filter((entry) => entry !== id));
  const addMe = () => {
    const id = me();
    if (id !== undefined && !ids().includes(id)) write([...ids(), id]);
  };

  const labelOf = (id: string) => {
    const user = known().get(id);
    if (user === undefined || isMissingUser(user)) return id;
    return user.id === me() ? `${userName(user)} (you)` : userName(user);
  };
  const titleOf = (id: string) => {
    const user = known().get(id);
    return user && !isMissingUser(user) ? (user.email ?? id) : id;
  };
  const isGone = (id: string) => {
    const user = known().get(id);
    return user !== undefined && isMissingUser(user);
  };

  return (
    <div class="flex flex-col gap-1.5">
      <fieldset id={props.id} class="flex flex-wrap gap-1.5 border-0 p-0">
        <legend class="sr-only">{props.label}</legend>
        <For each={MODES}>
          {(option) => {
            const checked = () => mode() === option.mode;
            return (
              <label
                class={cn(
                  'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors',
                  'has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60',
                  checked()
                    ? 'border-foreground/40 bg-accent text-foreground'
                    : 'border-border text-muted-foreground hover:bg-accent'
                )}
              >
                <input
                  type="radio"
                  class="sr-only"
                  name={`users-${props.id}`}
                  value={option.mode}
                  checked={checked()}
                  disabled={props.readOnly}
                  onChange={() => switchTo(option.mode)}
                />
                {option.label}
              </label>
            );
          }}
        </For>
      </fieldset>
      <Show
        when={mode() === 'selected'}
        fallback={<span class="text-[0.6875rem] text-muted-foreground">Everyone in this Organization.</span>}
      >
        <div
          role="group"
          aria-label={props.label}
          class={cn(
            'flex min-h-8 flex-wrap items-center gap-1 rounded-md border border-input bg-background px-1.5 py-1',
            props.invalid && INVALID_INPUT_CLASS
          )}
        >
          <For each={ids()}>
            {(id) => (
              <span
                class={cn(
                  'inline-flex h-6 max-w-full items-center gap-1 rounded-md border px-1.5 text-[0.6875rem]',
                  isGone(id)
                    ? 'border-destructive/40 bg-destructive/10 text-destructive'
                    : 'border-border bg-muted text-foreground'
                )}
                title={titleOf(id)}
              >
                <Show when={isGone(id)}>
                  <AlertTriangle class="h-3 w-3 shrink-0" aria-hidden="true" />
                </Show>
                <span class="truncate">{labelOf(id)}</span>
                <Show when={isGone(id)}>
                  <span class="shrink-0 text-[0.625rem]">· No longer in this Organization</span>
                </Show>
                <Show when={!props.readOnly}>
                  <button
                    type="button"
                    class="shrink-0 opacity-60 hover:opacity-100"
                    aria-label={`Remove ${labelOf(id)}`}
                    onClick={() => remove(id)}
                  >
                    <X class="h-3 w-3" aria-hidden="true" />
                  </button>
                </Show>
              </span>
            )}
          </For>
          <Show when={ids().length === 0 && props.readOnly}>
            <span class="px-1 text-[0.6875rem] text-muted-foreground">No one</span>
          </Show>
          <Show when={!props.readOnly}>
            <Popover open={open()} onOpenChange={setOpen} placement="bottom-start">
              <PopoverTrigger class="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[0.6875rem] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring">
                <Plus class="h-3 w-3" aria-hidden="true" /> Add
              </PopoverTrigger>
              <PopoverContent class="w-72 p-1.5">
                <div class="mb-1 flex items-center gap-1.5 rounded-md border border-input px-2">
                  <Search class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <input
                    class="h-7 w-full bg-transparent text-xs outline-none"
                    placeholder="Search by name or email"
                    aria-label={`Search ${props.label}`}
                    value={query()}
                    onInput={(event) => setQuery(event.currentTarget.value)}
                  />
                </div>
                <Show
                  when={!found.isError}
                  fallback={
                    <div
                      class="flex flex-col items-start gap-1 px-2 py-2 text-[0.6875rem] text-destructive"
                      role="alert"
                    >
                      Couldn't load people.
                      <button
                        type="button"
                        class="text-[0.6875rem] text-foreground underline underline-offset-2"
                        onClick={() => void found.refetch()}
                      >
                        Try again
                      </button>
                    </div>
                  }
                >
                  <Show
                    when={found.data}
                    fallback={
                      <div
                        class="flex items-center gap-1.5 px-2 py-2 text-[0.6875rem] text-muted-foreground"
                        role="status"
                      >
                        <LoaderCircle class="h-3 w-3 animate-spin" aria-hidden="true" /> Searching
                      </div>
                    }
                  >
                    {(users) => (
                      <div class="max-h-56 overflow-y-auto" role="listbox" aria-multiselectable="true">
                        <For
                          each={users()}
                          fallback={<div class="px-2 py-2 text-[0.6875rem] text-muted-foreground">No one matches.</div>}
                        >
                          {(user) => (
                            <button
                              type="button"
                              role="option"
                              aria-selected={ids().includes(user.id)}
                              class="flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                              onClick={() => toggle(user)}
                            >
                              <span class="min-w-0 flex-1">
                                <span class="block truncate">{userName(user)}</span>
                                <Show when={user.displayName && user.email}>
                                  <span class="block truncate text-[0.625rem] text-muted-foreground">{user.email}</span>
                                </Show>
                              </span>
                              <Show when={ids().includes(user.id)}>
                                <Check class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              </Show>
                            </button>
                          )}
                        </For>
                      </div>
                    )}
                  </Show>
                </Show>
              </PopoverContent>
            </Popover>
            <Show when={me() !== undefined && !ids().includes(me() ?? '')}>
              <button
                type="button"
                class="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[0.6875rem] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                onClick={addMe}
              >
                <UserRound class="h-3 w-3" aria-hidden="true" /> Add me
              </button>
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  );
}
