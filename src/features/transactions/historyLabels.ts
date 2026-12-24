import { format, isSameDay, isSameYear, parseISO, subDays } from 'date-fns';
import { srLatn } from 'date-fns/locale';
import type { ISODate, LedgerTransaction, TransactionType } from '@/domain/types';
import { formatRsd, formatSignedRsd } from '@/lib/format';

export const transactionTypeLabels: Record<TransactionType, string> = {
  expense: 'Troškovi',
  income: 'Prihodi',
  transfer: 'Transferi',
  adjustment: 'Usklađivanja',
};

export const amountLabel = ({ type, amount }: LedgerTransaction) => {
  if (type === 'expense') return `−${formatRsd(amount)}`;
  if (type === 'transfer') return formatRsd(amount);
  return formatSignedRsd(amount);
};

export const REMOVED_ACCOUNT = 'Uklonjen račun';
export const REMOVED_CATEGORY = 'Uklonjena kategorija';

const plural = new Intl.PluralRules('sr-Latn-RS');
const number = new Intl.NumberFormat('sr-Latn-RS');

export const transactionCountLabel = (count: number): string =>
  `${number.format(count)} ${plural.select(count) === 'few' ? 'transakcije' : 'transakcija'}`;

export const showResultsLabel = (count: number): string =>
  `Prikaži ${plural.select(count) === 'one' ? `${number.format(count)} transakciju` : transactionCountLabel(count)}`;

export const formatDayHeading = (date: ISODate, today: Date): string => {
  const day = parseISO(date);
  const weekday = format(day, 'EEEE', { locale: srLatn });
  const name = isSameDay(day, today)
    ? 'Danas'
    : isSameDay(day, subDays(today, 1))
      ? 'Juče'
      : weekday.charAt(0).toUpperCase() + weekday.slice(1);
  return `${name}, ${format(day, isSameYear(day, today) ? 'd. MMMM' : 'd. MMMM yyyy.', { locale: srLatn })}`;
};
