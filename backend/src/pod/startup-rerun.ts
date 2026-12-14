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

  async on(environmentId: string): Promise<boolean> {
    try {
      const pod = await this.podService.getPod(this.podService.assignedPodName(environmentId));
      const agent = pod?.spec?.containers?.[0];
      const token = agent?.env?.find((entry) => entry.name === CONTROL_TOKEN_ENV_NAME)?.value;
      const runsCurrentImage = agent?.image === this.configService.getOrThrow<string>('agentContainerImage');
      if (!pod || !token || !runsCurrentImage || pod.metadata?.deletionTimestamp || !this.podService.isPodReady(pod)) {
        return false;
      }
      const response = await this.podService.podFetch(
        environmentId,
        this.configService.getOrThrow<number>('agentControlPort'),
        '/rerun-startup',
        {
          method: 'POST',
          headers: { 'x-control-token': token },
          signal: AbortSignal.timeout(STARTUP_RERUN_TIMEOUT_MS),
        }
      );
      if (!response.ok) return false;
      return ((await response.json()) as { rerun?: boolean }).rerun === true;
    } catch (err) {
      this.logger.warn(`Startup rerun unavailable for environment ${environmentId}: ${(err as Error).message}`);
      return false;
    }
  }
}
