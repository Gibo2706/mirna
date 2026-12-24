import { parseIntegerInput } from '@/lib/format';
import type { FinanceData, Id, LedgerTransaction, MonthKey, TransactionType } from './types';

export interface TransactionFilter {
  text?: string;
  type?: TransactionType;
  accountId?: Id;
  categoryId?: Id;
  month?: MonthKey;
}

/** Normalized searchable text by transaction ID. */
export type TransactionSearchIndex = ReadonlyMap<Id, string>;

const normalize = (value: string): string =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replaceAll('đ', 'dj');

/** People type đ as đ, dj or plain d, so the index holds both spellings. */
const searchable = (value: string): string => {
  const text = normalize(value);
  return /đ/i.test(value) ? `${text}\n${normalize(value.replace(/đ/gi, 'd'))}` : text;
};

/** One word, or one amount such as "4 850 RSD" that contains spaces of its own. */
const TERM = /[-−+]?(?:\d{1,3}(?:[.\s]\d{3})+|\d+)(?:,0{1,2})?(?:\s*RSD)?(?!\S)|\S+/gi;

/**
 * An amount written out (4.850, 4 850, 4850 RSD) means exactly that amount. Bare digits may still
 * be half typed, so from three digits on they match every amount that begins with them.
 */
const amountMatcher = (term: string): ((size: number) => boolean) => {
  const text = term.replace(/^[-−+]/, '');
  const digits = text.replaceAll('.', '');
  const unfinished = /^\d+$/.test(text) || /^\d{1,3}(?:\.\d{3})*\.\d{1,2}$/.test(text);
  if (unfinished && digits.length >= 3) return (size) => String(size).startsWith(digits);
  const amount = parseIntegerInput(text);
  return (size) => size === amount;
};

export function buildTransactionSearchIndex({
  transactions,
  accounts,
  categories,
}: Pick<FinanceData, 'transactions' | 'accounts' | 'categories'>): TransactionSearchIndex {
  const accountNames = new Map(accounts.map(({ id, name }) => [id, searchable(name)]));
  const categoryNames = new Map(categories.map(({ id, name }) => [id, searchable(name)]));
  return new Map(
    transactions.map((transaction) => [
      transaction.id,
      [
        searchable(transaction.description),
        transaction.notes && searchable(transaction.notes),
        accountNames.get(transaction.accountId),
        transaction.toAccountId && accountNames.get(transaction.toAccountId),
        transaction.categoryId && categoryNames.get(transaction.categoryId),
      ]
        .filter(Boolean)
        .join('\n'),
    ]),
  );
}

/** Newest first. Every typed term must match a name, a note or the amount. */
export function filterTransactions(
  transactions: LedgerTransaction[],
  { text = '', type, accountId, categoryId, month }: TransactionFilter,
  index: TransactionSearchIndex,
): LedgerTransaction[] {
  const terms = (text.match(TERM) ?? []).map((term) => ({
    word: normalize(term),
    matchesAmount: amountMatcher(term),
  }));

  return transactions
    .filter((transaction) => {
      if (type && transaction.type !== type) return false;
      if (month && !transaction.date.startsWith(month)) return false;
      if (categoryId && transaction.categoryId !== categoryId) return false;
      if (
        accountId &&
        transaction.accountId !== accountId &&
        transaction.toAccountId !== accountId
      ) {
        return false;
      }
      if (!terms.length) return true;
      const size = Math.abs(transaction.amount);
      const content = index.get(transaction.id) ?? '';
      return terms.every(
        ({ word, matchesAmount }) => matchesAmount(size) || content.includes(word),
      );
    })
    .sort(
      (left, right) =>
        right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt),
    );
}

/** A side without any record stays undefined, so it is never shown as zero. */
export function sumTransactions(transactions: LedgerTransaction[]): {
  income?: number;
  expense?: number;
} {
  const totals: { income?: number; expense?: number } = {};
  for (const { type, amount } of transactions) {
    if (type === 'income' || type === 'expense') totals[type] = (totals[type] ?? 0) + amount;
  }
  return totals;
}

/** Records created by a plan, goal or debt belong to that flow and cannot be edited alone. */
export const isStandalone = (transaction: LedgerTransaction): boolean =>
  (transaction.source === 'manual' || transaction.source === 'quick-add') &&
  !transaction.occurrenceKey &&
  !transaction.goalId &&
  !transaction.plannedEventId &&
  !transaction.debtPaymentId &&
  !transaction.plannedIncomeId;

export const isRepeatable = (transaction: LedgerTransaction): boolean =>
  isStandalone(transaction) && transaction.type !== 'adjustment';
