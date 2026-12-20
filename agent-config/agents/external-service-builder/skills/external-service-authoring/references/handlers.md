# Form handlers, save hooks and canAccessProject (SDK 2)

Named handlers the platform calls while someone edits or saves a form, and `canAccessProject`, which it
asks before a person uses a Project. They never run for a Service route, and no caller reaches them: the
platform calls them under the SDK's `/.well-known/opsiforce/` prefix.

## Contents

- Options, info and buttons
- Which configuration a handler sees
- Save hooks
- Who may use what: canAccessProject
- Trying them: the probes
- Testing them

## Options, info and buttons

A field in `service.json` names the handler (`references/manifest.md`): `options: { call: "listBoards" }`
on a `select`, `multiselect` or `radio`, `{ "type": "info", "call": "connectionStatus" }`, or
`{ "type": "button", "call": "testConnection" }`. `service.ts` passes them by name:

```ts
import type { ServiceDefinition } from '@opsiforce/external-service-sdk';

import type { Manifest } from '../service.types.ts';
import { api } from './upstreams.ts';

export const options: ServiceDefinition<Manifest>['options'] = {
  listBoards: async ({ query }, ctx) => {
    const answer = await api.fetch(ctx, '/v1/me/boards');
    if (!answer.ok) return [];
    const boards = (await answer.json()) as { id: string; name: string }[];
    return boards
      .filter((board) => board.name.toLowerCase().includes(query.toLowerCase()))
      .map((board) => ({ value: board.id, label: board.name }));
  },
};
```

| Kind | Called as | Answers |
| --- | --- | --- |
| `options` | `(draft, ctx)`, `draft` = `{ form, values, query, item? }` | `[{ value, label, description? }]`; the first 50 are shown; honour `query` when the field is `searchable` |
| `info` | `(draft, ctx)`, `draft` = `{ form, values, item? }` | `{ text, level? }`, a live status line |
| `buttons` | `(draft, ctx)` | `{ message, level? }`, `{ image: { mimeType, base64 }, caption? }` (png, jpeg, gif or webp, at most 1 MB) or `{ link, label? }` |

