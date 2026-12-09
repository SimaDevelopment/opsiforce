import { createSignal, type Component } from 'solid-js';
import { toast } from '~/lib/toast';
import type { QueryClient } from '@tanstack/solid-query';
import {
  ArchiveRestore,
  Ban,
  Copy,
  Download,
  ExternalLink,
  Layers,
  Package,
  Rocket,
  RotateCcw,
} from '~/components/icons';
import { environmentKeys } from '~/api/environments';
import {
  cancelPublish,
  publishEventsUrl,
  publishKeys,
  type PublishJob,
  type PublishJobStatus,
  type PublishReportLine,
} from '~/api/publish';
import { duplicateEventsUrl, type DuplicateJob, type DuplicateJobStatus } from '~/api/duplicate';
import { exportEventsUrl, triggerExportDownload, type ExportJob, type ExportJobStatus } from '~/api/export';
import { importEventsUrl, type ImportJob } from '~/api/import';
import type { ProgressStep } from '~/components/project/step-progress';
import { publishProgress } from '~/components/project/environments/publish-steps';
import { DUPLICATE_STEPS, duplicateStepIndex } from '~/components/project/duplicate-steps';
import { EXPORT_STEPS, exportStepIndex } from '~/components/project/export-steps';
import { IMPORT_STEPS, importStepIndex, type ImportPhase } from '~/components/project/import-steps';
import type {
  ImportUploadFailure,
  JobKind,
  TrackedDuplicate,
  TrackedExport,
  TrackedImport,
  TrackedJob,
  TrackedPublish,
} from './job-dock-context';

type AnyJob = PublishJob | DuplicateJob | ExportJob | ImportJob;
type IconComponent = Component<{ class?: string }>;

export type JobPhase = 'running' | 'done' | 'failed';

export interface JobActionDescriptor {
  label: string;
  icon: IconComponent;
  variant: 'primary' | 'outline';
  disabled?: boolean;
  href?: string;
  onSelect?: () => void;
}

export interface JobHost {
  qc: QueryClient;
  navigate: (projectId: string) => void;
  dismiss: (key: string) => void;
  retry: (key: string) => void;
  projectView: (
    projectId: string
  ) => { onPublishDone?: (job: PublishJob) => void; viewEnvironment?: (id: string) => void } | undefined;
}

export interface JobDisplay {
  phase: JobPhase;
  headerIcon: IconComponent;
  cardTitle: string;
  dialogTitle: string;
  dialogNote: string;
  steps: ProgressStep[];
  currentIndex: number;
  totalSteps: number;
  stepLabel: string;
  progressPercent: number;
  error: string | null;
  notice: string | null;
  summary?: string | null;
  report?: string[];
  accentPulse: boolean;
  dismissLabel?: string;
  dismissWhileRunning?: boolean;
}

