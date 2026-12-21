# An Agent's Web search goes through a backend key proxy, and no search credential reaches a pod

OpenCode's `websearch` tool asks a search provider registered in the pod, and the provider Opsiforce chose called the vendor straight from the pod with one vendor key baked into the agent image. Every Organization's Agents spent against that one key: the platform could not tell which Organization or Project spent it, could not stop any of them, and any Agent could read the key.

**An Opsiforce plugin in the pod registers the only search provider, which sends the query, and nothing else, to a backend endpoint authenticated by the pod's Gateway Key. The backend resolves the Organization, Project and environment from that key, checks the Web search Rate limits and Allowances, makes the search with the vendor credential only it holds, or without one when none is configured, records the attempt, and returns the results in OpenCode's shape or a refusal the Agent reads as the tool's error. The vendor credential is a backend secret; it is in no agent image, no pod and no build argument, and OpenCode's built-in search providers are switched off.**

- **The call shape is the same as OpenCode's own provider for the vendor.** The backend asks the vendor exactly what OpenCode's built-in provider asks and reads the answer the same way, so an Agent's results do not change with the move.
- **A narrow endpoint, not a passthrough.** The endpoint accepts a query and answers results; it never forwards an arbitrary request to the vendor. That is what lets the backend count and refuse each search, and a leaked Gateway Key reaches nothing of the vendor's beyond searching.
- **Working without a credential is the same path.** Where no vendor credential is configured, as on a developer's machine, the backend makes the vendor's keyless call itself, so a local Agent exercises the real endpoint and its limits.
- **A separate plugin.** Search is on an Agent's turn path, so it is its own plugin and never part of the observer ([ADR-0093](0093-opsiforce-extends-opencode-through-plugins-baked-into-the-agent-image-one-per-risk-class.md)).

## Considered options

- **Keep the vendor key in the agent image.** Rejected: one key for every Organization, readable by every Agent, with nothing per Project to count or stop.
- **Make Web search a Built-in External Service, reached through the Gate.** Rejected: an External Service is something an Organization sees, connects and gives its Agents through a Service skill, while search is OpenCode's own tool that no one configures; it would add the Gate's hop and a running service for one query, and its Usage is for display only, so the limits would still be new.
- **A blind key-injecting proxy in front of the vendor.** Rejected: to count or refuse a search it would have to parse the vendor's traffic, and any Gateway Key holder could call any of the vendor's endpoints.
- **A per-Organization vendor key in each pod.** Rejected: the vendor would see each Organization but not each Project, there would be no Rate limit across Organizations, and the key would still sit where an Agent can read it.
- **The model's own hosted search.** Rejected: OpenCode's agent loop never asks a model to search for itself, and it costs more per search than the vendor.

## Consequences

- Web search depends on the backend being up; a search during a backend restart fails with a plain error and the Agent carries on.
- A pod on an agent image from before this change searches with the baked key, unmetered, until its environment's Agent Update lands. That update copies the plugin into the workspace together with the config that switches the built-in providers off, so the pod, still on its older image, then searches through the backend, metered, though the baked key stays readable in its environment. The change ships with a migration that recreates each Development pod once it is idle, published environments and Custom Agent Projects take the new image at their next recreate, and the vendor key is rotated once no pod runs an older image.
- The backend, not OpenCode, now decides which vendor answers a search; changing vendor or the kind of search asked for is a backend change that no pod notices.
