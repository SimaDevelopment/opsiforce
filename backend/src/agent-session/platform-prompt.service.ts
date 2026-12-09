import { Injectable, Logger } from '@nestjs/common';
import type { Deadline } from '../common/deadline';
import { DeliveryService } from '../delivery/delivery.service';
import type { ProjectEnvironmentContext } from '../project-environment/project-environment.types';
import { ProjectEnvironmentService } from '../project-environment/project-environment.service';
import { AgentSessionGateway } from './agent-session.gateway';
import { EnvironmentNotRunning, PodTimeout } from './agent-session.errors';
import { hasRunningPod } from '../project-environment/running-pod';
import { PodOpencodeClient } from './pod-opencode.client';
import { stableOpencodeId } from './stable-id';

export interface PromptSender {
  kind: 'schedule';
  id: string;
  name: string;
}

export interface PlatformPrompt {
  environmentId: string;
  text: string;
  sessionId: string | null;
  newSessionTitle: string;
  sender: PromptSender;
  occurrence: { key: string; at: number };
  deadline: Deadline;
}

export interface DeliveredPrompt {
  sessionId: string;
  messageId: string;
  startedSession: boolean;
}

const READ_TIMEOUT_MS = 10_000;

@Injectable()
export class PlatformPromptService {
  private readonly logger = new Logger(PlatformPromptService.name);

  constructor(
    private readonly gateway: AgentSessionGateway,
    private readonly pod: PodOpencodeClient,
    private readonly projectEnvironments: ProjectEnvironmentService,
    private readonly deliveryService: DeliveryService
  ) {}

  async send(prompt: PlatformPrompt): Promise<DeliveredPrompt> {
    const env = await this.projectEnvironments.findByIdOrNull(prompt.environmentId);
    if (!env) throw new EnvironmentNotRunning('not-found');
    const ready = await this.gateway.wakeForConnection(env, prompt.deadline);

    const { sessionId, startedSession } = await this.sessionFor(ready, prompt);
    prompt.deadline.assertUnspent(budgetSpent);
    const sent = await this.pod.sendPrompt(
      ready.id,
      sessionId,
      {
        id: stableOpencodeId('msg_', prompt.occurrence.at, prompt.occurrence.key),
        text: `${contextLineFor(prompt.sender)}\n\n${prompt.text}`,
        delivery: 'queue',
        metadata: {
          displayText: prompt.text,
          comments: [],
          attachments: [],
          opsiforce: { sender: { ...prompt.sender } },
        },
      },
      { signal: prompt.deadline.signal() }
    );
    this.logger.log(`Sent a Prompt from ${prompt.sender.kind} ${prompt.sender.id} into session ${sessionId}`);
    return { sessionId, messageId: sent.id, startedSession };
  }

  async isWaitingInInbox(environmentId: string, sessionId: string, messageId: string): Promise<boolean> {
    if (!(await this.hasRunningPod(environmentId))) return false;
    return (await this.pod.inboxIds(environmentId, sessionId, { timeoutMs: READ_TIMEOUT_MS })).includes(messageId);
  }

  async isSessionActive(environmentId: string, sessionId: string): Promise<boolean> {
    if (!(await this.hasRunningPod(environmentId))) return false;
    return (await this.pod.activeSessions(environmentId, READ_TIMEOUT_MS)).includes(sessionId);
  }

  private async hasRunningPod(environmentId: string): Promise<boolean> {
    const env = await this.projectEnvironments.findByIdOrNull(environmentId);
    return env !== null && hasRunningPod(env);
  }

  private async sessionFor(
    ready: ProjectEnvironmentContext,
    prompt: PlatformPrompt
  ): Promise<{ sessionId: string; startedSession: boolean }> {
    if (prompt.sessionId !== null) {
      prompt.deadline.assertUnspent(budgetSpent);
      const stored = await this.pod.getSessionIfPresent(ready.id, prompt.sessionId, {
        signal: prompt.deadline.signal(),
      });
      if (stored) return { sessionId: stored.id, startedSession: false };
    }

    const agent = await this.deliveryService.runtimeAgentSlugFor(ready.id);
    prompt.deadline.assertUnspent(budgetSpent);
    const started = await this.pod.createSession(
      ready.id,
      {
        id: stableOpencodeId('ses_', prompt.occurrence.at, prompt.occurrence.key),
        title: prompt.newSessionTitle,
        agent,
      },
      { signal: prompt.deadline.signal() }
    );
    return { sessionId: started.id, startedSession: true };
  }
}

function contextLineFor(sender: PromptSender): string {
  return `Sent by the Schedule "${sender.name}", which already takes care of when it runs. Do the request below now.`;
}

function budgetSpent(): PodTimeout {
  return new PodTimeout('The time to send the Prompt ran out');
}
