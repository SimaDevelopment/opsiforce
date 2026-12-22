import { setTimeout } from 'node:timers/promises';
import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, isNull, type SQL } from 'drizzle-orm';
import { db } from '../../db';
import { projectEnvironments, projects } from '../../db/schema';
import { Deadline } from '../common/deadline';
import { lockEnvironmentSession, type DbExecutor } from '../common/locks';
import { runtimeBaseUrl, runtimeOpenapiUrl } from '../common/runtime-urls';
import type { ProjectEnvironmentContext } from '../project-environment/project-environment.types';
import { ProjectStatus } from '../project/project.types';
import { ProjectService } from '../project/project.service';
import { DeliveryService } from '../delivery/delivery.service';
import { AgentSessionGateway } from './agent-session.gateway';
import { EnvironmentNotRunning, isPodDown, PodResponded, PodTimeout } from './agent-session.errors';
import { isRootSession, PodOpencodeClient } from './pod-opencode.client';
import type { AgentConnection, SessionInfo } from './agent-session.types';

export interface ConnectOptions {
  signal?: AbortSignal;
}

interface EnvironmentBinding {
  id: string;
  sessionId: string | null;
  status: ProjectStatus;
  disabled: boolean;
}

@Injectable()
export class AgentConnectionService {
  private readonly logger = new Logger(AgentConnectionService.name);
  private readonly budgetMs: number;
  private readonly pollMs: number;
  private readonly refusalGraceMs: number;

  constructor(
    private readonly gateway: AgentSessionGateway,
    private readonly pod: PodOpencodeClient,
    @Inject(forwardRef(() => ProjectService))
    private readonly projectService: ProjectService,
    private readonly deliveryService: DeliveryService,
    configService: ConfigService
  ) {
    this.budgetMs = configService.getOrThrow<number>('agentWakeHoldMs');
    this.pollMs = configService.getOrThrow<number>('agentWakePollMs');
    this.refusalGraceMs = configService.getOrThrow<number>('agentRuntimeRefusalGraceMs');
  }

  async connect(env: ProjectEnvironmentContext, options: ConnectOptions = {}): Promise<AgentConnection> {
    const deadline = Deadline.in(this.budgetMs, options.signal);
    const ready = await this.gateway.wakeForConnection(env, deadline);

    return this.reportingPodFailures(ready.id, async () => {
      const build = await this.readBuild(ready.id, deadline).catch((error: unknown) =>
        this.replaceRefusingRuntime(ready.id, error)
      );
      const sessionId = await deadline.run(() => this.bindPrimarySession(ready, deadline), connectionBudgetExhausted);
      const latest = await deadline.run(() => readBinding(db, ready.id), connectionBudgetExhausted);
      assertCurrentBinding(latest);
      deadline.assertUnspent(connectionBudgetExhausted);

      return {
        environmentId: ready.id,
        baseUrl: runtimeBaseUrl(ready.id),
        openapiUrl: runtimeOpenapiUrl(ready.id),
        sessionId,
        build,
      };
    });
  }

  private async bindPrimarySession(ready: ProjectEnvironmentContext, deadline: Deadline): Promise<string> {
    const current = await readBinding(db, ready.id);
    assertCurrentBinding(current);
    const scope = describe(ready);

    if (current.sessionId !== null) {
      deadline.assertUnspent(connectionBudgetExhausted);
      const remembered = await this.pod.getSessionIfPresent(ready.id, current.sessionId, {
        signal: deadline.signal(),
      });
      if (remembered && isRootSession(remembered)) {
        this.logger.log(`${scope}: kept remembered session ${remembered.id}`);
        await this.pinAgent(ready, remembered, deadline);
        return remembered.id;
      }
      this.logger.warn(
        `${scope}: remembered session ${current.sessionId} ${describeMismatch(remembered)}; resolving again`
      );
    }

    deadline.assertUnspent(connectionBudgetExhausted);
    const oldest = await this.pod.oldestRootSession(ready.id, { signal: deadline.signal() });
    if (oldest) {
      await this.pinAgent(ready, oldest, deadline);
      return this.rebind(ready, current.sessionId, oldest.id);
    }

    return this.createPrimarySession(ready, deadline);
  }

  private async rebind(ready: ProjectEnvironmentContext, observed: string | null, next: string): Promise<string> {
    const scope = describe(ready);
    const [claimed] = await db
      .update(projectEnvironments)
      .set({ sessionId: next })
      .where(and(eq(projectEnvironments.id, ready.id), matchesBinding(observed)))
      .returning({ sessionId: projectEnvironments.sessionId });

    if (claimed?.sessionId) {
      this.logger.log(`${scope}: adopted oldest root session ${next} (previously ${observed ?? 'none'})`);
      return claimed.sessionId;
    }

    const winner = await readBinding(db, ready.id);
    const sessionId = winner?.sessionId ?? next;
    this.logger.log(`${scope}: lost the rebind race to a concurrent connection; using ${sessionId}`);
    return sessionId;
  }

