import { beforeEach, describe, expect, it } from 'vitest';
import type {
  Debt,
  FixedCommitment,
  PlannedEvent,
  PlannedIncome,
  SavingsGoal,
  VariableBudget,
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
  deleteAccount,
  deleteCommitment,
  deleteDebt,
  deleteExternalDebtPayment,
  deletePlannedIncome,
  deleteSalaryScenario,
  deleteTransaction,
  markCommitmentPaid,
  markPlannedEventPaid,
  markPlannedIncomeReceived,
  recordDebtPayment,
  saveAccount,
  saveCategory,
  saveCommitment,
  saveDebt,
  saveGoal,
  savePlannedEvent,
  savePlannedIncome,
  savePreset,
  saveTransaction,
  saveVariableBudget,
  updateSettings,
} from './commands';
import { db, financeTables } from './database';
import { readFinanceData } from './queries';

const createdAt = checking.createdAt;
const spare = { ...checking, id: 'spare', name: 'Rezervni' };
const rent: FixedCommitment = {
  ...monthlyCommitment,
  name: 'Kirija',
  dueDay: 15,
  endDate: undefined,
};
const budget: VariableBudget = {
  id: 'food',
  name: 'Hrana',
  defaultAmount: 1_000,
  categoryId: expenseCategory.id,
  overrides: {},
  active: true,
  createdAt,
};
const income: PlannedIncome = {
  id: 'fee',
  name: 'Honorar',
  amount: 5_000,
  categoryId: incomeCategory.id,
  accountId: checking.id,
  frequency: 'monthly',
  startDate: '2026-07-01',
  active: true,
  isPrimarySalary: false,
  createdAt,
};
const event: PlannedEvent = {
  id: 'event',
  title: 'Put',
  date: '2026-08-10',
  plannedAmount: 2_000,
  categoryId: expenseCategory.id,
  accountId: checking.id,
  createdAt,
};
const goal: SavingsGoal = {
  id: 'goal',
  name: 'Letovanje',
  emoji: 'L',
  targetAmount: 50_000,
  linkedAccountId: savings.id,
  plannedMonthlyContribution: 1_000,
  contributionOverrides: {},
  goalType: 'sinking',
  archived: false,
  createdAt,
};
const debt: Debt = {
  id: 'debt',
  creditor: 'Poverilac A',
  originalAmount: 5_000,
  priority: 'medium',
  status: 'open',
  paymentOverrides: {},
  createdAt,
};
const preset = {
  id: 'preset',
  name: 'Kafa',
  emoji: 'K',
  type: 'expense' as const,
  categoryId: expenseCategory.id,
  position: 0,
  active: true,
};
const balances = async () =>
  calculateAccountBalances(await db.accounts.toArray(), await db.transactions.toArray());

const reset = async () => {
  await db.transaction('rw', financeTables(), async () => {
    await Promise.all(financeTables().map((table) => table.clear()));
  });
  await db.accounts.bulkAdd([checking, savings, spare]);
  await db.categories.bulkAdd([expenseCategory, incomeCategory]);
  await db.settings.add(settings);
};

/**
 * Start the second command after 0 to 7 reads, so it lands between every pair of
 * steps of the first one. One side must lose and the data must stay coherent.
 */
const race = async (
  first: () => Promise<unknown>,
  second: () => Promise<unknown>,
  setup: () => Promise<unknown> = () => Promise.resolve(),
) => {
  for (let reads = 0; reads < 8; reads += 1) {
    await reset();
    await setup();
    const later = async () => {
      for (let step = 0; step < reads; step += 1) await db.settings.get('settings');
      await second();
    };
    const results = await Promise.allSettled([first(), later()]);
    assertFinanceDataIntegrity(await readFinanceData());
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
  }
};

beforeEach(reset);

