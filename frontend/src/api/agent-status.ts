import { createEffect, createSignal, onCleanup } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { isStillCrossed, type CrossedBudget } from '~/lib/budget-sign';
import { createTenantState } from '~/lib/tenant-state';
import type { AgentStatus, Project } from './client';

interface AgentStatusEvent {
  projectId: string;
  agentStatus: AgentStatus;
  waitingForInput?: boolean;
}

interface EnvironmentStatusEvent extends AgentStatusEvent {
  environmentId: string;
}

interface AppStateEvent {
  projectId: string;
  environmentId: string;
  serving: boolean;
}

interface BudgetEvent {
  projectId: string;
  budgets: CrossedBudget[];
}

type EnvironmentListener = (environmentId: string) => void;

const BUDGET_CLOCK_TICK_MS = 60_000;

const [agentStatuses, setAgentStatuses] = createStore<Record<string, AgentStatus>>({});
const [waitingForInput, setWaitingForInput] = createStore<Record<string, boolean>>({});
const [crossedBudgets, setCrossedBudgets] = createStore<Record<string, CrossedBudget[]>>({});
const [budgetClock, setBudgetClock] = createSignal(Date.now());
const environmentIdleListeners = new Set<EnvironmentListener>();
const appServingListeners = new Set<EnvironmentListener>();

export function isAgentWorking(projectId: string): boolean {
  return agentStatuses[projectId] === 'working';
}

/** A chat in this Project is waiting for an answer or a permission. */
export function isAgentWaiting(projectId: string): boolean {
  return waitingForInput[projectId] === true;
}

/** Every Budget this Project spends against that is Nearly out or Out of budget and has not reset yet. */
export function crossedBudgetsOf(projectId: string): CrossedBudget[] {
  const now = budgetClock();
  return (crossedBudgets[projectId] ?? []).filter((budget) => isStillCrossed(budget, now));
}

export function onEnvironmentIdle(environmentId: () => string, callback: () => void): void {
  listenForEnvironment(environmentIdleListeners, environmentId, callback);
}

export function onAppServing(environmentId: () => string, callback: () => void): void {
  listenForEnvironment(appServingListeners, environmentId, callback);
}

function listenForEnvironment(
  listeners: Set<EnvironmentListener>,
  environmentId: () => string,
  callback: () => void
): void {
  const listener: EnvironmentListener = (eventEnvironmentId) => {
    if (eventEnvironmentId === environmentId()) callback();
  };
  listeners.add(listener);
  onCleanup(() => listeners.delete(listener));
}

function applyEnvironmentStatus({ environmentId, agentStatus }: EnvironmentStatusEvent): void {
  if (agentStatus !== 'idle') return;
  for (const listener of environmentIdleListeners) listener(environmentId);
}

function applyAppState({ environmentId, serving }: AppStateEvent): void {
  if (!serving) return;
  for (const listener of appServingListeners) listener(environmentId);
}

export function useAgentStatusStream(projects: () => Project[] | undefined): void {
  const [tenant] = createTenantState();

  createEffect(() => {
    const tenantName = tenant();
    const currentProjects = projects() ?? [];
    setAgentStatuses({});
    setCrossedBudgets(reconcile({}));
    for (const project of currentProjects) {
      setAgentStatuses(project.id, project.agentStatus ?? 'idle');
      setWaitingForInput(project.id, project.waitingForInput === true);
    }

    const events = new EventSource(agentStatusEventsUrl(tenantName));
    events.addEventListener('message', (event) => {
      try {
        const { projectId, agentStatus, waitingForInput: waiting } = JSON.parse(event.data) as AgentStatusEvent;
        setAgentStatuses(projectId, agentStatus);
        if (waiting !== undefined) setWaitingForInput(projectId, waiting);
      } catch {}
    });
    events.addEventListener('environment', (event) => {
      try {
        applyEnvironmentStatus(JSON.parse(event.data) as EnvironmentStatusEvent);
      } catch {}
    });
    events.addEventListener('app', (event) => {
      try {
        applyAppState(JSON.parse(event.data) as AppStateEvent);
      } catch {}
    });
    events.addEventListener('budget', (event) => {
      try {
        const { projectId, budgets } = JSON.parse(event.data) as BudgetEvent;
        setCrossedBudgets(projectId, reconcile(budgets));
      } catch {}
    });
    const clock = setInterval(() => setBudgetClock(Date.now()), BUDGET_CLOCK_TICK_MS);
    onCleanup(() => {
      clearInterval(clock);
      events.close();
    });
  });
}

function agentStatusEventsUrl(tenant: string): string {
  const params = new URLSearchParams();
  if (tenant) params.set('tenant', tenant);
  const query = params.toString();
  return `/api/agent-status/events${query ? `?${query}` : ''}`;
}
