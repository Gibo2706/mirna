import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Account,
  Debt,
  FixedCommitment,
  LedgerTransaction,
  PlannedEvent,
  PlannedIncome,
  SavingsGoal,
} from '@/domain/types';
import { assertFinanceDataIntegrity } from '@/domain/integrity';
import { SYNC_CRYPTO_SUITE } from '@/domain/sync/constants';
import {
  createEncryptedKeyEnvelope,
  createOpaqueId,
  exportPublicEcKey,
  generateDeviceKeyPairs,
  generateLocalWrappingKey,
  generateRecoverySigningKeyPair,
  randomBytes,
} from '@/domain/sync/crypto';
import { createInitialManifest, manifestBodyHash } from '@/domain/sync/manifest';
import {
  hashSyncOperation,
  openEncryptedOperation,
  type SyncOperationV1,
} from '@/domain/sync/operation';
import {
  checking,
  expenseCategory,
  incomeCategory,
  monthlyCommitment,
  savings,
  settings,
  tx,
} from '@/tests/factories';
import {
  contributeToGoal,
  deleteCommitment,
  deleteTransaction,
  markCommitmentPaid,
  markPlannedEventPaid,
  markPlannedIncomeReceived,
  recordDebtPayment,
  restoreDeletedTransaction,
  saveAccount,
  saveCategory,
  saveCommitment,
  savePlannedEvent,
  saveTransaction,
  type DeletedTransaction,
} from './commands';
import { db, FinanceDatabase, financeTables } from './database';
import { replaceFinanceDataInTransaction } from './finance-data';
import { readFinanceData } from './queries';
import { SyncOperationRepository } from './sync/operation-repository';
import {
  ACTIVE_SYNC_VAULT_RECORD_ID,
  LOCAL_SYNC_DEVICE_RECORD_ID,
  SYNC_METADATA_RECORD_ID,
  localVaultKeyRecordId,
  type LocalSyncSetup,
} from './sync/records';
import { writeLocalSyncSetup } from './sync/repository';

const eventFund: Account = { ...savings, id: 'event-fund', name: 'Put', openingBalance: 1_500 };
const rent: FixedCommitment = {
  ...monthlyCommitment,
  name: 'Kirija',
  dueDay: 15,
  endDate: undefined,
};
const goal: SavingsGoal = {
  id: 'goal',
  name: 'Put na more',
  emoji: 'P',
  targetAmount: 2_000,
  linkedAccountId: eventFund.id,
  plannedMonthlyContribution: 500,
  contributionOverrides: {},
  goalType: 'sinking',
  archived: false,
  createdAt: checking.createdAt,
};
const event: PlannedEvent = {
  id: 'event',
  title: 'Put na more',
  date: '2026-08-10',
  plannedAmount: 2_000,
  categoryId: expenseCategory.id,
  accountId: eventFund.id,
  linkedGoalId: goal.id,
  createdAt: checking.createdAt,
};
const debt: Debt = {
  id: 'debt',
  creditor: 'Banka',
  originalAmount: 5_000,
  priority: 'medium',
  status: 'open',
  paymentOverrides: {},
  createdAt: checking.createdAt,
};
const income: PlannedIncome = {
  id: 'salary',
  name: 'Plata',
  amount: 80_000,
  categoryId: incomeCategory.id,
  accountId: checking.id,
  frequency: 'monthly',
  startDate: '2026-07-01',
  expectedDay: 5,
  active: true,
  isPrimarySalary: true,
  createdAt: checking.createdAt,
};
const coffee = tx({
  id: 'coffee',
  type: 'expense',
  amount: 300,
  categoryId: expenseCategory.id,
  notes: 'Dve kafe',
  source: 'quick-add',
});

const payRent = (date = '2026-07-15', extra: { fundingAccountId?: string } = {}) =>
  markCommitmentPaid({
    occurrenceKey: `${rent.id}:${date}`,
    name: rent.name,
    amount: rent.amount,
    date,
    accountId: checking.id,
    categoryId: expenseCategory.id,
    ...extra,
  });
const payEvent = () => markPlannedEventPaid({ eventId: event.id, topUpFromAccountId: checking.id });
const payDebt = (amount: number) =>
  recordDebtPayment({
    debtId: debt.id,
    accountId: checking.id,
    categoryId: expenseCategory.id,
    amount,
    date: '2026-07-20',
  });
const receiveSalary = () =>
  markPlannedIncomeReceived({
    plannedIncomeId: income.id,
    occurrenceKey: `income:${income.id}:2026-07`,
    month: '2026-07',
    receivedDate: '2026-07-05',
  });
const remove = async (id: string): Promise<DeletedTransaction> => {
  const deleted = await deleteTransaction(id);
  if (!deleted) throw new Error('Nothing was deleted.');
  return deleted;
};

