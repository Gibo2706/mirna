import { describe, expect, it } from 'vitest';
import {
  calculateAccountBalances,
  calculateMonthlyFinancialSummary,
  calculateSpendableBalance,
} from './calculations';
import { plannedIncomeSchema, commitmentSchema, variableBudgetSchema, goalSchema } from './schemas';
import { calculateForecast } from './forecast';
import type { FinanceData, FixedCommitment, PlannedEvent, PlannedIncome } from './types';
import {
  checking,
  emptyFinanceData,
  expenseCategory,
  incomeCategory,
  monthlyCommitment,
  savings,
  tx,
} from '@/tests/factories';

const salary: PlannedIncome = {
  id: 'salary',
  name: 'Plata',
  amount: 100_000,
  categoryId: incomeCategory.id,
  accountId: checking.id,
  frequency: 'monthly',
  startDate: '2026-07-01',
  expectedDay: 10,
  active: true,
  isPrimarySalary: true,
  createdAt: checking.createdAt,
};
const bill: FixedCommitment = { ...monthlyCommitment, amount: 10_000, dueDay: 15 };
const event: PlannedEvent = {
  id: 'event',
  title: 'Servis',
  date: '2026-07-08',
  plannedAmount: 5_000,
  accountId: checking.id,
  categoryId: expenseCategory.id,
  createdAt: checking.createdAt,
};
function review(changes: Partial<FinanceData>, month = '2026-08') {
  const data = { ...emptyFinanceData(), ...changes };
  const accountBalances = calculateAccountBalances(data.accounts, data.transactions);
  const summary = calculateMonthlyFinancialSummary({ ...data, month, events: data.plannedEvents });
  const forecast = calculateForecast({ ...data, accountBalances, startMonth: month, months: 2 });
  const free =
    calculateSpendableBalance(data.accounts, accountBalances) -
    summary.remainingSpendableObligations;
  return { summary, forecast, free };
}

