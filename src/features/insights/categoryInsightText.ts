import type { CategoryComparison, CategoryInsight } from '@/domain/categoryInsights';
import type { ISODate, MonthKey } from '@/domain/types';
import { formatMonth } from '@/lib/dates';
import { formatRsd } from '@/lib/format';

/** Every Serbian month is a masculine noun; those in -bar drop the a before an ending. */
const declinedMonth = (month: MonthKey, ending: 'a' | 'u'): string =>
  `${formatMonth(month).split(' ')[0].replace(/bar$/, 'br')}${ending}`;

export const monthInLocative = (month: MonthKey): string => declinedMonth(month, 'u');

const dayInGenitive = (date: ISODate): string =>
  `${Number(date.slice(8))}. ${declinedMonth(date.slice(0, 7), 'a')}`;

export const previousPeriodText = ({ kind, previousThrough }: CategoryComparison): string => {
  if (kind === 'to-date') return `do ${dayInGenitive(previousThrough)}`;
  const month = monthInLocative(previousThrough.slice(0, 7));
  return kind === 'full-previous' ? `u celom ${month}` : `u ${month}`;
};

export const comparisonText = (
  {
    total,
    upcoming,
    previous,
    difference,
  }: Pick<CategoryInsight, 'total' | 'upcoming' | 'previous' | 'difference'>,
  comparison: CategoryComparison,
): string => {
  const period = previousPeriodText(comparison);
  // The amount shown includes later dates, so name the smaller one being compared.
  const compared = upcoming > 0 ? `do danas ${formatRsd(total - upcoming)}, ` : '';
  if (!previous || difference === null) return `${compared}${period} nije bilo troškova`;
  if (difference === 0) return `${compared}isto kao ${period}`;
  return `${compared}${formatRsd(Math.abs(difference))} ${difference > 0 ? 'više' : 'manje'} nego ${period}`;
};

const pluralRules = new Intl.PluralRules('sr-Latn-RS');

export const transactionCount = (count: number): string =>
  `${count} ${pluralRules.select(count) === 'few' ? 'transakcije' : 'transakcija'}`;