export interface JobKindAdapter<E extends TrackedJob> {
  describe: (entry: E) => JobDisplay;
  actions: (entry: E, host: JobHost) => JobActionDescriptor[];
  sseUrl: (entry: E) => string | null;
  onTerminal: (entry: E, host: JobHost) => void;
  guardsUnload?: (entry: E) => boolean;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

function withByteDetail(
  source: { key: string; label: string; detail: string }[],
  byteKey: string,
  bytesProcessed: number,
  bytesTotal: number
): ProgressStep[] {
  return source.map((step) =>
    step.key === byteKey && bytesTotal > 0
      ? { label: step.label, detail: `${formatBytes(bytesProcessed)} of ${formatBytes(bytesTotal)}` }
      : { label: step.label, detail: step.detail }
  );
}

function runningStepLabel(steps: { label: string }[], index: number): string {
  return `${steps[index]?.label ?? 'Working'} · step ${index + 1} of ${steps.length}`;
}

function publishReportText(line: PublishReportLine, environmentName: string, restores: boolean): string {
  if (line.kind === 'backup') {
    return line.outcome === 'kept'
      ? `A backup of ${environmentName} from before this publish is kept. Restore it from the environment's menu.`
      : `The backup of ${environmentName} couldn't be kept, so this publish has no backup to restore.`;
  }
  if (line.kind === 'app-data') {
    return `Replaced ${environmentName}'s data with Development's.`;
  }
  if (line.kind === 'skills-off') {
    const changes = [
      line.switchedOff.length > 0 ? `switched off ${line.switchedOff.join(', ')}` : '',
      line.switchedOn.length > 0 ? `switched back on ${line.switchedOn.join(', ')}` : '',
    ].filter(Boolean);
    return `Skills in ${environmentName} now match ${restores ? 'the backup' : 'Development'}: ${changes.join('; ')}.`;
  }
  if (line.outcome === 'restored') {
    return line.serviceNotified
      ? `${line.displayName}: configuration restored.`
      : `${line.displayName}: configuration restored, but the service didn't confirm it. Save it again in ${environmentName} if it misbehaves.`;
  }
  if (line.outcome === 'disconnected') {
    return `${line.displayName}: disconnected from ${environmentName}, as it was when the backup was taken.`;
  }
  if (line.outcome === 'failed') {
    return `${line.displayName}: its configuration couldn't be copied to ${environmentName} (${line.code}); Development keeps receiving.`;
  }
  return `${line.displayName}: configuration copied to ${environmentName}.`;
}

const NAMED_SCHEDULES_LIMIT = 3;

function publishedSchedulesSummary(environmentName: string, names: string[]): string | null {
  if (names.length === 0) return null;
  const count = `${names.length} ${names.length === 1 ? 'Schedule' : 'Schedules'}`;
  const named = names.slice(0, NAMED_SCHEDULES_LIMIT).join(', ');
  const more = names.length > NAMED_SCHEDULES_LIMIT ? ` and ${names.length - NAMED_SCHEDULES_LIMIT} more` : '';
  return `Published to ${environmentName} with ${count}: ${named}${more}.`;
}

const CANCELLABLE_PUBLISH_STATUSES: ReadonlySet<PublishJobStatus> = new Set(['queued', 'building', 'migrating']);
const [cancelledPublishJobs, setCancelledPublishJobs] = createSignal<ReadonlySet<string>>(new Set());

function markCancelled(jobId: string, cancelled: boolean) {
  setCancelledPublishJobs((ids) => {
    const next = new Set(ids);
    if (cancelled) next.add(jobId);
    else next.delete(jobId);
    return next;
  });
}

function requestPublishCancel(entry: TrackedPublish, jobId: string) {
  markCancelled(jobId, true);
  cancelPublish(entry.projectId, entry.id).catch((err: unknown) => {
    markCancelled(jobId, false);
    toast.error(err instanceof Error ? err.message : "Couldn't cancel the publish");
  });
}

function restoreTitle(phase: JobPhase, environmentName: string): string {
  if (phase === 'done') return `${environmentName} restored`;
  if (phase === 'failed') return `Restore of ${environmentName} failed`;
  return `Restoring ${environmentName}`;
}

function publishNotice(phase: JobPhase, restores: boolean, cancelled: boolean, environmentName: string): string | null {
  if (restores) {
    return phase === 'done' ? 'Development still holds the newer version. Publishing again brings it back.' : null;
  }
  return phase === 'running' && cancelled
    ? `Cancelling. ${environmentName} goes back to how it was before this publish.`
    : null;
}

const publishAdapter: JobKindAdapter<TrackedPublish> = {
  describe(entry) {
    const job = entry.job;
    const phase: JobPhase = !job
      ? 'running'
      : job.status === 'done'
        ? 'done'
        : job.status === 'failed'
          ? 'failed'
          : 'running';
    const restores = job ? job.kind === 'restore' : entry.restores;
    const progress = publishProgress({
      status: phase === 'failed' ? (entry.lastStep as PublishJobStatus) : (job?.status ?? 'queued'),
      restores,
      takesBackup: job?.takesBackup ?? false,
      backedUp: !!job?.backedUpAt,
      environmentName: entry.title,
    });
    const cancelled = !!job && cancelledPublishJobs().has(job.id);
    const title = restores
      ? restoreTitle(phase, entry.title)
      : phase === 'done'
        ? `${entry.title} is live`
        : phase === 'failed'
          ? `Publish to ${entry.title} ${cancelled ? 'cancelled' : 'failed'}`
          : `Publishing to ${entry.title}`;
    return {
      phase,
      headerIcon: restores ? ArchiveRestore : Rocket,
      cardTitle: title,
      dialogTitle: title,
      dialogNote: restores
        ? 'Closing this keeps the restore running; a progress card stays in the corner.'
        : 'Closing this keeps the publish running; a progress card stays in the corner.',
      steps: progress.steps,
      currentIndex: progress.index,
      totalSteps: progress.steps.length,
      stepLabel: job ? runningStepLabel(progress.steps, progress.index) : 'Starting',
      progressPercent: ((progress.index + 1) / progress.steps.length) * 100,
      error: cancelled ? null : (job?.error ?? null),
      notice: publishNotice(phase, restores, cancelled, entry.title),
      summary: phase === 'done' && !restores ? publishedSchedulesSummary(entry.title, entry.scheduleNames) : null,
      report: (job?.report ?? []).map((line) => publishReportText(line, entry.title, restores)),
      accentPulse: true,
    };
  },
  actions(entry, host) {
    const job = entry.job;
    if (job && job.kind !== 'restore' && CANCELLABLE_PUBLISH_STATUSES.has(job.status)) {
      const cancelling = cancelledPublishJobs().has(job.id);
      return [
        {
          label: cancelling ? 'Cancelling' : 'Cancel publish',
          icon: Ban,
          variant: 'outline',
          disabled: cancelling,
          onSelect: () => requestPublishCancel(entry, job.id),
        },
      ];
    }
    if (!job || job.status !== 'done') return [];
    return [
      ...(job.publicUrl
        ? [{ label: 'Open app', icon: ExternalLink, variant: 'outline' as const, href: job.publicUrl }]
        : []),
      {
        label: 'View environment',
        icon: Layers,
        variant: 'outline',
        onSelect: () => {
          const view = host.projectView(entry.projectId);
          if (view?.viewEnvironment) view.viewEnvironment(job.projectEnvironmentId);
          else host.navigate(entry.projectId);
          host.dismiss(entry.key);
        },
      },
    ];
  },
  sseUrl: (entry) => publishEventsUrl(entry.projectId, entry.id),
  onTerminal(entry, host) {
    host.qc.invalidateQueries({ queryKey: environmentKeys.forProject(entry.projectId) });
    host.qc.invalidateQueries({ queryKey: publishKeys.targets(entry.projectId) });
    if (entry.job?.status === 'done') host.projectView(entry.projectId)?.onPublishDone?.(entry.job);
  },
};

const duplicateAdapter: JobKindAdapter<TrackedDuplicate> = {
  describe(entry) {
    const job = entry.job;
    const phase: JobPhase = !job
      ? 'running'
      : job.status === 'completed'
        ? 'done'
        : job.status === 'failed'
          ? 'failed'
          : 'running';
    const runningIndex = job ? duplicateStepIndex(job.status) : 0;
    return {
      phase,
      headerIcon: Copy,
      cardTitle:
        phase === 'done'
          ? `${entry.title} copied`
          : phase === 'failed'
            ? 'Duplicate failed'
            : `Duplicating ${entry.title}`,
      dialogTitle:
        phase === 'done'
          ? `${entry.title} copied`
          : phase === 'failed'
            ? 'Duplicate failed'
            : `Duplicating ${entry.title}`,
      dialogNote: 'Closing this keeps the duplicate running; a progress card stays in the corner.',
      steps: withByteDetail(DUPLICATE_STEPS, 'copying', job?.bytesProcessed ?? 0, job?.bytesTotal ?? 0),
      currentIndex: phase === 'failed' ? duplicateStepIndex(entry.lastStep as DuplicateJobStatus) : runningIndex,
      totalSteps: DUPLICATE_STEPS.length,
      stepLabel: job ? runningStepLabel(DUPLICATE_STEPS, runningIndex) : 'Starting',
      progressPercent: ((runningIndex + 1) / DUPLICATE_STEPS.length) * 100,
      error: job?.error ?? null,
      notice: null,
      accentPulse: false,
    };
  },
  actions(entry, host) {
    if (entry.job?.status !== 'completed') return [];
    return [
      {
        label: 'Open project',
        icon: ExternalLink,
        variant: 'primary',
        onSelect: () => {
          host.navigate(entry.projectId);
          host.dismiss(entry.key);
        },
      },
    ];
  },
  sseUrl: (entry) => duplicateEventsUrl(entry.projectId),
  onTerminal(entry, host) {
    if (entry.job?.status === 'completed') host.qc.invalidateQueries({ queryKey: ['projects'] });
  },
};

const exportAdapter: JobKindAdapter<TrackedExport> = {
  describe(entry) {
    const job = entry.job;
    const phase: JobPhase = job.status === 'completed' ? 'done' : job.status === 'failed' ? 'failed' : 'running';
    const runningIndex = exportStepIndex(job.status);
    return {
      phase,
      headerIcon: Package,
      cardTitle: phase === 'done' ? 'Export ready' : phase === 'failed' ? 'Export failed' : `Exporting ${entry.title}`,
      dialogTitle:
        phase === 'done' ? 'Export ready' : phase === 'failed' ? 'Export failed' : `Exporting ${entry.title}`,
      dialogNote:
        'The export file contains live environment variable values and the full conversation — treat it as sensitive. Closing this keeps the export running; a progress card stays in the corner.',
      steps: withByteDetail(EXPORT_STEPS, 'archiving', job.bytesProcessed, job.bytesTotal),
      currentIndex: phase === 'failed' ? exportStepIndex(entry.lastStep as ExportJobStatus) : runningIndex,
      totalSteps: EXPORT_STEPS.length,
      stepLabel: runningStepLabel(EXPORT_STEPS, runningIndex),
      progressPercent: ((runningIndex + 1) / EXPORT_STEPS.length) * 100,
      error: job.error,
      notice: null,
      accentPulse: false,
    };
  },
  actions(entry, host) {
    const job = entry.job;
    if (job.status !== 'completed') return [];
    return [
      {
        label: 'Download',
        icon: Download,
        variant: 'primary',
        onSelect: () => {
          triggerExportDownload(entry.projectId, job.id, job.fileName ?? undefined);
          host.dismiss(entry.key);
        },
      },
    ];
  },
  sseUrl: (entry) => exportEventsUrl(entry.projectId),
  onTerminal() {},
};

function importSteps(entry: TrackedImport): ProgressStep[] {
  const job = entry.job;
  const upload = entry.upload;
  return IMPORT_STEPS.map((step) => {
    if (step.key === 'uploading') {
      return {
        label: step.label,
        detail:
          upload.phase === 'uploading'
            ? `${formatBytes(upload.bytesSent)} of ${formatBytes(upload.size)}`
            : 'Assembling the export file',
      };
    }
    if (step.key === 'unpacking' && job && job.bytesTotal > 0) {
      return { label: step.label, detail: `${formatBytes(job.bytesProcessed)} of ${formatBytes(job.bytesTotal)}` };
    }
    return { label: step.label, detail: step.detail };
  });
}

function importFailureTitle(failure: ImportUploadFailure): string {
  return failure.kind === 'upload' ? 'Upload interrupted' : 'Import failed';
}

function importFailureMessage(failure: ImportUploadFailure): string {
  return failure.kind === 'finalize-transient' ? `${failure.message} Your upload is safe.` : failure.message;
}

function importDismissLabel(entry: TrackedImport): string | undefined {
  const failure = entry.upload.failure;
  if (failure) return failure.kind === 'upload' ? 'Cancel' : 'Dismiss';
  return entry.upload.phase === 'enqueued' ? undefined : 'Cancel upload';
}

const importAdapter: JobKindAdapter<TrackedImport> = {
  describe(entry) {
    const job = entry.job;
    const upload = entry.upload;
    const failure = upload.failure;
    const phase: JobPhase = failure
      ? 'failed'
      : !job
        ? 'running'
        : job.status === 'completed'
          ? 'done'
          : job.status === 'failed'
            ? 'failed'
            : 'running';
    const runningIndex = job ? importStepIndex(job.status) : importStepIndex('uploading');
    const stepShare = 100 / IMPORT_STEPS.length;
    const uploadFraction = upload.size > 0 ? Math.min(upload.bytesSent / upload.size, 1) : 0;
    const transferring = !job && upload.phase === 'uploading';
    const title =
      phase === 'done'
        ? `${entry.title} imported`
        : phase === 'failed'
          ? failure
            ? importFailureTitle(failure)
            : 'Import failed'
          : `Importing ${entry.title}`;
    return {
      phase,
      headerIcon: Package,
      cardTitle: title,
      dialogTitle: title,
      dialogNote: job
        ? 'Closing this keeps the import running; a progress card stays in the corner.'
        : 'Closing this keeps the upload running; a progress card stays in the corner. Reloading or closing the tab cancels it.',
      steps: importSteps(entry),
      currentIndex: phase === 'failed' ? importStepIndex(entry.lastStep as ImportPhase) : runningIndex,
      totalSteps: IMPORT_STEPS.length,
      stepLabel: transferring
        ? `Uploading ${formatBytes(upload.bytesSent)} of ${formatBytes(upload.size)} · step 1 of ${IMPORT_STEPS.length}`
        : runningStepLabel(IMPORT_STEPS, runningIndex),
      progressPercent: transferring ? uploadFraction * stepShare : ((runningIndex + 1) / IMPORT_STEPS.length) * 100,
      error: failure ? importFailureMessage(failure) : (job?.error ?? null),
      notice: job?.agentFallbackFrom
        ? `The export's agent "${job.agentFallbackFrom}" isn't available here, so the default agent was used instead.`
        : null,
      accentPulse: false,
      dismissLabel: importDismissLabel(entry),
      dismissWhileRunning: !failure && upload.phase === 'uploading',
    };
  },
  actions(entry, host) {
    const failure = entry.upload.failure;
    if (failure) {
      if (!failure.resumable) return [];
      return [{ label: 'Retry', icon: RotateCcw, variant: 'primary', onSelect: () => host.retry(entry.key) }];
    }
    const projectId = entry.projectId;
    if (!projectId || entry.job?.status !== 'completed') return [];
    return [
      {
        label: 'Open project',
        icon: ExternalLink,
        variant: 'primary',
        onSelect: () => {
          host.navigate(projectId);
          host.dismiss(entry.key);
        },
      },
    ];
  },
  sseUrl: (entry) => (entry.projectId ? importEventsUrl(entry.projectId) : null),
  onTerminal(entry, host) {
    if (entry.job?.status === 'completed') host.qc.invalidateQueries({ queryKey: ['projects'] });
  },
  guardsUnload: (entry) => entry.upload.phase !== 'enqueued' && (entry.upload.failure?.resumable ?? true),
};

export function describeJob(entry: TrackedJob): JobDisplay {
  switch (entry.kind) {
    case 'publish':
      return publishAdapter.describe(entry);
    case 'duplicate':
      return duplicateAdapter.describe(entry);
    case 'export':
      return exportAdapter.describe(entry);
    case 'import':
      return importAdapter.describe(entry);
  }
}

export function jobActions(entry: TrackedJob, host: JobHost): JobActionDescriptor[] {
  switch (entry.kind) {
    case 'publish':
      return publishAdapter.actions(entry, host);
    case 'duplicate':
      return duplicateAdapter.actions(entry, host);
    case 'export':
      return exportAdapter.actions(entry, host);
    case 'import':
      return importAdapter.actions(entry, host);
  }
}

export function jobSseUrl(entry: TrackedJob): string | null {
  switch (entry.kind) {
    case 'publish':
      return publishAdapter.sseUrl(entry);
    case 'duplicate':
      return duplicateAdapter.sseUrl(entry);
    case 'export':
      return exportAdapter.sseUrl(entry);
    case 'import':
      return importAdapter.sseUrl(entry);
  }
}

export function jobGuardsUnload(entry: TrackedJob): boolean {
  switch (entry.kind) {
    case 'publish':
      return publishAdapter.guardsUnload?.(entry) ?? false;
    case 'duplicate':
      return duplicateAdapter.guardsUnload?.(entry) ?? false;
    case 'export':
      return exportAdapter.guardsUnload?.(entry) ?? false;
    case 'import':
      return importAdapter.guardsUnload?.(entry) ?? false;
  }
}

export function jobOnTerminal(entry: TrackedJob, host: JobHost): void {
  switch (entry.kind) {
    case 'publish':
      return publishAdapter.onTerminal(entry, host);
    case 'duplicate':
      return duplicateAdapter.onTerminal(entry, host);
    case 'export':
      return exportAdapter.onTerminal(entry, host);
    case 'import':
      return importAdapter.onTerminal(entry, host);
  }
}

export function parseJobFrame(raw: string): AnyJob {
  return JSON.parse(raw) as AnyJob;
}

export function framePhase(kind: JobKind, job: AnyJob): JobPhase {
  if (kind === 'publish') {
    return job.status === 'done' ? 'done' : job.status === 'failed' ? 'failed' : 'running';
  }
  return job.status === 'completed' ? 'done' : job.status === 'failed' ? 'failed' : 'running';
}
