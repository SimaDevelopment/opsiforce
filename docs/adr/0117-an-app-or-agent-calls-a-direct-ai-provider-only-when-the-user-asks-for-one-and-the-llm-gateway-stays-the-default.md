# An App or Agent calls a Direct AI provider only when the user asks for one, and the LLM gateway stays the default

Every AI call from a pod goes through the LLM gateway, where the Organization chooses the Model providers, sets Budgets and sees usage. Users sometimes need an AI vendor the gateway does not serve: a product with its own API, a model their company hosts, a vendor their own contract covers. An Agent told only that AI runs on the gateway refuses those tasks even when the user asks plainly.

**The gateway serves every AI call until the user asks for a Direct AI provider by name; from then on, that Direct AI provider serves the calls the user asked it for. The App or Agent builds on the vendor's own SDK or API, and the user enters its credentials in the Environment Variables, never in the chat. The Agent never picks a Direct AI provider on its own, and a model run inside the pod stays banned.**

- **The user's choice, the user's key.** Unlike the provider keys the platform keeps out of pods ([ADR-0044](0044-apps-reach-non-llm-services-through-the-backend-owned-service-gateway.md)), a Direct AI provider's key belongs to the user who asked for it and to that one Project, and they can revoke it at the vendor.
- **Credentials go through the Environment Variables editor.** The Agent adds each key with an empty value and asks the user to fill it in, so the value never appears in the chat; a Publish carries keys per environment as for any other Environment Variable.
- **The local-model ban still holds.** A Direct AI provider is reached over the network; a model the user wants run in the container is refused: it is slow on the pod's CPU, lower quality, and outside usage tracking.
- **One rule, in the Platform Skill.** Every Agent carries it, Custom Agents included, so the gateway's calling rules and the Direct AI provider rule are written there once; `llm-api` holds only the gateway recipes ([ADR-0061](0061-the-platform-harness-is-a-built-in-skill-and-an-agents-prompt-is-the-authors-body-alone.md)).

## Considered options

- **The gateway only.** Rejected: users need vendors the gateway cannot serve, and refusing left the Agent unable to do work the user asked for.
- **Only through a Custom model provider.** Rejected: it reaches only models of a Base format behind the gateway, needs an Organization admin, and many vendors users name are not model APIs.
- **Only through a Custom External Service.** Rejected: that is for outside systems an Organization connects for every Project; building one per AI vendor before a user can try it is far more than the task needs.
- **Let the Agent choose a vendor when it judges one better.** Rejected: calls would leave the Organization's Budgets and usage without anyone asking for that.

## Consequences

- A Direct AI provider's calls appear in no Budget and no usage page; the vendor bills the user's own account.
- The key sits in the pod, readable by the App's code, as any Environment Variable is.
