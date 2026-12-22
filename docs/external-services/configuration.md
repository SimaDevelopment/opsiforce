---
kind: explanation
terms: [Form, Service configuration, Available]
adrs: [0079, 0080]
---

# Configuration

> Where are an External Service's configurations stored, how are they saved, and how does the service read them?

## How it works

### Three levels

- A [Service configuration](../../GLOSSARY.md) is one `external_service_configs` row per service and owner: the platform's for a [Built-in External Service](../../GLOSSARY.md), edited by the platform operator on its Store page (`PUT /api/external-services/platform/services/<id>/configuration`, `can_manage_platform_external_services`), and the Organization's for a [Custom External Service](../../GLOSSARY.md) (`PUT …/services/<id>/configuration`, `can_manage_tenant_external_services`), which also has Development's own row that only test calls read ([External Service Builder](external-service-builder.md)).
- A [Project configuration](../../GLOSSARY.md) is one `external_service_project_configs` row per service and ProjectEnvironment, GIN-indexed on its values. It holds the [Form](../../GLOSSARY.md)'s values and the reserved key `_labels` (the label of every value picked from a callback), which service code never sees; where it is edited and what a new Project starts with is [Project configuration](project-configuration.md).
- A [User configuration](../../GLOSSARY.md) is a Personal service's third level: one `external_service_user_configs` row per service, Organization, person and lane, which only that person reads or writes ([User configuration](user-configuration.md)).
- Every `secret` is sealed with AES-256-GCM under `EXTERNAL_SERVICES_ENCRYPTION_KEY`, its associated data naming the service by its id, the owner (a Service configuration's `platform` or tenant id, plus `+development` for Development's row; a Project configuration's `environment:<projectEnvironmentId>`; a User configuration's tenant id then `user:<userId>`, plus `+development` for Development's) and the field path with item ids, so a value opens only where it was sealed ([ADR-0080](../adr/0080-built-in-vendor-settings-live-in-service-configuration-and-sealed-secrets-are-bound-to-their-place.md)). The backend refuses to boot without a well-formed key, and the Helm chart refuses to render without one.
- A service is [Available](../../GLOSSARY.md) while its callers' Service configuration validates against its Service form: until then the operator's page says "Needs setup" and no Organization sees it in the Store, the chat bar or an Agent's picker. Calls from Projects already connected are not refused for it: the SDK hands the missing keys to route code as `ctx.missingServiceFields`, and only a Project configuration missing a required field is refused as incomplete.

### Reading against a changed manifest

- Stored values are kept as saved and read against the current manifest tolerantly: a field's `was` moves an old value to its new key, a value that no longer fits counts as missing (a required one makes the configuration "Needs attention", naming each such field by its labels, such as "Numbers › Number", and the service's SDK refuse that ProjectEnvironment's calls as incomplete), and removed keys stay stored but are never delivered ([ADR-0079](../adr/0079-a-changed-service-manifest-reads-old-configurations-tolerantly-and-a-publish-writes-each-new-fields-default-into-them.md)).

### Read by the service

- A service fetches its configurations itself with its pod's Gateway Key ([ADR-0078](../adr/0078-an-external-service-fetches-its-configurations-from-the-backend-by-the-caller-identity-and-holds-them-only-in-memory.md)): `GET $SERVICE_GATEWAY_URL/configuration`, with the request's Caller identity when it asks for a caller, answers the whole Service configuration and the named ProjectEnvironment's Project configuration (or `null`, not connected) with secrets opened, the required fields missing from each, the labels stored for its picked values (`valueLabels`, which the SDK shows at `/.well-known/opsiforce` and never hands to service code), and the settings link `<OPSIFORCE_PUBLIC_URL>/projects/<projectId>?configure=<slug>&tenant=<Organization name>`, with `&environment=<projectEnvironmentId>` when the caller is not the Project's Development environment. The asking pod's key picks the Service configuration: Development's own for Development's pod. The answer carries `"keepsRecords": false` for a published copy whose records are paused ([Call log](call-log.md)), and for a Personal service the account the call uses ([User configuration](user-configuration.md#the-account-a-call-uses)).
- `GET $SERVICE_GATEWAY_URL/configuration/projects` lists every Project configuration of the copy's lane opened, the Test Project's for Development and every other one for the Default copy, each with its Project's `owner` (the Owner-only Project's owner's user id for a Personal service, `null` for a Shared one or a Project with no owner).
- The SDK keeps each answer in memory for at most 5 s, drops the kept copy when a save hook reaches it (before the service's own hook runs, declared or not), and refuses a caller as not connected or incomplete before any of the service's code runs. `onUserConfigurationSaved` drops only the kept copies whose owner is that person, and those still being fetched.
- Form calls and save hooks reach a service's pod directly at `POST /.well-known/opsiforce/{options|info|buttons|hooks}/<name>` with a `platform` Caller identity, naming the ProjectEnvironment for a Project-form call and `onProjectConfigurationSaved`, none for a Service-form call and `onServiceConfigurationSaved`, and the person (`user`) with no ProjectEnvironment for a User-form call and `onUserConfigurationSaved`. The body is `{form, values, query?, item?}` (the whole draft with stored secrets merged and opened; `item` names a list item's id) or `{previous, current}`, with no `context` and no cut to referenced items. A Project-form handler sees the saved configurations beside the draft; a Service-form handler sees the draft as its Service configuration, while `service.configuration()` stays the saved copy; a User-form handler sees the person's draft beside the saved Service configuration and no Project configuration. The SDK answers an undeclared hook `204`, so a missing hook never counts as "none", and refuses an answer holding a secret of the Service configuration as `failed`.

### Form calls

- Form calls let a form ask its service while someone edits it: `POST …/<serviceId>/{options|info|buttons}/<name>` under the chat bar's prefix, the operator's `platform/services/<id>/…` or the Organization's `services/<id>/…`, each with `{values, query?, item?}`. `values` are the unsaved values with stored secrets merged into blank secret boxes on the server; a callback inside a `list` item names the item; a Project form call carries a Caller identity for the environment being edited. Form calls time out after 10 s, never write configuration and pass the platform's answer checks ([Gate](gate.md)); an unknown name is `404 unknown-callback`.
- The renderer (`external-service-form/`) is the same for every service and level: chips, searchable and dependent pickers, "no longer found" for a stored pick a callback stopped returning, "stored · encrypted" with Replace, the one-time reveal, Rotate, `info` Copy and badges, button results, and the User picker (All users or Chosen users, searched through `external-services/users`, "Add me", "No longer in this Organization" for a stored id whose person left; never stores "me").

### Saving

- Every save of every level goes through one form save. A `list` item gets a platform id (`li_…`) on its first save and keeps it, so references and sealing places follow the item; a blank secret keeps the stored one; callback-sourced values are only shape-checked.
- A `generate` field empty on save is filled by the platform, so the form never asks for it even when it is `required`; a generated `text` field is still a box a person may type a value of their own into, and left blank it keeps the stored value. `unique: true` (on `text` only) is checked on save against every other configuration of the service, in the save's transaction under a lock per service and field: a generated collision is generated again, a typed one answers `400 invalid-configuration` "is taken", and a value the configuration already stores is never taken from it, even when another configuration holds it too. The save response's `revealed` carries each secret it generated, once; afterwards it reads `{stored: true}` and a lost value means Rotate.
- Rotate (`POST …/configuration/rotate {field, item?}`) generates a new value for one generated field, reveals a secret once and counts as a save. A built-in's new manifest that declares `generate` on a field stored configurations left empty is filled at boot, without a hook.
- After-save hooks run after the commit: `onServiceConfigurationSaved`, `onProjectConfigurationSaved` and `onUserConfigurationSaved`, each with `{previous, current}` opened, 10 s plus 5 s of grace. A failure never rolls the save back: the response carries `hookFailure` ("Saved, but … [Discard] [Retry]"), `previous` stays the last version the service acknowledged (`null` for a Project configuration stored while it still "Needs attention", whose hook never ran; a goodbye with `current: null` at a Project or environment removal skips any configuration that is missing a required field, while a Disconnect sends it to every configuration that was saved), kept on the configuration itself with any secret moved by a `was` rename sealed again at its new key, and `POST …/configuration/hook/retry` (Development's: `…/development/configuration/hook/retry`) runs it again, while `POST …/configuration/hook/discard` (Development's: `…/development/configuration/hook/discard`) forgets the pending hook without calling the service, under the same permission as a retry. Form saves, Rotate, a Copy from Production into Development, a Publish carry, the cascade below and a service's Delete (`current: null`) all fire hooks.

## Edge cases

- When the Agent page lists the choices of an Agent's Service settings, its Project-form `options` call names no ProjectEnvironment, carries an empty stored configuration and the handler sees `projectConfiguration` `null` (SDK 2.2; a custom service built on an older SDK refuses it, which the platform words as needing the upgrade). Saving those settings asks Allowed users and canAccessProject for the editor the same way, with no ProjectEnvironment, about the form's defaults overlaid with the settings; a refusal is `403 configuration-not-allowed` ([ADR-0111](../adr/0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)).
- When a hook fails or times out, the values stay saved and the page offers Retry until a hook answers, or Discard to stop waiting for the service to apply that save.
- When a typed value of a `unique` field is already held by another configuration, the save answers `400 invalid-configuration` and stores nothing.
- When the callers' Service configuration is saved without a `list` item, every Project configuration's reference to it is stripped in the same transaction, logged, that Project configuration's hook fired and a notice left that its dialog shows once.
- When a deployment upgrades past SDK 1, migration `0081_sdk-1-removed` drops the `operations` and `receive` keys from every stored Project configuration, turns an Agent's `public-api` Service settings into the five Public API settings ([Public API built-in](public-api.md)), and clears every other Service settings (Agent) still holding them, so those Agents' new Projects start from the form's defaults until an editor sets them again.

## Code

- `backend/src/external-services/configuration/` — the three stores, the form save shared by every level (`level-saves.ts`), generated values, Rotate, hooks, the cascade, tolerant reads, Available and the configuration fetch.
- `backend/src/external-services/http/` — the operator and Organization routes and the service pod's configuration fetch.
- `backend/src/external-services/gate/form-calls.ts` — the form calls of every level.
- `backend/src/sealing/secret-sealer.ts` — the place-bound sealing.
- `frontend/src/components/external-service-form/` — the one renderer every Form goes through.

## Related

- [Project configuration](project-configuration.md) — the chat bar, Disconnect and what a new Project starts with.
- [User configuration](user-configuration.md) — Your accounts and the account a Personal service's call uses.
- [OAuth accounts](oauth-accounts.md) — Connect, refresh and Remove of an `oauth` field.
- [Service manifest](service-manifest.md) — the field catalog the Forms are written in.
- [Gate](gate.md) — the form calls and hooks that carry configurations to a service.
- [Permissions](../organization/permissions.md) — who edits which level.
