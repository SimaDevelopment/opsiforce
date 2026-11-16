---
kind: operations
---

# Local orchestration

> Operate the long-lived processes the Quickstart leaves running: the network tunnel, Tilt, and the static identity that signs you in.

Everything that runs continuously locally is a Tilt resource, in-cluster workloads and host-side processes alike, and the ingress runs in static auth mode with a fixed identity and no identity provider ([ADR-0050](../adr/0050-local-development-runs-on-tilt-with-a-static-identity-and-no-identity-provider.md), [Request Flows](../runtime/request-flows.md)).

## Prerequisites

- `yarn dev` has run at least once ([Quickstart](quickstart.md)).
- minikube runs the containerd runtime, as production does. A cluster created with another runtime still works, and `yarn dev` and Tilt warn until it is recreated (`yarn dev --reset`, or `minikube delete` in the monorepo).

## Steps

1. The tunnel. `minikube tunnel` routes localhost `:443` to the cluster's Traefik load balancer so `https://opsiforce.localtest.me` resolves. The Quickstart primes `sudo` once, launches the tunnel detached with its log at `~/.opsiforce/logs/tunnel.log`, detects an already-running tunnel on re-run, and stops it on `yarn dev --reset`.
2. Tilt. Open `https://tilt.opsiforce.localtest.me` (or `http://localhost:10350`) for per-process logs, status and a restart button per service; Tilt orders resources by dependency (the proxy waits on the backend and the runtime proxies). In-cluster resources are the backend, the five runtime proxies, the `opsiforce-proxy` ingress in static mode, the document converter and the linked-account proxy, whose images Tilt builds with the host's Docker, loads into minikube's containerd runtime without a registry push, and deploys with the Helm charts; the backend and Bifrost reach the linked-account proxy by its Service name. Host-side resources are the Vite dev server, data-store port-forwards, and local email testing, off by default: Mailpit and the mail mock that forwards the backend's Mailgun sends to it ([Outgoing email](outgoing-email.md)); the cluster reaches them over `host.minikube.internal`.
3. The static identity. In static mode the `opsiforce-proxy` nginx drops the oauth2-proxy sidecar and injects a fixed identity on backend-bound requests: a `test` user, the `local` tenant, and every permission except `can_manage_users`, which needs the User Management that static mode does not run. Tilt reads them from the backend's `PERMISSIONS` when it loads, and again whenever that file changes ([ADR-0096](../adr/0096-the-frontend-and-the-static-identity-derive-their-permissions-from-the-backends-list.md)). The backend treats those headers as authoritative and auto-provisions the tenant, the user and its Development and Production Environments on the first request; `OIDC_PLUGIN_SECRET` must be non-empty in the local values for the backend to boot and to apply App Auth middleware.
4. Service hosts and App addresses from pods. `*.opsiforce.localtest.me` resolves to loopback inside a pod, so the infra step adds CoreDNS rewrites sending `opsiforce.localtest.me`, `*.external-services.opsiforce.localtest.me` and `*.apps.opsiforce.localtest.me` to Traefik's Service, and applies the `opsiforce-local-ca` ConfigMap (the host's system roots plus the mkcert CA); in the monorepo, `yarn dev-opsiforce` applies it on every start. The backend's `podCaBundleConfigMap` mounts it into every Project pod and points `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO`, `NODE_EXTRA_CA_CERTS` and `REQUESTS_CA_BUNDLE` at it; the backend's `podBrowserIgnoresHttpsErrors` also sets `AGENT_BROWSER_IGNORE_HTTPS_ERRORS=1` in pods, so `agent-browser` accepts the local certificate ([ADR-0106](../adr/0106-agent-pods-reach-only-the-platform-services-they-call-and-the-internet-and-only-platform-roles-reach-them.md)). The infra step re-runs whenever `scripts/steps/infra.mjs` or `helm/local-infra/` changes.
5. Certificates for any host. The infra step also runs `scripts/install-cert-manager.sh`: it installs cert-manager and the `opsiforce-local-ca` ClusterIssuer, whose Secret in the `cert-manager` namespace holds the mkcert root CA (`mkcert -CAROOT`). A `Certificate` naming that issuer is signed for whatever host it lists, and the browser trusts it like the `*.opsiforce.localtest.me` wildcard. In the monorepo, `yarn dev-opsiforce` runs the script on every start.

## Verify

- `https://opsiforce.localtest.me` opens in the `local` organization with full admin access and no login screen.
- The Tilt UI shows the core services healthy, and a day-two `yarn dev` fast-paths to a healthy stack.
- `kubectl get clusterissuer opsiforce-local-ca` shows `READY True`.
