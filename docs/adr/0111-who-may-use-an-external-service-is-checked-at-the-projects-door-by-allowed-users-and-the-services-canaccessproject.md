# Who may use an External Service is checked at the Project's door, by Allowed users and the service's canAccessProject

Whoever can see a Project in a Workspace would otherwise use every External Service connected to it, with the access its Project configuration was given. Organizations want one shared service, configured once with one set of credentials, to give different people different access: some may only read a repository, others may also open pull requests; some may reach the Development Makara environment, fewer the production one. A runtime call never names the person who caused it: its Caller identity names the calling ProjectEnvironment, and the agent, its Schedules and its App all call as that ProjectEnvironment.

**A person's access is checked when they open a Project, not on each call: the Project access check lets a person open a Project only if, for every External Service connected in any of its environments, they are among the service's Allowed users and the service's canAccessProject says yes.** Concretely:

- **The platform's list comes first and cannot be overridden.** Allowed users is kept by the platform, outside the service's forms, edited by the Organization's service managers for Custom and Built-in services alike, and starts at all. Someone outside it cannot connect the service, and cannot open a Project that has it connected. The service is asked only after it passes.
- **The service decides what its own settings mean.** A Service form may hold User pickers, several of them, also inside list items, but never a Project form, so the people configuring a Project cannot choose who is allowed. canAccessProject reads only the person, the Service configuration and that Project's configurations; it never asks the outside system. A service without one lets through everyone Allowed users lets through.
- **The same question guards every write.** Saving a Project configuration, a Publish carrying one, a Project Duplicate or Import, and setting an Agent's Service settings each ask canAccessProject for the person doing it, about the values written, so nobody configures a Project they could not open. Creating a Project from an Agent whose Service settings the creator would fail is refused; a service that connects every new Project is skipped for a creator it would refuse.
- **A Built-in External Service is asked only on writes.** Its canAccessProject checks the values a person writes, such as an incoming email address the deployment reserves, and the Project's door never asks it, so a rule its operator tightens later never locks anyone out of a Project that already holds a value it would now refuse.
- **The whole Project, everywhere it is reached.** Failing for one environment blocks the Project, since its chat and files are shared across environments. The backend's Project access and the proxy's check before the agent hold it, for Organization admins too and for an agent acting as its Project's creator through the Public API; the sidebar only shows what it already knows. A blocked Project stays listed, greyed like a disabled one once the refusal is known, and opening it shows the service's reason and none of its content.
- **A person's own account makes the Project theirs.** A service that reaches its outside system through each person's own account is a Personal External Service, and a Project its creator connects one to becomes an Owner-only Project: the door lets in its owner alone, who then answers the service questions like anyone else, and asks no service about anyone else ([ADR-0120](0120-a-project-connected-to-a-personal-external-service-opens-only-for-its-creator-until-they-make-it-available-again.md)).
- **A service that cannot answer blocks.** A timeout or a crash reads "couldn't check access, retry", never yes.
- **Runtime calls do not change.** A Project's agent, Schedules and App call as before, and the service's Service policy still decides each request from the Project configuration. Disconnect stays the way to stop a Project's calls.
- **Exempt: a service's own Builder chat and Test Project**, which only its service managers open and which use Development's configuration.

We chose the door because it needs no person in the Caller identity of runtime calls, which have none for Schedules, Events and Apps. We chose a pure check because its answer changes only when a configuration, a list or a membership changes, so the platform can keep it instead of waking a service pod on every Project open. Asking the same question on every write is what makes the dropdown filtering a convenience rather than the boundary: a value sent by hand is refused the same way.

## Considered options

- **Carry the person into every call.** Rejected: Schedules, Events and an App's visitors have no person, and every service would have to decide whose access applies to calls nobody started.
- **Let canAccessProject ask the outside system.** Rejected: every Project open would wait on it and its answer could not be kept.
- **A User picker in the Project form.** Rejected: the person asking for access would also choose who has it.
- **Let a blocked person disconnect the service that blocks them.** Rejected: a blocked person changes nothing in the Project; the service's managers disconnect it from its Connected Projects, and anyone who can still open the Project can change its configuration.
- **Treat a failing service as yes.** Rejected: a broken service would open every Project it restricts.

## Consequences

- A person removed from Allowed users, or given less access, loses Projects that others configured with more, including their history; nothing about their past access is kept.
- Someone who passes the check can see what the Project did with access they lack, such as history from before its access was lowered.
- An open chat may keep streaming until it reconnects after the person loses access; new requests are refused within the proxy's short decision cache.
