import { describe, expect, it } from 'vitest';
import type { CategoryComparison } from '@/domain/categoryInsights';
import { comparisonText, monthInLocative, transactionCount } from './categoryInsightText';

const comparison = (
  kind: CategoryComparison['kind'],
  previousThrough: string,
): CategoryComparison => ({
  kind,
  previousThrough,
  previousTotal: 1,
  difference: 0,
  upcoming: 0,
});

describe('category insight text', () => {
  it.each([
    [1_200, 'to-date', '2026-11-24', '1.200 RSD više nego do 24. novembra'],
    [-1_200, 'to-date', '2026-08-05', '1.200 RSD manje nego do 5. avgusta'],
    [0, 'to-date', '2026-03-24', 'isto kao do 24. marta'],
    [1_200, 'whole-months', '2026-10-31', '1.200 RSD više nego u oktobru'],
    [-300, 'full-previous', '2026-02-28', '300 RSD manje nego u celom februaru'],
    [0, 'full-previous', '2026-02-28', 'isto kao u celom februaru'],
  ] as const)('describes %i against %s %s', (difference, kind, through, expected) => {
    expect(
      comparisonText(
        { total: 9_000, upcoming: 0, previous: 5_000, difference },
        comparison(kind, through),
      ),
    ).toBe(expected);
  });

  it('uses words when there was nothing to compare with', () => {
    expect(
      comparisonText(
        { total: 900, upcoming: 0, previous: 0, difference: 900 },
        comparison('to-date', '2026-11-24'),
      ),
    ).toBe('do 24. novembra nije bilo troškova');
    expect(
      comparisonText(
        { total: 900, upcoming: 0, previous: 0, difference: 900 },
        comparison('whole-months', '2026-04-30'),
      ),
    ).toBe('u aprilu nije bilo troškova');
  });

  it('names the compared amount when part of the total is still to come', () => {
    const period = comparison('to-date', '2026-11-24');
    expect(
      comparisonText({ total: 1_000, upcoming: 900, previous: 400, difference: -300 }, period),
    ).toBe('do danas 100 RSD, 300 RSD manje nego do 24. novembra');
    expect(comparisonText({ total: 900, upcoming: 900, previous: 0, difference: 0 }, period)).toBe(
      'do danas 0 RSD, do 24. novembra nije bilo troškova',
    );
  });

  it('declines months and counts', () => {
    expect(monthInLocative('2026-12')).toBe('decembru');
    expect(monthInLocative('2026-05')).toBe('maju');
    expect([1, 2, 5, 11, 21, 22].map(transactionCount)).toEqual([
      '1 transakcija',
      '2 transakcije',
      '5 transakcija',
      '11 transakcija',
      '21 transakcija',
      '22 transakcije',
    ]);
  });
});
