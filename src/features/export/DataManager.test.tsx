import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ToastProvider';
import { db } from '@/db/database';
import {
  ACTIVE_SYNC_VAULT_RECORD_ID,
  type SyncMetadataRecord,
  type SyncVaultRecord,
} from '@/db/sync/records';
import { disableSyncOnThisDevice } from '@/db/sync/repository';
import { emptyFinanceData, settings } from '@/tests/factories';
import * as backup from './backup';
import { DataManager } from './DataManager';

const runtime = vi.hoisted(() => vi.fn());
vi.mock('@/features/sync/runtime/SyncRuntimeProvider', () => ({ useOptionalSyncRuntime: runtime }));
const snapshot = { ...emptyFinanceData(), settingsRecord: settings };
const show = () =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <DataManager snapshot={snapshot} />
      </ToastProvider>
    </MemoryRouter>,
  );
const share = vi.fn<(payload: { files: File[] }) => Promise<void>>();
const canShare = vi.fn();
const shareButton = () => screen.getByRole('button', { name: 'Podeli rezervnu kopiju' });
const downloadButton = () => screen.getByRole('button', { name: 'Preuzmi rezervnu kopiju' });
// Chromium accepts any file in canShare() and rejects types outside its allow list only in share().
const allowListedShare = ({ files }: { files: File[] }) =>
  files.every((file) => /\.(txt|csv|pdf|png)$/.test(file.name) && file.type === 'text/plain')
    ? Promise.resolve()
    : Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
const connectVault = () =>
  db.syncVault.put({ id: ACTIVE_SYNC_VAULT_RECORD_ID, status: 'active' } as SyncVaultRecord);
const pickFile = (container: HTMLElement, text: () => Promise<string>) =>
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [{ text }] } });
beforeEach(async () => {
  runtime.mockReturnValue({ loadError: '' });
  share.mockImplementation(allowListedShare);
  await backup.replaceWithBackup(
    backup.parseBackup(JSON.stringify(backup.createBackupEnvelope(emptyFinanceData()))),
  );
  vi.stubGlobal('navigator', { share, canShare: canShare.mockReturnValue(true) });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  await db.delete({ disableAutoOpen: false });
});