describe('financial review – plan and ledger reconciliation', () => {
  it.each([90_000, 110_000])('closes just the linked salary occurrence at %i RSD', (amount) => {
    const received = tx({
      id: 'salary-1',
      type: 'income',
      amount,
      date: '2026-08-05',
      source: 'planned-income',
      plannedIncomeId: salary.id,
      occurrenceKey: 'income:salary:2026-08',
      categoryId: incomeCategory.id,
    });
    const { summary, forecast } = review({ plannedIncomes: [salary], transactions: [received] });
    expect(summary.income).toMatchObject({ planned: 100_000, actual: amount, remaining: 0 });
    expect(forecast[0]?.plannedIncome).toBe(0);
    const extra = { ...salary, id: 'extra', amount: 20_000, isPrimarySalary: false };
    expect(
      review({ plannedIncomes: [salary, extra], transactions: [received] }).summary.income
        .remaining,
    ).toBe(20_000);
  });
  it('reserves unpaid bills across months once and preserves the monthly plan', () => {
    const { free, summary, forecast } = review({ commitments: [bill] });
    expect(summary.fixed.planned).toBe(10_000);
    expect(free).toBe(80_000);
    expect(forecast.map((row) => row.projectedSpendableBalance)).toEqual([80_000, 70_000]);
    const paid = tx({
      id: 'paid',
      type: 'expense',
      amount: 9_000,
      date: '2026-08-03',
      source: 'commitment',
      occurrenceKey: 'commitment:2026-07-15',
      categoryId: expenseCategory.id,
    });
    const late = review({ commitments: [bill], transactions: [paid] });
    expect(late.free).toBe(81_000);
    expect(late.summary.fixed).toMatchObject({ actual: 9_000, remaining: 10_000 });
    expect(late.forecast[0]?.projectedSpendableBalance).toBe(late.free);
  });
  it('retains unpaid installments after end date, including weekly, yearly and clamped dates', () => {
    const weekly = {
      ...bill,
      id: 'weekly',
      frequency: 'weekly' as const,
      startDate: '2026-07-25',
      endDate: '2026-08-01',
    };
    const yearly = {
      ...bill,
      id: 'yearly',
      frequency: 'yearly' as const,
      startDate: '2025-02-01',
      endDate: '2026-02-28',
      dueDay: 31,
    };
    const { free, forecast } = review(
      { commitments: [weekly, yearly, { ...bill, active: false }] },
      '2026-09',
    );
    expect(free).toBe(60_000);
    expect(forecast.map((row) => row.projectedSpendableBalance)).toEqual([60_000, 60_000]);
  });
  it('reserves past events once and releases paid events', () => {
    const { free, forecast } = review({ plannedEvents: [event] });
    expect(free).toBe(95_000);
    expect(forecast.map((row) => row.projectedSpendableBalance)).toEqual([95_000, 95_000]);
    const paid = tx({
      id: 'paid',
      type: 'expense',
      amount: 5_000,
      date: '2026-08-02',
      source: 'planned-event',
      plannedEventId: event.id,
      categoryId: event.categoryId,
    });
    expect(
      review({ plannedEvents: [{ ...event, paidTransactionId: paid.id }], transactions: [paid] })
        .free,
    ).toBe(free);
  });
  it('uses a protected balance only once for bills and events', () => {
    const { free, forecast } = review({
      accounts: [checking, { ...savings, openingBalance: 12_000 }],
      commitments: [{ ...bill, accountId: savings.id }],
      plannedEvents: [{ ...event, accountId: savings.id }],
    });
    expect(free).toBe(87_000);
    expect(forecast[0]?.projectedSpendableBalance).toBe(free);
    expect(forecast[0]?.projectedProtectedBalance).toBe(0);
  });
  it('does not charge an already recorded next-month expense or debt payment twice', () => {
    const { forecast } = review({
      variableBudgets: [
        {
          id: 'food',
          name: 'Hrana',
          defaultAmount: 0,
          overrides: { '2026-09': 10_000 },
          categoryId: expenseCategory.id,
          active: true,
          createdAt: checking.createdAt,
        },
      ],
      transactions: [
        tx({
          id: 'expense',
          type: 'expense',
          amount: 4_000,
          date: '2026-09-02',
          categoryId: expenseCategory.id,
        }),
      ],
      debts: [
        {
          id: 'debt',
          creditor: 'Test',
          priority: 'medium',
          originalAmount: 80_000,
          plannedMonthlyPayment: 10_000,
          paymentOverrides: {},
          status: 'open',
          createdAt: checking.createdAt,
        },
      ],
      debtPayments: [
        {
          id: 'external',
          debtId: 'debt',
          amount: 6_000,
          date: '2026-09-01',
          source: 'external',
          createdAt: checking.createdAt,
        },
      ],
    });
    expect(forecast[1]).toMatchObject({
      variableBudgets: 6_000,
      debtRepayments: 4_000,
      projectedSpendableBalance: 76_000,
    });
  });
  it('keeps an active savings plan after its target date until its actual contribution end', () => {
    const { free, forecast } = review({
      goals: [
        {
          id: 'g',
          name: 'Test',
          goalType: 'reserve',
          targetAmount: 40_000,
          linkedAccountId: savings.id,
          plannedMonthlyContribution: 10_000,
          contributionOverrides: {},
          targetDate: '2026-07-31',
          contributionEndMonth: '2026-08',
          archived: false,
          createdAt: checking.createdAt,
          emoji: 'X',
        },
      ],
    });
    expect(free).toBe(90_000);
    expect(forecast.map((row) => row.projectedSpendableBalance)).toEqual([free, free]);
  });
  it('applies each expense once when two active budgets share a category', () => {
    const budget = {
      id: 'food',
      name: 'Hrana',
      defaultAmount: 10_000,
      overrides: {},
      categoryId: expenseCategory.id,
      active: true,
      createdAt: checking.createdAt,
    };
    const { free, summary, forecast } = review({
      variableBudgets: [
        budget,
        { ...budget, id: 'more', name: 'Ručak' },
        { ...budget, id: 'disabled', active: false },
      ],
      transactions: [
        tx({
          id: 'grocery',
          type: 'expense',
          amount: 7_000,
          date: '2026-08-10',
          categoryId: expenseCategory.id,
        }),
      ],
    });
    expect(summary.variable).toMatchObject({ planned: 20_000, actual: 7_000, remaining: 13_000 });
    expect(free).toBe(80_000);
    expect(forecast[0]?.projectedSpendableBalance).toBe(80_000);
  });
});

describe('financial input boundaries', () => {
  it('rejects impossible calendar dates and reversed schedules, including on import', () => {
    expect(plannedIncomeSchema.safeParse({ ...salary, startDate: '2026-02-29' }).success).toBe(
      false,
    );
    expect(plannedIncomeSchema.safeParse({ ...salary, startDate: '2028-02-29' }).success).toBe(
      true,
    );
    expect(plannedIncomeSchema.safeParse({ ...salary, endDate: '2026-06-30' }).success).toBe(false);
    expect(commitmentSchema.safeParse({ ...bill, endDate: '2026-06-30' }).success).toBe(false);
  });
  it('rejects nonexistent override months and reversed contribution windows', () => {
    const budget = { ...bill, defaultAmount: 100, overrides: { '2026-13': 0 } };
    expect(variableBudgetSchema.safeParse(budget).success).toBe(false);
    const goal = {
      id: 'g',
      name: 'Fond',
      emoji: '🏠',
      targetAmount: 1000,
      linkedAccountId: savings.id,
      goalType: 'reserve',
      plannedMonthlyContribution: 10,
      contributionOverrides: {},
      archived: false,
      createdAt: checking.createdAt,
    };
    expect(goalSchema.safeParse(goal).success).toBe(true);
    expect(
      goalSchema.safeParse({
        ...goal,
        contributionStartMonth: '2026-08',
        contributionEndMonth: '2026-07',
      }).success,
    ).toBe(false);
  });
});