const syncTables = [
  db.syncVault,
  db.syncDevice,
  db.syncKeys,
  db.syncMetadata,
  db.syncOutbox,
  db.syncInbox,
  db.syncFrontier,
  db.syncEntityStates,
];

beforeEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([...financeTables(), ...syncTables].map((table) => table.clear()));
  await db.accounts.bulkAdd([checking, { ...savings, openingBalance: 10_000 }, eventFund]);
  await db.categories.bulkAdd([expenseCategory, incomeCategory]);
  await db.settings.add(settings);
  await db.commitments.add(rent);
  await db.plannedIncomes.add(income);
  await db.goals.add(goal);
  await db.plannedEvents.add(event);
  await db.debts.add(debt);
});

const flows: [string, () => Promise<string>][] = [
  [
    'a manual expense',
    async () => {
      await saveTransaction(coffee);
      return coffee.id;
    },
  ],
  ['a commitment payment', () => payRent()],
  ['a payment funded from savings', () => payRent('2026-07-15', { fundingAccountId: savings.id })],
  ['a topped-up event payment that used its goal', payEvent],
  ['a partial debt payment', () => payDebt(2_000)],
  ['the payment that closed a debt', () => payDebt(5_000)],
  ['a received planned income', receiveSalary],
  [
    'a goal contribution',
    () =>
      contributeToGoal({
        goalId: goal.id,
        fromAccountId: checking.id,
        amount: 500,
        date: '2026-07-20',
      }),
  ],
];

describe('undoing a deletion', () => {
  it.each(flows)('puts back exactly what deleting %s changed', async (_label, record) => {
    const id = await record();
    const before = await readFinanceData();
    const deleted = await remove(id);
    expect(await readFinanceData()).not.toEqual(before);
    await restoreDeletedTransaction(deleted);
    const after = await readFinanceData();
    expect(after).toEqual(before);
    assertFinanceDataIntegrity(after);
  });

  it('returns nothing to undo for a transaction that is already gone', async () => {
    expect(await deleteTransaction('missing')).toBeUndefined();
  });

  it('restores a payment whose plan already had another due day when it was deleted', async () => {
    const id = await payRent();
    await saveCommitment({ ...rent, dueDay: 20 });
    const before = await readFinanceData();
    await restoreDeletedTransaction(await remove(id));
    expect(await readFinanceData()).toEqual(before);
  });

  it('closes the debt when a payment made in the meantime leaves only the restored amount', async () => {
    const deleted = await remove(await payDebt(2_000));
    await payDebt(3_000);
    await restoreDeletedTransaction(deleted);
    expect((await db.debts.get(debt.id))?.status).toBe('paid');
    assertFinanceDataIntegrity(await readFinanceData());
  });

  it('writes nothing when a later step fails', async () => {
    const deleted = await remove(await payEvent());
    const before = await readFinanceData();
    vi.spyOn(db.goals, 'put').mockRejectedValueOnce(new Error('synthetic goal failure'));
    await expect(restoreDeletedTransaction(deleted)).rejects.toThrow('synthetic goal failure');
    expect(await readFinanceData()).toEqual(before);
  });
});

