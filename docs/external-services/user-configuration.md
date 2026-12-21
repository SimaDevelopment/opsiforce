---
kind: explanation
terms: [User configuration]
---

# User configuration

> Where does a person keep their own account for a Personal External Service, and whose account does each call use?

## How it works

### Your accounts

- A [User configuration](../../GLOSSARY.md) is one `external_service_user_configs` row per service, Organization, person and lane (`environment` null, or `development` for Development's), holding that person's [User form](service-manifest.md) values. Only that person reads or writes it; nobody else, Organization admins and service managers included, has a route to anyone else's. A person in two Organizations has one in each.
- **Your accounts** (`/accounts`, in the user menu) is where a person keeps theirs, listing every Personal service Available to the Organization whose [Allowed users](../../GLOSSARY.md) include the person, each **Connected** (saved and complete), **Needs attention** (saved, a required field missing), **Reconnect required** (an `oauth` field's refresh was refused) or **Not connected** (nothing stored), with its User form; `/accounts?service=<serviceId>` scrolls to and highlights one card. A Personal service's Store page shows the same card on its Overview.
- The routes act only for the signed-in person, under `/api/external-services/accounts`: `GET` (the list), `GET <serviceId>`, `GET <serviceId>/call-log` (the Default copy's calls made with the person's account, [Call log](call-log.md)), `PUT <serviceId>/configuration`, `DELETE <serviceId>/configuration` (Remove), `POST <serviceId>/configuration/rotate`, `POST <serviceId>/configuration/hook/{retry|discard}` and the User form's calls `POST <serviceId>/{options|info|buttons}/<name>`. `GET agents` lists, for the new-Project menu, each Agent of the Organization whose behaviour-environment Profile holds Service settings for a Personal service, with each such service's account status for the person. `GET agents` leaves out services the person is not among the Allowed users of. A service that is not Personal or not Available is `404`, and a person outside its Allowed users is refused `403 not-allowed-to-use-service`, except on Remove and an `oauth` field's Remove, which reach the person's own stored account of any Personal service of the Organization, Available or not. Development's User configurations are not reachable here.
- Remove deletes the row, then sends `onUserConfigurationSaved` with `current: null`; a failure is reported in that answer only, since nothing is left to retry.
- **Your Development account** is the same card for a Personal service's Development, in the builder chat's Development configuration dialog, for each person with `can_manage_tenant_external_services`: their own Development User configuration, signed in against Development's own Service configuration's client, never listed on Your accounts. Its routes are `…/services/<id>/development/account` with the same sub-paths as Your accounts (`GET`, `PUT|DELETE configuration`, `POST configuration/rotate`, `POST configuration/hook/{retry|discard}`, `POST oauth/<field>/start`, `DELETE oauth/<field>`, `POST {options|info|buttons}/<name>`), keyed to the caller; a Shared service is `404`. Its view adds `tester` (`{userId, name}` or null): saving it, or connecting its `oauth` field, makes the saver the service's tester, whose account the Test Project's calls and the builder's probes use; `POST …/development/account/tester` ("Test with my account") makes the caller the tester without saving. The card says whose account the Test Project tests with. A switch reaches a call already held by the SDK within its 5 s.

### The account a call uses

- For a Personal service the fetch also answers the account the call uses: `owner` (`{user, name}`), `accountsLink` (`<OPSIFORCE_PUBLIC_URL>/accounts?service=<serviceId>&tenant=<Organization name>`) and `userConfiguration`, that person's [User configuration](../../GLOSSARY.md) for the service at the asking pod's lane, opened. The person is the calling Project's owner (`owner_only_user_id`) for a `call` and for a `platform` identity naming no `user`, so a chat, a Schedule and the App, which share the ProjectEnvironment's Gateway Key, all use the owner's account with the same Caller identity; a `platform` identity naming a `user` and no ProjectEnvironment (a Service-form or User-form call, a Service configuration hook) gets that person's, and so does a Project-form call, whose identity names the form it calls (`form`), so a Project form's options come from the editor's account; every other call naming a ProjectEnvironment, a Project configuration hook included, uses the owner's. Development's calls, which come only from the builder chat's Test Project, use the service's **tester** instead (`external_services.development_tester_id`), with their Development User configuration, and `accountsLink` is then the builder chat's `<OPSIFORCE_PUBLIC_URL>/store/external-services/<id>/builder?configure=development&tenant=<Organization name>`; with no tester the call is refused as having no owner. The Default copy never reads a Development User configuration, nor Development a Your accounts one.
- `userConfiguration` is `null` with `withheld` `not-connected` (no owner, or no saved account), `needs-attention` (a required field missing, listed in `missing.userForm`), `reconnect-required` (an `oauth` field's refresh was refused, below; the SDK says "whose sign-in has expired"), `owner-not-member` (no longer in the Organization) or `owner-not-allowed` (no longer among the service's Allowed users), checked on every fetch, so a removal takes effect within the SDK's 5 s; the Project stays Owner-only. The SDK refuses such a call before route code with "Reconnect your <service> account: this Project uses <owner>’s, <why>. <accountsLink>".
- `GET $SERVICE_GATEWAY_URL/configuration/users/<userId>` answers one person's User configuration of a Personal service for the asking pod's lane, for background work such as routing an Event (`service.userConfiguration(userId)`): `{owner, userConfiguration, withheld?, missing: {userForm}}`, opened and withheld by the same rules as a call's, except that a person no longer in the Organization (or never in it) gets `owner: null`, so a pod learns no outsider's name. A Shared service's pod gets `404`.

## Code

- `backend/src/external-services/configuration/account-lane.ts` — Your accounts and Your Development account, one account lane each.
- `backend/src/external-services/configuration/owner-accounts.ts` — the account a Personal service's call uses and why it is withheld.
- `backend/src/external-services/configuration/development-testers.ts` — the service's Development tester.
- `frontend/src/components/external-service/your-account-card.tsx` — the account card, with the calls made with the person's account.
- `frontend/src/pages/your-accounts.tsx` — the Your accounts page.

## Related

- [Configuration](configuration.md) — storage, sealing, saves and hooks every level shares.
- [OAuth accounts](oauth-accounts.md) — connecting an account by signing in.
- [Owner-only Project](owner-only-project.md) — the Project whose owner's account its calls use.
- [External Service Builder](external-service-builder.md) — the Test Project that calls with the tester's account.
- [Call log](call-log.md) — the calls made with a person's account.
