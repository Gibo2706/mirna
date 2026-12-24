import { afterEach, describe, expect, it, vi } from 'vitest';
import { calculateAccountBalances } from '@/domain/calculations';
import { getCommitmentOccurrences } from '@/domain/recurrence';
import { createSyncFinanceData } from '@/domain/sync/snapshot';
import type {
  Debt,
  FinanceData,
  LedgerTransaction,
  PlannedEvent,
  PlannedIncome,
  SavingsGoal,
} from '@/domain/types';
import { createBackupEnvelope, parseBackup } from '@/features/export/backup';
import {
  checking,
  emptyFinanceData,
  expenseCategory,
  incomeCategory,
  monthlyCommitment,
  savings,
  tx,
} from '@/tests/factories';
import {
  closeTestDevices,
  compactAcross,
  createPairedDevices,
  type TestDevice,
} from '@/tests/twoDeviceSync';
import type { FinanceDatabase } from '../database';
import { conflictFingerprint } from './conflict-repository';

const active = vi.hoisted((): { database?: unknown } => ({}));

// The real commands write to the shared `db`; here it points at the device in use.
vi.mock('../database', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    db: new Proxy(
      {},
      {
        get: (_target, key) => {
          const database = active.database as Record<PropertyKey, unknown>;
          const value = database[key];
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(database)
            : value;
        },
      },
    ),
  };
});

const commands = await import('../commands');

const KEY = `${monthlyCommitment.id}:2026-07-31`;
const income: PlannedIncome = {
  id: 'salary',
  name: 'Plata',
  amount: 90_000,
  categoryId: incomeCategory.id,
  accountId: checking.id,
  frequency: 'monthly',
  startDate: '2026-07-01',
  expectedDay: 10,
  active: true,
  isPrimarySalary: true,
  createdAt: '2026-07-01T00:00:00.000Z',
};
const goal: SavingsGoal = {
  id: 'goal',
  name: 'Registracija',
  emoji: 'A',
  targetAmount: 20_000,
  linkedAccountId: savings.id,
  plannedMonthlyContribution: 0,
  contributionOverrides: {},
  goalType: 'sinking',
  archived: false,
  createdAt: '2026-07-01T00:00:00.000Z',
};
const event: PlannedEvent = {
  id: 'event',
  title: 'Registracija auta',
  date: '2026-07-20',
  plannedAmount: 20_000,
  categoryId: expenseCategory.id,
  accountId: savings.id,
  linkedGoalId: goal.id,
  createdAt: '2026-07-01T00:00:00.000Z',
};
const debt: Debt = {
  id: 'debt',
  creditor: 'Marko',
  originalAmount: 10_000,
  priority: 'medium',
  status: 'open',
  paymentOverrides: {},
  createdAt: '2026-07-01T00:00:00.000Z',
};

const free = { ...expenseCategory, id: 'free', name: 'Razno' };

const baseData = (): FinanceData => ({
  ...emptyFinanceData(),
  accounts: [checking, { ...savings, openingBalance: 15_000 }],
  commitments: [monthlyCommitment],
  plannedIncomes: [income],
  goals: [goal],
  plannedEvents: [event],
  debts: [debt],
});

const on = async <T>(device: TestDevice, action: () => Promise<T>): Promise<T> => {
  active.database = device.database;
  const result = await action();
  // Outbox groups are ordered by their millisecond timestamp.
  await new Promise((resolve) => setTimeout(resolve, 3));
  return result;
};

const payBill = (
  device: TestDevice,
  options: { amount?: number; date?: string; fromSavings?: boolean } = {},
) =>
  on(device, () =>
    commands.markCommitmentPaid({
      occurrenceKey: KEY,
      name: monthlyCommitment.name,
      amount: monthlyCommitment.amount,
      date: '2026-07-31',
      accountId: monthlyCommitment.accountId,
      categoryId: monthlyCommitment.categoryId,
      actualAmount: options.amount,
      paymentDate: options.date,
      fundingAccountId: options.fromSavings ? savings.id : undefined,
    }),
  );

const finance = (database: FinanceDatabase): Promise<FinanceData> =>
  import('../finance-data').then(({ readFinanceDataInTransaction }) =>
    readFinanceDataInTransaction(database),
  );

const pending = (device: TestDevice) => device.conflicts.pending(device.setup.vault.vaultId);

const resolve = async (device: TestDevice, choice: 'local' | 'remote') => {
  const [conflict] = await pending(device);
  await on(device, () =>
    device.conflicts.resolveOperationGroup(
      device.setup.vault.vaultId,
      conflict.mutationGroupId!,
      choice,
    ),
  );
};

const byId = <T extends { id: string }>(values: readonly T[]) =>
  [...values].sort((left, right) => left.id.localeCompare(right.id));

const comparable = (data: FinanceData) => {
  const synced = createSyncFinanceData(data);
  return Object.fromEntries(
    Object.entries(synced).map(([name, values]) => [name, byId(values as { id: string }[])]),
  );
};

const states = async (device: TestDevice) =>
  byId(await device.database.syncEntityStates.toArray()).map((state) => ({
    id: state.id,
    version: state.entityVersion,
    hash: state.stateHash,
    tombstone: state.tombstone,
  }));

