import { expect, it } from 'vitest';
import { isWithin30Days, shouldRemindBackup } from './backupReminder';

const now = new Date('2027-01-01T12:00:00Z');
it.each([
  [undefined, true],
  ['2026-12-02T12:00:00Z', false],
  ['2026-12-02T11:59:59Z', true],
  ['2027-01-02T12:00:00Z', false],
] as const)('checks a strict 30 day threshold for %s', (lastBackupAt, expected) => {
  expect(shouldRemindBackup({ now, lastBackupAt, hasActivity: true, healthySync: false })).toBe(
    expected,
  );
});
it('stays quiet without activity or with healthy sync', () => {
  expect(shouldRemindBackup({ now, hasActivity: false, healthySync: false })).toBe(false);
  expect(shouldRemindBackup({ now, hasActivity: true, healthySync: true })).toBe(false);
});
it.each([
  [undefined, false],
  ['2026-12-02T12:00:00Z', true],
  ['2026-12-02T11:59:59Z', false],
] as const)('trusts sync only within 30 days of its last success: %s', (at, expected) => {
  expect(isWithin30Days(now, at)).toBe(expected);
});
