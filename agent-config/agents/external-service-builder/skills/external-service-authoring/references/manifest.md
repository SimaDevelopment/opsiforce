# The Service manifest (`service.json`, SDK 2)

What the platform knows about the service without running it: its name, its mode, its forms and its
Event types. The platform renders and stores the forms and knows the Event types; it never reads the routes,
which live in `service.ts`. `yarn check` runs every rule below and prints each problem with its path.

## Contents

- Header
- Icon
- The forms
- Designing the settings
- Who may use what: User pickers
- Field catalog
- Signing in at the provider: `oauth`
- Options
- Events
- Changing a manifest that is already published

## Header

```jsonc
{ "sdk": 2, "displayName": "Boards", "description": "Boards, lists and cards on the boards a Project is given.",
  "icon": "icon.svg", "inbound": true, "serviceForm": [], "projectForm": [], "events": {} }
```

- Required: `sdk` (always `2`), `displayName` (at most 80 characters), `description` (plain text, at
  most 300).
- `icon`: always `"icon.svg"`, which you write (§Icon). The SDK accepts a service without one; this
  skill does not.
- `mode`: `"personal"` for a Personal service, left out (or `"shared"`) for a Shared one. It must say
  the mode the service was created in (`.service.mode` in `GET $SERVICE_GATEWAY_URL/_builder`): a
  Publish whose manifest says otherwise is refused, and no one can change a service's mode.
- Optional: `inbound` (`true` when the service has a webhook handler, `references/inbound.md`),
  `connectedByDefault` (`true` connects every new Project to the service with its Project form
  untouched; leave it out unless every Project works with no choice made, and never on a Personal
  service), `serviceForm`, `projectForm`, `userForm` (Personal only, and required there), `events`,
  `$schema`.
