# The platform runs OAuth 2 for External Services and refreshes tokens in one transaction; services only read them

Shared and Personal External Services both need a Connect button that signs in at the outside system: an Organization account in a Service configuration, a person's own in a User configuration. Many providers issue a new refresh token on every refresh and invalidate the old one. A service never writes configuration: it reads what the platform stores ([ADR-0078](0078-an-external-service-fetches-its-configurations-from-the-backend-by-the-caller-identity-and-holds-them-only-in-memory.md)).

**An `oauth` field in a Service form or a User form declares the provider's authorize and token addresses, scopes and the client credentials it takes from the Service configuration; the backend runs the authorization, the code exchange and every refresh, and the service reads a current access token from the configuration it fetches.** Concretely:

- **Connect is the backend's.** It mints a state bound to the Organization, the service, the configuration it fills (the Organization's or one person's) and the field, single-use, expiring in ten minutes, with a PKCE verifier; the provider returns to one platform callback address, and the backend exchanges the code and seals the tokens, their expiry, the scopes granted and the account they name together at that place ([ADR-0080](0080-built-in-vendor-settings-live-in-service-configuration-and-sealed-secrets-are-bound-to-their-place.md)).
- **Refresh happens where tokens are stored.** Handing a configuration to a service refreshes a token near its expiry, or every connected one when the service reports that the provider rejected its token, under a lock on its row, saving the new tokens before answering, the way Linked accounts refresh theirs ([ADR-0018](0018-linked-account-traffic-goes-through-a-stateless-in-cluster-proxy.md)). A refresh the provider refuses for good marks the account "Reconnect required".
- **The lane's client.** Development's Service configuration may name its own client, and tokens work only with the client that issued them, so Development's configurations are connected separately.
- **Anything else is a `secret`.** A provider whose sign-in is not OAuth 2 is configured by pasting a token into a `secret` field.

We chose the platform because the alternative needs it anyway: a service-run flow still needs the platform's callback, a one-time grant to write tokens and a lease against concurrent refreshes. And only an exchange and a save in one transaction survive token rotation: with a refresh in the service, a write-back lost to a backend restart leaves the platform holding a refresh token the provider has already invalidated, and the account dies at the next pod start.

## Considered options

- **Each service runs its own OAuth flow, writing tokens back through single-use grants and refreshing under a platform lease.** Rejected: services would write configuration for the first time, every service would carry OAuth code, and a lost write-back disconnects the account.
- **A service-run flow alongside the platform's, for unusual providers.** Not adopted now: no provider in view needs it, and a `secret` field covers one until it does.

## Consequences

- The External Service Builder writes no OAuth code; a service reads `accessToken` like any other value and, when the provider rejects it, asks for a refresh once.
- The backend is on a token's path only when it nears expiry or the provider rejects it, as configurations are already fetched rather than carried.
- A provider with non-standard OAuth 2 needs a new option on the `oauth` field before it can use Connect.
