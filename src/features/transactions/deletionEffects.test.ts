import { describe, expect, it } from 'vitest';
import type { FinanceSnapshot, FixedCommitment, LedgerTransaction } from '@/domain/types';
import {
  checking,
  emptyFinanceData,
  incomeCategory,
  monthlyCommitment,
  settings,
  tx,
} from '@/tests/factories';
import { describeDeletionEffects } from './deletionEffects';

const payment = (date: string) =>
  tx({
    id: `paid-${date}`,
    type: 'expense',
    amount: 3_730,
    source: 'commitment',
    occurrenceKey: `commitment:${date}`,
  });
const effects = (
  plan: Partial<FixedCommitment>,
  transactions: LedgerTransaction[],
  extra: Partial<FinanceSnapshot> = {},
) =>
  describeDeletionEffects(
    {
      ...emptyFinanceData(),
      settingsRecord: settings,
      commitments: [{ ...monthlyCommitment, endDate: undefined, ...plan }],
      transactions,
      ...extra,
    },
    transactions[0],
  );

describe('what deleting a payment really leaves behind', () => {
  it('says that a bill paid twice stays paid', () => {
    expect(effects({}, [payment('2026-07-15'), payment('2026-07-20')])).toEqual([
      'Obaveza „Rata” ostaje plaćena jer za isti termin postoji još jedno plaćanje.',
    ]);
  });

  it('says that the bill opens when its only payment goes, also after a plan edit', () => {
    const open = ['Obaveza „Rata” ponovo će biti neplaćena.'];
    expect(effects({}, [payment('2026-07-15'), payment('2026-08-15')])).toEqual(open);
    expect(
      effects({ frequency: 'yearly', startDate: '2026-06-01' }, [payment('2026-03-15')]),
    ).toEqual(open);
    expect(
      effects({ frequency: 'weekly', startDate: '2026-07-03' }, [
        payment('2026-07-10'),
        payment('2026-07-17'),
      ]),
    ).toEqual(open);
  });

  it('does not announce an unpaid bill that the plan no longer has', () => {
    expect(effects({ active: false }, [payment('2026-07-15')])).toEqual([
      'Obaveza „Rata” više nema ovaj termin u planu, pa ga neće ponovo tražiti.',
    ]);
  });

  it('describes doubled income receipts the same way', () => {
    const receipt = (day: string) =>
      tx({
        id: `in-${day}`,
        type: 'income',
        amount: 100,
        source: 'planned-income',
        plannedIncomeId: 'bonus',
        occurrenceKey: `income:bonus:2026-07-${day}`,
      });
    const plannedIncomes = [
      {
        id: 'bonus',
        name: 'Bonus',
        amount: 100,
        categoryId: incomeCategory.id,
        accountId: checking.id,
        frequency: 'yearly' as const,
        startDate: '2026-07-01',
        active: true,
        isPrimarySalary: false,
        createdAt: checking.createdAt,
      },
    ];
    expect(effects({}, [receipt('05'), receipt('10')], { plannedIncomes })).toEqual([
      'Prihod „Bonus” ostaje primljen jer za isti termin postoji još jedna uplata.',
    ]);
    expect(effects({}, [receipt('05')], { plannedIncomes })).toEqual([
      'Prihod „Bonus” ponovo će biti označen kao neprimljen.',
    ]);
  });
});
