import { useMemo } from 'react';
import type { TransactionFilter } from '@/domain/transactionFilter';
import type { Category, CategoryKind, FinanceSnapshot, TransactionType } from '@/domain/types';
import { Button } from '@/components/ui/Button';
import { Field, Select } from '@/components/ui/Field';
import { Sheet } from '@/components/ui/Sheet';
import { formatMonth } from '@/lib/dates';
import {
  REMOVED_ACCOUNT,
  REMOVED_CATEGORY,
  showResultsLabel,
  transactionTypeLabels,
} from './historyLabels';

const categoryGroups: { kind: CategoryKind; label: string }[] = [
  { kind: 'expense', label: 'Troškovi' },
  { kind: 'income', label: 'Prihodi' },
];

/** History keeps archived accounts and categories, so they stay available here. */
const optionName = ({ name, archived }: Pick<Category, 'name' | 'archived'>) =>
  archived ? `${name} (arhivirano)` : name;

export const TransactionFilterSheet = ({
  open,
  onOpenChange,
  snapshot,
  filter,
  onChange,
  resultCount,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot: FinanceSnapshot;
  filter: TransactionFilter;
  onChange: (changes: TransactionFilter) => void;
  resultCount: number;
}) => {
  // An active choice stays listed even when its data is gone, so the selector never
  // contradicts the chips and the result.
  const months = useMemo(
    () =>
      [
        ...new Set([
          ...snapshot.transactions.map(({ date }) => date.slice(0, 7)),
          ...(filter.month ? [filter.month] : []),
        ]),
      ]
        .sort()
        .reverse(),
    [filter.month, snapshot.transactions],
  );
  const accountRemoved =
    filter.accountId && !snapshot.accounts.some(({ id }) => id === filter.accountId);
  const categoryRemoved =
    filter.categoryId && !snapshot.categories.some(({ id }) => id === filter.categoryId);
  const groups = categoryGroups.filter(({ kind }) => !filter.type || filter.type === kind);

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Filteri">
      <div className="grid gap-4">
        <Field label="Tip">
          <Select
            value={filter.type ?? ''}
            onChange={(event) => {
              const type = (event.target.value || undefined) as TransactionType | undefined;
              const category = snapshot.categories.find(({ id }) => id === filter.categoryId);
              onChange({
                type,
                categoryId: !type || category?.kind === type ? filter.categoryId : undefined,
              });
            }}
          >
            <option value="">Svi tipovi</option>
            {Object.entries(transactionTypeLabels).map(([type, label]) => (
              <option key={type} value={type}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Račun">
          <Select
            value={filter.accountId ?? ''}
            onChange={(event) => onChange({ accountId: event.target.value || undefined })}
          >
            <option value="">Svi računi</option>
            {accountRemoved ? <option value={filter.accountId}>{REMOVED_ACCOUNT}</option> : null}
            {snapshot.accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {optionName(account)}
              </option>
            ))}
          </Select>
        </Field>
        {groups.length ? (
          <Field label="Kategorija">
            <Select
              value={filter.categoryId ?? ''}
              onChange={(event) => onChange({ categoryId: event.target.value || undefined })}
            >
              <option value="">Sve kategorije</option>
              {categoryRemoved ? (
                <option value={filter.categoryId}>{REMOVED_CATEGORY}</option>
              ) : null}
              {groups.map(({ kind, label }) => (
                <optgroup key={kind} label={label}>
                  {snapshot.categories
                    .filter((category) => category.kind === kind)
                    .map((category) => (
                      <option key={category.id} value={category.id}>
                        {optionName(category)}
                      </option>
                    ))}
                </optgroup>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Mesec">
          <Select
            value={filter.month ?? ''}
            onChange={(event) => onChange({ month: event.target.value || undefined })}
          >
            <option value="">Svi meseci</option>
            {months.map((month) => (
              <option key={month} value={month}>
                {formatMonth(month)}
              </option>
            ))}
          </Select>
        </Field>
        <div className="sheet-actions">
          <Button size="lg" onClick={() => onOpenChange(false)}>
            {showResultsLabel(resultCount)}
          </Button>
        </div>
      </div>
    </Sheet>
  );
};
