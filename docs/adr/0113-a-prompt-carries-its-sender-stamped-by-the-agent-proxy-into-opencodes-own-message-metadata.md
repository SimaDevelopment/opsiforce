# A Prompt carries its sender, stamped by the agent proxy into opencode's own message metadata

Several people can open one Project and send Prompts into the same Session, and the conversation lives in opencode inside the pod ([ADR-0038](0038-chat-is-native-opencode-through-the-runtime-proxy.md)), which has no notion of a user. Nobody could tell who sent which message.

**The agent runtime proxy writes the signed-in user into every Prompt it forwards: `metadata.opsiforce.sender = { id, name }` on the body of `POST /api/session/{id}/prompt`, taken from the edge's trusted identity headers. opencode keeps a Prompt's metadata on the user message, so the sender is stored with the conversation and comes back on every read and event. The chat shows the sender above each Prompt, the reader's own included.**

- **The proxy writes a person's sender, and strips any other.** It replaces whatever the caller put under `metadata.opsiforce` and removes it when the request carries no signed-in user or is authorised by a pod's own key, so a client cannot name someone else, or claim to be a Schedule, through the supported path. The rest of the caller's metadata passes unchanged.
- **The backend writes the sender of a Prompt the platform sends.** The backend's send capability for an Agent Schedule's Prompt writes `metadata.opsiforce.sender = { kind: 'schedule', id, name }`, the Schedule's id and name, on the prompt route it calls in the pod directly ([ADR-0036](0036-agent-session-is-the-backends-only-door-to-a-pods-opencode-port.md)), which no client reaches.
- **Name and id are stored at send time.** For a person, `id` is the identity provider's user id and `name` is the preferred username, else the email. The chat renders them with no lookup.
- **The chat labels from outside.** A platform component inside the embed reads the sender from opencode's own message store and sets attributes on the rendered user message; the avatar and the name are drawn by the chat-only stylesheet. Vendored opencode is unchanged.

## Considered options

- **The browser adds the sender in the embed's fetch adapter.** Rejected: a program that prompts through the same path would send no sender, and any client could claim any name.
- **A platform table of message id to user, filled by the observer plugin.** Rejected: the plugin sees opencode's events, which carry no identity, so the backend would have to match a proxy-side record to an inbox item by time.
- **Store only the user id and resolve the name on read.** Rejected: every chat would need a user lookup, and a removed user's messages would lose their name.

## Consequences

- The proxy reads a Prompt's whole body into memory to rewrite it, up to 96 MiB, and answers 413 above that; every other request still streams.
- A message sent before this shipped, or by a caller with no signed-in user, has no sender and shows no name.
- A slash command is sent on its own route, which takes no metadata, so the message it creates has no sender.
- Every stamped message shows its sender, the reader's own included, so a shared Session reads the same for everyone in it.
- The name is a snapshot: a later rename does not change old messages, and an exported or duplicated workspace carries the names with its conversation.
- The stamp is honest through the proxy, not tamper-proof: anything with shell access in the pod can edit opencode's database.
- An opencode bump re-checks that a Prompt's `metadata` still reaches the user message.
