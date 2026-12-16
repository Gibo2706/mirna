import type { Account, LedgerTransaction } from '@/domain/types';
import { formatDate } from '@/lib/dates';
import { formatRsd, formatSignedRsd } from '@/lib/format';

const amountLabel = ({ type, amount }: LedgerTransaction) => {
  if (type === 'expense') return `−${formatRsd(amount)}`;
  if (type === 'transfer') return formatRsd(amount);
  return formatSignedRsd(amount);
};

export const TransactionSummary = ({
  transaction,
  accounts,
}: {
  transaction: LedgerTransaction;
  accounts: ReadonlyMap<string, Account>;
}) => {
  const { type, date, accountId, toAccountId, description } = transaction;
  const from = accounts.get(accountId)?.name;
  const to = toAccountId && accounts.get(toAccountId)?.name;

  return (
    <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 text-sm">
      <p className="line-clamp-2 wrap-anywhere font-semibold">{description}</p>
      <p
        className={`money text-right font-bold ${type === 'expense' ? 'text-danger' : type === 'income' ? 'text-accent' : ''}`}
      >
        {amountLabel(transaction)}
      </p>
      <p className="col-span-2 wrap-anywhere text-xs leading-5 text-muted">
        {formatDate(date)}
        {type === 'adjustment' && ' · Korekcija stanja'}
        {from && ` · ${from}`}
        {to && ` → ${to}`}
      </p>
    </div>
  );
};
