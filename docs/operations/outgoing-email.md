---
kind: operations
---

# Outgoing email

> Switch on the email Opsiforce sends, and read every email the local stack sends in Mailpit.

The backend sends every email through one `Mailer` in `backend/src/mail/`, which calls Mailgun's HTTP API with `mailgun.js` and owns the shared light card layout; [App User](../projects/app-user.md) invite and reset links go through it ([ADR-0099](../adr/0099-app-users-sign-in-through-an-oidc-provider-the-backend-runs-with-one-client-per-projectenvironment.md)). So do the [budget emails](../projects/out-of-budget.md#budget-emails), sent from the `budget-emails` queue, each carrying the Mailgun variable `v:notification-id` set to its `budget_notifications` row id, which finds an `unknown` one in Mailgun's event log ([ADR-0110](../adr/0110-budget-crossings-are-found-by-reading-bifrost-after-activity-and-in-an-hourly-pass-and-each-email-is-a-unique-notification-row.md)). Without `MAILGUN_API_KEY`, `MAILGUN_DOMAIN` or `MAILGUN_SENDER` the `Mailer` is disabled, the backend logs one warning at startup that no emails are sent, and every App User link is copied by hand instead and every budget email is recorded as skipped. A send answers sent (Mailgun's 2xx, with its id), rejected and worth retrying (429, a refused connection or a DNS failure), rejected for good (any other 4xx) or unknown (a 5xx, or no answer within `MAILGUN_TIMEOUT_MS`, 30 seconds by default).

## Prerequisites

- A Mailgun account with a sending domain, for any cluster that should send email.
- For local email testing, a running local stack from the [Quickstart](quickstart.md).

## Steps

1. Set the four values on the backend chart (`helm/opsiforce-backend/`): `config.mailgunApiKey` becomes `MAILGUN_API_KEY` in the backend Secret; `config.mailgunDomain`, `config.mailgunSender` (a `Name <address>` on that domain) and `config.mailgunUrl` become `MAILGUN_DOMAIN`, `MAILGUN_SENDER` and `MAILGUN_URL` in the ConfigMap. Leave `mailgunUrl` empty for Mailgun's US API; set it to `https://api.eu.mailgun.net` for an EU domain. A standalone operator sets them from their own Mailgun account in their values file.
2. On sima's clusters, `.github/workflows/opsiforce.yml` sets the domain and sender per branch, and its "Retrieve deployment secrets" step reads `mailgunKey` and `mailgunWebhookSigningKey` from the Pulumi stack the deploy targets (`$PULUMI_STACK`: `dev` from `main`, `prod` from `production-opsiforce`) in `packages/infra/pulumi/keycloak-configurator`. Before a stack's first deploy, add both to it, for example `yarn pnpify pulumi config set --secret mailgunKey <key> -s prod` from that directory.
3. Locally, Mailgun's calls go to the mail mock: `values.local.yaml` points `MAILGUN_URL` at `http://host.minikube.internal:8089`, where `scripts/mail-mock.mjs` parses each Mailgun send and forwards it to Mailpit's `POST /api/v1/send`. Say yes to local email testing in `yarn dev`, or start the `mailpit` and `mail-mock` resources from the Tilt UI.
4. Open Mailpit's inbox at `http://localhost:8025`.

## Verify

- The backend log has no "no emails are sent" warning at startup.
- Locally, invite an App User from a Project's Users tab with the email box ticked: the invite appears in Mailpit, and the `mail-mock` resource logs its subject and Mailpit id.
- With `mailpit` stopped, the same invite shows on the Users tab as an email that failed, with the link to copy.
- Locally, run a Project's chat Budget out: one `"<Project>" is out of budget` email reaches its author in Mailpit, its "Open Project Settings" button opens Project settings on the Budgets tab, and the matching `budget_notifications` row is `sent`.
- Locally, turn on a Project's warning email and run its chat Budget past the Warning threshold but not its cap: one `"<Project>" is nearly out of budget` email reaches its author in Mailpit, naming the percent used, the spend of the cap and the reset date.
