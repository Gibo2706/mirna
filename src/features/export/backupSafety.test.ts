import { afterEach, expect, it, vi } from 'vitest';
import { db, FinanceDatabase } from '@/db/database';
import { resetAllFinanceData } from '@/db/commands';
import { SyncOperationRepository } from '@/db/sync/operation-repository';
import { SyncSnapshotRepository } from '@/db/sync/snapshot-repository';
import { disableSyncOnThisDevice } from '@/db/sync/repository';
import {
  ACTIVE_SYNC_VAULT_RECORD_ID,
  LOCAL_SYNC_DEVICE_RECORD_ID,
  SYNC_METADATA_RECORD_ID,
  type LocalSyncSetup,
} from '@/db/sync/records';
import { createOpaqueId, generateDeviceKeyPairs, randomBytes } from '@/domain/sync/crypto';
import { hashSyncOperation, openEncryptedOperation } from '@/domain/sync/operation';
import { checking, emptyFinanceData, expenseCategory, settings, tx } from '@/tests/factories';
import {
  createBackupEnvelope,
  parseBackup,
  replaceWithBackup,
  resetLocalFinanceData,
} from './backup';

const connect = async (database = db, vaultId = createOpaqueId()) => {
  const { signing } = await generateDeviceKeyPairs();
  const setup = {
    vault: { id: ACTIVE_SYNC_VAULT_RECORD_ID, vaultId, status: 'active', keyEpoch: 1 },
    device: {
      id: LOCAL_SYNC_DEVICE_RECORD_ID,
      vaultId,
      deviceId: createOpaqueId(),
      signingPrivateKey: signing.privateKey,
      signingPublicKey: signing.publicKey,
    },
    metadata: {
      id: SYNC_METADATA_RECORD_ID,
      vaultId,
      bootstrapMode: 'complete',
      lastServerCursor: 0,
      lastSnapshotRevision: 1,
      lastSnapshotHash: null,
    },
  } as LocalSyncSetup;
  await database.syncVault.put(setup.vault);
  await database.syncDevice.put(setup.device);
  await database.syncMetadata.put(setup.metadata);
  return setup;
};

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete({ disableAutoOpen: false });
});

it('a raw reset would ask every other device to decide about losing its data', async () => {
  const peer = new FinanceDatabase(crypto.randomUUID());
  try {
    const sender = await connect();
    const receiver = await connect(peer, sender.vault.vaultId);
    for (const [database, setup] of [
      [db, sender],
      [peer, receiver],
    ] as const) {
      await database.accounts.put(checking);
      await database.settings.put(settings);
      const snapshots = new SyncSnapshotRepository(database);
      const states = await snapshots.readEntityStatesForSnapshot(setup.vault.vaultId, {
        ...emptyFinanceData(),
        accounts: [checking],
        categories: [],
      });
      await snapshots.commitLocalSnapshot(setup, setup.metadata, states);
    }
    await resetAllFinanceData();
    expect(await db.settings.count()).toBe(0);
    const key = randomBytes(32);
    const outgoing = new SyncOperationRepository(db);
    const group = await outgoing.prepareNextGroup(sender, key);
    expect(group.map((row) => row.command)).toEqual(['account.delete', 'settings.delete']);
    const opened = await Promise.all(
      outgoing.envelopes(group).map(async (envelope, index) => {
        const operation = await openEncryptedOperation({
          envelope,
          vaultMasterKey: key,
          signingPublicKey: sender.device.signingPublicKey,
          expected: {
            vaultId: receiver.vault.vaultId,
            keyEpoch: 1,
            deviceId: sender.device.deviceId,
          },
        });
        return {
          operation,
          operationHash: await hashSyncOperation(operation),
          acceptedEnvelope: { ...envelope, serverCursor: index + 1 },
        };
      }),
    );
    const incoming = new SyncOperationRepository(peer);
    await incoming.stageRemoteOperations(receiver, opened, opened.length);
    // The peer keeps its data, but syncing waits for a decision there. That is why
    // the data screen refuses a reset while this device is connected.
    expect(await incoming.applyRemoteGroup(receiver, opened)).toBe('conflicted');
    expect(await peer.accounts.toArray()).toEqual([checking]);
    expect(await peer.settings.toArray()).toEqual([settings]);
    expect(await incoming.receivedGroups(receiver.vault.vaultId)).toHaveLength(0);
    expect(await peer.syncConflicts.count()).toBe(2);
  } finally {
    await peer.delete();
  }
});