/** Equal money, equal causal state, no question left, and every export path works. */
const expectConverged = async (...devices: TestDevice[]): Promise<FinanceData> => {
  for (let round = 0; round < 2; round += 1) {
    for (const device of devices) await device.sync();
  }
  const [first, ...others] = devices;
  const expected = await finance(first.database);
  for (const device of devices) {
    expect(await pending(device)).toEqual([]);
    expect(await device.database.syncOutbox.count()).toBe(0);
    expect(
      await device.database.syncInbox.filter((item) => item.state === 'received').count(),
    ).toBe(0);
    const data = await finance(device.database);
    expect(() => parseBackup(JSON.stringify(createBackupEnvelope(data)))).not.toThrow();
  }
  for (const device of others) {
    const data = await finance(device.database);
    expect(comparable(data)).toEqual(comparable(expected));
    expect(calculateAccountBalances(data.accounts, data.transactions)).toEqual(
      calculateAccountBalances(expected.accounts, expected.transactions),
    );
    expect(await states(device)).toEqual(await states(first));
    expect(await compactAcross(first, device)).toBe(true);
    expect(await compactAcross(device, first)).toBe(true);
  }
  return expected;
};

/** Both devices act offline, `first` reaches the server first, `decider` answers. */
const bothSettle = async (
  data: FinanceData,
  actions: readonly [
    (device: TestDevice) => Promise<unknown>,
    (device: TestDevice) => Promise<unknown>,
  ],
  first: 0 | 1,
) => {
  const { devices, log } = await createPairedDevices(data);
  await actions[0](devices[0]);
  await actions[1](devices[1]);
  await devices[first].sync();
  const second = devices[1 - first];
  const before = await finance(second.database);
  await second.sync();
  expect(await finance(second.database)).toEqual(before);
  const beforeFirst = await finance(devices[first].database);
  await devices[first].sync();
  expect(await finance(devices[first].database)).toEqual(beforeFirst);
  for (const device of devices) expect((await pending(device)).length).toBeGreaterThan(0);
  return { devices, log };
};

const receiveSalary = (amount: number) => (device: TestDevice) =>
  on(device, () =>
    commands.markPlannedIncomeReceived({
      plannedIncomeId: income.id,
      occurrenceKey: `income:${income.id}:2026-07`,
      month: '2026-07',
      receivedDate: '2026-07-10',
      amount,
    }),
  );

const payEvent =
  (amount: number, options: { paymentAccountId?: string; topUpFromAccountId?: string } = {}) =>
  (device: TestDevice) =>
    on(device, () =>
      commands.markPlannedEventPaid({ eventId: event.id, actualAmount: amount, ...options }),
    );

const payDebt = (amount: number) => (device: TestDevice) =>
  on(device, () =>
    commands.recordDebtPayment({
      debtId: debt.id,
      accountId: checking.id,
      categoryId: expenseCategory.id,
      amount,
      date: '2026-07-15',
    }),
  );

const spend = (device: TestDevice, id: string, amount: number) =>
  on(device, () =>
    commands.saveTransaction({
      id,
      type: 'expense',
      amount,
      accountId: checking.id,
      categoryId: expenseCategory.id,
      date: '2026-07-16',
      description: id,
      source: 'manual',
      createdAt: '2026-07-16T10:00:00.000Z',
    }),
  );

const settlements: ReadonlyArray<{
  name: string;
  actions: readonly [
    (device: TestDevice) => Promise<unknown>,
    (device: TestDevice) => Promise<unknown>,
  ];
  settled: (data: FinanceData) => Array<{ amount: number }>;
  amounts: readonly [number, number];
  transactions: readonly [number, number];
}> = [
  {
    name: 'a bill',
    actions: [(a) => payBill(a, { amount: 3_730 }), (b) => payBill(b, { amount: 3_900 })],
    settled: (data) => data.transactions.filter((item) => item.occurrenceKey === KEY),
    amounts: [3_730, 3_900],
    transactions: [1, 1],
  },
  {
    name: 'a bill funded from savings on both devices',
    actions: [
      (a) => payBill(a, { amount: 3_730, fromSavings: true }),
      (b) => payBill(b, { amount: 3_900, fromSavings: true, date: '2026-08-01' }),
    ],
    settled: (data) => data.transactions.filter((item) => item.occurrenceKey === KEY),
    amounts: [3_730, 3_900],
    transactions: [2, 2],
  },
  {
    name: 'a bill funded from savings on one device',
    actions: [
      (a) => payBill(a, { amount: 3_730, fromSavings: true }),
      (b) => payBill(b, { amount: 3_900 }),
    ],
    settled: (data) => data.transactions.filter((item) => item.occurrenceKey === KEY),
    amounts: [3_730, 3_900],
    transactions: [2, 1],
  },
  {
    name: 'a planned income',
    actions: [receiveSalary(90_000), receiveSalary(91_500)],
    settled: (data) => data.transactions.filter((item) => item.plannedIncomeId === income.id),
    amounts: [90_000, 91_500],
    transactions: [1, 1],
  },
  {
    name: 'an event topped up and paid from its goal',
    actions: [
      payEvent(20_000, { topUpFromAccountId: checking.id }),
      payEvent(21_000, { topUpFromAccountId: checking.id }),
    ],
    settled: (data) => data.transactions.filter((item) => item.plannedEventId === event.id),
    amounts: [20_000, 21_000],
    transactions: [2, 2],
  },
  {
    name: 'an event paid from its goal on one device and from spending money on the other',
    actions: [
      payEvent(20_000, { topUpFromAccountId: checking.id }),
      payEvent(21_000, { paymentAccountId: checking.id }),
    ],
    settled: (data) => data.transactions.filter((item) => item.plannedEventId === event.id),
    amounts: [20_000, 21_000],
    transactions: [2, 1],
  },
];

