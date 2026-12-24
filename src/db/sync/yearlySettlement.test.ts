import { afterEach, expect, it, vi } from 'vitest';
import { getPlannedIncomeOccurrences } from '@/domain/recurrence';
import type { PlannedIncome } from '@/domain/types';
import { checking, emptyFinanceData, incomeCategory } from '@/tests/factories';
import { closeTestDevices, createPairedDevices, type TestDevice } from '@/tests/twoDeviceSync';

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

const bonus: PlannedIncome = {
  id: 'bonus',
  name: 'Bonus',
  amount: 50_000,
  categoryId: incomeCategory.id,
  accountId: checking.id,
  frequency: 'yearly',
  startDate: '2026-07-01',
  expectedDay: 10,
  active: true,
  isPrimarySalary: false,
  createdAt: checking.createdAt,
};
const on = async <T>(device: TestDevice, action: () => Promise<T>): Promise<T> => {
  active.database = device.database;
  const result = await action();
  // Outbox groups are ordered by their millisecond timestamp.
  await new Promise((resolve) => setTimeout(resolve, 3));
  return result;
};
const receive = (device: TestDevice, month: string, amount: number) =>
  on(device, () =>
    commands.markPlannedIncomeReceived({
      plannedIncomeId: bonus.id,
      occurrenceKey: `income:${bonus.id}:${month}-10`,
      month,
      receivedDate: `${month}-10`,
      amount,
    }),
  );
const pendingGroups = async (device: TestDevice) =>
  new Set(
    (await device.conflicts.pending(device.setup.vault.vaultId)).map(
      ({ mutationGroupId }) => mutationGroupId,
    ),
  );

afterEach(closeTestDevices);

it.each([
  [0, 'local', 50_000],
  [0, 'remote', 51_000],
  [1, 'local', 51_000],
  [1, 'remote', 50_000],
] as const)(
  'keeps one receipt of a yearly income moved from July to August (device %i takes %s)',
  async (decider, choice, kept) => {
    const { devices } = await createPairedDevices({
      ...emptyFinanceData(),
      plannedIncomes: [bonus],
    });
    await receive(devices[0], '2026-07', 50_000);
    await on(devices[1], () => commands.savePlannedIncome({ ...bonus, startDate: '2026-08-01' }));
    await receive(devices[1], '2026-08', 51_000);
    for (const device of [...devices, devices[0]]) await device.sync();

    for (const device of devices) expect((await pendingGroups(device)).size).toBe(1);
    const [group] = await pendingGroups(devices[decider]);
    await on(devices[decider], () =>
      devices[decider].conflicts.resolveOperationGroup(
        devices[decider].setup.vault.vaultId,
        group!,
        choice,
      ),
    );
    for (let round = 0; round < 2; round += 1) {
      for (const device of devices) await device.sync();
    }

    for (const device of devices) {
      expect((await pendingGroups(device)).size).toBe(0);
      const receipts = await device.database.transactions.toArray();
      expect(receipts.map(({ amount }) => amount)).toEqual([kept]);
      const plan = (await device.database.plannedIncomes.get(bonus.id))!;
      expect(plan.startDate).toBe('2026-08-01');
      expect(getPlannedIncomeOccurrences(plan, '2026-08', receipts)).toMatchObject([
        { receivedTransactionId: receipts[0].id },
      ]);
    }
  },
);
