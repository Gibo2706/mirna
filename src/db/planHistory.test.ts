import { beforeEach, describe, expect, it } from 'vitest';
import type {
  Debt,
  FixedCommitment,
  PlannedEvent,
  PlannedIncome,
  SavingsGoal,
} from '@/domain/types';
import { calculateAccountBalances } from '@/domain/calculations';
import { assertFinanceDataIntegrity } from '@/domain/integrity';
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
  deleteExternalDebtPayment,
  deleteTransaction,
  linkTransactionToCommitment,
  markCommitmentPaid,
  markPlannedEventPaid,
  markPlannedIncomeReceived,
  recordDebtPayment,
  saveAccount,
  saveCategory,
  saveCommitment,
  savePlannedEvent,
  savePlannedIncome,
  saveTransaction,
  unlinkCommitmentPayment,
} from './commands';
import { db, financeTables } from './database';
import { readFinanceData } from './queries';
import {
  ACTIVE_SYNC_VAULT_RECORD_ID,
  LOCAL_SYNC_DEVICE_RECORD_ID,
  SYNC_METADATA_RECORD_ID,
  type SyncDeviceRecord,
  type SyncMetadataRecord,
  type SyncVaultRecord,
} from './sync/records';

const syncTables = [db.syncVault, db.syncDevice, db.syncMetadata, db.syncOutbox];
const enableSync = async () => {
  const vaultId = 'V'.repeat(22);
  await db.syncVault.put({
    id: ACTIVE_SYNC_VAULT_RECORD_ID,
    vaultId,
    status: 'active',
    keyEpoch: 1,
  } as SyncVaultRecord);
  await db.syncDevice.put({
    id: LOCAL_SYNC_DEVICE_RECORD_ID,
    vaultId,
    deviceId: 'D'.repeat(22),
  } as SyncDeviceRecord);
  await db.syncMetadata.put({
    id: SYNC_METADATA_RECORD_ID,
    vaultId,
    bootstrapMode: 'complete',
  } as SyncMetadataRecord);
};

const rent: FixedCommitment = {
  ...monthlyCommitment,
  name: 'Kirija',
  dueDay: 15,
  endDate: undefined,
};
const pay = (date: string, plan = rent, extra: { fundingAccountId?: string } = {}) =>
  markCommitmentPaid({
    occurrenceKey: `${plan.id}:${date}`,
    name: plan.name,
    amount: plan.amount,
    date,
    accountId: plan.accountId,
    categoryId: plan.categoryId,
    ...extra,
  });
const event: PlannedEvent = {
  id: 'event',
  title: 'Put',
  date: '2026-08-10',
  plannedAmount: 2_000,
  categoryId: expenseCategory.id,
  accountId: checking.id,
  createdAt: checking.createdAt,
};
const goal: SavingsGoal = {
  id: 'goal',
  name: 'Letovanje',
  emoji: 'L',
  targetAmount: 50_000,
  linkedAccountId: savings.id,
  plannedMonthlyContribution: 1_000,
  contributionOverrides: {},
  goalType: 'reserve',
  archived: false,
  createdAt: checking.createdAt,
};
const income = (overrides: Partial<PlannedIncome> = {}): PlannedIncome => ({
  id: 'bonus',
  name: 'Honorar',
  amount: 5_000,
  categoryId: incomeCategory.id,
  accountId: checking.id,
  frequency: 'monthly',
  startDate: '2026-07-01',
  active: true,
  isPrimarySalary: false,
  createdAt: checking.createdAt,
  ...overrides,
});
const debt: Debt = {
  id: 'debt',
  creditor: 'Poverilac A',
  originalAmount: 5_000,
  priority: 'medium',
  status: 'open',
  paymentOverrides: {},
  createdAt: checking.createdAt,
};

beforeEach(async () => {
  await db.transaction('rw', [...financeTables(), ...syncTables], async () => {
    await Promise.all([...financeTables(), ...syncTables].map((table) => table.clear()));
  });
  await db.accounts.bulkAdd([checking, { ...savings, openingBalance: 30_000 }]);
  await db.categories.bulkAdd([expenseCategory, incomeCategory]);
  await db.settings.add(settings);
});

