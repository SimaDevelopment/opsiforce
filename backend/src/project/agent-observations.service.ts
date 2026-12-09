import { Injectable } from '@nestjs/common';
import { BudgetChecks } from '../budgets/budget-checks.service';
import type { AgentObservation, ObservedEnvironment } from './agent-observation';
import { AgentStatusService } from './agent-status.service';
import { ProjectService } from './project.service';
import { meaningfulTitle } from './session-title';

@Injectable()
export class AgentObservationsService {
  constructor(
    private readonly agentStatus: AgentStatusService,
    private readonly projects: ProjectService,
    private readonly budgetChecks: BudgetChecks
  ) {}

  async observe(env: ObservedEnvironment, observation: AgentObservation): Promise<void> {
    const { kind, sessionId, root, requestId } = observation;
    switch (kind) {
      case 'run.started':
        return this.agentStatus.runStarted(env.projectId, env.environmentId, sessionId);
      case 'run.ended':
        this.agentStatus.runEnded(env.projectId, env.environmentId, sessionId);
        return this.budgetChecks.checkAfterRun(env.projectId, observation.error);
      case 'input.requested':
        if (typeof requestId === 'string' && requestId.length > 0) {
          this.agentStatus.inputRequested(env.projectId, env.environmentId, requestId);
        }
        return;
      case 'input.resolved':
        if (typeof requestId === 'string') this.agentStatus.inputResolved(env.projectId, env.environmentId, requestId);
        return;
      case 'prompted':
        if (root === true && observation.senderKind !== 'schedule')
          await this.projects.stampLastPromptByEnvId(env.environmentId);
        return;
      case 'titled': {
        const title = meaningfulTitle(observation.title);
        if (root === true && title) await this.projects.nameAfterPrimarySession(env.environmentId, sessionId, title);
        return;
      }
      default:
        return;
    }
  }
}
