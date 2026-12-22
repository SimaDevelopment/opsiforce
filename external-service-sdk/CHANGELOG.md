# Changelog

Minor versions only add optional things; a service written for `2.0.0` runs on every `2.x`. A change that breaks the wire or the manifest is a new `sdk` major.

## 2.7.0

- A manifest may say `"mode": "personal"`: each person connects their own account rather than the Organization connecting one for everyone. A Personal manifest needs a `userForm`, the form each person fills once with their own account, which takes the Project form's field types except `users`; `check` refuses a `userForm` without `"mode": "personal"`, a Personal manifest without one, and a Personal manifest with `"connectedByDefault": true`. A manifest without `mode` is Shared, as every manifest written before 2.7.0 is, and validates unchanged. The platform reads the mode a service was created in and refuses a Publish whose manifest says otherwise.
- A Personal service's routes read the Project owner's User configuration as `ctx.userConfiguration` (and upstreams as `configurations.userConfiguration`); the SDK refuses a call whose owner's account is missing, incomplete or withheld before any route, *not connected* with "Reconnect your <service> account: …" and the owner's Your accounts link. Project-form and User-form handlers get the editor's own as `ctx.userConfiguration`. `onUserConfigurationSaved` drops only the kept configurations of that person's Projects. The Call log's new `owner` column records whose account each call used (records schema 3; an older file gains the column when the SDK opens it). `testService(…, { userConfiguration })` supplies one in a test; without it a Personal service's calls are refused.
- Each entry of `service.projectConfigurations()` carries `owner`, the user id of its Project's owner (`null` for a Shared service), and `service.userConfiguration(userId)` reads one person's User configuration, secrets as `Secret` objects, or `null` while it is withheld, kept 5 s and dropped on that person's `onUserConfigurationSaved`. A webhook routes an Event to the Projects of the account it is about, and background work acts with that account. `testService(…, { userConfigurations: { <userId>: values } })` supplies them in a test; a listed entry without `owner` reads `null`.
- An `oauth` field in the Service form or a User form signs in at the provider: it names the Service-form fields holding the authorize and token addresses and the client, with `scopes`, `authorizeParams`, `tokenAuth` and `accountLabel`; `check` refuses it in the Project form or in a list. The platform runs the sign-in and every refresh, and code reads `{ accessToken, expiresAt, scopes, accountLabel }` (`OAuthConnection`, the token a `Secret`). A connection whose refresh the provider refused for good is *reconnect required*: a Personal call with it is refused "Reconnect your <service> account: … whose sign-in has expired", and a Service-form one is left out and listed missing.
- `ctx.refreshConnections()` asks the platform to refresh a call's connections when the upstream rejected a token (`…/configuration?force_refresh=true`), puts the new tokens in `ctx` and in later forwards and lookups of the request, and resolves `false` when the provider refused for good. Background work asks the same with `service.configuration({ refresh: true })` and `service.userConfiguration(userId, { refresh: true })`. `testService(…, { refreshed: { serviceConfiguration?, userConfiguration? } })` answers a refresh in a test.
- A `platform` Caller identity of a form call names the Form it is for as `form` (`ctx.caller.form`); a `call` identity naming one is refused like one naming a `user`.

## 2.6.0

- The platform can pause a copy's records: while the configuration fetch answers `"keepsRecords": false`, the service answers its callers as before and writes neither Call log rows nor Usage counts, and it writes them again within five seconds of the platform leaving the field out. Service code needs no change.

## 2.5.0

