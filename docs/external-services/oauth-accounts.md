---
kind: explanation
adrs: [0121]
---

# OAuth accounts

> How does the platform sign an `oauth` field in to its provider, keep its tokens fresh and forget them?

## How it works

### Connecting

- An `oauth` field (SDK 2.7) is an account the platform signs in to with OAuth 2: Connect sends the person to the provider and the platform stores the tokens it returns ([ADR-0121](../adr/0121-the-platform-runs-oauth-2-for-external-services-and-refreshes-tokens-in-one-transaction-services-only-read-them.md)). It sits in a Service form (the Organization's account) or a User form (each person's), never in a Project form or a list item. `authorizeUrl`, `tokenUrl`, `clientId` and the optional `clientSecret` name `text` or `secret` fields of the Service form, whose values (an `https` address, or `http` on `localhost`) the sign-in uses, so each lane signs in with its own client; `scopes` lists the scopes asked for, `authorizeParams` adds query parameters to the authorize address, `tokenAuth` sends the client in the token request's body (`body`, the default) or as HTTP Basic (`basic`), and `accountLabel: {pointer, userinfoUrl?}` reads the account's name from the token answer, or from the answer of the Service form field `userinfoUrl` names called with the access token, at a JSON pointer. It takes `required` but no `default`. Service code reads it as `{accessToken, expiresAt, scopes, accountLabel}`, `accessToken` a `Secret`; `external-service-cli types` types it `OAuthConnection`.
- An `oauth` field ([Service manifest](service-manifest.md)) shows **Connect**, or **Connected as `<account>`** (**Reconnect required** once a refresh was refused) with Reconnect and Sign out; a User form's card badge reads the same. Connect is `POST <prefix>/oauth/<field>/start {returnTo?}` under the form's own routes: `accounts/<serviceId>` for the person, `services/<id>/configuration`, `services/<id>/development/configuration` or `services/<id>/development/account` (the caller's Development User configuration, returning to the builder chat) for those with `can_manage_tenant_external_services`. Built-ins' operator form has no Connect.
- Start reads the client from the Service configuration of the lane being connected (a client id missing is `409 oauth-client-missing`), stores a state in `external_service_oauth_states` (its SHA-256 as the id; Organization, service, lane, level, the person whose User configuration it fills, who started it, the field, the PKCE verifier sealed, the return address, expiring after ten minutes, expired ones swept at the next start) and answers the provider's authorize address with `state`, an S256 `code_challenge` and `redirect_uri` `<OPSIFORCE_PUBLIC_URL>/api/external-services/oauth/callback`, which is the address a provider's client registers.
- The callback (`GET /api/external-services/oauth/callback`) deletes the state in the transaction that writes the tokens, so a state works once. It stores nothing and returns with `oauth=failed&oauthReason=<reason>` when the state is unknown or already used (`state-unknown`, back to `/accounts`), expired (`state-expired`), was started by another person or in another Organization (`wrong-person`), the provider answered an error (`denied`), the service is no longer Available or allowed to that person (`unavailable`), or the code exchange failed (`exchange-failed`). Otherwise it exchanges the code with the verifier, stores `{sealed}` at the field, the access token, refresh token, expiry, scopes granted and account label sealed together at the field's place (views open it for the account label), runs the level's save hook after the commit and returns to the address the form asked for (a path inside the product; anything else falls back to the card) with `oauth=connected`. The page toasts the outcome.
- A form save never writes an `oauth` field: the stored connection is kept whatever is submitted, a required one that is not connected yet doesn't block saving the rest (it stays in `missing`), and the Publish review never asks for one. Sign out (`DELETE <prefix>/oauth/<field>`) clears the field's tokens without calling the provider and runs the save hook. Copy from Production into Development leaves connections behind, since tokens work only with the client that issued them.

### Refreshing

- Only the configuration fetch refreshes ([ADR-0121](../adr/0121-the-platform-runs-oauth-2-for-external-services-and-refreshes-tokens-in-one-transaction-services-only-read-them.md)): before answering, it refreshes each `oauth` field of the Service configuration and of the account's User configuration whose access token expires within five minutes, or every connected one when the service asks `GET …/configuration?force_refresh=true` because the provider rejected its token (route code's `ctx.refreshConnections()`, background work's `service.configuration({ refresh: true })` and `service.userConfiguration(userId, { refresh: true })`). A token with no refresh token is never refreshed; once it has expired (or is forced) it counts as refused.
- The refresh runs under `SELECT … FOR UPDATE` on the configuration's row and re-checks the expiry once it holds the lock, so fetches arriving together cause one refresh; the new tokens (a refresh token the provider rotated, or the old one when it sent none) are sealed and saved before the answer, and no save hook runs. The client comes from the Service configuration as at Connect.
- The provider answering `invalid_grant` marks the field `{sealed, reconnectRequired: true}` and changes nothing else. The fetch then withholds the account (`reconnect-required`), or, for a Service-form field, leaves it out of `serviceConfiguration` and lists it in `missing.serviceForm`; Your accounts, the Service form and the chat bar show **Reconnect required** until a Connect replaces the field. A provider that can't be reached or answers anything else leaves the stored tokens, hands over the current access token and tries again at the next fetch.
- Outbound calls to the provider's token and userinfo addresses accept only `https` (or loopback `http`) and time out after 10 s. They connect only to public addresses: a host that resolves to loopback, a private range (`10/8`, `172.16/12`, `192.168/16`, `100.64/10`, IPv6 unique-local), link-local (`169.254/16`, cloud metadata, `fe80::/10`) or `0/8` is refused as `exchange-failed` when the connection opens, redirects included, so a service manager can't aim the backend at what [ADR-0106](../adr/0106-agent-pods-reach-only-the-platform-services-they-call-and-the-internet-and-only-platform-roles-reach-them.md) keeps service pods from. `OAUTH_PROVIDERS_MAY_BE_INTERNAL=true` lifts this for tests and local providers.

## Code

- `backend/src/external-services/oauth/` — Connect and refresh: the states, the provider calls, the callback and the refresh under lock.
- `backend/src/external-services/configuration/configuration-values.ts` — the sealed connection and its masked view.
- `frontend/src/components/external-service-form/oauth-field.tsx` — Connect, Reconnect and Sign out on a form.

## Related

- [Service manifest](service-manifest.md) — the other field types and the SDK that reads a connection.
- [Configuration](configuration.md) — the Service configuration that holds the client and an Organization's account.
- [User configuration](user-configuration.md) — a person's own account.