describe('saves validate inside their write transaction', () => {
  const flipExpense = () => saveCategory({ ...expenseCategory, kind: 'income' });
  const flipIncome = () => saveCategory({ ...incomeCategory, kind: 'expense' });

  it.each([
    ['budget', () => saveVariableBudget(budget), flipExpense],
    ['commitment', () => saveCommitment(rent), flipExpense],
    ['income', () => savePlannedIncome(income), flipIncome],
    ['event', () => savePlannedEvent(event), flipExpense],
    ['preset', () => savePreset(preset), flipExpense],
  ])('never leaves a %s with a category of the wrong kind', async (_label, save, flip) => {
    await race(save, flip);
  });

  it.each([
    ['commitment', () => saveCommitment({ ...rent, accountId: spare.id })],
    ['income', () => savePlannedIncome({ ...income, accountId: spare.id })],
    ['event', () => savePlannedEvent({ ...event, accountId: spare.id })],
  ])('never leaves an active %s on an account archived meanwhile', async (_label, save) => {
    await race(save, () => saveAccount({ ...spare, archived: true }));
  });

  it('never leaves a goal on an account whose protection was removed meanwhile', async () => {
    await race(
      () => saveGoal(goal),
      () => saveAccount({ ...savings, protected: false }),
    );
  });

  it('does not keep a debt paid when its only external payment is deleted meanwhile', async () => {
    await db.debts.add(debt);
    const paymentId = await recordDebtPayment({
      debtId: debt.id,
      source: 'external',
      amount: 5_000,
      date: '2026-07-15',
    });
    const stale = (await db.debts.get(debt.id))!;
    await Promise.allSettled([
      saveDebt({ ...stale, notes: 'Nova beleška' }),
      deleteExternalDebtPayment(paymentId),
    ]);
    expect((await db.debts.get(debt.id))?.status).toBe('open');
    await expect(saveDebt(stale)).rejects.toThrow('u međuvremenu');
  });

  it('does not resurrect a deleted event payment', async () => {
    for (let reads = 0; reads < 8; reads += 1) {
      await reset();
      await savePlannedEvent(event);
      const transactionId = await markPlannedEventPaid({ eventId: event.id });
      const paid = (await db.plannedEvents.get(event.id))!;
      const remove = async () => {
        for (let step = 0; step < reads; step += 1) await db.settings.get('settings');
        await deleteTransaction(transactionId);
      };
      await Promise.allSettled([savePlannedEvent({ ...paid, notes: 'Nova beleška' }), remove()]);
      expect((await db.plannedEvents.get(event.id))?.paidTransactionId).toBeUndefined();
      assertFinanceDataIntegrity(await readFinanceData());
    }
  });
});

describe('settings keep only references that exist', () => {
  const scenario = {
    id: 'scenario',
    name: 'Novi posao',
    monthlyAmount: 1,
    startMonth: '2026-07',
    createdAt,
  };

  it.each([
    [
      'salary scenario',
      () => updateSettings({ activeSalaryScenarioId: scenario.id }),
      () => deleteSalaryScenario(scenario.id),
    ],
    [
      'default account',
      () => updateSettings({ defaultAccountId: spare.id }),
      () => deleteAccount(spare.id),
    ],
  ])('never points to a %s deleted meanwhile', async (_label, choose, remove) => {
    for (let reads = 0; reads < 8; reads += 1) {
      await reset();
      await db.salaryScenarios.add(scenario);
      const later = async () => {
        for (let step = 0; step < reads; step += 1) await db.settings.get('settings');
        await remove();
      };
      await Promise.allSettled([choose(), later()]);
      assertFinanceDataIntegrity(await readFinanceData());
    }
  });
});

describe('deletes check references inside their write transaction', () => {
  it('never deletes an account that a plan starts using', async () => {
    await race(
      () => deleteAccount(spare.id),
      () => saveCommitment({ ...rent, accountId: spare.id }),
    );
  });

  it('never deletes a debt that receives a payment', async () => {
    await race(
      () => deleteDebt(debt.id),
      () =>
        recordDebtPayment({ debtId: debt.id, source: 'external', amount: 1, date: '2026-07-15' }),
      () => db.debts.add(debt),
    );
  });

  it('keeps a plan whose payment or receipt arrives meanwhile', async () => {
    await saveCommitment(rent);
    await savePlannedIncome(income);
    await Promise.allSettled([
      deleteCommitment(rent.id),
      markCommitmentPaid({
        occurrenceKey: 'commitment:2026-07-15',
        name: rent.name,
        amount: rent.amount,
        date: '2026-07-15',
        accountId: rent.accountId,
        categoryId: rent.categoryId,
      }),
      deletePlannedIncome(income.id),
      markPlannedIncomeReceived({
        plannedIncomeId: income.id,
        occurrenceKey: 'income:fee:2026-07',
        month: '2026-07',
        receivedDate: '2026-07-05',
      }),
    ]);
    assertFinanceDataIntegrity(await readFinanceData());
  });
});

