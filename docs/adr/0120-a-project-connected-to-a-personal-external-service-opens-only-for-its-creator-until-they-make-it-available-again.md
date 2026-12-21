# A Project connected to a Personal External Service opens only for its creator until they make it available again

People want to connect their own accounts, such as tl;dv recordings of projects under NDA or a personal Trello, without the rest of the Organization reaching that data. A Project's chats, files, database and App share one workspace and one pod, so anything a person's account returns is readable by everyone who can open the Project. A runtime call names only its ProjectEnvironment, never a person, and Schedules, Events and Apps have none ([ADR-0111](0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)).

**A Project becomes an Owner-only Project, stored on the Project, when its creator first connects a Personal External Service to it, and only its creator's explicit "make available again" turns it back. Every call of a Personal service uses the owner's User configuration, which the backend adds to the configuration the service fetches.** Concretely:

- **Creator only.** Only the person who created the Project may connect a Personal service to it, after their own User configuration is complete; the first such connection warns how many people lose access. Anyone else is told to Duplicate the Project.
- **Enforced at the Project's door.** The Project access check lets in the owner alone, in every environment and through every way in, Organization admins included. Its App calls with the owner's account for every visitor, so whatever its App Auth says it opens only in the preview, for the owner alone: the preview is the one App address behind the platform's sign-in, and the App's own address and its Custom domains, where nothing proves who the visitor is, open for no one.
- **Never opened by accident.** Disconnecting, a service being disabled or deleted, and the owner's account expiring, being removed, or the owner leaving Allowed users or the Organization all leave it Owner-only. Making it available again is offered only while no Personal service is connected in any environment, and warns that the Project's chats, files and App data, including what came from personal accounts, become visible. An Organization admin may delete an Owner-only Project but not open, unlock or take it over.
- **The owner's credential stops with the owner.** The backend withholds the User configuration while its owner is not an Organization member or not among the service's Allowed users, and the service refuses calls with a reconnect message; Schedules and Events included. The service's own code can also read, by a person's id, the User configuration of anyone among its Allowed users who has connected an account, so an inbound event reaches the right account; whoever changes that code can therefore reach those accounts.
- **The data carries the lock.** A Duplicate, Import or Export of an Owner-only Project is Owner-only to whoever makes the copy, though its Personal connections are not copied. A Publish keeps the owner. A User configuration is never copied.
- **New Projects.** An Agent whose Service settings include a Personal service creates Owner-only Projects. A Personal service may not connect every new Project.
- **Every service that exists is Shared.** The Service mode is chosen only when a service is created; Built-in services and every Custom service made before Personal existed are Shared, and their manifests, their copies of the SDK, their configurations and what reaches them on a call stay as they are, so nothing needs rebuilding or republishing. A service built on an older SDK can only be Shared.
- **Exempt: a service's Builder chat and Test Project**, which only its service managers open and who can already read every secret of the service ([ADR-0078](0078-an-external-service-fetches-its-configurations-from-the-backend-by-the-caller-identity-and-holds-them-only-in-memory.md)); they use the tester's own User configuration for Development.

We chose one owner per Project because it keeps the Caller identity free of people: whose account a call uses follows from the Project, for a Schedule or a webhook as for a chat.

## Considered options

- **Each person's own account per run, in a shared Project.** Rejected: what Bob's account returns lands in a chat Alice reads, and Schedules, Events and Apps have no person to choose.
- **A shared Project bound to one person's account.** Rejected: everyone in the Project acts as that person.
- **Personal services only in the Personal Workspace.** Rejected: an Organization may switch Personal Workspaces off, and the privacy would depend on where the Project sits rather than on what it holds.
- **The first person to connect becomes the owner.** Rejected: anyone who can open a Project could take it from its creator and everyone else, and two people connecting at once need a race resolved.
- **Owner-only worked out from whether a Personal service is connected.** Rejected: a service manager's Disconnect, disabling or deleting the service would open other people's Projects, and every future action would need its own guard.
- **Disconnecting the last Personal service unlocks the Project.** Rejected: the history keeps what the account returned, so exposure must be a decision, not a side effect.
- **Let the owner in at the App's own address and Custom domains.** Not adopted now: no platform sign-in stands in front of them, so the identity a request names there is whatever the visitor sends.
- **A creator may make any Project Owner-only.** Not adopted now: hiding a team's Project from the team is what moving a shared Project into a Personal Workspace is refused for.

## Consequences

- A Project used by a team stops opening for the team the moment its creator connects a Personal service; the warning names how many people that is.
- An Owner-only Project whose owner left stays unopenable until an admin deletes it.
- An Owner-only Project's App cannot be shared or used at its own address or a Custom domain, even by its owner, until the Project is made available again.
- What a Personal service returned stays in an Owner-only Project's history after its connections are gone, so making it available again is the one moment that data reaches others.