describe('refusing an undo after the world moved on', () => {
  const refused: [string, () => Promise<string>, () => Promise<unknown>, string][] = [
    ['the bill was paid again', () => payRent(), () => payRent(), 'ponovo plaćena'],
    [
      'the month was paid again under a new due day',
      () => payRent(),
      async () => {
        await saveCommitment({ ...rent, dueDay: 20 });
        await payRent('2026-07-20');
      },
      'ponovo plaćena',
    ],
    ['the income was received again', receiveSalary, receiveSalary, 'ponovo primljen'],
    ['the event got another payment', payEvent, payEvent, 'ponovo plaćen'],
    [
      'the event was changed',
      payEvent,
      () => savePlannedEvent({ ...event, linkedGoalId: undefined }),
      'promenjen',
    ],
    ['the debt was repaid', () => payDebt(5_000), () => payDebt(5_000), 'otplaćen'],
    ['the debt has less left', () => payDebt(3_000), () => payDebt(2_500), 'otplaćen'],
    ['the plan was deleted', () => payRent(), () => deleteCommitment(rent.id), 'ne postoji'],
    [
      'the plan got another frequency',
      () => payRent(),
      () => saveCommitment({ ...rent, frequency: 'yearly' }),
      'promenjena',
    ],
    [
      'the account was archived',
      flows[0][1],
      async () => {
        await db.accounts.update(checking.id, { archived: true });
      },
      'arhiviran',
    ],
    ['the account was deleted', flows[0][1], () => db.accounts.delete(checking.id), 'ne postoji'],
    [
      'the category was archived',
      flows[0][1],
      () => saveCategory({ ...expenseCategory, archived: true }),
      'arhivirana',
    ],
    [
      'the category was deleted',
      flows[0][1],
      () => db.categories.delete(expenseCategory.id),
      'ne postoji',
    ],
    [
      'the category changed its kind',
      flows[0][1],
      () => db.categories.update(expenseCategory.id, { kind: 'income' }),
      'rashodnu kategoriju',
    ],
    [
      'the money was spent elsewhere',
      flows[0][1],
      () => saveTransaction(tx({ id: 'spent', type: 'expense', amount: 99_800 })),
      'nema dovoljno novca',
    ],
    [
      'the savings that paid the bill were spent',
      () => payRent('2026-07-15', { fundingAccountId: savings.id }),
      () =>
        saveTransaction(tx({ id: 'spent', type: 'expense', amount: 9_000, accountId: savings.id })),
      'nema dovoljno novca',
    ],
    [
      'the funding account is no longer savings',
      () => payRent('2026-07-15', { fundingAccountId: savings.id }),
      () => saveAccount({ ...savings, openingBalance: 10_000, protected: false }),
      'promenjen',
    ],
  ];

  it.each(refused)('changes nothing when %s', async (_label, record, meanwhile, message) => {
    const deleted = await remove(await record());
    await meanwhile();
    const before = await readFinanceData();
    await expect(restoreDeletedTransaction(deleted)).rejects.toThrow(message);
    expect(await readFinanceData()).toEqual(before);
  });

  it('restores once, even when both attempts start together', async () => {
    const deleted = await remove(await payRent());
    const results = await Promise.allSettled([
      restoreDeletedTransaction(deleted),
      restoreDeletedTransaction(deleted),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(restoreDeletedTransaction(deleted)).rejects.toThrow('već vraćena');
    expect(await db.transactions.count()).toBe(1);
  });
});

const NOW = '2026-07-31T12:00:00.000Z';

const createSetup = async (): Promise<{ setup: LocalSyncSetup; vaultMasterKey: Uint8Array }> => {
  const vaultId = createOpaqueId();
  const deviceId = createOpaqueId();
  const [deviceKeys, recoveryKeys, localWrappingKey] = await Promise.all([
    generateDeviceKeyPairs(),
    generateRecoverySigningKeyPair(),
    generateLocalWrappingKey(),
  ]);
  const authorizationExpiresAt = '2026-08-30T12:00:00.000Z';
  const manifest = await createInitialManifest({
    vaultId,
    recoveryLookupId: createOpaqueId(),
    transitionId: createOpaqueId(),
    device: {
      deviceId,
      publicKeys: {
        signing: await exportPublicEcKey(deviceKeys.signing.publicKey),
        agreement: await exportPublicEcKey(deviceKeys.agreement.publicKey),
      },
      authorizedAt: NOW,
      authorizationExpiresAt,
    },
    recoverySigningPublicKey: recoveryKeys.publicKey,
    signingPrivateKey: deviceKeys.signing.privateKey,
    createdAt: NOW,
  });
  const lastManifestHash = await manifestBodyHash(manifest);
  const vaultMasterKey = randomBytes(32);
  const encryptedKey = await createEncryptedKeyEnvelope(vaultMasterKey, localWrappingKey, {
    protocolVersion: 1,
    suite: SYNC_CRYPTO_SUITE,
    vaultId,
    keyEpoch: 1,
    objectType: 'local-vault-key',
    objectId: createOpaqueId(),
    creatingDeviceId: deviceId,
    recoveryLookupId: null,
    parentManifestHash: lastManifestHash,
  });
  const dates = { createdAt: NOW, updatedAt: NOW };
  return {
    vaultMasterKey,
    setup: {
      vault: {
        id: ACTIVE_SYNC_VAULT_RECORD_ID,
        vaultId,
        protocolVersion: 1,
        cryptoSuite: SYNC_CRYPTO_SUITE,
        keyEpoch: 1,
        status: 'active',
        manifest,
        ...dates,
      },
      device: {
        id: LOCAL_SYNC_DEVICE_RECORD_ID,
        vaultId,
        deviceId,
        displayName: 'Test uređaj',
        signingPrivateKey: deviceKeys.signing.privateKey,
        signingPublicKey: deviceKeys.signing.publicKey,
        agreementPrivateKey: deviceKeys.agreement.privateKey,
        agreementPublicKey: deviceKeys.agreement.publicKey,
        localWrappingKey,
        authorizationExpiresAt,
        ...dates,
      },
      vaultKey: {
        id: localVaultKeyRecordId(vaultId, 1),
        vaultId,
        keyEpoch: 1,
        purpose: 'vault-master-key',
        encryptedKey,
        createdAt: NOW,
      },
      metadata: {
        id: SYNC_METADATA_RECORD_ID,
        vaultId,
        localSchemaVersion: 1,
        firstUploadConsent: 'accepted',
        lastServerCursor: 0,
        lastSnapshotServerCursor: 0,
        lastSnapshotRevision: 0,
        lastSnapshotId: null,
        lastSnapshotHash: null,
        lastSnapshotContentHash: null,
        lastManifestHash,
        lastLocalDataHash: null,
        enabledAt: NOW,
        bootstrapMode: 'complete',
      },
    },
  };
};

describe('undo in an active vault', () => {
  const pause = () => new Promise((done) => setTimeout(done, 5));

  /** Another device of the same vault, starting from the data saved here. */
  const connectSecondDevice = async () => {
    const { setup, vaultMasterKey } = await createSetup();
    await writeLocalSyncSetup(setup, db);
    const other = new FinanceDatabase(`mirna-undo-${crypto.randomUUID()}`);
    const start = await readFinanceData();
    await other.transaction('rw', financeTables(other), () =>
      replaceFinanceDataInTransaction(other, start),
    );
    await other.syncMetadata.put(setup.metadata);
    const sender = new SyncOperationRepository(db);
    const receiver = new SyncOperationRepository(other);
    let cursor = 0;

    /** Sends every waiting group and returns the operations the other device applied. */
    const sync = async (): Promise<SyncOperationV1[]> => {
      const sent: SyncOperationV1[] = [];
      for (;;) {
        const group = await sender.prepareNextGroup(setup, vaultMasterKey);
        if (!group.length) return sent;
        const opened = [];
        for (const record of group) {
          const [envelope] = sender.envelopes([record]);
          const operation = await openEncryptedOperation({
            envelope,
            vaultMasterKey,
            signingPublicKey: setup.device.signingPublicKey,
            expected: {
              vaultId: setup.vault.vaultId,
              keyEpoch: 1,
              deviceId: setup.device.deviceId,
            },
          });
          const operationHash = await hashSyncOperation(operation);
          cursor += 1;
          await sender.recordAcceptedLocal(setup, record, cursor, operationHash);
          opened.push({
            acceptedEnvelope: { ...envelope, serverCursor: cursor },
            operation,
            operationHash,
          });
        }
        await receiver.stageRemoteOperations(setup, opened, cursor);
        expect(await receiver.applyRemoteGroup(setup, opened)).toBe('applied');
        sent.push(...opened.map(({ operation }) => operation));
      }
    };
    const otherData = async () => {
      const values = await Promise.all(financeTables(other).map((table) => table.toArray()));
      return values as unknown[];
    };
    const localData = async () =>
      (await Promise.all(financeTables().map((table) => table.toArray()))) as unknown[];
    return { sync, otherData, localData, other };
  };

  it.each(flows)(
    'sends restoring %s as ordinary changes the second device accepts',
    async (_label, record) => {
      const id = await record();
      const { sync, otherData, localData, other } = await connectSecondDevice();
      const before = await localData();

      const deleted = await remove(id);
      const deletions = await sync();
      expect(await otherData()).toEqual(await localData());
      expect(await otherData()).not.toEqual(before);

      await pause();
      await restoreDeletedTransaction(deleted);
      const restorations = await sync();
      expect(await localData()).toEqual(before);
      expect(await otherData()).toEqual(before);
      expect(await db.syncOutbox.count()).toBe(0);

      const entity = ({ command }: SyncOperationV1) => `${command.entityType}:${command.entityId}`;
      expect(restorations.map(entity).sort()).toEqual(deletions.map(entity).sort());
      expect(new Set(restorations.map(({ mutationGroupId }) => mutationGroupId)).size).toBe(1);
      const restored = restorations.find(({ command }) => command.entityId === id)!;
      expect(restored.command).toMatchObject({
        type: 'transaction.upsert',
        precondition: { entityVersion: 2, tombstone: true },
        result: { entityVersion: 3, tombstone: false },
      });
      other.close();
      await other.delete();
    },
  );

  it('survives being offline for the deletion, the undo and a later edit', async () => {
    await saveTransaction(coffee);
    const { sync, otherData, localData, other } = await connectSecondDevice();
    const deleted = await remove(coffee.id);
    await pause();
    await restoreDeletedTransaction(deleted);
    await pause();
    const edited: LedgerTransaction = { ...coffee, amount: 350 };
    await saveTransaction(edited);
    expect(await sync()).toHaveLength(3);
    expect(await otherData()).toEqual(await localData());
    expect(await other.transactions.get(coffee.id)).toEqual(edited);
    other.close();
    await other.delete();
  });

  it('queues nothing for a refused undo', async () => {
    await connectSecondDevice();
    const deleted = await remove(await payRent());
    await payRent();
    const queued = await db.syncOutbox.count();
    await expect(restoreDeletedTransaction(deleted)).rejects.toThrow('ponovo plaćena');
    expect(await db.syncOutbox.count()).toBe(queued);
  });
});
