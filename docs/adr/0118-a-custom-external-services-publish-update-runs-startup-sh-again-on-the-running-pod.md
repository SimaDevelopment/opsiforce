# A Custom External Service's Publish update runs startup.sh again on the running pod

A Publish update ends by deleting the target's pod and creating it again on the new tree. For a Custom External Service the target is usually the Default environment, which every caller reaches and which never sleeps, so each Publish, an SDK upgrade included, took the service away for a whole pod start: scheduling, the init container, OpenCode, then the service's own install and start.

**A Publish update of a Custom External Service whose pod is running on the current agent image asks the pod's control process to run `startup.sh` again (`POST /rerun-startup`) and keeps the pod. `startup.sh` installs the dependencies and starts the service on the new tree, so the service is away for an install and one process start. The pod then reports its App state afresh and the Publish waits for that report, so it finishes only once the service answers on the new tree. Every other case recreates the pod as before: a first Publish, a Publish with data or a backup, a pod that is down, being deleted or on an older image, and a control process that refuses or finds no `startup.sh` running.**

## Considered Options

- **Restart only the service's process (`POST /restart-app`).** Rejected: `startup.sh` installs once, before it starts the service, so the new code would run against the dependencies of the old tree, the vendored SDK among them.
- **Install while the old process still serves, then restart it.** A shorter gap, but the backend has no way to run a command in a pod, and the install would have to be told apart per stack. Running `startup.sh` again uses what the pod already does on every start.
- **Start a second pod on the new tree and move callers over.** No gap at all, but a pod is named after its ProjectEnvironment and two pods would write the same `ctx.state` and records files in one workspace.
- **The same for every Project's Publish.** Not taken: an App's Publish also has to pick up pod settings a running pod cannot change, and nothing asked for it.

## Consequences

- A pod on an older agent image has no `/rerun-startup`, so its next Publish recreates it and brings the image with it; the Publish after that keeps the pod.
- A `startup.sh` that fails on the new tree fails the Publish as an App that never becomes ready does, and the rollback recreates the pod on the previous commit.
- The pod keeps its settings across such a Publish. A change to them reaches it at its next recreate.
