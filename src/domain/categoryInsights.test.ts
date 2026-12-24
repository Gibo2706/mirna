import { describe, expect, it } from 'vitest';
import type { Category, LedgerTransaction, TransactionType } from '@/domain/types';
import { calculateMonthlyActuals } from '@/domain/calculations';
import { calculateCategoryInsights } from '@/domain/categoryInsights';
import { checking, expenseCategory, savings, tx } from '@/tests/factories';

const category = (id: string, overrides: Partial<Category> = {}): Category => ({
  ...expenseCategory,
  id,
  name: id,
  ...overrides,
});
const categories = [category('hrana'), category('prevoz'), category('stan')];

let nextId = 0;
const expense = (
  date: string,
  amount: number,
  categoryId?: string,
  overrides: Partial<LedgerTransaction> = {},
) => tx({ id: `t-${nextId++}`, type: 'expense', amount, date, categoryId, ...overrides });

const insights = (
  transactions: LedgerTransaction[],
  month = '2026-12',
  today = '2026-12-24',
  list = categories,
) => calculateCategoryInsights({ transactions, categories: list, month, today });

describe('calculateCategoryInsights', () => {
  it('compares the first 24 days of December with the first 24 days of November', () => {
    const result = insights([
      expense('2026-12-01', 3_000, 'hrana'),
      expense('2026-12-24', 2_200, 'hrana'),
      expense('2026-12-05', 1_000, 'prevoz'),
      expense('2026-11-24', 4_000, 'hrana'),
      expense('2026-11-25', 9_000, 'hrana'),
      expense('2026-11-10', 1_500, 'prevoz'),
      expense('2026-10-10', 7_000, 'hrana'),
    ]);

    expect(result).toMatchObject({
      total: 6_200,
      comparison: {
        kind: 'to-date',
        previousThrough: '2026-11-24',
        previousTotal: 5_500,
        difference: 700,
        upcoming: 0,
      },
    });
    expect(
      result.rows.map(({ name, total, previous, difference }) => ({
        name,
        total,
        previous,
        difference,
      })),
    ).toEqual([
      { name: 'hrana', total: 5_200, previous: 4_000, difference: 1_200 },
      { name: 'prevoz', total: 1_000, previous: 1_500, difference: -500 },
    ]);
  });

  it('compares a finished month with the whole month before it', () => {
    const result = insights(
      [
        expense('2026-11-30', 500, 'hrana'),
        expense('2026-10-31', 900, 'hrana'),
        expense('2026-10-01', 100, 'hrana'),
      ],
      '2026-11',
    );
    expect(result.comparison).toMatchObject({
      kind: 'whole-months',
      previousThrough: '2026-10-31',
      previousTotal: 1_000,
      difference: -500,
    });
  });

  it.each([
    ['2026-03-28', 'full-previous', '2026-02-28'],
    ['2026-03-29', 'full-previous', '2026-02-28'],
    ['2026-03-30', 'full-previous', '2026-02-28'],
    ['2026-03-31', 'full-previous', '2026-02-28'],
    ['2028-03-28', 'to-date', '2028-02-28'],
    ['2028-03-29', 'full-previous', '2028-02-29'],
    ['2026-02-28', 'to-date', '2026-01-28'],
    ['2028-02-29', 'to-date', '2028-01-29'],
    ['2026-12-31', 'full-previous', '2026-11-30'],
    ['2026-01-31', 'full-previous', '2025-12-31'],
    ['2026-01-01', 'to-date', '2025-12-01'],
    ['2026-10-25', 'to-date', '2026-09-25'],
  ])('on %s compares as %s through %s', (today, kind, previousThrough) => {
    expect(insights([], today.slice(0, 7), today).comparison).toMatchObject({
      kind,
      previousThrough,
    });
  });

  it('does not compare a month that has not started', () => {
    const result = insights(
      [expense('2027-01-05', 700, 'hrana'), expense('2026-12-05', 300, 'hrana')],
      '2027-01',
    );
    expect(result.total).toBe(700);
    expect(result.comparison).toBeNull();
    expect(result.rows).toMatchObject([{ total: 700, previous: null, difference: null }]);
  });

  it('keeps entries dated after today in the total but out of the comparison', () => {
    const result = insights([
      expense('2026-12-10', 1_000, 'hrana'),
      expense('2026-12-28', 5_000, 'hrana'),
      expense('2026-11-10', 400, 'hrana'),
    ]);
    expect(result.total).toBe(6_000);
    expect(result.comparison).toMatchObject({ difference: 600, upcoming: 5_000 });
    expect(result.rows[0]).toMatchObject({ total: 6_000, upcoming: 5_000, difference: 600 });
  });

  it('counts only expense entries on their own payment date', () => {
    const result = insights([
      expense('2026-12-02', 30_000, 'stan', {
        source: 'commitment',
        occurrenceKey: 'rent:2026-11-28',
      }),
      expense('2026-12-03', 2_000, 'hrana', { source: 'debt', debtPaymentId: 'p' }),
      tx({
        id: 'transfer',
        type: 'transfer',
        amount: 9_000,
        toAccountId: savings.id,
        date: '2026-12-04',
      }),
      tx({ id: 'adjustment', type: 'adjustment', amount: -800, date: '2026-12-04' }),
      tx({ id: 'income', type: 'income', amount: 100_000, date: '2026-12-04' }),
    ]);
    expect(result.total).toBe(32_000);
    expect(result.rows.map(({ name, total }) => [name, total])).toEqual([
      ['stan', 30_000],
      ['hrana', 2_000],
    ]);
  });

  it('keeps archived, deleted and missing categories', () => {
    const result = insights(
      [
        expense('2026-12-01', 400, 'stara'),
        expense('2026-12-02', 200, 'obrisana-1'),
        expense('2026-12-03', 100, 'obrisana-2'),
        expense('2026-12-04', 50),
      ],
      '2026-12',
      '2026-12-24',
      [category('stara', { archived: true })],
    );
    expect(result.rows.map(({ kind, name, total }) => [kind, name, total])).toEqual([
      ['archived', 'stara', 400],
      ['deleted', '', 300],
      ['uncategorized', '', 50],
    ]);
  });

  it('lists a category that had expenses only in the previous period', () => {
    const result = insights([
      expense('2026-12-01', 100, 'hrana'),
      expense('2026-11-01', 900, 'prevoz'),
    ]);
    expect(result.rows[1]).toMatchObject({
      name: 'prevoz',
      total: 0,
      share: 0,
      previous: 900,
      difference: -900,
      transactions: [],
    });
  });

  it('rounds shares to whole percents that add up to 100', () => {
    const thirds = insights([
      expense('2026-12-01', 100, 'hrana'),
      expense('2026-12-01', 100, 'prevoz'),
      expense('2026-12-01', 100, 'stan'),
    ]);
    expect(thirds.rows.map((row) => row.share)).toEqual([34, 33, 33]);
    const tiny = insights([
      expense('2026-12-01', 99_999, 'hrana'),
      expense('2026-12-01', 1, 'stan'),
    ]);
    expect(tiny.rows.map((row) => row.share)).toEqual([100, 0]);
  });

  it('conserves totals, differences and shares over generated ledgers', () => {
    let seed = 20261224;
    const random = (max: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((seed / 2 ** 32) * max);
    };
    const types: TransactionType[] = ['expense', 'expense', 'expense', 'income', 'transfer'];
    const ids = ['hrana', 'prevoz', 'stan', 'arhiva', 'nepostojeca', undefined];
    const list = [...categories, category('arhiva', { archived: true })];
    const day = () => String(random(28) + 1).padStart(2, '0');

    for (let run = 0; run < 300; run += 1) {
      const month = `2026-${String(random(11) + 2).padStart(2, '0')}`;
      const today = `2026-${String(random(12) + 1).padStart(2, '0')}-${day()}`;
      const ledger = Array.from({ length: random(60) }, (_, index) =>
        tx({
          id: `r${run}-${index}`,
          type: types[random(types.length)],
          amount: random(200_000) + 1,
          categoryId: ids[random(ids.length)],
          date: `2026-${String(random(12) + 1).padStart(2, '0')}-${day()}`,
        }),
      );
      const result = insights(ledger, month, today, list);
      const sum = (pick: (row: (typeof result.rows)[number]) => number) =>
        result.rows.reduce((total, row) => total + pick(row), 0);

      expect(result.total).toBe(
        calculateMonthlyActuals(ledger, [checking, savings], month).expenses,
      );
      expect(sum((row) => row.total)).toBe(result.total);
      expect(sum((row) => row.transactions.reduce((all, item) => all + item.amount, 0))).toBe(
        result.total,
      );
      expect(sum((row) => row.share)).toBe(result.total ? 100 : 0);
      if (result.comparison) {
        expect(sum((row) => row.previous ?? 0)).toBe(result.comparison.previousTotal);
        expect(sum((row) => row.difference ?? 0)).toBe(result.comparison.difference);
        expect(result.comparison.difference).toBe(
          result.total - result.comparison.upcoming - result.comparison.previousTotal,
        );
      }
      for (let index = 1; index < result.rows.length; index += 1) {
        expect(result.rows[index - 1].total).toBeGreaterThanOrEqual(result.rows[index].total);
        expect(result.rows[index - 1].share).toBeGreaterThanOrEqual(result.rows[index].share);
      }
      expect(insights(ledger.slice().reverse(), month, today, list)).toEqual(result);
    }
  });
});
