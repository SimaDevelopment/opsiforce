import { createMemo } from 'solid-js';
import type { Project, Workspace } from '~/api/client';
import { createPersistedStringSignal } from './persisted-signal';

/**
 * Narrowing the project list.
 *
 * The tree answers where a project sits, and it answers it completely: every
 * project is reachable there, including the ones with no workspace. So this
 * only asks what the structure cannot — Mine, which crosses workspaces, and
 * how recently something was touched, which the tree has no axis for.
 *
 * Private and Public deliberately are not scopes. A private workspace is a
 * workspace and already has its row; "public" is the absence of one and
 * already has its group. Repeating them here would restate the tree rather
 * than add to it.
 */

export const SCOPES = ['all', 'mine'] as const;
export const RECENCIES = ['any', '7d', '30d', 'older'] as const;
export const STATUS_FILTERS = ['all', 'enabled', 'disabled'] as const;

export type Scope = (typeof SCOPES)[number];
export type Recency = (typeof RECENCIES)[number];
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export interface ProjectCreator {
  id: string;
  name: string;
}

export const SCOPE_LABEL: Record<Scope, string> = {
  all: 'All',
  mine: 'Mine',
};

export const RECENCY_LABEL: Record<Recency, string> = {
  any: 'Any time',
  '7d': 'Active last 7 days',
  '30d': 'Active last 30 days',
  older: 'Older',
};

export const STATUS_FILTER_LABEL: Record<StatusFilter, string> = {
  all: 'All',
  enabled: 'Enabled',
  disabled: 'Disabled',
};

export const SCOPE_KEY = 'opsiforce:projects:scope';
export const RECENCY_KEY = 'opsiforce:projects:recency';
export const STATUS_FILTER_KEY = 'opsiforce:projects:status';
export const CREATOR_KEY = 'opsiforce:projects:creator';

const DAY = 24 * 60 * 60 * 1000;

function daysSince(iso: string | null): number | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  return (Date.now() - then) / DAY;
}

/**
 * A project nobody has prompted yet has no `lastPromptAt`, so its age is the day it
 * was made — one created an hour ago is not "older", it is simply empty. Only
 * when neither date exists does it fall to Older, where an unplaceable project
 * is at least not claiming to be recent.
 */
export function matchesRecency(project: Project, recency: Recency): boolean {
  if (recency === 'any') return true;
  const age = daysSince(project.lastPromptAt) ?? daysSince(project.createdAt);
  if (age === null) return recency === 'older';
  if (recency === '7d') return age <= 7;
  if (recency === '30d') return age <= 30;
  return age > 30;
}

/** Mine is the private workspace this user owns — the one view the tree cannot give. */
export function matchesScope(
  project: Project,
  scope: Scope,
  workspaces: Workspace[] | undefined,
  currentUserId: string | undefined
): boolean {
  if (scope === 'all') return true;
  const workspace = workspaces?.find((w) => w.id === project.workspaceId);
  if (!workspace) return false;
  return workspace.type === 'private' && !!currentUserId && workspace.ownerId === currentUserId;
}

/** Disabled is a deliberate state, not a problem: it is found here rather than listed as needing anyone. */
export function matchesStatus(project: Project, status: StatusFilter): boolean {
  if (status === 'all') return true;
  return (project.status === 'disabled') === (status === 'disabled');
}

export function projectCreators(projects: Project[] | undefined, currentUserId: string | undefined): ProjectCreator[] {
  const names = new Map<string, string>();
  for (const project of projects ?? []) {
    if (project.createdBy && project.createdByName) names.set(project.createdBy, project.createdByName);
  }
  const others = [...names]
    .filter(([id]) => id !== currentUserId)
    .map(([id, name]) => ({ id, name }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  return currentUserId && names.has(currentUserId) ? [{ id: currentUserId, name: 'Me' }, ...others] : others;
}

export function matchesCreator(project: Project, creator: ProjectCreator | null): boolean {
  return !creator || project.createdBy === creator.id;
}

export function filterProjects(
  projects: Project[] | undefined,
  filters: { scope: Scope; recency: Recency; status: StatusFilter; creator: ProjectCreator | null },
  workspaces: Workspace[] | undefined,
  currentUserId: string | undefined
): Project[] {
  return (projects ?? []).filter(
    (p) =>
      matchesScope(p, filters.scope, workspaces, currentUserId) &&
      matchesRecency(p, filters.recency) &&
      matchesStatus(p, filters.status) &&
      matchesCreator(p, filters.creator)
  );
}

export const isScope = (v: string | null | undefined): v is Scope => !!v && (SCOPES as readonly string[]).includes(v);
export const isRecency = (v: string | null | undefined): v is Recency =>
  !!v && (RECENCIES as readonly string[]).includes(v);
export const isStatusFilter = (v: string | null | undefined): v is StatusFilter =>
  !!v && (STATUS_FILTERS as readonly string[]).includes(v);

export function createProjectFilters(projects: () => Project[] | undefined, currentUserId: () => string | undefined) {
  const [rawScope, setRawScope] = createPersistedStringSignal(SCOPE_KEY, 'all');
  const [rawRecency, setRawRecency] = createPersistedStringSignal(RECENCY_KEY, 'any');
  const [rawStatus, setRawStatus] = createPersistedStringSignal(STATUS_FILTER_KEY, 'all');
  const [creatorId, setCreatorId] = createPersistedStringSignal(CREATOR_KEY, '');

  const scope = (): Scope => (isScope(rawScope()) ? (rawScope() as Scope) : 'all');
  const recency = (): Recency => (isRecency(rawRecency()) ? (rawRecency() as Recency) : 'any');
  const status = (): StatusFilter => (isStatusFilter(rawStatus()) ? (rawStatus() as StatusFilter) : 'all');
  const creators = createMemo(() => projectCreators(projects(), currentUserId()));
  const creator = () => creators().find((candidate) => candidate.id === creatorId()) ?? null;
  const active = () => scope() !== 'all' || recency() !== 'any' || status() !== 'all' || creator() !== null;

  return {
    scope,
    setScope: (v: Scope) => setRawScope(v),
    recency,
    setRecency: (v: Recency) => setRawRecency(v),
    status,
    setStatus: (v: StatusFilter) => setRawStatus(v),
    creators,
    creator,
    setCreator: (v: ProjectCreator | null) => setCreatorId(v?.id ?? ''),
    active,
    reset: () => {
      setRawScope('all');
      setRawRecency('any');
      setRawStatus('all');
      setCreatorId('');
    },
  };
}