describe('commitment history after plan edits', () => {
  it('never pays or links a second time after the due day moves', async () => {
    await saveCommitment(rent);
    const first = await pay('2026-07-15');
    await saveCommitment({ ...rent, dueDay: 20 });

    expect(await pay('2026-07-20')).toBe(first);
    await saveTransaction(
      tx({
        id: 'manual',
        type: 'expense',
        amount: rent.amount,
        categoryId: expenseCategory.id,
      }),
    );
    await expect(
      linkTransactionToCommitment({
        occurrenceKey: 'commitment:2026-07-20',
        transactionId: 'manual',
      }),
    ).rejects.toThrow('već plaćen');
    expect(await db.transactions.filter((row) => row.source === 'commitment').count()).toBe(1);
    expect((await db.transactions.get(first))?.occurrenceKey).toBe('commitment:2026-07-15');
  });

  it('reopens the moved month once after unlinking, then pays it under the new date', async () => {
    await saveCommitment(rent);
    const first = await pay('2026-07-15');
    await saveCommitment({ ...rent, dueDay: 20 });
    await unlinkCommitmentPayment(first);
    const second = await pay('2026-07-20');
    expect(second).not.toBe(first);
    expect((await db.transactions.get(second))?.occurrenceKey).toBe('commitment:2026-07-20');
  });

  it('removes a funded payment and its transfer by the stored key after an edit', async () => {
    await saveCommitment(rent);
    const paid = await pay('2026-07-15', rent, { fundingAccountId: savings.id });
    await saveCommitment({ ...rent, dueDay: 20 });
    await expect(unlinkCommitmentPayment(paid)).rejects.toThrow('zajedno');
    assertFinanceDataIntegrity(await readFinanceData());
    await deleteTransaction(paid);
    expect(await db.transactions.count()).toBe(0);
  });

  it('keeps both payments when an earlier defect recorded two in one month', async () => {
    await db.commitments.add({ ...rent, dueDay: 20 });
    for (const day of ['15', '20']) {
      await db.transactions.add(
        tx({
          id: `paid-${day}`,
          type: 'expense',
          amount: rent.amount,
          categoryId: expenseCategory.id,
          source: 'commitment',
          occurrenceKey: `commitment:2026-07-${day}`,
        }),
      );
    }
    assertFinanceDataIntegrity(await readFinanceData());
    await deleteTransaction('paid-20');
    expect(await pay('2026-07-20')).toBe('paid-15');
  });

  it('rejects a frequency change once payments exist and writes nothing', async () => {
    await saveCommitment(rent);
    await saveCommitment({ ...rent, frequency: 'yearly' });
    await saveCommitment(rent);
    await pay('2026-07-15');
    await enableSync();
    await expect(saveCommitment({ ...rent, frequency: 'weekly' })).rejects.toThrow('dodajte novi');
    expect(await db.commitments.get(rent.id)).toEqual(rent);
    expect(await db.syncOutbox.count()).toBe(0);
  });

  it('rejects moving a paid weekly plan to another weekday but allows whole weeks', async () => {
    const weekly = { ...rent, frequency: 'weekly' as const, startDate: '2026-07-03' };
    await saveCommitment(weekly);
    await pay('2026-07-10', weekly);
    await expect(saveCommitment({ ...weekly, startDate: '2026-07-04' })).rejects.toThrow(
      'dodajte novi',
    );
    await saveCommitment({ ...weekly, startDate: '2026-06-26', endDate: '2026-12-31' });
  });

  it('compares weekdays directly when an old payment sits on another day', async () => {
    const saturday = { ...rent, frequency: 'weekly' as const, startDate: '2026-07-04' };
    await db.commitments.add(saturday);
    await db.transactions.add(
      tx({
        id: 'friday',
        type: 'expense',
        amount: rent.amount,
        source: 'commitment',
        occurrenceKey: 'commitment:2026-07-10',
      }),
    );
    await expect(saveCommitment({ ...saturday, startDate: '2026-07-05' })).rejects.toThrow(
      'dodajte novi',
    );
  });

  it('applies the same rules to planned income', async () => {
    const weekly = income({ frequency: 'weekly', startDate: '2026-07-03' });
    await savePlannedIncome(weekly);
    await markPlannedIncomeReceived({
      plannedIncomeId: weekly.id,
      occurrenceKey: 'income:bonus:2026-07-10',
      month: '2026-07',
      receivedDate: '2026-07-10',
    });
    await expect(savePlannedIncome({ ...weekly, startDate: '2026-07-04' })).rejects.toThrow(
      'dodajte novi',
    );
    await expect(savePlannedIncome({ ...weekly, frequency: 'monthly' })).rejects.toThrow(
      'dodajte novi',
    );
  });

  it('does not receive a yearly income twice after its day moves', async () => {
    const yearly = income({ frequency: 'yearly', expectedDay: 10 });
    await savePlannedIncome(yearly);
    const receive = (day: string) =>
      markPlannedIncomeReceived({
        plannedIncomeId: yearly.id,
        occurrenceKey: `income:bonus:2026-07-${day}`,
        month: '2026-07',
        receivedDate: '2026-07-10',
      });
    const first = await receive('10');
    await savePlannedIncome({ ...yearly, expectedDay: 20 });
    expect(await receive('20')).toBe(first);
    expect(await db.transactions.count()).toBe(1);
  });
});