describe('plans on an archived account', () => {
  beforeEach(() => db.accounts.put({ ...spare, archived: true }));

  it('rejects a new, moved or resumed active plan', async () => {
    await expect(saveCommitment({ ...rent, accountId: spare.id })).rejects.toThrow('arhiviran');
    await expect(savePlannedIncome({ ...income, accountId: spare.id })).rejects.toThrow(
      'arhiviran',
    );
    await expect(savePlannedEvent({ ...event, accountId: spare.id })).rejects.toThrow('arhiviran');
    await db.accounts.put({ ...savings, archived: true });
    await expect(saveGoal(goal)).rejects.toThrow('arhiviran');

    await saveCommitment(rent);
    await expect(saveCommitment({ ...rent, accountId: spare.id })).rejects.toThrow('arhiviran');
    await db.commitments.put({ ...rent, accountId: spare.id, active: false });
    await expect(saveCommitment({ ...rent, accountId: spare.id })).rejects.toThrow('arhiviran');
  });

  it('still saves an old plan that is renamed, ended or paused', async () => {
    const old = { ...rent, accountId: spare.id };
    await db.commitments.add(old);
    await saveCommitment({ ...old, name: 'Stara kirija' });
    await saveCommitment({ ...old, endDate: '2026-08-31' });
    await saveCommitment({ ...old, active: false });
    await saveCommitment({ ...old, active: false, name: 'Pauza' });
    await db.plannedEvents.add({ ...event, accountId: spare.id });
    await savePlannedEvent({ ...event, accountId: spare.id, title: 'Izlet' });
  });
});

describe('goal saved from an old form', () => {
  it('keeps usedAt set by the paid event', async () => {
    await saveGoal(goal);
    const stale = (await db.goals.get(goal.id))!;
    await savePlannedEvent({
      ...event,
      plannedAmount: 500,
      accountId: savings.id,
      linkedGoalId: goal.id,
    });
    const transactionId = await markPlannedEventPaid({ eventId: event.id });
    await expect(saveGoal({ ...stale, name: 'More' })).rejects.toThrow('u međuvremenu');
    expect(await db.goals.get(goal.id)).toMatchObject({ name: goal.name, usedAt: event.date });

    const used = (await db.goals.get(goal.id))!;
    await saveGoal({ ...used, name: 'More' });
    await deleteTransaction(transactionId);
    await expect(saveGoal(used)).rejects.toThrow('u međuvremenu');
  });
});

