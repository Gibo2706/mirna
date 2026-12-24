import { describe, expect, it } from 'vitest';
import { checking, expenseCategory, incomeCategory, savings, tx } from '@/tests/factories';
import {
  buildTransactionSearchIndex,
  filterTransactions,
  isRepeatable,
  sumTransactions,
  type TransactionFilter,
} from './transactionFilter';

const accounts = [
  { ...checking, name: 'Tekući račun' },
  { ...savings, name: 'Štednja' },
];
const categories = [
  { ...expenseCategory, name: 'Đački pribor' },
  { ...incomeCategory, name: 'Plata' },
];
const transactions = [
  tx({
    id: 'market',
    type: 'expense',
    amount: 4_850,
    description: 'Pijaca',
    notes: 'Kruške i šljive',
    categoryId: expenseCategory.id,
    date: '2026-07-10',
  }),
  tx({
    id: 'salary',
    type: 'income',
    amount: 120_000,
    description: 'Uplata',
    categoryId: incomeCategory.id,
    date: '2026-08-01',
  }),
  tx({
    id: 'saving',
    type: 'transfer',
    amount: 48_500,
    description: 'Međunarodni put',
    toAccountId: savings.id,
    date: '2026-08-01',
    createdAt: '2026-08-01T13:00:00.000Z',
  }),
  tx({ id: 'fix', type: 'adjustment', amount: -700, description: 'Stanje', date: '2025-12-31' }),
];
const index = buildTransactionSearchIndex({ transactions, accounts, categories });
const find = (filter: TransactionFilter) =>
  filterTransactions(transactions, filter, index).map(({ id }) => id);

describe('filterTransactions', () => {
  it('returns everything newest first without a filter and leaves the ledger order alone', () => {
    const before = transactions.map(({ id }) => id);
    expect(find({})).toEqual(['saving', 'salary', 'market', 'fix']);
    expect(find({ text: '   ' })).toHaveLength(4);
    expect(transactions.map(({ id }) => id)).toEqual(before);
  });

  it('finds either side of a transfer by account', () => {
    expect(find({ accountId: savings.id })).toEqual(['saving']);
    expect(find({ accountId: checking.id })).toHaveLength(4);
  });

  it('combines type, category, month and text', () => {
    expect(find({ type: 'expense' })).toEqual(['market']);
    expect(find({ categoryId: incomeCategory.id })).toEqual(['salary']);
    expect(find({ month: '2026-08' })).toEqual(['saving', 'salary']);
    expect(find({ month: '2026-08', type: 'income', text: 'plata' })).toEqual(['salary']);
    expect(find({ month: '2026-07', type: 'income' })).toEqual([]);
  });

  it.each([
    ['pijaca', ['market']],
    ['KRUSKE', ['market']],
    ['šljive', ['market']],
    ['racun', ['saving', 'salary', 'market', 'fix']],
    ['Štednja', ['saving']],
    ['stednja', ['saving']],
    ['plata', ['salary']],
    ['pijaca racun', ['market']],
    ['pijaca plata', []],
  ])('matches the text %s in description, note, account and category', (text, expected) => {
    expect(find({ text })).toEqual(expected);
  });

  it.each(['đački', 'djacki', 'dacki', 'Đacki'])('treats đ, dj and d alike in %s', (text) => {
    expect(find({ text })).toEqual(['market']);
  });

  it('finds đ when the ledger itself was typed with dj', () => {
    const typed = [tx({ id: 'dj', type: 'expense', amount: 1, description: 'Medjunarodni put' })];
    const typedIndex = buildTransactionSearchIndex({ transactions: typed, accounts, categories });
    expect(filterTransactions(typed, { text: 'međunarodni' }, typedIndex)).toHaveLength(1);
  });

  it.each(['4.850', '4 850', '4850 RSD', '4.850 RSD', '4.850,00', '−4.850 RSD', 'pijaca 4.850'])(
    'matches the exact amount written as %s',
    (text) => {
      expect(find({ text })).toEqual(['market']);
    },
  );

  const amounts = (text: string, sizes: number[]) => {
    const rows = sizes.map((amount) => tx({ id: String(amount), type: 'expense', amount }));
    const rowIndex = buildTransactionSearchIndex({ transactions: rows, accounts, categories });
    return filterTransactions(rows, { text }, rowIndex).map(({ amount }) => amount);
  };

  it('keeps an amount with a space together instead of matching its parts', () => {
    const rows = [
      tx({ id: 'part', type: 'expense', amount: 850, description: 'Rata 4' }),
      tx({ id: 'whole', type: 'expense', amount: 4_850, description: 'Rata' }),
    ];
    const rowIndex = buildTransactionSearchIndex({ transactions: rows, accounts, categories });
    const ids = (text: string) => filterTransactions(rows, { text }, rowIndex).map(({ id }) => id);
    expect(ids('4 850')).toEqual(['whole']);
    expect(ids('rata 4 850 RSD')).toEqual(['whole']);
    expect(ids('rata 850 RSD')).toEqual(['part']);
  });

  it.each([
    ['48', []],
    ['485', [485, 4_850, 48_500]],
    ['4.85', [485, 4_850, 48_500]],
    ['4850', [4_850, 48_500]],
    ['850', [850]],
  ])('matches the beginning of an amount while typing %s', (text, expected) => {
    expect(amounts(text, [485, 850, 4_850, 48_500])).toEqual(expected);
  });

  it.each(['4.850', '4 850', '4850 RSD', '4850,00'])(
    'finds only the amount written as %s',
    (text) => {
      expect(amounts(text, [485, 850, 4_850, 48_500])).toEqual([4_850]);
    },
  );

  it('matches the size of a negative adjustment and never rounds decimals', () => {
    expect(find({ text: '700' })).toEqual(['fix']);
    expect(find({ text: '48,50' })).toEqual([]);
  });
});

describe('sumTransactions', () => {
  it('keeps transfers and adjustments out of income and expense', () => {
    expect(sumTransactions(transactions)).toEqual({ income: 120_000, expense: 4_850 });
  });

  it('distinguishes no income or expense from an amount of zero', () => {
    expect(sumTransactions(transactions.filter(({ type }) => type === 'transfer'))).toEqual({});
    expect(sumTransactions([])).toEqual({});
  });
});

describe('isRepeatable', () => {
  it('accepts ordinary manual income, expense and transfer', () => {
    for (const type of ['income', 'expense', 'transfer'] as const) {
      expect(isRepeatable(tx({ id: type, type, amount: 1 }))).toBe(true);
      expect(isRepeatable(tx({ id: type, type, amount: 1, source: 'quick-add' }))).toBe(true);
    }
  });

  it.each([
    { type: 'adjustment' as const },
    { source: 'commitment' as const },
    { source: 'goal' as const },
    { occurrenceKey: 'commitment:2026-07-01' },
    { goalId: 'goal' },
    { plannedEventId: 'event' },
    { debtPaymentId: 'payment' },
    { plannedIncomeId: 'income' },
  ])('refuses %o', (overrides) => {
    expect(isRepeatable(tx({ id: 'x', type: 'expense', amount: 1, ...overrides }))).toBe(false);
  });
});
