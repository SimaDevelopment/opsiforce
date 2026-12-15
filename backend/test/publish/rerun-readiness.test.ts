import { describe, expect, it } from 'vitest';
import { AppReadinessService } from '../../src/project/app-readiness.service';
import type { ProjectEventsService } from '../../src/project/project-events.service';

const ENVIRONMENT = 'env-1';
const PROJECT = 'project-1';
const WAIT_MS = 50;

function readinessOfServingEnvironment(): AppReadinessService {
  const readiness = new AppReadinessService({ publish: async () => undefined } as unknown as ProjectEventsService);
  readiness.markServing(ENVIRONMENT, PROJECT);
  return readiness;
}

describe("A Publish waiting for a startup rerun's serving report", () => {
  it('is ready when the report of that rerun arrived before the wait began', async () => {
    const readiness = readinessOfServingEnvironment();
    readiness.awaitRerun(ENVIRONMENT, 'rerun-1');

    readiness.markServing(ENVIRONMENT, PROJECT, 'rerun-1');

    expect(await readiness.awaitReady(ENVIRONMENT, WAIT_MS)).toBe(true);
  });

  it('is ready when the report of that rerun arrives during the wait', async () => {
    const readiness = readinessOfServingEnvironment();
    readiness.awaitRerun(ENVIRONMENT, 'rerun-1');
    const ready = readiness.awaitReady(ENVIRONMENT, WAIT_MS);

    readiness.markServing(ENVIRONMENT, PROJECT, 'rerun-1');

    expect(await ready).toBe(true);
  });

  it.each([
    ['sampled before the rerun', undefined],
    ['of an earlier rerun', 'rerun-0'],
  ])('is not ready on a serving report %s', async (_origin, rerun) => {
    const readiness = readinessOfServingEnvironment();
    readiness.awaitRerun(ENVIRONMENT, 'rerun-1');

    readiness.markServing(ENVIRONMENT, PROJECT, rerun);

    expect(await readiness.awaitReady(ENVIRONMENT, WAIT_MS)).toBe(false);
  });

  it('takes any serving report again once the rerun is forgotten', async () => {
    const readiness = readinessOfServingEnvironment();
    readiness.awaitRerun(ENVIRONMENT, 'rerun-1');
    readiness.forgetRerun(ENVIRONMENT);

    readiness.markServing(ENVIRONMENT, PROJECT);

    expect(await readiness.awaitReady(ENVIRONMENT, WAIT_MS)).toBe(true);
  });
});
