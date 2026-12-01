import { Controller, Get, Logger, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ProjectAccess } from './project-access';
import type { SidebarAccess } from '../external-services/access/access-refusal';
import { CurrentTenant, type TenantContext } from '../tenant/tenant.decorator';
import { CurrentUser, type UserContext } from '../user/user.decorator';
import { UserService } from '../user/user.service';
import { ProjectService } from './project.service';
import { ProjectEventsService } from './project-events.service';
import { AgentStatusService } from './agent-status.service';
import { AppReadinessService } from './app-readiness.service';
import { AgentStatus } from './project.types';
import { crossedBudgetsOf } from '../budgets/budget-states';

@Controller('agent-status')
export class AgentStatusStreamController {
  private readonly logger = new Logger(AgentStatusStreamController.name);

  constructor(
    private readonly projectService: ProjectService,
    private readonly userService: UserService,
    private readonly projectEventsService: ProjectEventsService,
    private readonly agentStatusService: AgentStatusService,
    private readonly appReadiness: AppReadinessService,
    private readonly projectAccess: ProjectAccess
  ) {}

  @Get('events')
  async stream(
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply
  ) {
    const dbUser = await this.userService.getOrCreateUser(
      {
        keycloakId: user.userId,
        email: user.email ?? undefined,
        displayName: user.displayName ?? undefined,
      },
      tenant.tenantId
    );
    const visibleIds = await this.projectService.findVisibleProjectIds({
      tenantId: tenant.tenantId,
      userId: dbUser.id,
    });
    const viewer = { tenantId: tenant.tenantId, userId: dbUser.id };
    const access: Map<string, SidebarAccess> = await this.projectAccess.sidebarAccessOf(viewer, visibleIds);

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'x-no-compression': '1',
    });

    let closed = false;
    const unsubscribes: Array<() => void> = [];
    const heartbeat = setInterval(() => {
      if (!closed) reply.raw.write(': ping\n\n');
    }, 25000);
    const close = () => {
      closed = true;
      clearInterval(heartbeat);
      for (const unsubscribe of unsubscribes) unsubscribe();
    };

    const lastSent = new Map<string, string>();
    const sendProject = (projectId: string) => {
      const message = JSON.stringify({
        projectId,
        agentStatus: this.agentStatusService.statusOf(projectId),
        waitingForInput: this.agentStatusService.waitingForInput(projectId),
        access: access.get(projectId) ?? 'unknown',
      });
      if (lastSent.get(projectId) === message) return;
      lastSent.set(projectId, message);
      reply.raw.write(`data: ${message}\n\n`);
    };

    const sentWorkingEnvironments = new Map<string, Set<string>>();
    const sendEnvironment = (projectId: string, environmentId: string, agentStatus: AgentStatus) => {
      reply.raw.write(`event: environment\ndata: ${JSON.stringify({ projectId, environmentId, agentStatus })}\n\n`);
    };
    const sendEnvironments = (projectId: string) => {
      const working = this.agentStatusService.workingEnvironmentsOf(projectId);
      const sentWorking = sentWorkingEnvironments.get(projectId) ?? new Set<string>();
      for (const environmentId of working) {
        if (!sentWorking.has(environmentId)) sendEnvironment(projectId, environmentId, AgentStatus.Working);
      }
      for (const environmentId of sentWorking) {
        if (!working.has(environmentId)) sendEnvironment(projectId, environmentId, AgentStatus.Idle);
      }
      sentWorkingEnvironments.set(projectId, working);
    };

    const sentServingEnvironments = new Map<string, Set<string>>();
    const sendApp = (projectId: string, environmentId: string, serving: boolean) => {
      reply.raw.write(`event: app\ndata: ${JSON.stringify({ projectId, environmentId, serving })}\n\n`);
    };
    const sendApps = (projectId: string) => {
      const serving = this.appReadiness.servingEnvironmentsOf(projectId);
      const sentServing = sentServingEnvironments.get(projectId);
      sentServingEnvironments.set(projectId, serving);
      if (!sentServing) return;
      for (const environmentId of serving) {
        if (!sentServing.has(environmentId)) sendApp(projectId, environmentId, true);
      }
      for (const environmentId of sentServing) {
        if (!serving.has(environmentId)) sendApp(projectId, environmentId, false);
      }
    };

    const sentBudgets = new Map<string, string>();
    const writeBudgets = async (projectIds: readonly string[]) => {
      const crossed = await crossedBudgetsOf(projectIds);
      for (const projectId of projectIds) {
        if (closed) return;
        const message = JSON.stringify({ projectId, budgets: crossed.get(projectId) ?? [] });
        if (sentBudgets.get(projectId) === message) continue;
        sentBudgets.set(projectId, message);
        reply.raw.write(`event: budget\ndata: ${message}\n\n`);
      }
    };
    let budgetsWritten = Promise.resolve();
    const sendBudgets = (projectIds: readonly string[]) => {
      budgetsWritten = budgetsWritten
        .then(() => (closed ? undefined : writeBudgets(projectIds)))
        .catch((err: Error) => this.logger.warn(`Could not send Budget states: ${err.message}`));
    };

    const send = (projectId: string) => {
      if (closed) return;
      sendProject(projectId);
      sendEnvironments(projectId);
      sendApps(projectId);
    };

    const refreshAccess = async (projectId: string) => {
      const refreshed = await this.projectAccess.sidebarAccessOf(viewer, [projectId]);
      access.set(projectId, refreshed.get(projectId) ?? 'unknown');
      if (!closed) sendProject(projectId);
    };
    const refreshAndSend = (projectId: string) => {
      send(projectId);
      refreshAccess(projectId).catch(() => undefined);
    };

    for (const projectId of visibleIds) {
      unsubscribes.push(
        this.projectEventsService.subscribe(projectId, () => {
          refreshAndSend(projectId);
          sendBudgets([projectId]);
        })
      );
    }

    req.raw.on('close', close);
    for (const projectId of visibleIds) {
      send(projectId);
    }
    sendBudgets(visibleIds);
  }
}
