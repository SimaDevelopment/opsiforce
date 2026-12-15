import { describe, expect, it } from 'vitest';
import type { ServiceDefaultEnvironments } from '../../src/external-services/publishing/service-default-environments';
import type { StartupRerun } from '../../src/pod/startup-rerun';
import { AppReadinessService } from '../../src/project/app-readiness.service';
import type { ProjectEventsService } from '../../src/project/project-events.service';
import { RunningPodDeploy } from '../../src/publish/running-pod-deploy';

const ENVIRONMENT = 'env-1';
const PROJECT = 'project-1';
const WAIT_MS = 50;
const UPDATE = { projectId: PROJECT, projectEnvironmentId: ENVIRONMENT, isFirstPublish: false };

function deployOn(pod: { reruns: boolean; buildsService?: boolean }) {
  const readiness = new AppReadinessService({ publish: async () => undefined } as unknown as ProjectEventsService);
  readiness.markServing(ENVIRONMENT, PROJECT);
  const asked: string[] = [];
  const deploy = new RunningPodDeploy(
    { buildsService: async () => pod.buildsService ?? true } as unknown as ServiceDefaultEnvironments,
    {
      on: async (_environmentId: string, rerun: string) => {
        asked.push(rerun);
        return pod.reruns;
      },
    } as unknown as StartupRerun,
    readiness
  );
  return { deploy, readiness, asked };
}

describe("A Publish update deploying on the target's running pod", () => {
  it("keeps a service's pod and is ready only on the serving report of the rerun it asked for", async () => {
    const { deploy, readiness, asked } = deployOn({ reruns: true });

    expect(await deploy.startedOn(UPDATE)).toBe(true);
    readiness.markServing(ENVIRONMENT, PROJECT);
    expect(await readiness.awaitReady(ENVIRONMENT, WAIT_MS)).toBe(false);

    readiness.markServing(ENVIRONMENT, PROJECT, asked[0]);
    expect(await readiness.awaitReady(ENVIRONMENT, WAIT_MS)).toBe(true);
  });

  it("leaves the deploy to a recreated pod when the pod refuses, and that pod's plain serving report is enough", async () => {
    const { deploy, readiness } = deployOn({ reruns: false });

    expect(await deploy.startedOn(UPDATE)).toBe(false);
    readiness.markServing(ENVIRONMENT, PROJECT);

    expect(await readiness.awaitReady(ENVIRONMENT, WAIT_MS)).toBe(true);
  });

  it.each([
    ['a first Publish', { ...UPDATE, isFirstPublish: true }, true],
    ['a Project that builds no service', UPDATE, false],
  ])('never asks the pod on %s', async (_case, target, buildsService) => {
    const { deploy, asked } = deployOn({ reruns: true, buildsService });

    expect(await deploy.startedOn(target)).toBe(false);
    expect(asked).toEqual([]);
  });
});
