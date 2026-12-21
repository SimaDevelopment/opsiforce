---
kind: operations
---

# Roll out Web search

> Move a deployment's Agent searches onto the backend with the vendor key in the backend's secret, then retire the key the old agent images carried.

An Agent's [Web search](../../GLOSSARY.md) goes through the backend, which alone holds the vendor key or searches keylessly without one; an agent image from before this change carries the key baked in and searches straight from the pod, unmetered, until its environment's Agent Update lays the search plugin and the config that loads it, and holds the key until its pod is recreated ([ADR-0124](../adr/0124-an-agents-web-search-goes-through-a-backend-key-proxy-and-no-search-credential-reaches-a-pod.md), [Web search](../agent-system/web-search.md)).

## Prerequisites

- The backend and agent images built from the commit that brings Web search, with the agent image at the tag in `agent-config/agent-image-version.json`. The agent packages' versions in `agent-config/agents.json` and `agent-config/private/agents.json` are bumped and each ships the empty `requiresPodRecreate` migration `20261220_web_search_through_backend`.
- Migrations `0112_meters` to `0115_meter-answered-cost` unapplied on the target database; the backend runs them on start.
- `kubectl` access to the deployment's namespace, written `$NS` below.
- The deployment's backend values, set by the backend `helm upgrade` in `.github/workflows/opsiforce.yml` and `.github/workflows/opsiforce-azure.yml`:

  | Helm value | Environment variable | What it is |
  |---|---|---|
  | `config.exaApiKey` | `EXA_API_KEY`, in `opsiforce-backend-secret` | The vendor key, from the `EXA_API_KEY` GitHub secret; empty means keyless search |
  | `config.webSearchPricePer1000Usd` | `WEB_SEARCH_PRICE_PER_1000_USD`, in the backend ConfigMap | The price each search is recorded at; unset means $7 per 1,000 |

## Steps

1. Put the vendor key into the backend secret of each deployment before its new backend ships. For a deployment the workflows deploy, make the `EXA_API_KEY` GitHub secret available to the workflow, at repository level or in the deployment's GitHub environment; the backend `helm upgrade` passes it as `--set-string config.exaApiKey`. For a deployment installed by hand, add `--set-string config.exaApiKey=<key>` to its backend `helm upgrade`. Leave it out only where keyless search is wanted.
2. Deploy as usual ([Deployment](deployment.md)): the agent image is pushed before the backend that names it. The backend applies the migrations, and its boot sweep brings every environment's workspace to the new config and Platform Skill: every environment searches through the backend once its update lands, Development pods are recreated once idle, and published environments and Custom Agent Projects keep their older image until their next recreate ([Agent Updates](../agent-system/agent-updates.md)).
3. Confirm the key reached the backend: `kubectl -n $NS get secret opsiforce-backend-secret -o jsonpath='{.data.EXA_API_KEY}' | base64 -d | wc -c` prints more than 0 where a key is meant to be set, and 0 where search is meant to be keyless.
4. On a deployment with no key, including a local stack, confirm search works keyless: ask an Agent of any Project to search the web for something current, then check the newest row, `select outcome, keyed, result_count from meter_events order by occurred_at desc limit 1;`, reads `ok`, `false` and a count above 0.
5. Rotate the vendor key once no pod runs an image from before this change. Wait until `kubectl -n $NS get pods -l app=opsiforce-agent -o custom-columns='POD:.metadata.name,IMAGE:.spec.containers[0].image'` lists only agent images built from this change or later, on every deployment the old key served; a published environment that has not been recreated still holds the old image. Then create a new key in the vendor's dashboard, replace the `EXA_API_KEY` GitHub secret (or the hand-set value), redeploy the backend of every deployment, and revoke the old key at the vendor. Rotating never needs an agent image rebuild.

## Roll back

Roll back forward: ship a release that reverts this change, never a redeploy of the previous images. Once an environment's Agent Update has landed, its workspace's `.opencode/opencode.json` loads the search plugin from the workspace and sends searches to the backend's `/api/gateway/agent/websearch`; a pod on an older image keeps that config, because an Agent Update only runs for a newer Agent version, and an older backend has no such route, so its searches fail.

1. Revert the Web search commit on `main` and bump `agent-config/agent-image-version.json` and every Agent package's `version` in `agent-config/agents.json` and `agent-config/private/agents.json` above the versions this change shipped. The reverted agent image carries the vendor key again; keep the `EXA_API_KEY` GitHub secret, which the reverted agent image build reads again.
2. Deploy the revert as usual ([Deployment](deployment.md)). The reverted backend's boot sweep runs every environment's Agent Update, which writes back the image's config: it loads no workspace plugin, so the `.opencode/opsiforce-plugins/` folder this change laid stays in each workspace, unused. Between the backend starting and an environment's update landing, that environment's searches fail with a plain error and its Agent carries on without them.
3. Recreate every agent pod still on an image from this change. The update reloads files in place, so a published environment's or Custom Agent Project's pod keeps its keyless image and, on a deployment with a key, searches only within the vendor's keyless allowance. List them with `kubectl -n $NS get pods -l app=opsiforce-agent -o custom-columns='POD:.metadata.name,IMAGE:.spec.containers[0].image'`, and delete each pod whose image is from this change at a quiet moment (`kubectl -n $NS delete pod <pod>`); the backend brings it back on the reverted image. Rollback is done when that list shows no image from this change, in a recreated pod `kubectl -n $NS exec <pod> -c opencode -- sh -c 'printf %s "$EXA_API_KEY" | wc -c'` prints more than 0 where a key is set and 0 where search is keyless, without printing the key, and an Agent's search there answers.
4. Leave the meter tables in place: migrations `0112` to `0115` only add tables and columns, and the reverted backend ignores them.

## Verify

- An Agent's search answers on each deployment, and `select outcome, keyed from meter_events order by occurred_at desc limit 5;` shows `ok` with `keyed` true where a key is set.
- No agent pod holds the key: `kubectl -n $NS exec <pod> -c opencode -- printenv EXA_API_KEY` prints nothing and exits non-zero.
- The Billing page's Web search section shows the month's searches for the Project that searched, and its Project's Web search Allowance row in Project settings shows the same count.
- A Project's Allowance set in Project settings to one more than its month's searches lets its next search through and emails its creator that it is Out of allowance, and the search after that fails with "Out of allowance: this Project's Web search Allowance of N searches a month is used up." followed by its reset date.
- After the rotation, the vendor's dashboard shows no use of the old key.
