import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PodService } from './pod.service';

const CONTROL_TOKEN_ENV_NAME = 'OPSIFORCE_CONTROL_TOKEN';
const STARTUP_RERUN_TIMEOUT_MS = 15_000;

@Injectable()
export class StartupRerun {
  private readonly logger = new Logger(StartupRerun.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly podService: PodService
  ) {}

  async on(environmentId: string, rerun: string): Promise<boolean> {
    try {
      const refusal = await this.refusalOf(environmentId, rerun);
      if (refusal) this.logger.log(`No startup rerun for environment ${environmentId}: ${refusal}`);
      return refusal === null;
    } catch (err) {
      this.logger.warn(`Startup rerun unavailable for environment ${environmentId}: ${(err as Error).message}`);
      return false;
    }
  }

  private async refusalOf(environmentId: string, rerun: string): Promise<string | null> {
    const pod = await this.podService.getPod(this.podService.assignedPodName(environmentId));
    const agent = pod?.spec?.containers?.[0];
    const token = agent?.env?.find((entry) => entry.name === CONTROL_TOKEN_ENV_NAME)?.value;
    if (!pod || !token) return 'it has no pod with a control token';
    if (agent?.image !== this.configService.getOrThrow<string>('agentContainerImage')) {
      return `its pod runs ${agent?.image}`;
    }
    if (pod.metadata?.deletionTimestamp) return 'its pod is being deleted';
    if (!this.podService.isPodReady(pod)) return 'its pod is not ready';
    const response = await this.podService.podFetch(
      environmentId,
      this.configService.getOrThrow<number>('agentControlPort'),
      '/rerun-startup',
      {
        method: 'POST',
        headers: { 'x-control-token': token, 'content-type': 'application/json' },
        body: JSON.stringify({ rerun }),
        signal: AbortSignal.timeout(STARTUP_RERUN_TIMEOUT_MS),
      }
    );
    if (!response.ok) return `its pod answered ${response.status}`;
    const answer = (await response.json()) as { rerun?: boolean };
    return answer.rerun === true ? null : 'no startup.sh was running in its pod';
  }
}