describe('two devices settle the same obligation while offline', () => {
  afterEach(closeTestDevices);

  for (const scenario of settlements) {
    for (const first of [0, 1] as const) {
      for (const decider of [0, 1] as const) {
        for (const choice of ['local', 'remote'] as const) {
          it(`${scenario.name}: ${'AB'[first]} syncs first, ${'AB'[decider]} takes ${choice}`, async () => {
            const { devices } = await bothSettle(baseData(), scenario.actions, first);
            await resolve(devices[decider], choice);
            const winner = choice === 'local' ? decider : ((1 - decider) as 0 | 1);
            const order = [devices[decider], devices[1 - decider]];
            const result = await expectConverged(...order);
            expect(scenario.settled(result).map((item) => item.amount)).toEqual([
              scenario.amounts[winner],
            ]);
            expect(result.transactions).toHaveLength(scenario.transactions[winner]);

            const beforeReplay = await Promise.all(devices.map((item) => finance(item.database)));
            for (const device of devices) {
              device.api.replayFromStart = true;
              await device.sync();
            }
            expect(await Promise.all(devices.map((item) => finance(item.database)))).toEqual(
              beforeReplay,
            );
            await expectConverged(...order);
          });
        }
      }
    }
  }

  it('keeps applying later independent operations while the conflict waits', async () => {
    const { devices } = await bothSettle(baseData(), settlements[0].actions, 0);
    await spend(devices[1], 'later', 500);
    await devices[1].sync();
    await expect(devices[0].sync()).resolves.toMatchObject({
      appliedGroups: 1,
      conflictedGroups: 0,
    });
    expect((await finance(devices[0].database)).transactions.map((item) => item.id)).toContain(
      'later',
    );
    expect(await pending(devices[0])).toHaveLength(1);
    await resolve(devices[0], 'remote');
    await expectConverged(...devices);
  });

  for (const choice of ['local', 'remote'] as const) {
    it(`recovers a device that an older version left stuck, then takes ${choice}`, async () => {
      const { devices } = await createPairedDevices(baseData());
      const [a, b] = devices;
      await payBill(a, { amount: 3_730 });
      await payBill(b, { amount: 3_900 });
      await a.sync();
      // The older version downloaded the operation and then failed on every attempt.
      const failure = vi
        .spyOn(b.operations, 'applyRemoteGroup')
        .mockRejectedValue(new Error('ConstraintError'));
      await expect(b.sync()).rejects.toThrow('ConstraintError');
      await expect(b.sync()).rejects.toThrow('ConstraintError');
      expect(await b.database.syncInbox.filter((item) => item.state === 'received').count()).toBe(
        1,
      );
      failure.mockRestore();

      await b.sync();
      expect(await pending(b)).toHaveLength(1);
      await a.sync();
      await resolve(b, choice);
      const result = await expectConverged(b, a);
      expect(result.transactions.map((item) => item.amount)).toEqual([
        choice === 'local' ? 3_900 : 3_730,
      ]);
    });
  }

  it('accepts the same answer given on both devices before they sync', async () => {
    const { devices } = await bothSettle(baseData(), settlements[2].actions, 0);
    await resolve(devices[0], 'local');
    await resolve(devices[1], 'remote');
    const result = await expectConverged(...devices);
    expect(settlements[2].settled(result)).toMatchObject([{ amount: 3_730 }]);
  });

  it('asks once more when the devices answered differently, and then agrees', async () => {
    const { devices } = await bothSettle(baseData(), settlements[2].actions, 0);
    await resolve(devices[0], 'local');
    await resolve(devices[1], 'local');
    for (const device of [...devices, ...devices]) await device.sync();
    expect((await pending(devices[0])).length).toBeGreaterThan(0);
    await resolve(devices[0], 'remote');
    const result = await expectConverged(...devices);
    expect(settlements[2].settled(result)).toMatchObject([{ amount: 3_900 }]);
  });

  it('withdraws every payment but one when three devices paid', async () => {
    for (const choice of ['local', 'remote'] as const) {
      const { devices } = await createPairedDevices(baseData(), 3);
      for (const [index, device] of devices.entries()) {
        await payBill(device, { amount: 3_700 + index, fromSavings: index === 1 });
      }
      for (const device of [...devices, ...devices]) await device.sync();
      expect(await pending(devices[2])).toHaveLength(3);
      while ((await pending(devices[2])).length > 0) await resolve(devices[2], choice);
      const result = await expectConverged(devices[2], devices[0], devices[1]);
      expect(settlements[0].settled(result)).toHaveLength(1);
    }
  });

  it('merges without a question when the rival payment was deleted meanwhile', async () => {
    const { devices } = await bothSettle(baseData(), settlements[1].actions, 0);
    const [a, b] = devices;
    const own = settlements[1].settled(await finance(a.database)) as Array<{
      id: string;
      amount: number;
    }>;
    await on(a, () => commands.deleteTransaction(own[0].id));
    await a.sync();
    await b.sync();
    expect(await pending(b)).toEqual([]);
    expect(await pending(a)).toEqual([]);
    const result = await expectConverged(a, b);
    expect(settlements[1].settled(result)).toMatchObject([{ amount: 3_900 }]);
  });

  it('asks nothing more after the rival payment was unlinked, and keeps both expenses', async () => {
    const { devices } = await bothSettle(baseData(), settlements[0].actions, 0);
    const [a, b] = devices;
    const paid = (await finance(b.database)).transactions[0];
    await on(b, () => commands.unlinkCommitmentPayment(paid.id));
    await b.sync();
    await a.sync();
    expect(await pending(a)).toEqual([]);
    expect(await pending(b)).toEqual([]);
    const result = await expectConverged(b, a);
    expect(result.transactions).toHaveLength(2);
    expect(settlements[0].settled(result)).toMatchObject([{ amount: 3_730 }]);
  });
});

const manual = (id: string, amount: number) =>
  tx({ id, type: 'expense', amount, categoryId: expenseCategory.id, description: id });

