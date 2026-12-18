# The fields of a Sign-in provider and of Manual

Both are filled in by a person on the platform. Use the labels below with the user.

## A Sign-in provider

An Organization admin adds one under **Settings, Sign-in providers**. It then appears by its name under **Access** in every Project of the Organization.

| Field | What goes in it |
|---|---|
| **Name** | What users see under **Access**. Unique in the Organization, up to 64 characters. |
| **Issuer or discovery URL** | The identity provider's issuer. `/.well-known/openid-configuration` is appended when missing. A provider that serves many directories needs the directory's own issuer, never a shared one. |
| **Client ID** | The id of the app registered at the identity provider, also called the application id. |
| **Client secret** | That app's secret. Stored encrypted and never shown again. The identity provider must accept it in the token request body (`client_secret_post`). |
| **Scope (optional)** | The scopes requested at sign-in, `openid` always among them. Some identity providers add a claim such as groups only when its scope is requested, and an access token forwarded to an App carries exactly these scopes. |
| **Required claim (optional)** | An ID-token claim a visitor must have to get in. Empty lets in everyone the identity provider signs in. |
| **Allowed values (optional)** | With a required claim: the values, any one of which lets a visitor in. Empty means the claim only has to exist. A visitor with none of them gets `403`. |
| **Groups claim (optional)** | The ID-token claim whose values every App receives as the visitor's groups. |
| **Sign-in parameters (optional)** | Extra `name=value` pairs, one per line, added to the address that sends a visitor to the identity provider, such as `hd=example.org` or `acr_values=urn:example:mfa`. The platform's own parameters (`redirect_uri`, `scope`, `state`, `response_mode` and the like) are refused. |
| **Stay signed in for (days)** | How long a visitor stays signed in after the session was last renewed, 0 to 90; 0 ends it when the browser closes. New providers start at 7, ones added before the setting at 0. |
| **Redirect URI** | Shown once the provider is added. The admin adds it at the identity provider to the app's allowed redirect URIs and to its allowed post-logout redirect URIs, or signing in and signing out fail. |

A claim name is a dotted path through nested claims, such as `realm_access.roles`; a name holding `:` or `/` is one claim. The claim must be in the ID token, which most identity providers do only once that is turned on for the app.

## Manual

The user fills these in the **App Auth** dialog after picking **Manual** under **Access**. They apply to that one environment.

| Field | What goes in it |
|---|---|
| **Discovery Url** | The identity provider's discovery URL. |
| **Client Id** | The id of the app registered at the identity provider. |
| **Client Secret** | That app's secret. Left blank on a later edit, the saved one is kept. |
| **Scope** | The scopes requested at sign-in. |
| **Sign-in parameters (optional)** | As for a Sign-in provider. |
| **Stay signed in for (days)** | As for a Sign-in provider; 7 for a new setup, 0 for one saved before the setting existed. |
| **Callback URLs** | Listed by the dialog, one per address that serves the App. The user adds every one to the identity provider's allowed redirect URIs; sign-in fails on an address whose callback is missing. |

## Visitors signed out after under an hour

The session renews with a refresh token at three quarters of the identity provider's token lifetime, 45 minutes for Google. Without a refresh token, visitors are sent back to sign in and requests from the App's scripts get `401`. Most identity providers give one out once **Scope** includes `offline_access`. Google needs **Sign-in parameters** `access_type=offline` and `prompt=consent`, which the dialog offers to add when the discovery URL is Google's; with them Google shows its consent screen at each new sign-in. Visitors already signed in get a refresh token at their next sign-in, and **Stay signed in for** must be above 0 for sessions to outlast the browser. If refresh tokens are present and visitors are still signed out when the first ID token expires, the identity provider is not returning a new ID token on refresh, which only its own settings can change. Google publishes no end-session endpoint, so the App's `/logout` does not sign a visitor out of a Google provider.
