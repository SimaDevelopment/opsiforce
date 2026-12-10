---
name: app-auth
description: App Auth, the platform's built-in sign-in for Apps. Load it before you plan or build login or single sign-on, user accounts, roles or per-user permissions, or calls to another system's API as the signed-in visitor.
---

# App Auth — the platform's built-in sign-in

The platform puts a sign-in in front of an App: a visitor signs in before a request reaches the App, and every request then carries who they are as request headers. The App holds no login page, passwords, sessions or client secret.

The user, or an admin of their Organization, sets App Auth up on the platform. You read the setup, tell the user where to click, and build the App to match.

## Offer it first; the user decides

When the user asks for anything in this skill's description:

1. Read the setup (§Read the setup).
2. Tell the user in two or three plain sentences which Access option fits their request, by the name they will see (§The Access options), and what turning it on takes.
3. Ask whether to use it, and wait for their answer before writing any sign-in code.

On yes, guide them through the setup (§Guide the user) and build on the headers (§Build on the headers).

When they want something else — their own login page, a library, an identity provider wired into the App's code — build what they ask. Say once, in one sentence, what the App then owns (the accounts, the passwords or client secret, the sessions), and leave it there.

## Read the setup

```bash
curl -s "$SERVICE_GATEWAY_URL/app/sign-in" \
  -H "Authorization: Bearer $SERVICE_GATEWAY_API_KEY"
```

It answers for the environment you run in:

| Field | What it holds |
|---|---|
| `mode` | `public` (no sign-in), `app_users`, `provider` or `manual` |
| `signInProvider` | the name of the Sign-in provider this environment uses, when `mode` is `provider` |
| `forwardsAccessToken` | whether the visitor's access token reaches the App (§Acting as the visitor) |
| `bypassAuthPaths` | path prefixes that skip sign-in |
| `appUserRoles` | the role names the user defined for App Users in this Project |
| `signInProviders` | every Sign-in provider the Organization registered: `name`, `scope` (the scopes it signs in with), `groupsClaim` (set when it passes the visitor's groups to Apps) and `restrictsWhoSignsIn` (true when only some of the identity provider's people get in) |

When the read fails, ask the user what the App Auth dialog shows.

A published environment has its own setup. It starts as a copy of Development's at the first Publish and changes on its own after that, so a read in a Development chat describes Development only.

## The Access options

The App Auth dialog shows these under **Access**. Use these names with the user.

- **Public** — no sign-in. Anyone with the link reaches the App.
- **App Users** — accounts the user keeps in this Project: an email and a password per person, invited from the Project's **Users** tab, with roles the user defines there. Fits a known list of people who share no company sign-in, and any App that needs roles without an identity provider. Nothing to register anywhere.
- **A Sign-in provider, shown by its name** — the Organization's own identity provider, registered once by an Organization admin under **Settings, Sign-in providers**. Fits "sign in with our company account". The user only picks it and never handles its secret. On the platform's own addresses every App using the same provider shares one sign-in, so a visitor signed in to one is signed in to all; a Custom domain signs its visitors in separately.
- **Manual** — the user types their own identity provider client for this one environment. Fits a provider the Organization has not registered; a Sign-in provider is the better choice whenever one fits.

When the user names an identity provider, look for it in `signInProviders` by name and propose that option. When nothing there fits, the choices are an Organization admin registering it or the user choosing **Manual**: Read references/provider-fields.md for every field of both and tell the user what to fill in.

## Guide the user

Give the steps as a short numbered list with the exact names below.

1. Open the environment switcher in the bar at the top of the Project. It shows the current environment's name and opens **Environments**.
2. On the environment's row, open its menu and choose **Auth**. The **App Auth** dialog opens.
3. Under **Access**, pick the option.
4. Only when the App must call an API as the visitor: tick **Forward the signed-in user's access token to this app's backend** (§Acting as the visitor).
5. Only when some paths must stay open without sign-in, such as a webhook another system calls: add them under **Bypass Auth Paths**. A path there matches every URL that starts with it.
6. Save.
7. Only when the environment has a Custom domain and **Access** is a Sign-in provider or **Manual**: choose **Domains** in the same row menu. Every domain that serves the App shows a sign-in callback there, and whoever manages the identity provider registers each one as an allowed redirect URI. Sign-in on a domain fails until its callback is registered.