`level` is `info`, `success`, `warning` or `error`. `item` is the list item's id when the field sits in
a list. A handler that throws answers *failed* and the form shows it; an answer holding a secret of the
Service configuration is refused. Handlers never write a configuration. `ctx.user` is the platform user
id of the person editing or saving, `null` when no person is behind the call (a cascade, a Publish, an
Agent's settings asked by no one).

A **Test connection** button on the Service form is the cheapest way for an admin to know the
credentials work: make the upstream's cheapest authenticated read with the values just typed and
answer what it said. An `info` field with a `call` runs on every form open; keep it to one cheap call.

## Which configuration a handler sees

- `draft.values` is the form's **unsaved** draft, with stored secrets filled in for secret boxes left
  blank.
- A **Project-form** handler sees the saved Service configuration as `ctx.serviceConfiguration` and the
  saved Project configuration (or `null`) as `ctx.projectConfiguration`; the draft is only in
  `draft.values`. `ctx.caller.projectEnvironmentId` names the environment being edited.
- A Project-form **`options`** handler is also asked with no Project, when someone presets the field
  in an Agent's Service settings: `ctx.caller.projectEnvironmentId` is absent and
  `ctx.projectConfiguration` is `null`. List what the Service configuration reaches, never read the
  Project configuration unguarded.
- A **Service-form** handler sees the draft itself as `ctx.serviceConfiguration`, so
  `api.fetch(ctx, …)` tries the credentials just typed; `ctx.projectConfiguration` is `null`.
  `service.configuration()` stays the saved copy.
- In a **Personal** service, a Project-form or User-form handler also sees the **editing person's own**
  saved User configuration as `ctx.userConfiguration` (`null` while theirs is not connected or is
  withheld), so `api.fetch(ctx, …)` lists what their account sees: a Project's board picker offers the
  boards of the person configuring it, who is also the Project's owner. A **User-form** handler runs on
  the person's draft in `draft.values` with `ctx.projectConfiguration` `null`; a **Test connection**
  button there reads the key just typed from `draft.values`. A Shared service's `ctx.userConfiguration`
  is always `null`.
- `ctx.form` says which form called. `ctx` also has `state`, `service` and `note`.

## Save hooks

```ts
export const hooks: ServiceDefinition<Manifest>['hooks'] = {
  async onProjectConfigurationSaved({ current }, ctx) {
    const boards = (current?.boards ?? []).map((entry) => entry.boardId);
    await ctx.state.set(`boards:${ctx.caller.projectEnvironmentId}`, boards);
  },
};
```

`previous` is `null` on the first save, `current` is `null` when the configuration is gone.

- `onServiceConfigurationSaved({ previous, current }, ctx)` runs after every save of the Service
  configuration, a Rotate of a generated secret included.
- `onUserConfigurationSaved({ previous, current }, ctx)`, Personal services only, runs after a person
  saves, connects, reconnects or removes their User configuration (`ctx.user`, no ProjectEnvironment):
  register or remove what their account needs upstream (a webhook in their account, `references/patterns.md`
  §11). `current` is `null` once they removed it.
- `onProjectConfigurationSaved({ previous, current }, ctx)` runs for one ProjectEnvironment
  (`ctx.caller.projectEnvironmentId`) after a save, a cascade, a Publish carrying Development's values
  forward, a Disconnect, the environment's removal, the service's Delete and the Test Project's Reset;
  `current` is `null` for the last four.
- Declare only the hooks the service needs: the SDK answers an undeclared one itself and drops its kept
  configurations either way, so the next request reads the new values.
- A hook has 10 seconds and runs after the save is committed: its failure never undoes the save, the
  form shows "Saved, but …" with Retry. Make it idempotent: compare `previous` with `current`, and keep
  what you set up upstream (a webhook id, a subscription) in `ctx.state` under a key naming what it
  belongs to, so the next save finds and removes it.

## Who may use what: canAccessProject

**Rule: a service with a User picker (`references/manifest.md`) has a `canAccessProject`, and it shares
one helper with every `options` handler that depends on a picker, plus a `testService` case for a
refusal.** The dropdowns then offer exactly what the access check allows, and a value sent by hand that
the dropdown never offered is refused the same way.

In `src/access.ts`:

```ts
import { pickerIncludes } from '@opsiforce/external-service-sdk';

import type { ServiceConfiguration } from '../service.types.ts';

type Account = NonNullable<ServiceConfiguration['accounts']>[number];

export const accountOf = (configuration: ServiceConfiguration, id: unknown): Account | undefined =>
  (configuration.accounts ?? []).find((account) => account.id === id);

export const mayUse = (account: Account | undefined, user: string | null, access: unknown): boolean =>
  account !== undefined && pickerIncludes(access === 'read' ? account.canUse : account.canChange, user);
```

In `src/forms.ts`:

```ts
export const options: ServiceDefinition<Manifest>['options'] = {
  accessLevels: (draft, ctx) => {
    const account = accountOf(ctx.serviceConfiguration, draft.values.account);
    return [
      { value: 'read', label: 'Read' },
      { value: 'change', label: 'Make changes' },
    ].filter((level) => mayUse(account, ctx.user, level.value));
  },
};

export const canAccessProject: ServiceDefinition<Manifest>['canAccessProject'] = (projectConfiguration, ctx) => {
  const account = accountOf(ctx.serviceConfiguration, projectConfiguration.account);
  return mayUse(account, ctx.user, projectConfiguration.access)
    ? ctx.allow()
    : ctx.notAllowed({
        setting: 'access',
        message: `Making changes with ${account?.name ?? 'this account'} isn't part of your access.`,
      });
};
```

The Project form's `access` field is `{ "options": { "call": "accessLevels", "dependsOn": ["account"] } }`.
`service.ts` passes `canAccessProject` beside `options`.

- The platform asks it, with the person as `ctx.user`, when they open a Project, save its Project
  configuration, publish it, preset or import an Agent's Service settings or create a Project from an
  Agent. For an Agent's Service settings `ctx.caller` names no Project. It never runs for a Service
  route: what a request may do stays the routes' checks.
- It gets the Project configuration being judged, secrets opened, and `ctx` with `user`,
  `serviceConfiguration`, `missingServiceFields` and `caller`; there is no `ctx.state`. It never calls
  the upstream: the answer depends only on the person and the two configurations, so the platform may
  remember it until either configuration or the deployed version changes.
- It answers `ctx.allow()` or `ctx.notAllowed({ setting?, message })`. `setting` is the Project-form key
  the person would change; `message` is one short plain sentence (at most 300 characters) naming the access
  the person lacks, in names they know ("Writing to prod isn't part of your access."). The platform shows it
  under "It uses something you don't have access to" and adds whom to ask, so the message never does. A throw, more than 5 seconds or any other answer fails closed: the person is refused.
- A service without one allows anyone the Organization lets use the service.
- The Builder chat and the Test Project are exempt, so only the unit tests prove it.

## Trying them: the probes

The builder lane runs your handlers as the platform would (`references/testing.md` has the lane). The
first probe runs a Project-form handler as the Test Project on the draft you send, so it needs a Test
Project; the second runs a Service-form handler on Development's saved Service configuration with your
values laid over it:

```sh
LANE="$SERVICE_GATEWAY_URL/_builder"; AUTH="Authorization: Bearer $SERVICE_GATEWAY_API_KEY"
curl -s -H "$AUTH" -H 'content-type: application/json' -d '{"values":{},"query":"sprint"}' "$LANE/probe/options/listBoards"
curl -s -H "$AUTH" -H 'content-type: application/json' -d '{}' "$LANE/probe/service/buttons/testConnection"
```

In a Personal service the first probe runs as the Development tester (the lane's `development.tester`),
so its `ctx.userConfiguration` is their Development User configuration. The route word is `options`,
`info` or `buttons`; a name no field of that form calls is
`404 unknown-callback`. In the Project-form probe, send `{"stored": true}` for a secret to reuse the Test
Project's saved one; the Service-form probe uses the saved value of every key you leave out.

## Testing them

The test kit sends `/.well-known/opsiforce/…` paths as the platform:

```ts
const answer = await kit.fetch('/.well-known/opsiforce/options/listBoards', {
  method: 'POST',
  body: JSON.stringify({ form: 'projectForm', values: {}, query: 'sprint' }),
});
assert.deepEqual(await answer.json(), [{ value: 'B1', label: 'Sprint 42' }]);