const withExpenses = (): FinanceData => ({
  ...baseData(),
  transactions: [manual('x', 3_730), manual('y', 3_900)],
});

const link = (id: string) => (device: TestDevice) =>
  on(device, () =>
    commands.linkTransactionToCommitment({
      occurrenceKey: KEY,
      transactionId: id,
      confirmAmountMismatch: true,
    }),
  );

const moveDueDayAndPay = async (device: TestDevice) => {
  await on(device, () => commands.saveCommitment({ ...monthlyCommitment, dueDay: 20 }));
  await on(device, () =>
    commands.markCommitmentPaid({
      occurrenceKey: `${monthlyCommitment.id}:2026-07-20`,
      name: monthlyCommitment.name,
      amount: monthlyCommitment.amount,
      date: '2026-07-20',
      accountId: monthlyCommitment.accountId,
      categoryId: monthlyCommitment.categoryId,
      actualAmount: 3_800,
    }),
  );
};

const sequence = async (...devices: TestDevice[]) => {
  for (const device of devices) await device.sync();
};

/** Pays July on whatever day the plan names now. */
const payDue = async (device: TestDevice, amount: number) => {
  const plan = await device.database.commitments.get(monthlyCommitment.id);
  if (!plan) return;
  const [due] = getCommitmentOccurrences(plan, '2026-07');
  await on(device, () =>
    commands.markCommitmentPaid({ ...due, occurrenceKey: due.key, actualAmount: amount }),
  );
};

/** Like `bothSettle`, for work of which a part applies on the other device at once. */
const settleApart = async (
  data: FinanceData,
  actions: Parameters<typeof bothSettle>[1],
  first: 0 | 1,
) => {
  const { devices } = await createPairedDevices(data);
  await actions[0](devices[0]);
  await actions[1](devices[1]);
  await sequence(devices[first], devices[1 - first], devices[first]);
  for (const device of devices) expect((await pending(device)).length).toBeGreaterThan(0);
  return { devices };
};

describe('one period settled under different occurrence keys', () => {
  afterEach(closeTestDevices);

  for (const first of [0, 1] as const) {
    for (const decider of [0, 1] as const) {
      for (const choice of ['local', 'remote'] as const) {
        it(`due day moved: ${'AB'[first]} syncs first, ${'AB'[decider]} takes ${choice}`, async () => {
          const { devices } = await settleApart(
            baseData(),
            [(a) => payBill(a, { amount: 3_730, fromSavings: true }), moveDueDayAndPay],
            first,
          );
          await resolve(devices[decider], choice);
          const result = await expectConverged(devices[decider], devices[1 - decider]);
          const winner = choice === 'local' ? decider : 1 - decider;
          expect(result.transactions.filter((item) => item.source === 'commitment')).toMatchObject([
            { amount: [3_730, 3_800][winner] },
          ]);
          expect(result.transactions).toHaveLength(winner === 0 ? 2 : 1);
          expect(result.commitments[0].dueDay).toBe(20);
        });
      }
    }
  }

  it('asks about a yearly income received under two dates of the same year', async () => {
    const yearly: PlannedIncome = { ...income, id: 'bonus', frequency: 'yearly' };
    const receive = (device: TestDevice, day: string, amount: number) =>
      on(device, () =>
        commands.markPlannedIncomeReceived({
          plannedIncomeId: yearly.id,
          occurrenceKey: `income:${yearly.id}:2026-07-${day}`,
          month: '2026-07',
          receivedDate: `2026-07-${day}`,
          amount,
        }),
      );
    const { devices } = await settleApart(
      { ...baseData(), plannedIncomes: [{ ...yearly, isPrimarySalary: false }] },
      [
        (a) => receive(a, '10', 50_000),
        async (b) => {
          await on(b, () =>
            commands.savePlannedIncome({ ...yearly, isPrimarySalary: false, expectedDay: 15 }),
          );
          await receive(b, '15', 51_000);
        },
      ],
      0,
    );
    await resolve(devices[0], 'remote');
    const result = await expectConverged(...devices);
    expect(result.transactions).toMatchObject([{ amount: 51_000 }]);
  });

  it('asks when one device undoes a deletion and the other has paid again', async () => {
    const { devices } = await createPairedDevices(baseData());
    const [a, b] = devices;
    const id = await payBill(a, { amount: 3_730 });
    await sequence(a, b);
    const deleted = await on(a, () => commands.deleteTransaction(id));
    await sequence(a, b);
    await on(a, () => commands.restoreDeletedTransaction(deleted!));
    await moveDueDayAndPay(b);
    await sequence(a, b, a);
    expect((await pending(a)).length).toBeGreaterThan(0);
    expect((await pending(b)).length).toBeGreaterThan(0);
    await resolve(b, 'local');
    const result = await expectConverged(b, a);
    expect(result.transactions).toMatchObject([{ amount: 3_800 }]);
  });

  it('leaves two older settlements of one period alone and keeps syncing them', async () => {
    const legacy = (id: string, day: string) => ({
      ...manual(id, 3_730),
      source: 'commitment' as const,
      occurrenceKey: `${monthlyCommitment.id}:2026-07-${day}`,
    });
    const { devices } = await createPairedDevices({
      ...baseData(),
      transactions: [legacy('old-20', '20'), legacy('old-31', '31')],
    });
    const [a, b] = devices;
    await on(a, () => commands.saveCommitment({ ...monthlyCommitment, dueDay: 20 }));
    await on(b, () => commands.saveCategory({ ...expenseCategory, name: 'Dom' }));
    await sequence(a, b, a);
    expect(await pending(a)).toEqual([]);
    const result = await expectConverged(a, b);
    expect(result.transactions).toHaveLength(2);
    await on(a, () => commands.unlinkCommitmentPayment('old-20'));
    expect((await expectConverged(a, b)).transactions).toHaveLength(2);
  });

  it('judges by the plan each device has after the merge when its frequency changed', async () => {
    for (const choice of ['local', 'remote'] as const) {
      const weekly = { ...monthlyCommitment, frequency: 'weekly' as const };
      const { devices } = await createPairedDevices({ ...baseData(), commitments: [weekly] });
      const [a, b] = devices;
      await on(a, () =>
        commands.markCommitmentPaid({
          occurrenceKey: `${weekly.id}:2026-07-08`,
          name: weekly.name,
          amount: weekly.amount,
          date: '2026-07-08',
          accountId: weekly.accountId,
          categoryId: weekly.categoryId,
          actualAmount: 1_000,
        }),
      );
      await on(b, () => commands.saveCommitment(monthlyCommitment));
      await payBill(b, { amount: 3_900 });
      await sequence(a, b);
      expect(await pending(b)).toHaveLength(1);
      await resolve(b, choice);
      const result = await expectConverged(b, a);
      expect(result.transactions).toMatchObject([{ amount: choice === 'local' ? 3_900 : 1_000 }]);
    }
  });
});