  private async createPrimarySession(ready: ProjectEnvironmentContext, deadline: Deadline): Promise<string> {
    const scope = describe(ready);
    return db.transaction(async (tx) => {
      deadline.assertUnspent(connectionBudgetExhausted);
      await lockEnvironmentSession(tx, ready.id, deadline.remainingMs);
      deadline.assertUnspent(connectionBudgetExhausted);

      const current = await readBinding(tx, ready.id);
      assertCurrentBinding(current);

      if (current.sessionId !== null) {
        const remembered = await this.pod.getSessionIfPresent(ready.id, current.sessionId, {
          signal: deadline.signal(),
        });
        if (remembered && isRootSession(remembered)) {
          this.logger.log(`${scope}: kept session ${remembered.id} bound by a concurrent connection`);
          await this.pinAgent(ready, remembered, deadline);
          return remembered.id;
        }
      }

      deadline.assertUnspent(connectionBudgetExhausted);
      const adopted = await this.pod.oldestRootSession(ready.id, { signal: deadline.signal() });
      if (adopted) {
        this.logger.log(
          `${scope}: adopted oldest root session ${adopted.id} under lock (previously ${current.sessionId ?? 'none'})`
        );
      }
      const session =
        adopted ??
        (await this.pod.createSession(
          ready.id,
          { agent: await this.agentSlug(ready.id) },
          { signal: deadline.signal() }
        ));
      if (adopted) await this.pinAgent(ready, adopted, deadline);
      if (!adopted) {
        const message = `${scope}: created session ${session.id} because the runtime reported no root session (previously ${current.sessionId ?? 'none'})`;
        if (current.sessionId === null) this.logger.log(message);
        else this.logger.warn(message);
      }

      await tx.update(projectEnvironments).set({ sessionId: session.id }).where(eq(projectEnvironments.id, ready.id));
      return session.id;
    });
  }

  /** A Project has one Agent, so an adopted session carrying none is re-pointed at it (ADR-0060). */
  private async pinAgent(ready: ProjectEnvironmentContext, session: SessionInfo, deadline: Deadline): Promise<void> {
    if (typeof session.agent === 'string' && session.agent.length > 0) return;
    const agent = await this.agentSlug(ready.id);
    deadline.assertUnspent(connectionBudgetExhausted);
    await this.pod.switchSessionAgent(ready.id, session.id, agent, { signal: deadline.signal() });
    this.logger.log(`${describe(ready)}: re-pointed session ${session.id} at agent ${agent}`);
  }

  private agentSlug(environmentId: string): Promise<string> {
    return this.deliveryService.runtimeAgentSlugFor(environmentId);
  }

  private async readBuild(environmentId: string, deadline: Deadline): Promise<string | null> {
    deadline.assertUnspent(connectionBudgetExhausted);
    const graceEndsAt = Date.now() + Math.min(this.refusalGraceMs, deadline.remainingMs / 2);
    for (;;) {
      try {
        const info = await this.pod.info(environmentId, { signal: deadline.signal() });
        return info.version ?? null;
      } catch (error) {
        if (!(error instanceof PodResponded) || Date.now() >= graceEndsAt) throw error;
      }
      const pause = Math.min(this.pollMs, Math.max(0, graceEndsAt - Date.now()));
      await deadline.run(() => setTimeout(pause), environmentStarting);
      deadline.assertUnspent(environmentStarting);
    }
  }

  private async replaceRefusingRuntime(environmentId: string, error: unknown): Promise<never> {
    if (!(error instanceof PodResponded)) throw error;
    throw new EnvironmentNotRunning(await this.projectService.replaceRefusingRuntime(environmentId));
  }

  private async reportingPodFailures<T>(environmentId: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Error && isPodDown(error)) void this.reportPodFailure(environmentId, error);
      throw error;
    }
  }

  private async reportPodFailure(environmentId: string, error: Error): Promise<void> {
    const restarted = await this.projectService.handleProxyFailureByEnvId(environmentId).catch(() => false);
    const reason = error.message;
    this.logger.warn(`pod failure reported for ${environmentId} (${reason}); restart=${restarted}`);
  }
}

async function readBinding(executor: DbExecutor, environmentId: string): Promise<EnvironmentBinding | null> {
  const [row] = await executor
    .select({
      id: projectEnvironments.id,
      sessionId: projectEnvironments.sessionId,
      status: projectEnvironments.status,
      disabled: projects.disabled,
    })
    .from(projectEnvironments)
    .innerJoin(projects, eq(projects.id, projectEnvironments.projectId))
    .where(eq(projectEnvironments.id, environmentId))
    .limit(1);

  return row ?? null;
}

function describe(env: ProjectEnvironmentContext): string {
  return `primary session for environment ${env.id} (project ${env.projectId})`;
}

function describeMismatch(remembered: SessionInfo | null): string {
  if (!remembered) return 'is gone from the runtime';
  return `is a child of ${remembered.parentID}`;
}

function matchesBinding(observed: string | null): SQL | undefined {
  return observed === null ? isNull(projectEnvironments.sessionId) : eq(projectEnvironments.sessionId, observed);
}

function connectionBudgetExhausted(): PodTimeout {
  return new PodTimeout('The connection budget ran out before the runtime answered');
}

function environmentStarting(): EnvironmentNotRunning {
  return new EnvironmentNotRunning('starting');
}

function assertCurrentBinding(current: EnvironmentBinding | null): asserts current is EnvironmentBinding {
  if (!current) throw new EnvironmentNotRunning('not-found');
  if (current.disabled) throw new EnvironmentNotRunning('disabled');
  if (current.status === ProjectStatus.Failed) throw new EnvironmentNotRunning('failed');
  if (current.status !== ProjectStatus.Active) throw new EnvironmentNotRunning('starting');
}