describe('category kind', () => {
  it('stays fixed while anything uses the category', async () => {
    await saveCommitment(rent);
    await expect(saveCategory({ ...expenseCategory, kind: 'income' })).rejects.toThrow(
      'ne može promeniti tip',
    );
    await saveCategory({ ...expenseCategory, name: 'Stanovanje' });
    await saveCategory({ ...incomeCategory, kind: 'expense' });
    assertFinanceDataIntegrity(await readFinanceData());
  });
});

describe('planned event saved from an old form', () => {
  it('rejects the save instead of losing the payment link', async () => {
    await savePlannedEvent(event);
    const stale = (await db.plannedEvents.get(event.id))!;
    const transactionId = await markPlannedEventPaid({ eventId: event.id });
    await expect(savePlannedEvent({ ...stale, title: 'Put u goste' })).rejects.toThrow(
      'u međuvremenu',
    );
    expect(await db.plannedEvents.get(event.id)).toMatchObject({
      title: 'Put',
      paidTransactionId: transactionId,
    });
    assertFinanceDataIntegrity(await readFinanceData());
  });
});

describe('archiving an account', () => {
  const archive = (account = checking) => saveAccount({ ...account, archived: true });

  it('names every active plan that still uses it', async () => {
    await db.goals.add({ ...goal, linkedAccountId: checking.id });
    await db.commitments.add(rent);
    await db.plannedIncomes.add(income());
    await db.plannedEvents.add(event);
    await expect(archive()).rejects.toThrow(
      /cilj „Letovanje”.*obaveza „Kirija”.*prihod „Honorar”.*događaj „Put”/,
    );
    expect((await db.accounts.get(checking.id))?.archived).toBe(false);
  });

  it('allows an account that only history refers to', async () => {
    const ended = { ...rent, endDate: '2026-07-31' };
    await db.commitments.bulkAdd([ended, { ...rent, id: 'paused', active: false }]);
    await pay('2026-07-15', ended);
    await db.plannedIncomes.bulkAdd([
      income({ active: false }),
      income({ id: 'ended', endDate: '2020-01-31', startDate: '2020-01-01' }),
    ]);
    await db.goals.add({ ...goal, archived: true, linkedAccountId: checking.id });
    await db.plannedEvents.add(event);
    await markPlannedEventPaid({ eventId: event.id });
    await archive();
    expect((await db.accounts.get(checking.id))?.archived).toBe(true);
  });

  it('still blocks an ended commitment with an unpaid month', async () => {
    await db.commitments.add({ ...rent, endDate: '2026-07-31' });
    await expect(archive()).rejects.toThrow('Kirija');
  });

  it('lets an already archived account be renamed', async () => {
    await db.accounts.put({ ...checking, archived: true });
    await db.commitments.add(rent);
    await saveAccount({ ...checking, archived: true, name: 'Stari račun' });
  });
});

