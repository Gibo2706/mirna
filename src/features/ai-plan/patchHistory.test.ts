import { beforeEach, describe, expect, it } from 'vitest';
import type { FinanceData } from '@/domain/types';
import { db, financeTables } from '@/db/database';
import {
  checking,
  emptyFinanceData,
  expenseCategory,
  incomeCategory,
  monthlyCommitment,
  savings,
  tx,
} from '@/tests/factories';
import { applyPlanPatch, parsePlanPatch, preparePlanPatch } from './patch';

const reserve = { ...savings, id: 'reserve-account', name: 'Druga štednja' };
const weeklyReceipt = tx({
  id: 'receipt',
  type: 'income',
  amount: 5_000,
  categoryId: incomeCategory.id,
  source: 'planned-income',
  plannedIncomeId: 'fee',
  occurrenceKey: 'income:fee:2026-07-10',
});
const rentPayment = tx({
  id: 'rent-paid',
  type: 'expense',
  amount: monthlyCommitment.amount,
  categoryId: expenseCategory.id,
  source: 'commitment',
  occurrenceKey: 'commitment:2026-07-15',
});
const data = (transactions = [weeklyReceipt, rentPayment]): FinanceData => ({
  ...emptyFinanceData(),
  accounts: [checking, reserve, savings],
  transactions,
  commitments: [{ ...monthlyCommitment, dueDay: 15, endDate: undefined }],
  plannedIncomes: [
    {
      id: 'fee',
      name: 'Honorar',
      amount: 5_000,
      categoryId: incomeCategory.id,
      accountId: checking.id,
      frequency: 'weekly',
      startDate: '2026-07-03',
      active: true,
      isPrimarySalary: false,
      createdAt: checking.createdAt,
    },
  ],
  goals: [
    {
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
    },
  ],
});
const prepare = (source: FinanceData, ...operations: unknown[]) =>
  preparePlanPatch(parsePlanPatch(JSON.stringify({ planPatchVersion: 1, operations })), {
    ...source,
    settingsRecord: source.settings[0],
  });
const update = (entity: string, id: string, changes: object) => ({
  op: 'update',
  entity,
  ref: `${entity}:${id}`,
  changes,
});

describe('AI Patch respects recorded history', () => {
  beforeEach(async () => {
    await db.transaction('rw', financeTables(), async () => {
      await Promise.all(financeTables().map((table) => table.clear()));
    });
  });

  it.each([
    ['commitment frequency', update('fixedCommitment', 'commitment', { frequency: 'weekly' })],
    ['income frequency', update('plannedIncome', 'fee', { frequency: 'monthly' })],
    ['income weekday', update('plannedIncome', 'fee', { startDate: '2026-07-04' })],
  ])('rejects a changed %s once it has history', (_label, operation) => {
    expect(() => prepare(data(), operation)).toThrow('dodajte novi');
    expect(() => prepare(data([]), operation)).not.toThrow();
  });

  it('compares weekdays directly even when an old receipt sits on another day', () => {
    const source = data();
    source.plannedIncomes[0].startDate = '2026-07-04';
    expect(() =>
      prepare(source, update('plannedIncome', 'fee', { startDate: '2026-07-05' })),
    ).toThrow('dodajte novi');
  });

  it('rejects putting an active plan on an archived account', () => {
    const source = data([]);
    source.accounts = [checking, { ...reserve, archived: true }, savings];
    expect(() =>
      prepare(
        source,
        update('fixedCommitment', 'commitment', { accountRef: 'account:reserve-account' }),
      ),
    ).toThrow('arhiviran');
    expect(() =>
      prepare(source, {
        op: 'create',
        entity: 'plannedEvent',
        value: {
          title: 'Put',
          date: '2026-08-10',
          plannedAmount: 100,
          categoryRef: 'category:expense',
          accountRef: 'account:reserve-account',
        },
      }),
    ).toThrow('arhiviran');
  });

  it.each([
    [update('fixedCommitment', 'commitment', { dueDay: 32 }), 'Dan dospeća'],
    [update('fixedCommitment', 'commitment', { name: '' }), 'Naziv'],
    [update('fixedCommitment', 'commitment', { name: 'x'.repeat(121) }), '120'],
    [update('fixedCommitment', 'commitment', { color: 'red' }), 'color'],
    [{ op: 'create', entity: 'plannedEvent', value: { title: 'Put' } }, 'Datum'],
    [{ op: 'remove', entity: 'goal' }, 'op'],
    [
      {
        op: 'addGoalWithProtectedAccount',
        value: { accountName: 'A', goalName: 'B', targetAmount: -5, goalType: 'reserve' },
      },
      'Ciljni iznos',
    ],
  ])('explains an invalid operation in Serbian (%#)', (operation, expected) => {
    const parse = () =>
      parsePlanPatch(JSON.stringify({ planPatchVersion: 1, operations: [operation] }));
    expect(parse).toThrow(expected);
    expect(parse).not.toThrow(/Too|Invalid|expected|Unrecognized/);
  });

  it('still allows a due day change', () => {
    expect(() =>
      prepare(data(), update('fixedCommitment', 'commitment', { dueDay: 20 })),
    ).not.toThrow();
  });

  it('rejects relinking a goal whose account has history', () => {
    const relink = update('goal', 'goal', { linkedAccountRef: 'account:reserve-account' });
    const deposit = tx({ id: 'in', type: 'transfer', amount: 100, toAccountId: savings.id });
    expect(() => prepare(data([deposit]), relink)).toThrow('zadržava svoj štedni račun');
    expect(() => prepare(data([]), relink)).not.toThrow();
  });

  it('rejects archiving an account in use unless the same patch ends the use', () => {
    const archive = { op: 'archive', entity: 'account', ref: 'account:savings' };
    expect(() => prepare(data(), archive)).toThrow('cilj „Letovanje”');
    expect(() =>
      prepare(data(), archive, { op: 'archive', entity: 'goal', ref: 'goal:goal' }),
    ).not.toThrow();
  });

  it('checks again on apply when a payment arrived after the preview', async () => {
    const before = data([]);
    await db.transaction('rw', financeTables(), async () => {
      await db.accounts.bulkPut(before.accounts);
      await db.categories.bulkPut(before.categories);
      await db.plannedIncomes.bulkPut(before.plannedIncomes);
      await db.commitments.bulkPut(before.commitments);
      await db.goals.bulkPut(before.goals);
      await db.settings.bulkPut(before.settings);
    });
    const prepared = prepare(
      before,
      update('fixedCommitment', 'commitment', { frequency: 'weekly' }),
    );
    await db.transactions.add(rentPayment);
    await expect(applyPlanPatch(prepared)).rejects.toThrow('dodajte novi');
    expect((await db.commitments.get('commitment'))?.frequency).toBe('monthly');
  });
});
