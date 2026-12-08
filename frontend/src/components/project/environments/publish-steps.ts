import type { PublishJobStatus } from '~/api/publish';

type RunningStatus = Exclude<PublishJobStatus, 'done' | 'failed'>;

export interface PublishStep {
  label: string;
  detail: string;
}

export interface PublishProgressInput {
  status: PublishJobStatus;
  restores: boolean;
  takesBackup: boolean;
  backedUp: boolean;
  environmentName: string;
}

export interface PublishProgress {
  steps: PublishStep[];
  index: number;
}

const BACKING_UP = 'backing-up';

type StepKey = RunningStatus | typeof BACKING_UP;

function publishSteps(environmentName: string, takesBackup: boolean): { key: StepKey; step: PublishStep }[] {
  return [
    { key: 'queued' as const, step: { label: 'Queued', detail: 'Waiting to start' } },
    {
      key: 'committing' as const,
      step: { label: 'Saving changes', detail: 'Capturing the latest version from Development' },
    },
    ...(takesBackup
      ? [
          {
            key: BACKING_UP,
            step: {
              label: `Backing up ${environmentName}`,
              detail: `${environmentName} is stopped while a backup is kept`,
            },
          } as const,
        ]
      : []),
    {
      key: 'swapping' as const,
      step: { label: 'Preparing release', detail: 'Getting the new version ready to go live' },
    },
    {
      key: 'building' as const,
      step: { label: 'Starting the app', detail: 'Launching your app and getting it ready' },
    },
    { key: 'migrating' as const, step: { label: 'Bringing it online', detail: 'Waiting for your app to respond' } },
  ];
}

function restoreSteps(environmentName: string): { key: StepKey; step: PublishStep }[] {
  return [
    { key: 'queued', step: { label: 'Queued', detail: 'Waiting to start' } },
    {
      key: 'swapping',
      step: { label: 'Restoring data', detail: `${environmentName} is stopped while its backup is put back` },
    },
    {
      key: 'building',
      step: { label: `Starting ${environmentName}`, detail: 'Launching the restored app' },
    },
    { key: 'migrating', step: { label: 'Bringing it online', detail: 'Waiting for your app to respond' } },
  ];
}

export function publishProgress(input: PublishProgressInput): PublishProgress {
  const keyed = input.restores
    ? restoreSteps(input.environmentName)
    : publishSteps(input.environmentName, input.takesBackup);
  const steps = keyed.map(({ step }) => step);
  if (input.status === 'done') return { steps, index: steps.length };
  const current: StepKey =
    input.status === 'swapping' && input.takesBackup && !input.backedUp && !input.restores
      ? BACKING_UP
      : input.status === 'failed'
        ? 'queued'
        : input.status;
  const index = keyed.findIndex(({ key }) => key === current);
  return { steps, index: Math.max(index, 0) };
}
