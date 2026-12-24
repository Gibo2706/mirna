import { beforeEach, describe, expect, it } from 'vitest';
import type { FixedCommitment, PlannedEvent, PlannedIncome, SavingsGoal } from '@/domain/types';
import { calculateForecast } from '@/domain/forecast';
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
  contributeToGoal,
  deleteTransaction,
  markCommitmentPaid,
  markPlannedEventPaid,
  markPlannedIncomeReceived,
  recordDebtPayment,
  restoreDeletedTransaction,
  saveAccount,
  saveTransaction,
  unlinkCommitmentPayment,
} from './commands';
import { db, financeTables } from './database';
import { readFinanceData } from './queries';

const createdAt = checking.createdAt;
const old = { ...checking, id: 'old', name: 'Stari račun' };
const rent: FixedCommitment = {
  ...monthlyCommitment,
  name: 'Kirija',
  dueDay: 20,
  endDate: '2026-07-31',
};
const salary: PlannedIncome = {
  id: 'salary',
  name: 'Plata',
  amount: 80_000,
  categoryId: incomeCategory.id,
  accountId: old.id,
  frequency: 'monthly',
  startDate: '2026-07-01',
  expectedDay: 5,
  active: true,
  isPrimarySalary: true,
  createdAt,
};
const paidRent = (day: string) =>
  tx({
    id: `rent-${day}`,
    type: 'expense',
    amount: rent.amount,
    categoryId: expenseCategory.id,
    source: 'commitment',
    occurrenceKey: `commitment:2026-07-${day}`,
  });
const payRent = (extra: { accountId?: string; paymentAccountId?: string } = {}) =>
  markCommitmentPaid({
    occurrenceKey: 'commitment:2026-07-20',
    name: rent.name,
    amount: rent.amount,
    date: '2026-07-20',
    accountId: checking.id,
    categoryId: expenseCategory.id,
    ...extra,
  });
const unchanged = async (action: () => Promise<unknown>, message: string) => {
  const before = await readFinanceData();
  await expect(action()).rejects.toThrow(message);
  expect(await readFinanceData()).toEqual(before);
};

beforeEach(async () => {
  await Promise.all(financeTables().map((table) => table.clear()));
  await db.accounts.bulkAdd([checking, savings, old]);
  await db.categories.bulkAdd([expenseCategory, incomeCategory]);
  await db.settings.add(settings);
});

describe('undo when the period already had another settlement', () => {
  it('restores one of two payments for the same bill', async () => {
    await db.commitments.add(rent);
    await db.transactions.bulkAdd([paidRent('15'), paidRent('20')]);
    const before = await readFinanceData();
    for (const id of ['rent-15', 'rent-20']) {
      const deleted = await deleteTransaction(id);
      await restoreDeletedTransaction(deleted!);
      expect(await readFinanceData()).toEqual(before);
    }
    assertFinanceDataIntegrity(before);
  });

  it('still refuses when the bill was paid again after the deletion', async () => {
    await db.commitments.add(rent);
    await db.transactions.bulkAdd([paidRent('15'), paidRent('20')]);
    const first = await deleteTransaction('rent-15');
    await deleteTransaction('rent-20');
    await payRent();
    await unchanged(() => restoreDeletedTransaction(first!), 'ponovo plaćena');
  });

  it('restores one of two receipts for the same yearly income', async () => {
    await db.plannedIncomes.add({ ...salary, frequency: 'yearly', accountId: checking.id });
    for (const day of ['05', '10']) {
      await db.transactions.add(
        tx({
          id: `in-${day}`,
          type: 'income',
          amount: 1_000,
          categoryId: incomeCategory.id,
          source: 'planned-income',
          plannedIncomeId: salary.id,
          occurrenceKey: `income:salary:2026-07-${day}`,
        }),
      );
    }
    const before = await readFinanceData();
    await restoreDeletedTransaction((await deleteTransaction('in-10'))!);
    expect(await readFinanceData()).toEqual(before);
  });
});

