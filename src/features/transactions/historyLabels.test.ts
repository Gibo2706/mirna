import { describe, expect, it } from 'vitest';
import { formatDayHeading, showResultsLabel, transactionCountLabel } from './historyLabels';

describe('transactionCountLabel', () => {
  it.each([
    [0, '0 transakcija'],
    [1, '1 transakcija'],
    [2, '2 transakcije'],
    [5, '5 transakcija'],
    [11, '11 transakcija'],
    [12, '12 transakcija'],
    [21, '21 transakcija'],
    [22, '22 transakcije'],
    [111, '111 transakcija'],
    [1_003, '1.003 transakcije'],
  ])('uses the Serbian plural for %i', (count, expected) => {
    expect(transactionCountLabel(count)).toBe(expected);
  });
});

describe('showResultsLabel', () => {
  it.each([
    [0, 'Prikaži 0 transakcija'],
    [1, 'Prikaži 1 transakciju'],
    [3, 'Prikaži 3 transakcije'],
    [21, 'Prikaži 21 transakciju'],
  ])('uses the accusative for %i', (count, expected) => {
    expect(showResultsLabel(count)).toBe(expected);
  });
});

describe('formatDayHeading', () => {
  const today = new Date(2026, 0, 1, 0, 5);

  it.each([
    ['2026-01-01', 'Danas, 1. januar'],
    ['2025-12-31', 'Juče, 31. decembar 2025.'],
    ['2026-01-03', 'Subota, 3. januar'],
    ['2025-12-30', 'Utorak, 30. decembar 2025.'],
  ])('reads %s as a day', (date, expected) => {
    expect(formatDayHeading(date, today)).toBe(expected);
  });
});