const saved = await kit.fetch('/.well-known/opsiforce/hooks/onProjectConfigurationSaved', {
  method: 'POST',
  body: JSON.stringify({ previous: null, current: { boards: [] } }),
});
assert.equal(saved.status, 204);
```

A Project-form call in the kit runs for the kit's caller, `pe_test`; `kit.service.state` shows what a
hook stored. In a Personal service, `testService(service, { userConfiguration })` is the editor's own on
Project-form and User-form calls (`form: 'userForm'` with `user` named), as it is the owner's on routes. `testService(service, { user: 'u_reader' })` names the person on every form call and hook,
so an `options` test shows what that person is offered.

Ask `canAccessProject` with `kit.canAccessProject`, one person allowed and one refused for each picker:

```ts
const serviceConfiguration = {
  accounts: [{ id: 'a1', name: 'Main', token: 'test-token', canUse: { mode: 'all' }, canChange: { mode: 'selected', userIds: ['u_writer'] } }],
};

test('only a chosen person may make changes with an account', async () => {
  const kit = testService(service, { serviceConfiguration });
  const projectConfiguration = { account: 'a1', access: 'change' };

  assert.deepEqual(await kit.canAccessProject({ user: 'u_writer', projectConfiguration }), { allowed: true });
  assert.deepEqual(await kit.canAccessProject({ user: 'u_reader', projectConfiguration }), {
    allowed: false,
    setting: 'access',
    message: "Making changes with Main isn't part of your access.",
  });
});
```

It answers `{ allowed: true }`, `{ allowed: false, setting?, message }` or `{ failed: true, reason }`;
`serviceConfiguration` in the question overrides the kit's for that one question.