it('replaces reset with the local disconnect path for a connected vault', async () => {
  await connectVault();
  show();
  expect(await screen.findByRole('link', { name: 'Sinhronizacija' })).toHaveAttribute(
    'href',
    '/more/sync',
  );
  expect(screen.queryByRole('button', { name: 'Obriši sve podatke' })).toBeNull();
  expect(screen.getByText(/Isključi samo ovaj uređaj/)).toBeVisible();
});
it('shares the copy as an allow-listed text file and records the date only after sharing completes', async () => {
  let finish!: () => void;
  share.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  show();
  fireEvent.click(shareButton());
  await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  const file = share.mock.calls[0][0].files[0];
  expect(file.type).toBe('text/plain');
  expect(file.name).toMatch(/^finance-backup-.*\.txt$/);
  expect((canShare.mock.calls[0][0] as { files: File[] }).files[0].type).toBe('text/plain');
  expect((await db.settings.get('settings'))?.lastBackupAt).toBeUndefined();
  finish();
  await waitFor(async () => expect((await db.settings.get('settings'))?.lastBackupAt).toBeTruthy());
});
it.each(['AbortError', 'NotAllowedError'])(
  'keeps the date on %s without downloading',
  async (name) => {
    share.mockRejectedValue(new DOMException('private', name));
    const download = vi.spyOn(backup, 'downloadText');
    show();
    fireEvent.click(shareButton());
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(shareButton()).toBeEnabled());
    expect(download).not.toHaveBeenCalled();
    expect(await db.settings.get('settings')).toEqual(settings);
    expect(screen.queryByText(/private/)).toBeNull();
    if (name === 'AbortError') expect(screen.queryByRole('alert')).toBeNull();
    else expect(screen.getByRole('alert')).toBeVisible();
  },
);
it('leaves only download on unsupported browsers and records no date on failure', async () => {
  canShare.mockReturnValue(false);
  vi.spyOn(backup, 'downloadText').mockImplementation(() => {
    throw new Error('private');
  });
  show();
  expect(screen.queryByRole('button', { name: 'Podeli rezervnu kopiju' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Preuzmi rezervnu kopiju' }));
  expect(await screen.findByRole('alert')).not.toHaveTextContent('private');
  expect(await db.settings.get('settings')).toEqual(settings);
});

it('shows safe restore guidance instead of hiding the reason or exposing storage details', async () => {
  const replace = vi
    .spyOn(backup, 'replaceWithBackup')
    .mockRejectedValueOnce(new backup.BackupLimitError(1001))
    .mockRejectedValueOnce(new Error('private'));
  const { container } = show();
  fireEvent.change(container.querySelector('input[type=file]')!, {
    target: {
      files: [
        {
          text: () =>
            Promise.resolve(JSON.stringify(backup.createBackupEnvelope(emptyFinanceData()))),
        },
      ],
    },
  });
  const restore = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Zameni postojeće podatke' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Zameni podatke' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  };
  await restore();
  expect(screen.getByRole('alert')).toHaveTextContent(/1\.001.*Isključi samo ovaj uređaj/);
  await restore();
  expect(replace).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('alert')).toHaveTextContent(/Kopija nije vraćena/);
  expect(screen.getByRole('alert')).not.toHaveTextContent('private');
});

it('records a started download if sharing the actual file is unsupported', async () => {
  canShare.mockImplementation(({ files }: { files: File[] }) => files[0].size < 100);
  const download = vi.spyOn(backup, 'downloadText').mockImplementation(() => {});
  show();
  fireEvent.click(shareButton());
  await waitFor(async () => expect((await db.settings.get('settings'))?.lastBackupAt).toBeTruthy());
  expect(download).toHaveBeenCalledTimes(1);
  expect(share).not.toHaveBeenCalled();
});

it('completes a share in a browser that enforces the allow list, and restore accepts the file', async () => {
  const { container } = show();
  fireEvent.click(shareButton());
  await waitFor(async () => expect((await db.settings.get('settings'))?.lastBackupAt).toBeTruthy());
  expect(screen.queryByRole('alert')).toBeNull();
  const accept = container.querySelector('input[type=file]')!.getAttribute('accept')!.split(',');
  expect(accept).toEqual(expect.arrayContaining(['.json', '.txt', 'text/plain']));
});

it('keeps the download available while a share never settles', async () => {
  share.mockReturnValue(new Promise<void>(() => {}));
  const download = vi.spyOn(backup, 'downloadText').mockImplementation(() => {});
  show();
  fireEvent.click(shareButton());
  await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  expect(downloadButton()).toBeEnabled();
  fireEvent.click(downloadButton());
  await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
});

it.each(['unreadable setup', 'sync-disabled build'])(
  'offers the local disconnect here for a leftover vault: %s',
  async (state) => {
    await connectVault();
    await db.syncMetadata.put({ id: 'sync-metadata', vaultId: 'v' } as SyncMetadataRecord);
    const clearSession = vi.fn();
    const refresh = vi.fn().mockResolvedValue(undefined);
    runtime.mockReturnValue(
      state === 'unreadable setup'
        ? {
            loadError: 'x',
            refresh,
            services: { clearSession, disableLocalDevice: disableSyncOnThisDevice },
          }
        : null,
    );
    show();
    const before = await db.accounts.toArray();
    fireEvent.click(await screen.findByRole('button', { name: 'Isključi samo ovaj uređaj' }));
    expect(screen.queryByRole('link', { name: 'Sinhronizacija' })).toBeNull();
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(/Finansijski podaci ostaju na ovom uređaju/);
    expect(dialog).toHaveTextContent(/drugi uređaji se ne menjaju/i);
    expect(await db.syncVault.count()).toBe(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Isključi ovaj uređaj' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Obriši sve podatke' }));
    expect(await db.syncVault.count()).toBe(0);
    expect(await db.syncMetadata.count()).toBe(0);
    expect(await db.accounts.toArray()).toEqual(before);
    expect(await db.settings.toArray()).toEqual([settings]);
    if (state === 'unreadable setup') {
      expect(clearSession).toHaveBeenCalledTimes(1);
      expect(refresh).toHaveBeenCalledTimes(1);
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Obriši sve' }));
    await waitFor(async () => expect(await db.settings.count()).toBe(0));
  },
);

