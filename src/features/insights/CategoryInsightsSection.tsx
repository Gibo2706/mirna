import { useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Account, Category, ISODate, LedgerTransaction, MonthKey } from '@/domain/types';
import { calculateCategoryInsights, type CategoryInsight } from '@/domain/categoryInsights';
import { Button } from '@/components/ui/Button';
import { MoneyValue } from '@/components/ui/MoneyValue';
import { Sheet } from '@/components/ui/Sheet';
import { TransactionSummary } from '@/features/transactions/TransactionSummary';
import { formatRsd } from '@/lib/format';
import {
  comparisonText,
  monthInLocative,
  previousPeriodText,
  transactionCount,
} from './categoryInsightText';

const VISIBLE_ROWS = 5;
const TRANSACTIONS_STEP = 100;

const rowName = ({ kind, name }: CategoryInsight): string => {
  if (kind === 'uncategorized') return 'Bez kategorije';
  if (kind === 'deleted') return 'Obrisana kategorija';
  return kind === 'archived' ? `${name} (arhivirana)` : name;
};

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const CategoryTransactions = ({
  transactions,
  accounts,
}: {
  transactions: LedgerTransaction[];
  accounts: ReadonlyMap<string, Account>;
}) => {
  const [visibleCount, setVisibleCount] = useState(TRANSACTIONS_STEP);
  const remaining = transactions.length - visibleCount;
  return (
    <>
      <ul className="divide-y border-t">
        {transactions.slice(0, visibleCount).map((transaction) => (
          <li key={transaction.id} className="py-3">
            <TransactionSummary transaction={transaction} accounts={accounts} />
          </li>
        ))}
      </ul>
      {remaining > 0 ? (
        <Button
          className="mt-4 w-full"
          variant="secondary"
          onClick={() => setVisibleCount((count) => count + TRANSACTIONS_STEP)}
        >
          Učitaj još ({remaining} preostalo)
        </Button>
      ) : null}
    </>
  );
};

export const CategoryInsightsSection = ({
  transactions,
  categories,
  accounts,
  month,
  today,
}: {
  transactions: LedgerTransaction[];
  categories: Category[];
  accounts: ReadonlyMap<string, Account>;
  month: MonthKey;
  today: ISODate;
}) => {
  const [expanded, setExpanded] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const { total, comparison, rows } = useMemo(
    () => calculateCategoryInsights({ transactions, categories, month, today }),
    [transactions, categories, month, today],
  );
  const comparable = comparison && comparison.previousTotal > 0 ? comparison : null;
  const totalText = comparable
    ? comparisonText({ ...comparable, total, previous: comparable.previousTotal }, comparable)
    : '';
  const visibleRows = expanded ? rows : rows.slice(0, VISIBLE_ROWS);
  const openRow = rows.find((row) => row.key === openKey && row.transactions.length > 0);
  const monthName = `${monthInLocative(month)} ${month.slice(0, 4)}`;

  const rowContent = (row: CategoryInsight) => (
    <>
      <span className="flex items-baseline justify-between gap-3 text-sm font-bold">
        <span className="min-w-0 wrap-anywhere">{rowName(row)}</span>{' '}
        <MoneyValue value={row.total} />
      </span>{' '}
      <span aria-hidden="true" className="mt-2 block h-1 overflow-hidden rounded-full bg-surface-2">
        <span
          className="block h-full rounded-full bg-muted"
          style={{ width: `${total ? (row.total / total) * 100 : 0}%` }}
        />
      </span>
      <span className="mt-1.5 flex items-baseline justify-between gap-3 text-xs leading-5 text-muted">
        {comparable ? (
          <span className="min-w-0">{capitalized(comparisonText(row, comparable))}</span>
        ) : null}{' '}
        {row.total > 0 ? (
          <span className="ml-auto shrink-0 tabular-nums">
            {row.share > 0 ? `${row.share}%` : 'manje od 1%'}
            <span className="sr-only"> svih troškova</span>
          </span>
        ) : null}
      </span>
    </>
  );

  return (
    <section className="min-w-0" aria-labelledby="category-insights-title">
      <h2 id="category-insights-title" className="text-lg font-bold">
        Gde je otišao novac
      </h2>
      {total === 0 ? (
        <p className="mt-2 border-t py-4 text-sm leading-6 text-muted">
          U {monthName}. nema zabeleženih troškova. Kada ih dodate, ovde ćete videti koliko je
          otišlo na svaku kategoriju.
        </p>
      ) : (
        <>
          <p className="mt-1 pb-3 text-sm leading-6 text-muted">
            Ukupno <MoneyValue value={total} className="text-foreground" />
            {!comparable
              ? '.'
              : comparable.upcoming > 0
                ? `. ${capitalized(totalText)}.`
                : `, ${totalText}.`}
            {comparison && !comparable
              ? ` ${capitalized(previousPeriodText(comparison))} nije bilo troškova, pa nema poređenja.`
              : null}
          </p>
          <ul className="divide-y border-y">
            {visibleRows.map((row) => (
              <li key={row.key}>
                {row.transactions.length > 0 ? (
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    className="flex w-full items-center gap-2 py-3 text-left hover:bg-surface-2"
                    onClick={() => setOpenKey(row.key)}
                  >
                    <span className="min-w-0 flex-1">{rowContent(row)}</span>
                    <ChevronRight aria-hidden="true" size={16} className="shrink-0 text-muted" />
                  </button>
                ) : (
                  <div className="py-3 pr-6">{rowContent(row)}</div>
                )}
              </li>
            ))}
          </ul>
          {rows.length > VISIBLE_ROWS ? (
            <Button
              variant="ghost"
              className="mt-1 w-full"
              aria-expanded={expanded}
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? 'Prikaži manje' : `Prikaži sve (${rows.length})`}
            </Button>
          ) : null}
        </>
      )}
      <Sheet
        open={Boolean(openRow)}
        onOpenChange={(open) => !open && setOpenKey(null)}
        title={openRow ? rowName(openRow) : ''}
        description={
          openRow
            ? `${transactionCount(openRow.transactions.length)} u ${monthName}, ukupno ${formatRsd(openRow.total)}.`
            : undefined
        }
      >
        {openRow ? (
          <CategoryTransactions
            key={openRow.key}
            transactions={openRow.transactions}
            accounts={accounts}
          />
        ) : null}
      </Sheet>
    </section>
  );
};