describe('paying an event at its actual amount', () => {
  const fund = { ...savings, id: 'fund', name: 'Fond', openingBalance: 1_500 };
  const pay = (input: Partial<Parameters<typeof markPlannedEventPaid>[0]> = {}) =>
    markPlannedEventPaid({ eventId: event.id, ...input });

  it('records a lower amount without a top-up the plan would have needed', async () => {
    await db.accounts.add(fund);
    await savePlannedEvent({ ...event, accountId: fund.id });
    const id = await pay({ actualAmount: 1_200, topUpFromAccountId: checking.id });
    expect(await db.transactions.toArray()).toMatchObject([{ id, amount: 1_200 }]);
    expect(await pay({ actualAmount: 1_200, topUpFromAccountId: checking.id })).toBe(id);
    expect((await db.plannedEvents.get(event.id))?.plannedAmount).toBe(2_000);
  });

  it('tops up only the shortfall of a higher amount', async () => {
    await db.accounts.add(fund);
    await savePlannedEvent({ ...event, accountId: fund.id });
    await pay({ actualAmount: 2_500, topUpFromAccountId: checking.id });
    expect(await balances()).toMatchObject({ fund: 0, checking: 99_000 });
    assertFinanceDataIntegrity(await readFinanceData());
  });

  it('pays a zero plan only with an entered amount', async () => {
    await savePlannedEvent({ ...event, plannedAmount: 0 });
    await expect(pay()).rejects.toThrow('Unesite iznos');
    await expect(pay({ actualAmount: 0 })).rejects.toThrow('Unesite iznos');
    await expect(pay({ actualAmount: 10.5 })).rejects.toThrow('Unesite iznos');
    expect(await db.transactions.count()).toBe(0);
    await pay({ actualAmount: 700 });
    expect((await balances()).checking).toBe(99_300);
  });

  it('rejects archived payment and top-up accounts', async () => {
    await db.accounts.bulkPut([fund, { ...spare, archived: true }]);
    await savePlannedEvent({ ...event, accountId: fund.id });
    await expect(pay({ paymentAccountId: spare.id })).rejects.toThrow('aktivan račun');
    await expect(pay({ topUpFromAccountId: spare.id })).rejects.toThrow('aktivan račun');
    expect(await db.transactions.count()).toBe(0);
  });

  it('returns the id for the same call and refuses different details', async () => {
    await savePlannedEvent(event);
    const details = {
      date: '2026-08-09',
      actualAmount: 1_800,
      paymentAccountId: checking.id,
    };
    const [first, second] = await Promise.all([pay(details), pay(details)]);
    expect(second).toBe(first);
    for (const change of [
      { actualAmount: 1_900 },
      { actualAmount: undefined },
      { date: '2026-08-10' },
      { paymentAccountId: spare.id },
    ]) {
      await expect(pay({ ...details, ...change })).rejects.toThrow('već plaćen');
    }
    expect(await db.transactions.count()).toBe(1);
  });

  it('refuses a repeat that names another top-up account', async () => {
    await db.accounts.add(fund);
    await savePlannedEvent({ ...event, accountId: fund.id });
    await pay({ topUpFromAccountId: checking.id });
    await expect(pay({ topUpFromAccountId: spare.id })).rejects.toThrow('već plaćen');
  });

  it('repairs a lost link and still says the event was already paid', async () => {
    await db.plannedEvents.add(event);
    await db.transactions.add(
      tx({
        id: 'orphan',
        type: 'expense',
        amount: 1_800,
        categoryId: expenseCategory.id,
        date: '2026-08-09',
        source: 'planned-event',
        plannedEventId: event.id,
      }),
    );
    await expect(pay()).rejects.toThrow('već plaćen');
    expect((await db.plannedEvents.get(event.id))?.paidTransactionId).toBe('orphan');
    assertFinanceDataIntegrity(await readFinanceData());
  });
});

describe('manual transactions on archived or negative accounts', () => {
  const old = tx({ id: 'old', type: 'expense', amount: 100, accountId: spare.id });

  it('lets a synced negative account be renamed but not made worse', async () => {
    await db.transactions.add(tx({ id: 'big', type: 'expense', amount: 150_000 }));
    await saveAccount({ ...checking, name: 'Tekući' });
    expect((await db.accounts.get(checking.id))?.name).toBe('Tekući');
    await expect(
      saveAccount({ ...checking, openingBalance: checking.openingBalance - 1 }),
    ).rejects.toThrow('ispod nule');
  });

  it('keeps new money off an archived account but allows correcting old entries', async () => {
    await db.accounts.put({ ...spare, archived: true });
    await db.transactions.bulkAdd([old, tx({ id: 'other', type: 'expense', amount: 100 })]);
    await expect(saveTransaction({ ...old, id: 'new' })).rejects.toThrow('arhiviran');
    await expect(
      saveTransaction(tx({ id: 'in', type: 'transfer', amount: 100, toAccountId: spare.id })),
    ).rejects.toThrow('arhiviran');
    await expect(
      saveTransaction(tx({ id: 'other', type: 'expense', amount: 100, accountId: spare.id })),
    ).rejects.toThrow('arhiviran');
    await saveTransaction({ ...old, amount: 150 });
    await saveTransaction({ ...old, accountId: checking.id });
  });

  it('allows edits that improve a negative account and refuses worse ones', async () => {
    const big = tx({ id: 'big', type: 'expense', amount: 150_000 });
    await db.transactions.add(big);
    await saveTransaction({ ...big, description: 'Ispravljen opis' });
    await saveTransaction({ ...big, amount: 120_000 });
    await saveTransaction(tx({ id: 'salary', type: 'income', amount: 5_000 }));
    expect((await balances()).checking).toBe(-15_000);
    await expect(saveTransaction({ ...big, amount: 121_000 })).rejects.toThrow('ispod nule');
    await expect(saveTransaction(tx({ id: 'coffee', type: 'expense', amount: 1 }))).rejects.toThrow(
      'ispod nule',
    );
  });
});