it('does not reopen the reset dialog after a vault appeared and went away', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Obriši sve podatke' }));
  await screen.findByRole('alertdialog');
  await connectVault();
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  await db.syncVault.clear();
  await screen.findByRole('button', { name: 'Obriši sve podatke' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it.each([
  ['sync screen', { loadError: '' }, /Isključivanje je u odeljku „Sinhronizacija“/],
  ['this screen', null, /Isključivanje je na dnu ove strane/],
])('says where to disconnect after too many changes: %s', async (_name, sync, where) => {
  runtime.mockReturnValue(sync);
  await connectVault();
  vi.spyOn(backup, 'replaceWithBackup').mockRejectedValue(new backup.BackupLimitError(1001));
  const { container } = show();
  await screen.findByText(/Brisanje nije dostupno/);
  pickFile(container, () =>
    Promise.resolve(JSON.stringify(backup.createBackupEnvelope(emptyFinanceData()))),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Zameni postojeće podatke' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Zameni podatke' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(where);
  expect(alert).toHaveTextContent(/ponovo povežete.*zameniće uvezene podatke/);
});

it('hides browser errors when the chosen file cannot be read', async () => {
  const { container } = show();
  pickFile(container, () => Promise.reject(new Error('could not be read')));
  expect(await screen.findByRole('alert')).not.toHaveTextContent('could not be read');
});

it('points to the local disconnect when an unreadable setup blocks even a small restore', async () => {
  runtime.mockReturnValue(null);
  await connectVault();
  const { container } = show();
  await screen.findByText(/Brisanje nije dostupno/);
  pickFile(container, () =>
    Promise.resolve(JSON.stringify(backup.createBackupEnvelope(emptyFinanceData()))),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Zameni postojeće podatke' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Zameni podatke' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /netaknuti.*Isključi samo ovaj uređaj/,
  );
});

const copyWith = (accountCount: number, exportedAt: string) => {
  const data = emptyFinanceData();
  data.accounts = data.accounts.slice(0, accountCount);
  return JSON.stringify({ ...backup.createBackupEnvelope(data), exportedAt });
};

it('ignores a slower file chosen earlier and restores the copy that was shown', async () => {
  const replace = vi.spyOn(backup, 'replaceWithBackup').mockResolvedValue(undefined);
  const { container } = show();
  let finishFirst!: (raw: string) => void;
  pickFile(container, () => new Promise((resolve) => (finishFirst = resolve)));
  pickFile(container, () => Promise.resolve(copyWith(1, '2026-07-02T10:00:00.000Z')));
  fireEvent.click(await screen.findByRole('button', { name: 'Zameni postojeće podatke' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent(
    new Date('2026-07-02T10:00:00.000Z').toLocaleString('sr-Latn-RS'),
  );

  await act(() => {
    finishFirst(copyWith(2, '2026-07-01T10:00:00.000Z'));
    return Promise.resolve();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Zameni podatke' }));
  await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
  expect(replace.mock.calls[0][0].envelope.exportedAt).toBe('2026-07-02T10:00:00.000Z');
});

it('does not report a broken file that has been replaced by another choice', async () => {
  const { container } = show();
  let failFirst!: (reason: Error) => void;
  pickFile(container, () => new Promise((_, reject) => (failFirst = reject)));
  pickFile(container, () => Promise.resolve(copyWith(1, '2026-07-02T10:00:00.000Z')));
  await screen.findByRole('button', { name: 'Zameni postojeće podatke' });
  await act(() => {
    failFirst(new Error('x'));
    return Promise.resolve();
  });
  expect(screen.queryByRole('alert')).toBeNull();
});