describe('money recorded before it was linked to an obligation', () => {
  afterEach(closeTestDevices);

  for (const decider of [0, 1] as const) {
    for (const choice of ['local', 'remote'] as const) {
      it(`survives when both devices linked their own expense: ${'AB'[decider]} takes ${choice}`, async () => {
        const { devices } = await bothSettle(withExpenses(), [link('x'), link('y')], 0);
        await resolve(devices[decider], choice);
        const result = await expectConverged(devices[decider], devices[1 - decider]);
        const winner = (choice === 'local') === (decider === 0) ? 'x' : 'y';
        expect(byId(result.transactions)).toMatchObject(
          ['x', 'y'].map((id) => ({ id, source: id === winner ? 'commitment' : 'manual' })),
        );
      });

      it(`survives when it was recorded and linked in one go: ${'AB'[decider]} takes ${choice}`, async () => {
        const { devices } = await settleApart(
          baseData(),
          [
            async (a) => {
              await spend(a, 'new', 4_100);
              await link('new')(a);
            },
            (b) => payBill(b, { amount: 3_900 }),
          ],
          0,
        );
        await resolve(devices[decider], choice);
        const result = await expectConverged(devices[decider], devices[1 - decider]);
        const expenseWins = (choice === 'local') === (decider === 0);
        expect(result.transactions.find((item) => item.id === 'new')).toMatchObject({
          amount: 4_100,
          source: expenseWins ? 'commitment' : 'manual',
        });
        expect(result.transactions).toHaveLength(expenseWins ? 1 : 2);
      });
    }
  }

  it('survives a deletion that was undone while the other device paid', async () => {
    const { devices } = await createPairedDevices(withExpenses());
    const [a, b] = devices;
    await link('x')(a);
    await sequence(a, b);
    const deleted = await on(a, () => commands.deleteTransaction('x'));
    await sequence(a, b);
    await on(a, () => commands.restoreDeletedTransaction(deleted!));
    await payBill(b, { amount: 3_800 });
    await sequence(a, b, a);
    await resolve(b, 'local');
    const result = await expectConverged(b, a);
    expect(result.transactions.find((item) => item.id === 'x')?.source).toBe('manual');
    expect(settlements[0].settled(result)).toMatchObject([{ amount: 3_800 }]);
  });

  it('keeps the expense when its history is not known', async () => {
    const { devices } = await bothSettle(baseData(), settlements[0].actions, 0);
    const [a, b] = devices;
    const paid = (await finance(a.database)).transactions[0];
    const stateId = `${a.setup.vault.vaultId}:transaction:${paid.id}`;
    const state = (await a.database.syncEntityStates.get(stateId))!;
    delete state.createdAsSettlement;
    await a.database.syncEntityStates.put({ ...state, lastOperationId: null });
    await resolve(a, 'remote');
    expect((await finance(a.database)).transactions).toHaveLength(2);
    expect((await a.database.transactions.get(paid.id))?.source).toBe('manual');
    void b;
  });
});

describe('the person removes the duplicate by hand', () => {
  afterEach(closeTestDevices);

  for (const { name, actions, settled } of [settlements[0], settlements[1], settlements[3]]) {
    for (const remover of [0, 1] as const) {
      it(`${name}: the question goes away on both devices (${'AB'[remover]} deletes)`, async () => {
        const { devices } = await bothSettle(baseData(), actions, 0);
        const own = settled(await finance(devices[remover].database)) as LedgerTransaction[];
        await on(devices[remover], () => commands.deleteTransaction(own[0].id));
        // Still offline: nothing is decided until this device has sent its deletion.
        expect((await pending(devices[remover])).length).toBeGreaterThan(0);
        // Nothing new arrives for this device; its own next run must settle the question.
        await devices[remover].sync();
        expect(await pending(devices[remover])).toEqual([]);
        const result = await expectConverged(...devices);
        expect(settled(result)).toHaveLength(1);
        expect((settled(result) as LedgerTransaction[])[0].id).not.toBe(own[0].id);
      });
    }
  }

  it('does not write over a record edited here after sending', async () => {
    const { devices } = await createPairedDevices(baseData());
    const [a, b] = devices;
    await payBill(a, { amount: 3_730 });
    await payBill(b, { amount: 3_900 });
    await sequence(a, b);
    const [question] = await pending(b);
    const rival = (await finance(b.database)).transactions[0];
    await on(b, () => commands.deleteTransaction(rival.id));
    // The obstacle is gone, but now the unsent change is about the record in question.
    await b.database.syncOutbox.toCollection().modify({ entityId: question.entityId });
    await b.operations.mergeUnblockedConflicts(b.setup);
    expect(await pending(b)).toHaveLength(1);
    expect(await b.database.transactions.count()).toBe(0);
    await b.database.syncOutbox.toCollection().modify({ entityId: rival.id });
    await b.sync();
    await expectConverged(b, a);
  });

  it('raises no question when both devices change only their own appearance or backup time', async () => {
    const { devices } = await createPairedDevices(baseData());
    const [a, b] = devices;
    await on(a, () => commands.updateSettings({ appearance: 'dark' }));
    await on(b, () => commands.updateSettings({ lastBackupAt: '2026-07-20T10:00:00.000Z' }));
    for (const device of devices) expect(await device.database.syncOutbox.count()).toBe(0);
    await sequence(a, b, a);
    expect(await pending(a)).toEqual([]);
    expect(await pending(b)).toEqual([]);
    await expectConverged(a, b);
    expect((await a.database.settings.get('settings'))?.appearance).toBe('dark');
    expect((await b.database.settings.get('settings'))?.appearance).toBe('system');
  });
});

