import type { PublishBackup } from '~/api/publish';

const backupMoment = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatBackupMoment(backup: PublishBackup): string {
  const takenAt = new Date(backup.createdAt);
  return Number.isNaN(takenAt.getTime()) ? '—' : backupMoment.format(takenAt);
}
