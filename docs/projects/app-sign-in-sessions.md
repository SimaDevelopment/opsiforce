---
kind: explanation
---

# App sign-in sessions

> How long does a visitor signed in to an App through a Sign-in provider or Manual App Auth stay signed in, and what ends it?

## How it works

### Asking for a session that lasts

- A [Sign-in provider](../../GLOSSARY.md) and `manual` [App Auth](../../GLOSSARY.md) take optional sign-in parameters, up to ten `name=value` pairs entered one per line, which the gate adds to the request that sends a visitor to the identity provider, through the plugin's `AuthorizationParams`. A value may hold spaces, as a list of `acr_values` does.
- The parameters the platform sets itself, `response_type`, `response_mode`, `client_id`, `redirect_uri`, `state`, `scope`, `resource`, `nonce` and the PKCE parameters, are refused; `response_mode` because the callback reads the answer from the query string only.
- A session outlives its first tokens only with a refresh token. Most identity providers give one out once the scope includes `offline_access`; Google needs the sign-in parameters `access_type=offline` and `prompt=consent`, the second because Google gives one only when the visitor consents, and both dialogs offer to add them when the discovery URL is Google's.

### Renewal

- The plugin checks two clocks on every request: it renews the session with the refresh token once three quarters of the token lifetime the identity provider reported at sign-in (`expires_in`) has passed, and it refuses an ID token past its own expiry. A session without a refresh token ends at whichever comes first, which for Google, whose tokens both last an hour, is after 45 minutes: pages go back through the identity provider and requests from App scripts get 401.
- A renewal keeps the session only when the identity provider answers with a new ID token too. One that returns only a new access token leaves the first ID token in place, and the visitor is signed out once it expires, refresh token or not.

### Lifetime

- The session lifetime, 0 to 90 days, is the session cookie's max age. The plugin writes the cookie again at every renewal, so the days count from the last renewal, not the last visit: a visit before the renewal point leaves the clock alone, a visitor who keeps coming back stays signed in, and 0 makes it a browser session.
- A new Sign-in provider or `manual` setup starts at 7 days; ones saved before the setting existed keep 0, the browser sessions their Apps already had, until an admin or owner changes it. A `manual` save that leaves either setting out keeps the stored one. App Users sessions stay browser sessions ([App User](app-user.md)).
- The browser alone enforces the lifetime: the gate never checks a session's age, so a shorter lifetime reaches a visitor already signed in at their next renewal, when the cookie is written again, and a copied cookie works until its tokens can no longer be renewed.

### Signing out

- An App's `/logout` hands the visitor to the identity provider's end-session endpoint, which clears the session on the way back. A Sign-in provider's session is shared on the apps domain, so signing out of one App there signs the visitor out of every App that uses the provider; a Custom domain holds its own session, which a sign-out elsewhere leaves in place ([Sign-in provider](../organization/sign-in-provider.md)).

## Edge cases

- When the identity provider publishes no end-session endpoint, as Google does, `/logout` does not sign the visitor out, and the session lasts until its lifetime runs out or the browser drops the cookie; a provider for shared computers sets the lifetime to 0.
- When a visitor adds a sign-in parameter to an App's address, such as `?prompt=none`, the plugin sends their value instead of the configured one for that sign-in, which gives them nothing they could not do by editing the identity provider's address on the way, so a rule that must hold, such as a stronger sign-in, belongs in the required claim, which the gate checks on every request.
- When an admin adds sign-in parameters that bring refresh tokens, visitors already signed in keep their session without one until it next ends; their next sign-in carries the parameters.
- When Google signs a visitor in with `prompt=consent`, it shows its consent screen at every sign-in, which with refresh tokens happens only once the lifetime has run out or the visitor's cookie is gone.
- When an identity provider hands out a new refresh token at every renewal and makes the old one unusable, two requests that reach the renewal point together each try the old one, and the one that fails can send the visitor back to sign in; the pinned plugin does not share a renewal between requests.
- When the identity provider revokes the refresh token, such as after the account is disabled or its password changes, the next renewal fails and the visitor is sent to sign in, whatever the lifetime.

## Code

- `backend/src/project/authorization-params.ts` — the rules for sign-in parameters.
- `backend/src/project/session-lifetime.ts` — the lifetime's range, default and cookie max age.
- `buildMiddleware` and `withStoredManualSettings` in `backend/src/project/project-auth.service.ts` — the plugin's `AuthorizationParams` and `SessionCookie`, and the stored values a `manual` save keeps.
- `frontend/src/components/project-auth/sign-in-parameters-field.tsx` and `session-lifetime-field.tsx` — the two fields both dialogs share.

## Related

- [Sign-in provider](../organization/sign-in-provider.md) — registering the provider these settings belong to.
- [Environments](environments.md) — App Auth per environment, `manual` included.
- [App User](app-user.md) — the Project's own accounts, whose sessions this page leaves alone.
