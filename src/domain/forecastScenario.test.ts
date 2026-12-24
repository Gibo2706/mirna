import { describe, expect, it } from 'vitest';
import { checking, emptyFinanceData, incomeCategory, savings, tx } from '@/tests/factories';
import { calculateForecast, type ForecastInput } from './forecast';
import type { PlannedIncome } from './types';

const salary: PlannedIncome = {
  id: 'salary',
  name: 'Plata',
  amount: 10_000,
  categoryId: incomeCategory.id,
  accountId: checking.id,
  frequency: 'weekly',
  startDate: '2026-07-01',
  active: true,
  isPrimarySalary: true,
  createdAt: checking.createdAt,
};
const scenario = {
  id: 'scenario',
  name: 'Nova plata',
  monthlyAmount: 50_000,
  startMonth: '2026-07',
  createdAt: checking.createdAt,
};
const input: ForecastInput = {
  ...emptyFinanceData(),
  startMonth: '2026-07',
  months: 1,
  accountBalances: { [checking.id]: 0, [savings.id]: 0 },
  plannedIncomes: [salary],
  scenario,
};

describe('forecast salary scenarios', () => {
  it.each([
    { period: '2026-07', paid: 50_000, remaining: 0 },
    { period: '2026-07-01', paid: 12_003, remaining: 37_997 },
  ])(
    'counts the old $period salary after switching to Thursdays, excluding late June pay',
    ({ period, paid, remaining }) => {
      const receipt = (key: string, amount: number) =>
        tx({
          id: key,
          type: 'income',
          amount,
          date: '2026-07-15',
          source: 'planned-income',
          categoryId: incomeCategory.id,
          plannedIncomeId: salary.id,
          occurrenceKey: `income:${salary.id}:${key}`,
        });
      const [july] = calculateForecast({
        ...input,
        plannedIncomes: [{ ...salary, startDate: '2026-07-02' }],
        transactions: [receipt('2026-06', 5_000), receipt(period, paid)],
        accountBalances: { [checking.id]: paid + 5_000 },
      });
      expect(july).toMatchObject({
        actualIncome: paid + 5_000,
        plannedIncome: remaining,
        projectedSpendableBalance: 55_000,
      });
    },
  );

  it.each([
    [12_003, 37_997],
    [50_001, 0],
  ])('deducts a receipt of %i only from the remaining primary salary', (received, remaining) => {
    const transactions = [
      tx({
        id: 'paid',
        type: 'income',
        amount: received,
        source: 'planned-income',
        categoryId: incomeCategory.id,
        plannedIncomeId: salary.id,
        occurrenceKey: 'income:salary:2026-07-01',
      }),
      tx({ id: 'extra', type: 'income', amount: 700, categoryId: incomeCategory.id }),
    ];
    const [month] = calculateForecast({
      ...input,
      transactions,
      accountBalances: { [checking.id]: received + 700 },
    });
    expect(month).toMatchObject({
      actualIncome: received + 700,
      plannedIncome: remaining,
      totalMonthIncome: received + 700 + remaining,
      projectedSpendableBalance: received + 700 + remaining,
    });
  });

  it('conserves each integer total across four and five weekly payments and leaves other income alone', () => {
    const other = {
      ...salary,
      id: 'other',
      isPrimarySalary: false,
      frequency: 'monthly' as const,
      amount: 300,
    };
    for (const monthlyAmount of [1, 3, 4, 5, 7, 50_000, 50_003]) {
      const months = calculateForecast({
        ...input,
        months: 21,
        plannedIncomes: [other, salary],
        scenario: { ...scenario, monthlyAmount },
      });
      months.forEach((month, index) => {
        expect(month.plannedIncome).toBe(monthlyAmount + 300);
        expect(month.projectedSpendableBalance).toBe((monthlyAmount + 300) * (index + 1));
      });
    }
  });

  it('applies one monthly total only in the scheduled payout month of a yearly salary', () => {
    const months = calculateForecast({
      ...input,
      months: 13,
      plannedIncomes: [{ ...salary, frequency: 'yearly' }],
    });
    expect(months.map((month) => month.plannedIncome)).toEqual([
      50_000,
      ...Array<number>(11).fill(0),
      50_000,
    ]);
  });
});

it('omits an expired archived goal from shortfalls while retaining an active shortfall', () => {
  const goal = {
    id: 'goal',
    name: 'Rezerva',
    emoji: '',
    goalType: 'reserve' as const,
    archived: false,
    linkedAccountId: savings.id,
    targetAmount: 25_000,
    targetDate: '2026-06-30',
    plannedMonthlyContribution: 0,
    contributionOverrides: {},
    createdAt: savings.createdAt,
  };
  const [month] = calculateForecast({
    ...input,
    plannedIncomes: [],
    accounts: [...input.accounts, { ...savings, id: 'old' }],
    goals: [goal, { ...goal, id: 'archived', linkedAccountId: 'old', archived: true }],
  });
  expect(month.goalShortfalls).toEqual({ goal: 25_000 });
});
