import { GenericContainer, type StartedTestContainer } from 'testcontainers';

const REDIS_IMAGE = 'redis:7';
const REDIS_PORT = 6379;

export interface TestRedis {
  url: string;
  stop: () => Promise<void>;
}

export async function startTestRedis(workerCount: number): Promise<TestRedis> {
  const container: StartedTestContainer = await new GenericContainer(REDIS_IMAGE)
    .withCommand(['redis-server', '--save', '', '--appendonly', 'no', '--databases', String(workerCount + 1)])
    .withExposedPorts(REDIS_PORT)
    .start();

  return {
    url: `redis://${container.getHost()}:${container.getMappedPort(REDIS_PORT)}`,
    stop: async () => {
      await container.stop();
    },
  };
}

export function workerRedisUrl(url: string, poolId: number): string {
  return `${url}/${poolId}`;
}
