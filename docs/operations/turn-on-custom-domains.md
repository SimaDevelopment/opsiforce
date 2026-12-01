---
kind: operations
---

# Turn on Custom domains

> Give a dev or prod deployment the cluster issuer Custom domains need, name it in the backend values, and prove issuance with a real domain.

A deployment offers [Custom domains](../../GLOSSARY.md) once its backend's `config.customDomainsClusterIssuer` names a cert-manager cluster issuer, and each domain's certificate comes from that issuer over HTTP-01 after Check passes ([ADR-0103](../adr/0103-custom-domain-certificates-come-from-cert-manager-one-per-domain-requested-only-after-check-passes.md), [Domain routing](../projects/domain-routing.md)).

The Pulumi program defines two issuers in `packages/infra/pulumi/general-infra/cert-manager-issuers.ts`. Use `letsencrypt-http01` for trusted certificates and `letsencrypt-http01-staging` to debug issuance with Let's Encrypt's test CA. Both use the `traefik` ingress class.

## Prerequisites

- Set `STACK` to the target `general-infra` Pulumi stack and `NS` to the application's namespace. Select the matching Kubernetes context.
- Confirm cert-manager is running with `kubectl -n cert-manager get deploy cert-manager`.
- Confirm the user adding the domain has the `can_manage_custom_domains` permission. [Add a permission](add-a-permission.md)
- Choose a subdomain you control for the issuance test.

## Rollout

1. From `packages/infra/pulumi/general-infra`, run `pulumi preview -s "$STACK"`. Review the planned changes, then apply them with `pulumi up -s "$STACK"`.
2. Run `kubectl get clusterissuer letsencrypt-http01 letsencrypt-http01-staging`. Wait for both issuers to show `READY True` before enabling custom domains in the backend.
3. Set the following values under `config` in the backend Helm deployment. Replace the example hostname with the deployment's own platform domain. For multiple domains, use a comma-separated list. Each entry reserves the hostname and all its subdomains.

   ```yaml
   customDomainsClusterIssuer: "letsencrypt-http01"
   customDomainsRefused: "platform.example.com"
   ```

4. Deploy the backend and the matching `opsiforce` infrastructure chart. Its namespace Role lets the backend manage Certificates and get and delete Secrets. [Deployment](deployment.md)
5. Add the test subdomain to an App and point its CNAME to the App's Default address. Keep Domains open or press Check until the status reaches Connected. [Test Custom domains locally](test-custom-domains-locally.md)

For repeated issuance tests, use `letsencrypt-http01-staging` to conserve production rate limits. The staging CA issues certificates browsers do not trust. After switching back to the production issuer, remove and re-add the test domain so it requests a new certificate.

## Verify

- `kubectl get clusterissuer letsencrypt-http01 letsencrypt-http01-staging` shows both `READY True`.
- `GET /api/tenants/config` answers `customDomainsEnabled: true`, and the App pane's toolbar shows the globe button.
- A domain reaches Connected and opens in the browser with no warning, and `kubectl -n $NS get certificates -o wide` shows its Certificate `READY True` with issuer `letsencrypt-http01`.
- Use `kubectl -n "$NS" get deploy -o name` to find the backend deployment. `kubectl -n "$NS" logs <backend> | grep -i "custom domain"` shows no warning for it.
