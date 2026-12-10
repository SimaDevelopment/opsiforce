---
kind: explanation
terms: [App Auth Skill]
---

# App Auth Skill

> What does an Agent know and read about the platform's built-in sign-in, and what does it leave to the user?

## How it works

- The [App Auth Skill](../../GLOSSARY.md) is the [Built-in Skill](../../GLOSSARY.md) named `app-auth`. When a user asks for login, accounts, roles or single sign-on, the Agent proposes [App Auth](../../GLOSSARY.md) first, and builds a sign-in of its own once the user says they want that instead.
- The [Platform Skill](platform-skill.md) keeps the headers a signed-in visitor's requests carry and names App Auth among the capabilities an author can add, so an Agent that does not carry `app-auth` still proposes the built-in sign-in and says the skill can be added.
- An Agent reads and never writes. With its [Gateway Key](../../GLOSSARY.md) it asks the backend how its own [ProjectEnvironment](../../GLOSSARY.md) signs visitors in: the [Auth mode](../../GLOSSARY.md), the [Sign-in provider](../../GLOSSARY.md) in use by name, whether [Token forwarding](../../GLOSSARY.md) is on, the bypass paths, and the Project's [App User](../../GLOSSARY.md) role names.
- The same answer lists every Sign-in provider of the Organization by name, scopes and groups claim, and says whether a required claim restricts who signs in. No client ID, client secret, discovery URL or required claim is ever in it.
- The skill gives the user the steps to follow in the App Auth dialog, on the Users tab, under Settings, Sign-in providers, and in the Domains dialog for a [Custom domain](../../GLOSSARY.md)'s own sign-in callback, with every field of a Sign-in provider and of `manual` in a reference file it reads on demand.
- It asks the user to check the sign-in in the App's own tab, since the preview is served without App Auth ([Request Flows](../runtime/request-flows.md)).
- It ships in the shared pool to every package that builds Apps. The [Skill & Agent Builder](../../GLOSSARY.md) and the [External Service Builder](../../GLOSSARY.md) leave it out, and a Custom Agent carries it once its author adds it.

## Edge cases

- When the Kubernetes Middleware of a protected environment cannot be read, the whole read fails and the skill has the Agent ask the user what the App Auth dialog shows.
- When a Project belongs to no Organization, the read lists no Sign-in providers.

## Code

- `agent-config/skills/app-auth/` — the skill and its field reference.
- `backend/src/project/app-sign-in-setup.service.ts` — what an Agent reads about its environment's sign-in.
- `agent-config/package-skills.json` — the packages that leave the skill out.

## Related

- [Environments](../projects/environments.md) — App Auth per environment and how publish seeds it.
- [Sign-in provider](../organization/sign-in-provider.md) — registering a provider and what an App receives from it.
- [App User](../projects/app-user.md) — the accounts and roles a Project keeps.
- [Token forwarding](../projects/token-forwarding.md) — what an App receives with the visitor's access token.
- [Platform Skill](platform-skill.md) — the header contract every Agent carries.
