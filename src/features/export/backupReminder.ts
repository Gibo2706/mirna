const THIRTY_DAYS = 30 * 86_400_000;

export const isWithin30Days = (now: Date, at?: string): boolean =>
  Boolean(at) && now.getTime() - Date.parse(at!) <= THIRTY_DAYS;

export function shouldRemindBackup({
  now,
  lastBackupAt,
  hasActivity,
  healthySync,
}: {
  now: Date;
  lastBackupAt?: string;
  hasActivity: boolean;
  healthySync: boolean;
}): boolean {
  if (!hasActivity || healthySync) return false;
  return !isWithin30Days(now, lastBackupAt);
}
