import { describe, expect, it } from 'vitest';
import type { DebtPayment, FinanceData, FixedCommitment, PlannedIncome } from './types';
import { calculateMonthlyFinancialSummary } from './calculations';
import { assertFinanceDataIntegrity } from './integrity';
import {
  getCommitmentOccurrences,
  getNextCommitmentOccurrence,
  getPlannedIncomeOccurrences,
  getPriorUnpaid,
} from './recurrence';
import {
  checking,
  emptyFinanceData,
  expenseCategory,
  incomeCategory,
  monthlyCommitment,
  tx,
} from '@/tests/factories';

const plan = (overrides: Partial<FixedCommitment> = {}): FixedCommitment => ({
  ...monthlyCommitment,
  startDate: '2026-07-01',
  endDate: undefined,
  dueDay: 15,
  ...overrides,
});
const paidOn = (date: string, id = `paid-${date}`) =>
  tx({
    id,
    type: 'expense',
    amount: monthlyCommitment.amount,
    categoryId: expenseCategory.id,
    source: 'commitment',
    occurrenceKey: `commitment:${date}`,
  });
const paidIds = (value: FixedCommitment, month: string, transactions: ReturnType<typeof tx>[]) =>
  getCommitmentOccurrences(value, month, transactions).map((item) => item.paidTransactionId);

describe('paid periods survive plan edits', () => {
  const history = ['2026-07-15', '2026-08-15', '2026-09-15'].map((date) => paidOn(date));

  it('keeps three paid months paid when the due day moves from 15 to 20', () => {
    const moved = plan({ dueDay: 20 });
    for (const [index, month] of ['2026-07', '2026-08', '2026-09'].entries()) {
      expect(paidIds(moved, month, history)).toEqual([history[index].id]);
    }
    expect(getPriorUnpaid([moved], [], '2026-10', history).occurrences).toEqual([]);
    expect(getNextCommitmentOccurrence(moved, '2026-09-01', history)?.date).toBe('2026-10-20');
    expect(
      calculateMonthlyFinancialSummary({
        ...emptyFinanceData(),
        month: '2026-09',
        commitments: [moved],
        transactions: history,
        events: [],
      }),
    ).toMatchObject({ remainingSpendableObligations: 0, fixed: { remaining: 0 } });
  });

  it('still reports a month that was never paid', () => {
    const gap = [history[0], history[2]];
    expect(
      getPriorUnpaid([plan({ dueDay: 20 })], [], '2026-10', gap).occurrences.map((o) => o.date),
    ).toEqual(['2026-08-20']);
  });

  it('matches a clamped month end after the due day changes', () => {
    const february = [paidOn('2027-02-28')];
    expect(paidIds(plan({ dueDay: 5 }), '2027-02', february)).toEqual(['paid-2027-02-28']);
    expect(paidIds(plan({ dueDay: 31 }), '2027-02', [paidOn('2027-02-05')])).toEqual([
      'paid-2027-02-05',
    ]);
    expect(paidIds(plan({ dueDay: 5 }), '2027-03', february)).toEqual([undefined]);
  });

  it('keeps a yearly payment in its own year when the plan moves to another month', () => {
    const yearly = plan({ frequency: 'yearly', startDate: '2026-06-01' });
    const payment = [paidOn('2026-03-15')];
    expect(paidIds(yearly, '2026-06', payment)).toEqual(['paid-2026-03-15']);
    expect(paidIds(yearly, '2027-06', payment)).toEqual([undefined]);
    expect(getPriorUnpaid([yearly], [], '2026-12', payment).occurrences).toEqual([]);
  });

  it('does not reopen paid months when the start or end date changes', () => {
    const extended = plan({ startDate: '2026-07-10', endDate: '2026-09-30', dueDay: 12 });
    expect(getPriorUnpaid([extended], [], '2026-12', history).occurrences).toEqual([]);
  });

  it('keeps weekly payments bound to their exact date', () => {
    const weekly = plan({ frequency: 'weekly', startDate: '2026-07-03' });
    expect(paidIds(weekly, '2026-07', [paidOn('2026-07-10')])).toEqual([
      undefined,
      'paid-2026-07-10',
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('prefers the exact date when one period holds two payments', () => {
    const doubled = [paidOn('2026-07-15'), paidOn('2026-07-20')];
    expect(paidIds(plan({ dueDay: 20 }), '2026-07', doubled)).toEqual(['paid-2026-07-20']);
    expect(paidIds(plan({ dueDay: 20 }), '2026-07', doubled.slice(0, 1))).toEqual([
      'paid-2026-07-15',
    ]);
  });

  it('never borrows a payment from another commitment', () => {
    const other = { ...paidOn('2026-07-15'), occurrenceKey: 'commitment:other:2026-07-15' };
    expect(paidIds(plan(), '2026-07', [other])).toEqual([undefined]);
  });

  it('keeps yearly planned income received when its expected day moves', () => {
    const bonus: PlannedIncome = {
      id: 'bonus',
      name: 'Bonus',
      amount: 5_000,
      categoryId: incomeCategory.id,
      accountId: checking.id,
      frequency: 'yearly',
      startDate: '2026-07-01',
      expectedDay: 20,
      active: true,
      isPrimarySalary: false,
      createdAt: checking.createdAt,
    };
    const receipt = tx({
      id: 'receipt',
      type: 'income',
      amount: 5_000,
      source: 'planned-income',
      plannedIncomeId: 'bonus',
      occurrenceKey: 'income:bonus:2026-07-10',
    });
    const received = (month: string) =>
      getPlannedIncomeOccurrences(bonus, month, [receipt]).map((o) => o.receivedTransactionId);
    expect(received('2026-07')).toEqual(['receipt']);
    expect(received('2027-07')).toEqual([undefined]);
  });
});

describe('external debt payment integrity', () => {
  const withPayment = (payment: Partial<DebtPayment>): FinanceData => ({
    ...emptyFinanceData(),
    debts: [
      {
        id: 'debt',
        creditor: 'Poverilac A',
        originalAmount: 5_000,
        priority: 'medium',
        status: 'open',
        paymentOverrides: {},
        createdAt: checking.createdAt,
      },
    ],
    debtPayments: [
      {
        id: 'payment',
        debtId: 'debt',
        amount: 1_000,
        date: '2026-07-15',
        source: 'external',
        createdAt: checking.createdAt,
        ...payment,
      },
    ],
  });
  const expense = tx({
    id: 'debt-expense',
    type: 'expense',
    amount: 1_000,
    categoryId: expenseCategory.id,
    source: 'debt',
    debtPaymentId: 'payment',
  });

  it('rejects an expense that points to an external payment', () => {
    const data = withPayment({});
    expect(() => assertFinanceDataIntegrity(data)).not.toThrow();
    expect(() => assertFinanceDataIntegrity({ ...data, transactions: [expense] })).toThrow(
      'Spoljna uplata',
    );
  });

  it('accepts the pair the app creates for a personal payment', () => {
    const data = withPayment({ source: 'self', transactionId: expense.id });
    expect(() => assertFinanceDataIntegrity({ ...data, transactions: [expense] })).not.toThrow();
  });
});