describe('money never lands on an archived account', () => {
  beforeEach(() => db.accounts.put({ ...old, archived: true }));
  const receive = (accountId?: string) =>
    markPlannedIncomeReceived({
      plannedIncomeId: salary.id,
      occurrenceKey: 'income:salary:2026-07',
      month: '2026-07',
      receivedDate: '2026-07-05',
      accountId,
    });

  it('requires an active account for planned income and keeps the forecast true', async () => {
    await db.plannedIncomes.add(salary);
    await unchanged(() => receive(), 'aktivan račun');
    await unchanged(() => receive(old.id), 'aktivan račun');

    const spendable = async () => {
      const data = await readFinanceData();
      return calculateForecast({
        ...data,
        startMonth: '2026-07',
        accountBalances: calculateAccountBalances(data.accounts, data.transactions),
      }).map((month) => month.projectedSpendableBalance);
    };
    const expected = await spendable();
    const first = await receive(checking.id);
    expect(await spendable()).toEqual(expected);
    expect(await receive(old.id)).toBe(first);
  });

  it('requires an active account for debt payments and goal contributions', async () => {
    await db.debts.add({
      id: 'debt',
      creditor: 'Banka',
      originalAmount: 5_000,
      priority: 'medium',
      status: 'open',
      paymentOverrides: {},
      createdAt,
    });
    await db.goals.add({ ...goal, usedAt: undefined });
    await unchanged(
      () =>
        recordDebtPayment({
          debtId: 'debt',
          accountId: old.id,
          categoryId: expenseCategory.id,
          amount: 1_000,
          date: '2026-07-20',
        }),
      'aktivan račun',
    );
    await unchanged(
      () =>
        contributeToGoal({ goalId: goal.id, fromAccountId: old.id, amount: 1, date: '2026-07-20' }),
      'aktivan račun',
    );
  });
});

const goal: SavingsGoal = {
  id: 'goal',
  name: 'More',
  emoji: 'M',
  targetAmount: 2_000,
  linkedAccountId: savings.id,
  plannedMonthlyContribution: 0,
  contributionOverrides: {},
  goalType: 'sinking',
  archived: false,
  createdAt,
};
const event: PlannedEvent = {
  id: 'event',
  title: 'Put',
  date: '2026-07-20',
  plannedAmount: 500,
  categoryId: expenseCategory.id,
  accountId: savings.id,
  linkedGoalId: goal.id,
  createdAt,
};

describe('reopening a plan whose account is archived', () => {
  it('refuses to unlink or delete the last installment until the account returns', async () => {
    const plan = { ...rent, accountId: old.id };
    await db.commitments.add(plan);
    const id = await payRent({ accountId: old.id, paymentAccountId: checking.id });
    await saveAccount({ ...old, archived: true });
    await unchanged(() => unlinkCommitmentPayment(id), 'Prvo vratite račun iz arhive');
    await unchanged(() => deleteTransaction(id), 'obaveza „Kirija”');

    await saveAccount(old);
    const deleted = await deleteTransaction(id);
    await unchanged(() => saveAccount({ ...old, archived: true }), 'Kirija');
    await restoreDeletedTransaction(deleted!);
    await saveAccount({ ...old, archived: true });
  });

  it('refuses to reopen an event together with its goal', async () => {
    await db.goals.add(goal);
    await db.plannedEvents.add(event);
    const id = await markPlannedEventPaid({ eventId: event.id });
    await saveAccount({ ...savings, archived: true });
    await unchanged(() => deleteTransaction(id), 'događaj „Put”');
  });

  it('allows it when nothing reopens or the plan was already open there', async () => {
    await db.accounts.put({ ...old, archived: true });
    await db.commitments.add({ ...rent, accountId: old.id });
    await db.transactions.bulkAdd([paidRent('15'), paidRent('20')]);
    await deleteTransaction('rent-15');
    await db.commitments.put({ ...rent, accountId: old.id, endDate: undefined });
    await unlinkCommitmentPayment('rent-20');
    expect(await db.transactions.count()).toBe(1);
  });
});

describe('acting on the reviewed record', () => {
  const reviewed = tx({
    id: 'coffee',
    type: 'expense',
    amount: 300,
    categoryId: expenseCategory.id,
  });
  const message = 'Transakcija je u međuvremenu promenjena. Pregledajte je ponovo.';

  it.each([
    { amount: 400 },
    { type: 'income' as const },
    { accountId: old.id },
    { toAccountId: savings.id },
    { date: '2026-07-16' },
    { categoryId: undefined },
    { source: 'quick-add' as const },
    { occurrenceKey: 'commitment:2026-07-20' },
    { plannedIncomeId: 'x' },
    { plannedEventId: 'x' },
    { goalId: 'x' },
    { debtPaymentId: 'x' },
  ])('refuses to delete or overwrite when the stored record has %o', async (change) => {
    await db.transactions.add({ ...reviewed, ...change });
    await unchanged(() => deleteTransaction(reviewed.id, reviewed), message);
    await unchanged(() => saveTransaction({ ...reviewed, amount: 350 }, reviewed), message);
  });

  it('accepts an unchanged record and a changed note', async () => {
    await db.transactions.add({ ...reviewed, notes: 'Sa Anom', categoryId: expenseCategory.id });
    await saveTransaction({ ...reviewed, amount: 350 }, reviewed);
    const deleted = await deleteTransaction(reviewed.id, { ...reviewed, amount: 350 });
    expect(deleted?.transaction.amount).toBe(350);
    expect(await deleteTransaction(reviewed.id, reviewed)).toBeUndefined();
    await unchanged(() => saveTransaction(reviewed, reviewed), message);
  });
});