describe('external debt payment correction', () => {
  it('deletes the mistaken payment, reopens the debt and audits both', async () => {
    await db.debts.add(debt);
    const paymentId = await recordDebtPayment({
      debtId: debt.id,
      source: 'external',
      amount: 5_000,
      date: '2026-07-15',
    });
    expect((await db.debts.get(debt.id))?.status).toBe('paid');
    await enableSync();
    await Promise.all([deleteExternalDebtPayment(paymentId), deleteExternalDebtPayment(paymentId)]);
    expect(await db.debtPayments.count()).toBe(0);
    expect((await db.debts.get(debt.id))?.status).toBe('open');
    const outbox = await db.syncOutbox.toArray();
    expect(outbox.map((row) => row.command).sort()).toEqual(['debt-payment.delete', 'debt.upsert']);
    expect(new Set(outbox.map((row) => row.mutationGroupId)).size).toBe(1);
    assertFinanceDataIntegrity(await readFinanceData());
  });

  it('refuses a payment that has a transaction', async () => {
    await db.debts.add(debt);
    await recordDebtPayment({
      debtId: debt.id,
      accountId: checking.id,
      categoryId: expenseCategory.id,
      amount: 1_000,
      date: '2026-07-15',
    });
    const payment = (await db.debtPayments.toArray())[0];
    await expect(deleteExternalDebtPayment(payment.id)).rejects.toThrow('povezani trošak');
    expect(await db.debtPayments.count()).toBe(1);
  });
});

describe('readable validation', () => {
  it.each([
    ['amount', () => saveCommitment({ ...rent, amount: 0 }), 'Iznos'],
    ['name', () => saveCategory({ ...expenseCategory, name: '' }), 'Naziv'],
    ['date', () => saveTransaction(tx({ id: 'x', type: 'expense', amount: 1, date: '' })), 'Datum'],
    [
      'custom rule',
      () => saveCommitment({ ...rent, endDate: '2020-01-01' }),
      'Kraj perioda je pre početka.',
    ],
    ['unsafe number', () => saveCommitment({ ...rent, dueDay: 45 }), 'Dan dospeća'],
  ])('explains an invalid %s without raw JSON', async (_label, save, expected) => {
    const message = await save().then(
      () => '',
      (caught: Error) => caught.message,
    );
    expect(message).toContain(expected);
    expect(message).not.toMatch(/[{}[\]]|expected|Invalid/);
  });
});

describe('deleting beside a negative account', () => {
  const negative = tx({ id: 'synced', type: 'expense', amount: 40_000, accountId: savings.id });

  it('allows an unrelated deletion and one that improves the negative account', async () => {
    await db.transactions.bulkAdd([negative, tx({ id: 'coffee', type: 'expense', amount: 300 })]);
    await deleteTransaction('coffee');
    await deleteTransaction('synced');
    expect(await db.transactions.count()).toBe(0);
  });

  it('refuses to push an account below zero or further into the minus', async () => {
    await db.transactions.bulkAdd([
      negative,
      tx({ id: 'deposit', type: 'income', amount: 100, accountId: savings.id }),
      tx({ id: 'pay', type: 'income', amount: 1_000 }),
      tx({ id: 'spent', type: 'expense', amount: 100_500 }),
    ]);
    await expect(deleteTransaction('deposit')).rejects.toThrow('ispod nule');
    await expect(deleteTransaction('pay')).rejects.toThrow('ispod nule');
    expect(
      calculateAccountBalances(await db.accounts.toArray(), await db.transactions.toArray()),
    ).toEqual({ checking: 500, savings: -9_900 });
  });
});