- `GET /.well-known/opsiforce` names what a Project picked: each field of `configuration` carries `valueLabels`, `{ value: label }` for each value picked from options whose label is known (a list field's keyed by item field first), so a calling Agent reads "the account `support@…`" beside the item's id. A static option is named by its label, an item of the Service configuration by its `labelKey` value, and an option an `options` handler listed by the label stored when it was picked, which the configuration fetch now answers as `valueLabels`. Service code needs no change; `testService(…, { valueLabels })` supplies the stored labels in a test.

## 2.4.0

- An `info` template placeholder may name alternatives, `{{a|b}}`: it shows the first one that is not blank, so a Project-form pick can fall back to a Service configuration value (`{{domain|serviceConfiguration.receivingDomain}}`). `check` checks each alternative like a variable of its own; the line is blank only when every alternative of a placeholder is.

## 2.3.0

- A User picker: `"type": "users"` in the Service form, at the top or inside `list` items, never in the Project form (`check` refuses it there, naming the field). Its value is `{ "mode": "all" }` or `{ "mode": "selected", "userIds": [<platform user id>…] }`, typed `UserSelection` in `service.types.ts`. `pickerIncludes(value, user)` says whether a value includes a person: `all` includes anyone, `selected` the listed ids, a missing or malformed value or no person no one.
- A `platform` Caller identity may name the person behind it, `user` (an id only); `options`, `info`, `buttons` and `hooks` read it as `ctx.user`, `null` when no person is named. A `call` identity naming a person is refused *unidentified*.
- `canAccessProject(projectConfiguration, ctx)`, optional: may this user open a Project with this Project configuration? `ctx` has `user`, `serviceConfiguration`, `missingServiceFields`, `caller`, `allow()` and `notAllowed({ setting?, message })` (at most 300 characters). It answers the platform at `POST /.well-known/opsiforce/access`, before the not-connected and incomplete guards; with no handler the answer is allowed, and a throw, a timeout (5 s) or any other answer fails closed. The answer gets a Call log row (route `access`).
- `testService(…).canAccessProject({ user, projectConfiguration, serviceConfiguration? })` asks it in a test, and `testService(…, { user })` names that person on every form call and hook.

## 2.2.0

- A Project-form `options` handler also answers with no ProjectEnvironment: the platform asks it for choices on an Agent's Service settings, outside any Project. Its `ctx.caller` names no Project and `ctx.projectConfiguration` is `null`; list what the Service configuration reaches. Project-form `info` and `buttons` calls still need a ProjectEnvironment.
- `/forms` and `/platform` export `labelsKey` and the `ValueLabels` type, and `/platform` the platform's own `_labels` check, `isWellFormedLabels` with `wellFormedLabelsRule`. `serviceSettingsFormOf` keeps target fields and drops only the fields each Project gets for itself (secrets, generated values and lists holding them), and `isTargetField` marks only targets, no longer secrets or generated values.

## 2.1.0

- `"connectedByDefault": true` in the manifest connects every new Project to the service while it is Available: the Project starts with a Project configuration made from the Project form's defaults and generated values, as if a person had saved it.

## 2.0.1

- A caller that hangs up during a streamed upload no longer crashes the service: the upload to the upstream is cancelled and every other request keeps being answered.

## 2.0.0

SDK 2 is the only SDK in this package: a service is a transparent proxy with a policy. Its wire is [WIRE-CONTRACT.md](WIRE-CONTRACT.md). A service written for `1.x` does not run on `2.x` and has no upgrade path; its builder rebuilds it on SDK 2.

- The manifest (`"sdk": 2`): identity, `inbound`, both forms and `events` (a title and a description each); `operations`, `bounds` and `$defs` are refused with "SDK 2 has no Operations; enforce this in your Service policy".
- `defineService`, `route`, `upstream`, `allowAll`: ordered Service routes (first match wins, none = not supported) that proxy to an upstream, are handled by the service or refuse; every route names its `allowedBy` settings (`[]` when none).
- Checks fail closed; unsafe paths are refused and every other path is forwarded byte for byte; the caller's credentials are stripped before the upstream's own are added; bodies and answers stream untouched unless a check or `through` reads them.
- A Caller identity is required on every request; refusals carry `Opsiforce-Outcome` / `Opsiforce-Setting`, with one `refusal()` override, the secret-in-answer refusal for `handle` routes and `GET /.well-known/opsiforce`.
- Both configurations are fetched from `$SERVICE_GATEWAY_URL/configuration` (and `service.projectConfigurations()` from `…/configuration/projects`) with the pod's key, kept in memory for at most 5 s; *not connected* and an *incomplete* Project configuration are refused before any route, and the missing Service-form fields are `ctx.missingServiceFields`.
- `options`, `info`, `buttons` and `hooks` answer the platform's form calls and save hooks at `/.well-known/opsiforce/{options|info|buttons|hooks}/<name>`; `webhook` answers the Webhook address at `/.well-known/opsiforce/webhook/**` and `service.deliver()` hands Events to `$SERVICE_GATEWAY_URL/events`.
- `data/service-records.db`: one Call log row per identified request (pruned after 30 days; a webhook row's reason says what it delivered, or the status the handler refused it with) and the Usage counters (`requests`, `not_allowed`, `failed`, `events` and up to 20 declared ones via `ctx.count` / `service.count`).
- Every failure the SDK answers itself reads in plain words with the service's `displayName` ("… couldn't do this. Try again; …", "… couldn't reach its upstream system. …", "…'s answer was blocked because it contained a stored secret.", "This form is out of date. …"); what failed is only in the Call log reason. `check` warns about a value field with no `label`.
- `ctx.state.update` is atomic per key.
- `serve` and `dev` never time a request out, keep idle connections 75 s and take `service.webhookUrl` from `$SERVICE_WEBHOOK_URL`.
- `testService(service, { … })` runs the real in-memory server; `external-service-cli check | types | dev | serve | report`.
- Removed with SDK 1: Operations, `defineHandlers`, `ctx.bounds`, `ctx.file`, `ctx.platformApi`, `ctx.log`, `ServiceError`, `rateLimited`, `upstreamUnauthorized`, `problem`, `@opsiforce/external-service-sdk/openapi`, `generate --from-openapi`, the `/_service/*` wire and `GET /_service/health`, and the `--built-in` flag.

## 1.0.0

- The Service manifest v1 (`"sdk": 1`): field catalog, Service and Project forms, Operations with kinds and input schemas, named bounds, Events.
- `defineHandlers` with Operations, options, info, buttons, save hooks and `inbound`.
- `ctx`: `serviceConfiguration` with `Secret`s, `projectConfiguration`, `bounds`, `state`, `caller`, `callId`, `webhookUrl`, `signal`, `log`, `file()`.
- `ServiceError`, `rateLimited`, `upstreamUnauthorized`.
- The `/_service/*` HTTP server with `GET /_service/health`.
- The test kit `@opsiforce/external-service-sdk/testing`.
- `external-service-cli check | types | generate --from-openapi | dev | serve | report`.
- `openApiRouteRequest` and `@opsiforce/external-service-sdk/openapi` (`writeServiceFromOpenApi`), for a service that wraps an existing OpenAPI.
- `ctx.platformApi` for Built-in External Services only.
- `GET /_service/health` answers the full `sdkVersion` beside the `sdk` major.
- `ctx.caller.via` is any string: `agent`, `app` and `form` today, so a later platform value never fails a 1.x service.
- The test kit hands handlers only the referenced Service configuration list items and withholds an answer that echoes a sent secret (`502 secret-in-response`), as the Gate does.
- The tarball pins `zod` and `ajv` exactly and is reproducible; `/forms` and `/platform` are platform-only and not in its exports.