- Never `name` (the slug is the service's identity), `version` (Publish records the manifest hash), or
  `operations`, `bounds` and `$defs`: what a request may do is the routes' checks.
- The whole file is at most 256 KB. `yarn types` turns it into `service.types.ts`: every configuration
  typed (secrets as `Secret`, an `oauth` field as `OAuthConnection`), `Setting` (the Project-form keys, for `allowedBy` and `notAllowed`),
  `EventType` and the handler names.

## Icon

You choose the service's icon and write it as `icon.svg`; the person does not draw one. Without it
the Store, the chat bar and Project forms show a letter. Any icon that suits the service will do:
draw your own, adapt an open-licensed icon set, or use the upstream's own mark.

What the platform needs from it:

- **Reads at 20 px**: a square `viewBox`, a few bold shapes, no text or fine detail.
- **Fixed colors that read on light and dark backgrounds.** The icon renders as an image, so
  `currentColor` turns black and disappears in dark mode: give every `fill` and `stroke` a real color.
- At most 32 KB, no scripts, no `on…` attributes, no outside links or embedded images; `yarn check`
  checks them.
- Keep any license comment an icon you adapted carries.

## The forms

- **`serviceForm`**: filled once for the Organization by its admin on the service's page, and
  separately for Development in this chat's Development configuration. A Shared service's upstream
  credentials, the upstream's address when it can differ, an OAuth client, webhook signing secrets,
  Organization-wide choices. Every Project shares it.
- **`projectForm`**: filled per ProjectEnvironment from the chat bar, by whoever may configure that
  Project's External Services: the **settings** that decide what this environment's requests may do.
  Having one connects the environment; without one the SDK refuses it as *not connected*.
- **`userForm`**, Personal services only: filled once by each person with their own account, on Your
  accounts (and for Development, by each service manager in **Your Development account** in this
  chat's Development configuration). The person's own credential: an API key, or an `oauth` field
  they sign in with. A Project connected to a Personal service opens only for its owner, and every call
  from it uses the owner's User configuration (`ctx.userConfiguration`, `references/routes.md`). It
  takes the Project form's field types except `users`, plus `oauth`.

### Which mode, which form

The mode is fixed when the service is created; build the one this service has and never suggest
switching it. Where the upstream credential goes follows from it:

- **Personal**: the person's own credential goes in the `userForm`, and the upstream's `credentials`
  read `userConfiguration`. The Service form holds only what the Organization shares: the upstream's
  address, an OAuth client, a webhook secret.
- **Shared**: the Organization's credential goes in the `serviceForm`. When the upstream signs in with
  OAuth 2, offer an `oauth` field there, so an admin connects the Organization's account with a
  Connect button instead of pasting a token (§Signing in at the provider).
- A **`secret` in the Project form** is a credential every person who opens that Project uses. Say so
  at Stop 1 whenever you propose one: right for a credential that belongs to the Project (a
  deploy key, a bot token made for it); wrong for someone's own account, which belongs in a Personal
  service's `userForm`. When a Shared service's credential turns out to be one person's own account,
  tell the person that a Personal service is the place for it, created anew from Store → External
  Services, since this one's mode never changes.

## Designing the settings

- **One setting per decision a person makes about a Project**, named for it: which targets, and how
  much on each. The usual shape is a `list` of target + access level, each level a `select` whose
  default is the narrowest ("Read"), so every change starts off:

  ```jsonc
  { "key": "boards", "type": "list", "label": "Boards", "item": [
      { "key": "boardId", "type": "select", "label": "Board", "required": true, "options": { "call": "listBoards", "searchable": true } },
      { "key": "access", "type": "select", "label": "Access", "default": "read", "options": [
          { "value": "read", "label": "Read" }, { "value": "cards", "label": "Change cards" } ] } ] }
  ```

- A `toggle` that widens reach defaults to `false`; a number that caps something defaults to a small
  value; "all targets" is a choice someone makes, never a default.
- Labels are what a refusal names ("Setting "Boards""), so write them as a person would look for them.
- Use `help` to say what each choice lets through, in the words of the groups at Stop 1.
- A Project-form `secret` is used by everyone in the Project (§Which mode, which form).

## Who may use what: User pickers

When the Organization gives a setting to some people only (who may pick a target, who may choose an
access level that changes something), the Service form holds that choice in a **User picker**:

```jsonc
{ "key": "accounts", "type": "list", "label": "Accounts", "item": [
    { "key": "name", "type": "text", "label": "Name", "required": true },
    { "key": "token", "type": "secret", "label": "Token", "required": true },
    { "key": "canUse", "type": "users", "label": "Who can use it", "default": { "mode": "all" } },
    { "key": "canChange", "type": "users", "label": "Who can make changes with it" } ] }
```

- `users` lives in the **Service form only**, at the top or inside `list` items; `yarn check` refuses it
  in the Project form, naming the field.
- Its value is `{ "mode": "all" }` or `{ "mode": "selected", "userIds": [...] }` (platform user ids,
  typed `UserSelection`). The admin picks people by name on the service's page; the service only ever
  sees ids. A picker left empty includes no one, so a picker that widens reach has no default.
- What a choice means is the service's business: the Project form's `options` handlers offer only what
  the editing person is included in, and `canAccessProject` refuses a Project configuration the person
  is not included in (`references/handlers.md`). A User picker without `canAccessProject` limits only
  the dropdowns, never who opens a Project.

## Field catalog

Common properties:

| Property | Rules |
| --- | --- |
| `key` | `^[a-zA-Z][a-zA-Z0-9_]{0,63}$`, unique at its level; a `section` has none |
| `label` | at most 120 characters |
| `help` | at most 1000, a Markdown subset: https links, bold, code, line breaks |
| `required` | value fields except `toggle` |
| `placeholder` | value fields except `toggle` |
| `visibleWhen` | `{field, equals}`, `{field, in: [...]}` or `{field, truthy: true}`, naming a value field at the same level; hidden values are dropped before validation, so a hidden required field is not required |
| `was` | the key this field had before a rename; the stored value moves on read |

| `type` | Holds | Own properties |
| --- | --- | --- |
| `text` | one line | `default`, `validate`, `generate` (not both `generate` and `default`) |
| `textarea` | several lines | `default`, `validate` |
| `number` | a number | `default`, `min`, `max`, `integer`, `step` |
| `toggle` | a boolean | `default`; no `required` |
| `radio` | one option | `options`, `default` |
| `select` | one option | `options`, `default` |
| `multiselect` | several options (chips) | `options`, `default`, `minItems`, `maxItems` (at most 500) |
| `secret` | a sealed string | `multiline`, `generate`; never a `default` |
| `list` | items of one level | `item` (1–50 fields, sections allowed, no list inside), `maxItems` (default 100, at most 1000) |
| `keyValue` | plain string pairs | `default`; at most 100 entries |
| `users` | a User picker, Service form only | `default` (`{ "mode": "all" }`); no `placeholder` |
| `oauth` | a connection signed in at the provider, Service or User form only | `authorizeUrl`, `tokenUrl`, `clientId`, `clientSecret`, `scopes`, `authorizeParams`, `tokenAuth`, `accountLabel` (§Signing in at the provider) |
| `section` | a group of fields | `title`, `description`, `collapsed`, `visibleWhen`, `fields`; values stay flat, sections do not nest |
| `info` | a read-only line | exactly one of `text`, `template` or `call` |
| `button` | an action in the form | `label`, `call`, `confirm` (`true` or a question) |

There are no `file`, date or `json` fields.

- **`validate`** on `text` and `textarea`: `minLength`, `maxLength`, and `format`, one of `email`,
  `emailOrDomain`, `url` (https only; `allowHttp: true` adds http), `hostname`, `e164`, `ipOrCidr`. There
  is no regex; check anything finer in the code that reads it.
- **`generate`** on `text` and `secret`: `{bytes: 16–64}` (base64url) or `{length: 8–64, alphabet}`,
  `alphabet` one of `base32lower`, `alphanumeric`, `lowercaseAlphanumeric`, `digits`, `hex`; on `text`
  add `unique: true` when two configurations must never share the value. The platform fills it when
  the configuration or list item is saved with the field empty, shows a generated secret once, and
  makes a new one on Rotate (which runs the save hook). Use it for values the service invents (a
  signing secret it gives the upstream, an inbound address), never for values the upstream issues. A
  generated `text` field stays a box the person may type their own value into; check its shape in
  `canAccessProject` when it matters.
- **`list` items** get a hidden `id` from the platform (`id` is reserved inside items).
- **`info`**: `text` is fixed; `template` fills `{{field}}` (a `text`, `textarea`, `number`, `toggle`,
  `radio` or `select` at the same level), `{{serviceConfiguration.<key>}}` (Project form only) and
  `{{webhookUrl}}`, never a secret or a list; `{{a|b}}` shows the first alternative that is not blank
  (SDK 2.4); `call` asks an `info` handler for a live line.

## Signing in at the provider: `oauth`

For an upstream that signs people in with OAuth 2, an `oauth` field gives the form a Connect button: the
platform runs the whole sign-in, stores the tokens sealed and refreshes them, so the service only ever
reads a current access token and never writes refresh code.

```jsonc
"serviceForm": [
  { "key": "authorizeUrl", "type": "text", "label": "Authorize URL", "default": "https://example.com/oauth/authorize" },
  { "key": "tokenUrl", "type": "text", "label": "Token URL", "default": "https://example.com/oauth/token" },
  { "key": "userinfoUrl", "type": "text", "label": "Account URL", "default": "https://api.example.com/v1/me" },
  { "key": "clientId", "type": "text", "label": "Client id", "required": true },
  { "key": "clientSecret", "type": "secret", "label": "Client secret", "required": true }
],
"userForm": [
  { "key": "account", "type": "oauth", "label": "Your account", "required": true,
    "authorizeUrl": "authorizeUrl", "tokenUrl": "tokenUrl", "clientId": "clientId", "clientSecret": "clientSecret",
    "scopes": ["read", "write"], "accountLabel": { "pointer": "/email", "userinfoUrl": "userinfoUrl" } }
]
```

- In the Service form (a Shared service's Organization account) or the User form (each person's own),
  at the top or in a section, never in a list or the Project form.
- `authorizeUrl`, `tokenUrl`, `clientId`, `clientSecret` and `accountLabel.userinfoUrl` name **Service-form
  fields** (`text` or `secret`) that hold them, so an admin registers the OAuth client upstream and types
  its id and secret on the service's page, and Development gets its own client in the Development
  configuration. Give the addresses the upstream's public defaults. `clientSecret` is optional for a
  public client (PKCE is always used).
- `scopes` are the narrowest the groups need, agreed at Stop 1; `authorizeParams` adds fixed query
  parameters the provider asks for (`{ "access_type": "offline" }`); `tokenAuth` is `body` (default) or
  `basic`, as the provider's token endpoint takes the client.
- `accountLabel.pointer` is a JSON pointer into the token answer, or into `userinfoUrl`'s answer when
  it names one: the label the form shows as "Connected as …".
- The upstream's redirect URI to register is `<main host>/api/external-services/oauth/callback`; say so
  in the client fields' `help`.
- Code reads the value as `{ accessToken, expiresAt, scopes, accountLabel }` (`OAuthConnection`,
  `accessToken` a `Secret`); the refresh token never reaches the service. A token near expiry is
  refreshed before the configuration reaches the service; when the upstream still rejects one, ask for
  a refresh with `ctx.refreshConnections()` (`references/routes.md` §Upstreams and credentials). A
  refresh the provider refuses for good marks the connection *reconnect required*, and its person (or
  the Organization admin, in the Service form) is asked to connect again.

## Options

`radio`, `select` and `multiselect` take one source:

- a static list `[{value, label, description?}]` (1–500 entries, values at most 200 characters);
- `{call: "<handler>", searchable?, dependsOn?: ["<field>"]}`: an `options` handler answers at most 50
  `{value, label, description?}` (`references/handlers.md`); a change to a `dependsOn` field clears
  this one;
- `{serviceConfiguration: "<list key>", labelKey: "<item field>"}`, Project form only: offers the items
  of a Service-form list and stores the chosen item's `id`. Use it when the Organization holds several
  upstream accounts: the Service form has a `list` of accounts with their secrets, the Project picks
  one, and the routes use only that item.

An option's label is also what a calling Agent reads: `/.well-known/opsiforce` names each picked value
by it (the setting's `valueLabels`, SDK 2.5), and the stored value is often an id that tells an Agent nothing. So
label an option with the name a caller uses for it in a request or a person uses in a task (an
account's address or domain, a board's name), and make `labelKey` the item field that holds it.

## Events

With `"inbound": true`, each Event type is a dotted `snake_case` key with a `title` (at most 80) and a
`description` (at most 500) and nothing else; the `data` shape goes in the Service skill. Which Projects
receive an Event is the service's code (`references/inbound.md`).

## Changing a manifest that is already published

Stored configurations are read against the new manifest, so a new version must not strand them:

- Rename a field with `was: "<old key>"`; never reuse an old key for another meaning.
- A field added with a `default` gets that default written into every stored configuration when the
  version becomes the one callers use, and the Publish review lists it ("new setting X = default in N
  configurations"). So a new setting that widens reach defaults to off.
- A stored value that no longer fits counts as missing, and a required field with no value makes the
  configuration *incomplete*: the SDK refuses that Project's requests, naming the field, until someone
  fills it.
- Removed fields stay stored and are never delivered.

Say each of these consequences at Stop 1 when the change touches a published service.