describe('a change that a decision has not seen', () => {
  afterEach(closeTestDevices);

  it('stays on its own device and is asked about there and elsewhere', async () => {
    for (const [decider, choice, amount] of [
      [2, 'local', 6_000],
      [2, 'remote', 4_000],
      [0, 'local', 4_000],
      [1, 'remote', 6_000],
    ] as const) {
      const { devices } = await createPairedDevices(withExpenses(), 3);
      const [a, b, c] = devices;
      await spend(a, 'x', 4_000);
      await spend(b, 'x', 5_000);
      await spend(c, 'x', 6_000);
      await sequence(a, b, a);
      await resolve(a, 'local');
      await sequence(a, c, b, a);
      expect((await c.database.transactions.get('x'))?.amount).toBe(6_000);
      for (const device of devices) {
        expect((await device.conflicts.review(await pending(device))).groups).toHaveLength(1);
      }
      await resolve(devices[decider], choice);
      const result = await expectConverged(
        devices[decider],
        ...devices.filter((_, index) => index !== decider),
      );
      expect(result.transactions.find((item) => item.id === 'x')?.amount).toBe(amount);
    }
  });

  it('keeps a record restored by undo while the other device accepted its deletion', async () => {
    for (const [decider, choice, restored] of [
      [0, 'local', true],
      [0, 'remote', false],
      [1, 'local', false],
      [1, 'remote', true],
    ] as const) {
      const { devices } = await createPairedDevices(withExpenses());
      const [a, b] = devices;
      const deleted = await on(a, () => commands.deleteTransaction('x'));
      await spend(b, 'x', 5_000);
      await sequence(a, b);
      await resolve(b, 'remote');
      await on(a, () => commands.restoreDeletedTransaction(deleted!));
      await sequence(b, a, b, a);
      expect(await a.database.transactions.get('x')).toBeDefined();
      expect((await pending(a)).length).toBeGreaterThan(0);
      expect((await pending(b)).length).toBeGreaterThan(0);
      await resolve(devices[decider], choice);
      const result = await expectConverged(devices[decider], devices[1 - decider]);
      expect(result.transactions.some((item) => item.id === 'x')).toBe(restored);
    }
  });

  it('refuses an answer when the shown records changed underneath', async () => {
    const { devices } = await bothSettle(withExpenses(), [link('x'), link('y')], 0);
    const [a] = devices;
    const review = await a.conflicts.review(await pending(a));
    const shown = conflictFingerprint(review, review.groups[0]);
    const local = (await a.database.transactions.get('x'))!;
    await a.database.transactions.put({ ...local, notes: 'promenjeno' });
    const answer = () =>
      a.conflicts.resolveOperationGroup(
        a.setup.vault.vaultId,
        review.groups[0].id,
        'remote',
        shown,
      );
    await expect(answer()).rejects.toThrow('u međuvremenu promenila');
    expect(await a.database.syncOutbox.count()).toBe(0);
    await a.database.transactions.put(local);
    await answer();
    await expectConverged(...devices);
  });
});

