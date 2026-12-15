import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ServiceDefaultEnvironments } from '../external-services/publishing/service-default-environments';
import { StartupRerun } from '../pod/startup-rerun';
import { AppReadinessService } from '../project/app-readiness.service';

export interface DeployTarget {
  projectId: string;
  projectEnvironmentId: string;
  isFirstPublish: boolean;
}

@Injectable()
export class RunningPodDeploy {
  constructor(
    private readonly serviceDefaults: ServiceDefaultEnvironments,
    private readonly startupRerun: StartupRerun,
    private readonly appReadiness: AppReadinessService
  ) {}

  async startedOn(target: DeployTarget): Promise<boolean> {
    if (target.isFirstPublish || !(await this.serviceDefaults.buildsService(target.projectId))) return false;
    const rerun = randomUUID();
    this.appReadiness.awaitRerun(target.projectEnvironmentId, rerun);
    if (await this.startupRerun.on(target.projectEnvironmentId, rerun)) return true;
    this.appReadiness.forgetRerun(target.projectEnvironmentId);
    return false;
  }
}
