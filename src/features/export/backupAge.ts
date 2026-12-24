import { differenceInCalendarDays } from 'date-fns';

const relativeDay = new Intl.RelativeTimeFormat('sr-Latn-RS', { numeric: 'auto' });

export const backupAge = (
  lastBackupAt?: string,
  now = new Date(),
): { days: number; label: string } | null => {
  if (!lastBackupAt) return null;
  const days = Math.max(0, differenceInCalendarDays(now, new Date(lastBackupAt)));
  return { days, label: relativeDay.format(-days, 'day') };
};