describe('other valid remote groups that would break finance integrity', () => {
  afterEach(closeTestDevices);

  it('withdraws the overpaying debt payment and keeps the original one', async () => {
    for (const decider of [0, 1] as const) {
      const { devices } = await bothSettle(baseData(), [payDebt(10_000), payDebt(7_000)], 0);
      await expect(resolve(devices[decider], 'remote')).rejects.toThrow(
        'zadržite je na uređaju na kojem je napravljena',
      );
      expect((await pending(devices[decider])).length).toBeGreaterThan(0);
      expect(await devices[decider].database.syncOutbox.count()).toBe(0);
      await resolve(devices[decider], 'local');
      const result = await expectConverged(devices[decider], devices[1 - decider]);
      expect(result.debtPayments.map((item) => item.amount)).toEqual([[10_000, 7_000][decider]]);
      expect(result.transactions).toHaveLength(1);
      expect(result.debts[0].status).toBe(decider === 0 ? 'paid' : 'open');
    }
  });

  it('keeps one side when a category changed kind while a budget started using it', async () => {
    const data = { ...baseData(), categories: [...baseData().categories, free] };
    for (const decider of [0, 1] as const) {
      const { devices } = await bothSettle(
        data,
        [
          (a) =>
            on(a, () =>
              commands.saveVariableBudget({
                id: 'budget',
                name: 'Razno',
                defaultAmount: 1_000,
                categoryId: free.id,
                overrides: {},
                active: true,
                createdAt: '2026-07-01T00:00:00.000Z',
              }),
            ),
          (b) => on(b, () => commands.saveCategory({ ...free, kind: 'income' })),
        ],
        0,
      );
      await expect(resolve(devices[decider], 'remote')).rejects.toThrow();
      await resolve(devices[decider], 'local');
      const result = await expectConverged(devices[decider], devices[1 - decider]);
      expect(result.variableBudgets).toHaveLength(decider === 0 ? 1 : 0);
      expect(result.categories.find((item) => item.id === free.id)?.kind).toBe(
        decider === 0 ? 'expense' : 'income',
      );
    }
  });

  it('accepts two different expenses that together overdraw the account', async () => {
    const { devices } = await createPairedDevices(baseData());
    await spend(devices[0], 'first', 80_000);
    await spend(devices[1], 'second', 70_000);
    const result = await expectConverged(...devices);
    expect(calculateAccountBalances(result.accounts, result.transactions)[checking.id]).toBe(
      -50_000,
    );
  });

  it('still reports damaged local data as an error and changes nothing', async () => {
    const { devices } = await createPairedDevices(baseData());
    await spend(devices[0], 'first', 100);
    await devices[0].sync();
    await devices[1].database.accounts.delete(savings.id);
    await expect(devices[1].sync()).rejects.toThrow('nepoznat račun');
    expect(await pending(devices[1])).toEqual([]);
    expect(await devices[1].database.transactions.count()).toBe(0);
  });
});

describe('synchronization that used to stop for good', () => {
  afterEach(closeTestDevices);

  it('orders device IDs the way the protocol does, not alphabetically', async () => {
    const { devices } = await createPairedDevices(baseData(), 2, [
      `a${'A'.repeat(21)}`,
      `B${'A'.repeat(21)}`,
    ]);
    await spend(devices[0], 'first', 100);
    await devices[0].sync();
    await devices[1].sync();
    await spend(devices[1], 'second', 200);
    await spend(devices[1], 'third', 300);
    const result = await expectConverged(devices[1], devices[0]);
    expect(result.transactions).toHaveLength(3);
  });

  it('keeps an edit made while the same record is being downloaded', async () => {
    const { devices } = await createPairedDevices(baseData());
    const [a, b] = devices;
    const rename = (device: TestDevice, name: string) =>
      on(device, () => commands.saveCategory({ ...expenseCategory, name }));
    await rename(a, 'A');
    await a.sync();
    const download = b.api.getChanges.bind(b.api);
    vi.spyOn(b.api, 'getChanges').mockImplementationOnce(async (after) => {
      await rename(b, 'B');
      return download(after);
    });
    await expect(b.sync()).rejects.toThrow('promenjen tokom sinhronizacije');
    await b.sync();
    expect((await finance(b.database)).categories.map((item) => item.name)).toContain('B');
    expect(await pending(b)).toHaveLength(1);
    await a.sync();
    await resolve(b, 'local');
    const result = await expectConverged(b, a);
    expect(result.categories.map((item) => item.name)).toContain('B');
  });
});

describe('ordinary conflicts', () => {
  afterEach(closeTestDevices);

  const rename = (name: string) => (device: TestDevice) =>
    on(device, () => commands.saveCategory({ ...expenseCategory, name }));

  for (const choice of ['local', 'remote'] as const) {
    it(`decides several edits of one entity together: ${choice}`, async () => {
      const { devices } = await createPairedDevices(baseData());
      const [a, b] = devices;
      await rename('A')(a);
      await rename('B1')(b);
      await rename('B2')(b);
      await rename('B3')(b);
      for (const device of [a, b, a]) await device.sync();
      expect(await pending(a)).toHaveLength(3);
      await resolve(a, choice);
      expect(await pending(a)).toEqual([]);
      const result = await expectConverged(a, b);
      expect(result.categories.find((item) => item.id === expenseCategory.id)?.name).toBe(
        choice === 'local' ? 'A' : 'B3',
      );
    });

    it(`resolves a conflict recorded by an older version: ${choice}`, async () => {
      const { devices } = await createPairedDevices(baseData());
      const [a, b] = devices;
      await payEvent(20_000, { topUpFromAccountId: checking.id })(a);
      await payEvent(21_000, { topUpFromAccountId: checking.id })(b);
      for (const device of [a, b, a]) await device.sync();
      for (const conflict of await pending(a)) {
        const older = JSON.parse(conflict.causalMetadata) as Record<string, unknown>;
        delete older.remoteOrigin;
        delete older.remoteResolves;
        delete older.cause;
        await a.database.syncConflicts.update(conflict.id, {
          causalMetadata: JSON.stringify(older),
        });
      }
      await resolve(a, choice);
      const result = await expectConverged(a, b);
      expect(result.transactions).toHaveLength(2);
    });
  }

  it('accepts a snapshot whose frontier names an operation decided here as a conflict', async () => {
    const { devices } = await bothSettle(baseData(), settlements[0].actions, 0);
    const [a, b] = devices;
    await resolve(a, 'local');
    await a.sync();
    await b.sync();
    const vaultId = a.setup.vault.vaultId;
    const frontier = await b.snapshots.readCausalFrontier(vaultId);
    const entityStates = await b.snapshots.readEntityStatesForSnapshot(
      vaultId,
      await finance(b.database),
    );
    await spend(b, 'later', 100);
    await b.sync();
    await a.sync();
    const setup = (await a.snapshots.readSetup())!;
    expect(
      await a.snapshots.acceptCompactionSnapshot(setup, setup.metadata, frontier, entityStates),
    ).toBe(true);
  });
});

