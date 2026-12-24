import { endOfMonth, format, parseISO, subMonths } from 'date-fns';
import type { Category, Id, ISODate, LedgerTransaction, MonthKey } from './types';

export type CategoryInsightKind = 'active' | 'archived' | 'deleted' | 'uncategorized';

export interface CategoryInsight {
  key: string;
  kind: CategoryInsightKind;
  /** Empty when the category was deleted or never chosen. */
  name: string;
  total: number;
  /** The part of the total dated after today, left out of the comparison. */
  upcoming: number;
  /** Whole percent of the month's expenses, for display only. All rows add up to 100. */
  share: number;
  /** Expenses in the compared part of the previous month. */
  previous: number | null;
  difference: number | null;
  transactions: LedgerTransaction[];
}

export interface CategoryComparison {
  /**
   * `whole-months`: a finished month against the whole month before it.
   * `to-date`: the days so far against the same days of the previous month.
   * `full-previous`: the days so far already cover every day the previous month had.
   */
  kind: 'whole-months' | 'to-date' | 'full-previous';
  previousThrough: ISODate;
  previousTotal: number;
  difference: number;
  /** Expenses dated after today: part of the month's total, not of the comparison. */
  upcoming: number;
}

export interface CategoryInsights {
  total: number;
  /** `null` for a month that has not started. */
  comparison: CategoryComparison | null;
  rows: CategoryInsight[];
}

const comparisonPeriod = (
  month: MonthKey,
  today: ISODate,
): Pick<CategoryComparison, 'kind' | 'previousThrough'> | null => {
  const currentMonth = today.slice(0, 7);
  if (month > currentMonth) return null;
  const previousEnd = format(endOfMonth(subMonths(parseISO(`${month}-01`), 1)), 'yyyy-MM-dd');
  if (month < currentMonth) return { kind: 'whole-months', previousThrough: previousEnd };
  const sameDay = `${previousEnd.slice(0, 7)}-${today.slice(8)}`;
  return sameDay < previousEnd
    ? { kind: 'to-date', previousThrough: sameDay }
    : { kind: 'full-previous', previousThrough: previousEnd };
};

/** Largest remainder: round down, then give the missing points to the largest fractions. */
const wholePercents = (amounts: number[], total: number): number[] => {
  if (total === 0) return amounts.map(() => 0);
  const shares = amounts.map((amount) => Math.floor((amount * 100) / total));
  const missing = 100 - shares.reduce((sum, share) => sum + share, 0);
  amounts
    .map((amount, index) => ({ index, remainder: (amount * 100) % total }))
    .sort((left, right) => right.remainder - left.remainder || left.index - right.index)
    .slice(0, missing)
    .forEach(({ index }) => {
      shares[index] += 1;
    });
  return shares;
};

export function calculateCategoryInsights(input: {
  transactions: LedgerTransaction[];
  categories: Category[];
  month: MonthKey;
  today: ISODate;
}): CategoryInsights {
  const period = comparisonPeriod(input.month, input.today);
  const previousMonth = period?.previousThrough.slice(0, 7);
  const categoriesById = new Map<Id, Category>(input.categories.map((item) => [item.id, item]));
  const groups = new Map<
    string,
    Pick<CategoryInsight, 'key' | 'kind' | 'name' | 'total' | 'upcoming' | 'transactions'> & {
      previous: number;
    }
  >();
  const groupFor = ({ categoryId }: LedgerTransaction) => {
    const category = categoryId ? categoriesById.get(categoryId) : undefined;
    const kind: CategoryInsightKind = category
      ? category.archived
        ? 'archived'
        : 'active'
      : categoryId
        ? 'deleted'
        : 'uncategorized';
    const key = category ? `category:${category.id}` : kind;
    const group = groups.get(key) ?? {
      key,
      kind,
      name: category?.name ?? '',
      total: 0,
      upcoming: 0,
      previous: 0,
      transactions: [],
    };
    groups.set(key, group);
    return group;
  };

  for (const transaction of input.transactions) {
    if (transaction.type !== 'expense') continue;
    if (transaction.date.startsWith(input.month)) {
      const group = groupFor(transaction);
      group.total += transaction.amount;
      group.transactions.push(transaction);
      if (period && transaction.date > input.today) group.upcoming += transaction.amount;
    } else if (
      period &&
      previousMonth &&
      transaction.date.startsWith(previousMonth) &&
      transaction.date <= period.previousThrough
    ) {
      groupFor(transaction).previous += transaction.amount;
    }
  }

  const ordered = [...groups.values()].sort(
    (left, right) =>
      right.total - left.total ||
      right.previous - left.previous ||
      left.name.localeCompare(right.name, 'sr-Latn-RS') ||
      left.key.localeCompare(right.key),
  );
  const sum = (pick: (group: (typeof ordered)[number]) => number) =>
    ordered.reduce((amount, group) => amount + pick(group), 0);
  const total = sum((group) => group.total);
  const upcoming = sum((group) => group.upcoming);
  const previousTotal = sum((group) => group.previous);
  const shares = wholePercents(
    ordered.map((group) => group.total),
    total,
  );

  return {
    total,
    comparison: period && {
      ...period,
      previousTotal,
      difference: total - upcoming - previousTotal,
      upcoming,
    },
    rows: ordered.map((group, index) => ({
      key: group.key,
      kind: group.kind,
      name: group.name,
      total: group.total,
      upcoming: group.upcoming,
      share: shares[index],
      previous: period ? group.previous : null,
      difference: period ? group.total - group.upcoming - group.previous : null,
      transactions: group.transactions.sort(
        (left, right) =>
          right.date.localeCompare(left.date) ||
          right.createdAt.localeCompare(left.createdAt) ||
          left.id.localeCompare(right.id),
      ),
    })),
  };
}