const preview = (count: number, removeOld = false) => {
  const data = emptyFinanceData();
  const expense = (id: string, amount = 1) =>
    tx({ id, amount, type: 'expense', categoryId: expenseCategory.id });
  data.transactions = [expense('same'), expense('changed', removeOld ? 2 : 1)];
  if (!removeOld) data.transactions.push(expense('old'));
  else data.settings = [{ ...settings, appearance: 'dark', lastBackupAt: settings.createdAt }];
  for (let i = 0; i < count; i++) data.transactions.push(expense(String(i)));
  return parseBackup(JSON.stringify(createBackupEnvelope(data)));
};

it('rejects 999 additions + one edit + one deletion before clearing any data', async () => {
  await replaceWithBackup(preview(0));
  await connect();
  const clear = vi.spyOn(db.accounts, 'clear');
  await expect(replaceWithBackup(preview(999, true))).rejects.toThrow(
    /1\.001.*1\.000.*Isključi samo ovaj uređaj/,
  );
  expect(clear).not.toHaveBeenCalled();
  expect(await db.transactions.count()).toBe(3);
  expect(await db.syncOutbox.count()).toBe(0);
  await disableSyncOnThisDevice();
  await replaceWithBackup(preview(999, true));
  expect(await db.transactions.count()).toBe(1001);
  expect(await db.syncOutbox.count()).toBe(0);
});

it('allows exactly 1000 changes, excluding unchanged rows and local settings', async () => {
  await replaceWithBackup(preview(0));
  await connect();
  await replaceWithBackup(preview(998, true));
  const queued = await db.syncOutbox.toArray();
  expect(queued).toHaveLength(1000);
  expect(new Set(queued.map((row) => row.mutationGroupId)).size).toBe(1);
  expect(queued.filter((row) => row.command === 'transaction.delete')).toHaveLength(1);
  expect(queued.some((row) => row.entityType === 'settings')).toBe(false);
});

it.each(['complete', 'creator-upload'] as const)(
  'checks the vault again at reset time (%s)',
  async (mode) => {
    await replaceWithBackup(preview(0));
    await connect();
    await db.syncMetadata.update(SYNC_METADATA_RECORD_ID, { bootstrapMode: mode });
    const clear = vi.spyOn(db.accounts, 'clear');
    await expect(resetLocalFinanceData()).rejects.toThrow(/sinhronizacij/i);
    expect(clear).not.toHaveBeenCalled();
    expect(await db.settings.count()).toBe(1);
    expect(await db.syncOutbox.count()).toBe(0);
    await disableSyncOnThisDevice();
    await resetLocalFinanceData();
    expect(await db.accounts.count()).toBe(0);
    expect(await db.settings.count()).toBe(0);
  },
);

it('explains invalid backups in Serbian without validator text or field paths', () => {
  const broken = (change: (envelope: Record<string, unknown>) => void) => {
    const envelope = JSON.parse(JSON.stringify(createBackupEnvelope(emptyFinanceData()))) as Record<
      string,
      unknown
    >;
    change(envelope);
    return () => parseBackup(JSON.stringify(envelope));
  };
  const generic = /^Backup nije validan ili nije u podržanom formatu\./;
  expect(broken((value) => (value.schemaVersion = 9))).toThrow(generic);
  expect(broken((value) => (value.data = { accounts: 5 }))).toThrow(generic);
  expect(
    broken((value) => {
      const data = value.data as { transactions: unknown[] };
      data.transactions = [tx({ id: 'a', type: 'expense', amount: 0 })];
    }),
  ).toThrow('Backup nije validan: Iznos mora biti veći od nule.');
});
