# An incoming email address is chosen per environment, and its local part is unique across every receiving domain

People want incoming email addresses they can say out loud (`orders@…`), deployments receive on more than one Mailgun domain, and one deployment hosts many Organizations whose addresses must never reach each other's Projects.

**The configurer may type the address's local part and pick one of the deployment's receiving domains; the local part is unique across the whole deployment, whatever the domain, and mail is routed by local part alone.** Concretely:

- **One uniqueness, everywhere.** The local part stays the platform's `unique` generated field, so a taken one is refused across every Project configuration of the service, in every Organization. Two environments can never hold `orders`, even on different domains.
- **Routing ignores the domain.** The webhook delivers a recipient to the configuration holding its local part. An address keeps receiving after its domain stops being picked or offered, for as long as Mailgun still forwards that domain.
- **The deployment decides which names are reserved.** The service carries a list of common role names (`info`, `support`, `legal` and the like), reserved until the operator turns it off in the Service configuration, plus a list of the operator's own, both compared without dots, hyphens and underscores; the service's canAccessProject refuses a reserved or malformed local part and a domain the deployment does not receive on, only when a person writes it ([ADR-0111](0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)).
- **A default domain keeps today's behaviour.** The existing receiving domain is the default; a Project that picks none, including every Project connected by default, gets its address there.

We chose a deployment-wide local part because it needs no new uniqueness rule in the platform and keeps every address issued on an earlier domain working.

## Considered options

- **A local part unique per domain.** Rejected: the platform's `unique` compares one field, so pairs would need a new composite rule, and routing would have to trust the recipient's domain, breaking addresses issued on an earlier domain.
- **Only a fixed reserved list in the service's code.** Rejected: which names matter depends on the deployment's domains and customers.
- **One editable list prefilled with the role names.** Rejected: a form saves a cleared text field as unset, so an operator could never reserve nothing; an off toggle is kept.
- **Asking canAccessProject at the Project's door too.** Rejected: reserving a name later would lock out the Project that already holds it.

## Consequences

- A local part taken on one domain is taken on all of them, so a deployment with many domains has fewer short names to give out.
- An environment holding a local part the deployment reserves later keeps receiving at it, but its next save is refused until the address is changed.
