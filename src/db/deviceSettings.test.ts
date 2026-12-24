import { beforeEach, describe, expect, it, vi } from 'vitest';
import { settings } from '@/tests/factories';
import { updateSettings } from './commands';
import { db } from './database';
import { SyncMutationAudit } from './sync/mutation-audit';

describe('settings that belong to one device', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await db.settings.clear();
    await db.settings.put(settings);
  });

  it.each([
    { appearance: 'dark' as const },
    { installHintDismissed: true },
    { lastBackupAt: '2026-07-20T10:00:00.000Z' },
    // A form that also sends an unchanged shared value changes nothing for other devices.
    { appearance: 'dark' as const, baseMonthlyIncome: settings.baseMonthlyIncome },
  ])('saves %o without a new change time', async (changes) => {
    await updateSettings(changes);
    expect(await db.settings.get('settings')).toEqual({ ...settings, ...changes });
  });

  it('marks a change that other devices need', async () => {
    const upsert = vi.spyOn(SyncMutationAudit.prototype, 'upsert');
    await updateSettings({ appearance: 'dark', baseMonthlyIncome: 120_000 });
    const saved = await db.settings.get('settings');
    expect(saved).toMatchObject({ appearance: 'dark', baseMonthlyIncome: 120_000 });
    expect(saved?.updatedAt).not.toBe(settings.updatedAt);
    expect(upsert).toHaveBeenCalledWith('settings', settings, saved);
  });
});