The menu shows **Auth** only to someone allowed to manage a Project's sign-in; anyone else asks an Organization admin.

For **App Users**, saving opens the **Users** tab next to Chat, where the user invites people and defines roles on its **Roles** view. Give them the role names your code checks, spelled exactly.

When the user says it is done, read the setup again. The setup is complete when the read shows the option you proposed, and for App Users every role name your code checks.

## What the App receives

The header names and the rules for trusting them are in the `platform` skill (§Signed-in visitors). Read that table before writing code that reads a header. What each option sends:

- **App Users**: the visitor's stable id and email, their name and their role names.
- **A Sign-in provider**: the stable id and email, the username, and the visitor's groups when the provider's `groupsClaim` is set. Without it the groups arrive empty, so permissions by group first need an Organization admin to set the groups claim on the provider.
- **Manual**: the stable id and email only.
- Token forwarding adds the visitor's access token and ids to either of the last two.

## Build on the headers

- **Decide who the visitor is, and what they may do, on the App's server** from the headers of each request. Hiding a control in the interface is a convenience on top.
- **Key the App's own data on the stable id.** An email can change.
- **Absent headers mean a signed-out visitor**: the preview, and any path under **Bypass Auth Paths**.
- **While the setup reads `public`, anyone can send these headers.** Tell the user the App is open until they turn sign-in on.
- **Sign-out is a link.** With **App Users**, send the visitor to `/oidc/logout`. With a Sign-in provider or **Manual**, send them to `/logout`; an identity provider with no sign-out of its own leaves the visitor signed in there.
- **With App Users, a change reaches a signed-in visitor within about five minutes**: a new role, a disabled account, a new email.
- **Work the platform itself calls** (a schedule, an External Service's Event) arrives from inside the platform and needs no bypass path.

## Acting as the visitor

When the App must read or change something in another system as the person using it — their files, mail or calendar in the system their company signs in with — the platform hands the App that visitor's own access token. The App then needs no client secret, consent screen or token storage of its own.

It works with a Sign-in provider or **Manual**, not with **App Users**, and takes three things:

1. **The scopes.** The token carries only what the provider's `scope` lists. Compare that with what the API needs. A missing scope is added by an Organization admin on the Sign-in provider (with **Manual**, by the user in the dialog), and allowed for that client at the identity provider.
2. **The checkbox**, step 4 of §Guide the user. It cannot be combined with **Bypass Auth Paths**.
3. **Every visitor signs in again** after either change, so their token carries the new scopes.

Write the calls once `forwardsAccessToken` reads true. The `platform` skill (§Signed-in visitors) says how the App handles the token.

## Test it outside the preview

The preview beside the chat is served without sign-in, whatever the setup says, so it shows the App's signed-out state.

- **The real sign-in is checked by the user, in the App's own tab**: the **Open app in a new tab** button above the preview, or the link `app-url` prints. Ask them to open it, sign in, and tell you what they see. A second person, or a private window, checks another role. A Custom domain is an address of its own to sign in on.
- **Your code is checked before that** by sending the headers yourself to the App on `localhost`:

  ```bash
  curl -s "http://localhost:$APP_PORT/<a route that reads the visitor>" \
    -H 'X-Oidc-Subject: test-visitor' \
    -H 'X-Oidc-Email: visitor@example-org.com' \
    -H 'X-Oidc-Roles: ["editor"]'
  ```

- **What a real signed-in request carried** is in the request log, read as the `platform` skill shows (§Signed-in visitors).

A sign-in feature is done once the user has signed in through the new tab and confirmed what they see. Until then, tell them that check is theirs.