describe('random offline work on several devices', () => {
  afterEach(closeTestDevices);

  const generator = (seed: number) => () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return seed / 4_294_967_296;
  };

  const seeds = (process.env.SYNC_SEEDS ?? '1-6').split('-').map(Number);
  for (let seed = seeds[0]; seed <= seeds[1]; seed += 1) {
    it(`always ends with equal data and no stuck operation (seed ${seed})`, async () => {
      const random = generator(seed);
      const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
      const data = {
        ...withExpenses(),
        categories: [...baseData().categories, free],
      };
      const undo = new Map<TestDevice, () => Promise<void>>();
      const { devices } = await createPairedDevices(data, seed % 2 === 0 ? 3 : 2);
      const amount = () => 1_000 + Math.floor(random() * 6_000);
      const anyTransaction = async (device: TestDevice) =>
        pick((await finance(device.database)).transactions)?.id ?? 'none';
      const actions: Array<(device: TestDevice) => Promise<unknown>> = [
        (device) => payBill(device, { amount: amount(), fromSavings: random() < 0.5 }),
        (device) => payBill(device, { amount: amount() }),
        (device) => receiveSalary(amount())(device),
        (device) => payEvent(20_000, { topUpFromAccountId: checking.id })(device),
        (device) => payEvent(amount(), { paymentAccountId: checking.id })(device),
        (device) => payDebt(amount())(device),
        (device) => spend(device, `spend-${random()}`, amount()),
        async (device) => {
          const id = await anyTransaction(device);
          const deleted = await on(device, () => commands.deleteTransaction(id));
          if (deleted) undo.set(device, () => commands.restoreDeletedTransaction(deleted));
        },
        async (device) => {
          await on(device, undo.get(device)!);
        },
        async (device) => {
          const plan = await device.database.commitments.get(monthlyCommitment.id);
          if (!plan) return;
          await on(device, () => commands.saveCommitment({ ...plan, dueDay: pick([5, 20, 31]) }));
        },
        (device) => payDue(device, amount()),
        (device) => payDue(device, amount()),
        async (device) => {
          const id = await anyTransaction(device);
          await on(device, () => commands.unlinkCommitmentPayment(id));
        },
        async (device) => {
          const id = await anyTransaction(device);
          await on(device, () =>
            commands.linkTransactionToCommitment({
              occurrenceKey: KEY,
              transactionId: id,
              confirmAmountMismatch: true,
            }),
          );
        },
        async (device) => {
          const current = await device.database.plannedEvents.get(event.id);
          if (!current || current.paidTransactionId) return;
          await on(device, () =>
            commands.savePlannedEvent({ ...current, plannedAmount: amount() }),
          );
        },
        (device) =>
          on(device, () => commands.saveCategory({ ...expenseCategory, name: pick(['A', 'B']) })),
        async (device) => {
          const kind = pick(['income', 'expense'] as const);
          if ((await device.database.variableBudgets.count()) > 0) return;
          await on(device, () => commands.saveCategory({ ...free, kind }));
        },
        (device) =>
          on(device, () =>
            commands.saveVariableBudget({
              id: `budget-${random()}`,
              name: 'Razno',
              defaultAmount: amount(),
              categoryId: free.id,
              overrides: {},
              active: true,
              createdAt: '2026-07-01T00:00:00.000Z',
            }),
          ),
        (device) => on(device, () => commands.updateSettings({ baseMonthlyIncome: amount() })),
        (device) =>
          on(device, () =>
            commands.updateSettings({ appearance: pick(['light', 'dark'] as const) }),
          ),
        (device) =>
          on(device, () => commands.saveAccount({ ...checking, id: 'cash', name: 'Keš' })),
        (device) => on(device, () => commands.deleteAccount('cash')),
        (device) =>
          on(device, () =>
            commands.saveTransaction({
              id: `cash-${random()}`,
              type: 'expense',
              amount: amount(),
              accountId: 'cash',
              categoryId: expenseCategory.id,
              date: '2026-07-16',
              description: 'Keš',
              source: 'manual',
              createdAt: '2026-07-16T10:00:00.000Z',
            }),
          ),
        (device) => on(device, () => commands.deletePlannedEvent(event.id)),
        (device) => on(device, () => commands.deleteCommitment(monthlyCommitment.id)),
      ];
      const decide = async (device: TestDevice, choice: 'local' | 'remote') => {
        if ((await pending(device)).length === 0) return;
        await resolve(device, choice).catch(async (error: Error) => {
          expect(error.name).toBe('ConflictChoiceUnavailableError');
          await resolve(device, 'local');
        });
      };
      for (let step = 0; step < 30; step += 1) {
        const device = pick(devices);
        const roll = random();
        if (roll < 0.35) await device.sync();
        else if (roll < 0.45) await decide(device, pick(['local', 'remote'] as const));
        // A refused command changes nothing, which is as good as another step.
        else await pick(actions)(device).catch(() => undefined);
        await finance(device.database);
      }
      for (let round = 0; round < 40; round += 1) {
        for (const device of [...devices, ...devices]) await device.sync();
        const waiting = [];
        for (const device of devices) if ((await pending(device)).length > 0) waiting.push(device);
        if (waiting.length === 0) break;
        await decide(pick(waiting), pick(['local', 'remote'] as const));
      }
      const result = await expectConverged(...devices);
      const july = result.transactions.filter(
        (item) => item.source === 'commitment' || item.source === 'planned-income',
      );
      const plans = july.map((item) => item.plannedIncomeId ?? monthlyCommitment.id);
      expect(new Set(plans).size).toBe(plans.length);
    });
  }
});
