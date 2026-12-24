import { describe, expect, it } from 'vitest';
import {
  calculateAccountBalances,
  calculateMonthlyFinancialSummary,
  calculateSafeToSpend,
  calculateSpendableBalance,
} from '@/domain/calculations';
import { calculateCategoryInsights } from '@/domain/categoryInsights';
import { assertFinanceDataIntegrity } from '@/domain/integrity';
import { readmeDemoFixture } from './fixtures/readmeDemoFixture';

describe('README documentation fixture', () => {
  it('is a deterministic, internally valid synthetic finance dataset', () => {
    const { data, frozenAt, viewport } = readmeDemoFixture;

    expect(() => assertFinanceDataIntegrity(data)).not.toThrow();
    expect(frozenAt).toBe('2034-04-18T10:00:00.000Z');
    expect(viewport).toEqual({ width: 390, height: 844 });
    expect(data.settings).toHaveLength(1);
    expect(data.transactions.length).toBeGreaterThan(0);
    expect(data.plannedEvents.length).toBeGreaterThanOrEqual(3);
    expect(data.goals.map((goal) => goal.goalType).sort()).toEqual(['reserve', 'sinking']);

    const balances = calculateAccountBalances(data.accounts, data.transactions);
    expect(balances.docs_account_daily).toBeGreaterThan(0);
    expect(data.accounts.filter((account) => account.protected)).toHaveLength(2);
  });

  it('shows a healthy month with a previous month to compare against', () => {
    const { data, frozenAt } = readmeDemoFixture;
    const today = frozenAt.slice(0, 10);
    const summary = calculateMonthlyFinancialSummary({
      month: today.slice(0, 7),
      accounts: data.accounts,
      plannedIncomes: data.plannedIncomes,
      commitments: data.commitments,
      variableBudgets: data.variableBudgets,
      goals: data.goals,
      debts: data.debts,
      debtPayments: data.debtPayments,
      events: data.plannedEvents,
      transactions: data.transactions,
    });
    const balances = calculateAccountBalances(data.accounts, data.transactions);
    const safeToSpend = calculateSafeToSpend({
      spendableBalance: calculateSpendableBalance(data.accounts, balances),
      remainingFixed: summary.fixed.remainingSpendable,
      remainingVariable: summary.variable.remaining,
      upcomingEvents: summary.events.remainingSpendable,
      remainingSavingsPlan: summary.savings.remaining,
      remainingDebtPlan: summary.debt.remaining,
      priorUnpaid: summary.priorUnpaid.remainingSpendable,
    });
    const insights = calculateCategoryInsights({
      transactions: data.transactions,
      categories: data.categories,
      month: today.slice(0, 7),
      today,
    });

    expect(safeToSpend).toBeGreaterThan(0);
    expect(summary.priorUnpaid.total).toBe(0);
    expect(summary.variable.overBudget).toBe(0);
    expect(insights.rows.length).toBeGreaterThanOrEqual(6);
    expect(insights.comparison?.previousTotal).toBeGreaterThan(0);
  });
});
