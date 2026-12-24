import { useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  ReceiptText,
  Repeat2,
  Search,
  SearchX,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { FinanceSnapshot, LedgerTransaction } from '@/domain/types';
import {
  buildTransactionSearchIndex,
  filterTransactions,
  isRepeatable,
  isStandalone,
  sumTransactions,
  type TransactionFilter,
} from '@/domain/transactionFilter';
import {
  deleteTransaction,
  restoreDeletedTransaction,
  saveTransaction,
  unlinkCommitmentPayment,
} from '@/db/commands';
import { TransactionSummary } from './TransactionSummary';
import { TransactionFilterSheet } from './TransactionFilterSheet';
import { QuickAddSheet, type RepeatedEntry } from './QuickAddSheet';
import {
  REMOVED_ACCOUNT,
  REMOVED_CATEGORY,
  amountLabel,
  formatDayHeading,
  transactionCountLabel,
  transactionTypeLabels,
} from './historyLabels';
import { formatDate, formatMonth } from '@/lib/dates';
import { formatRsd, formatSignedRsd, parseIntegerInput } from '@/lib/format';
import { useCurrentDate } from '@/lib/useCurrentDate';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Field, Input, Select, Textarea } from '@/components/ui/Field';
import { Sheet } from '@/components/ui/Sheet';
import { SettingsLayout } from '@/components/SettingsLayout';
import { AccountPicker } from './AccountPicker';
import { describeDeletionEffects, findArchivedOwner } from './deletionEffects';
import { ProtectedSpendingPreview } from './ProtectedSpendingPreview';
import { getProtectedSpendingImpacts, protectedSpendingDescription } from './protectedSpending';
import { commitmentFundingKey } from '@/domain/payments';
import { useToast } from '@/components/ToastProvider';

const PAGE_SIZE = 100;

interface OpenTransaction {
  id: string;
  edits: Partial<LedgerTransaction>;
}

const groupByDay = (transactions: LedgerTransaction[]) => {
  const days: { date: string; transactions: LedgerTransaction[] }[] = [];
  for (const transaction of transactions) {
    const day = days.at(-1);
    if (day?.date === transaction.date) day.transactions.push(transaction);
    else days.push({ date: transaction.date, transactions: [transaction] });
  }
  return days;
};

export const TransactionsManager = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const { success } = useToast();
  const [opened, setOpened] = useState<OpenTransaction | null>(null);
  const [deleting, setDeleting] = useState<LedgerTransaction | null>(null);
  const [confirmSave, setConfirmSave] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<TransactionFilter>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [repeated, setRepeated] = useState<RepeatedEntry | null>(null);
  const [repeatOpen, setRepeatOpen] = useState(false);
  const filterButton = useRef<HTMLButtonElement>(null);
  const today = useCurrentDate();
  const { accounts, categories: allCategories, transactions: ledger } = snapshot;
  const accountsById = useMemo(
    () => new Map(accounts.map((account) => [account.id, account])),
    [accounts],
  );
  const categoryNames = useMemo(
    () => new Map(allCategories.map(({ id, name }) => [id, name])),
    [allCategories],
  );
  const searchIndex = useMemo(
    () =>
      buildTransactionSearchIndex({ transactions: ledger, accounts, categories: allCategories }),
    [accounts, allCategories, ledger],
  );
  const transactions = useMemo(
    () => filterTransactions(ledger, filter, searchIndex),
    [filter, ledger, searchIndex],
  );
  const totals = useMemo(() => sumTransactions(transactions), [transactions]);
  const visibleTransactions = transactions.slice(0, visibleCount);

  const changeFilter = (changes: TransactionFilter) => {
    setFilter((current) => ({ ...current, ...changes }));
    setVisibleCount(PAGE_SIZE);
  };
  // The pressed control disappears together with the filter, so keep the keyboard focus nearby.
  const clear = (changes: TransactionFilter) => {
    changeFilter(changes);
    filterButton.current?.focus();
  };
  const noFilters: TransactionFilter = {
    type: undefined,
    accountId: undefined,
    categoryId: undefined,
    month: undefined,
  };
  const chips: { label: string; cleared: TransactionFilter }[] = [
    ...(filter.type
      ? [{ label: transactionTypeLabels[filter.type], cleared: { type: undefined } }]
      : []),
    ...(filter.accountId
      ? [
          {
            label: accountsById.get(filter.accountId)?.name ?? REMOVED_ACCOUNT,
            cleared: { accountId: undefined },
          },
        ]
      : []),
    ...(filter.categoryId
      ? [
          {
            label: categoryNames.get(filter.categoryId) ?? REMOVED_CATEGORY,
            cleared: { categoryId: undefined },
          },
        ]
      : []),
    ...(filter.month ? [{ label: formatMonth(filter.month), cleared: { month: undefined } }] : []),
  ];
  const searching = Boolean(filter.text?.trim());
  // Sync or another tab may change, link or delete the open record, so only the user's own edits
  // are kept apart and everything else follows the ledger.
  const saved = useMemo(
    () => (opened ? ledger.find(({ id }) => id === opened.id) : undefined),
    [ledger, opened],
  );
  const canEdit = Boolean(saved && isStandalone(saved));
  const editing = saved && canEdit ? { ...saved, ...opened?.edits } : saved;
  const edit = (edits: Partial<LedgerTransaction>) =>
    setOpened((current) => current && { ...current, edits: { ...current.edits, ...edits } });
  const unsaved = Boolean(
    saved &&
    editing &&
    (Object.keys(opened?.edits ?? {}) as (keyof LedgerTransaction)[]).some(
      (key) => (editing[key] ?? '') !== (saved[key] ?? ''),
    ),
  );
  const impacts = editing
    ? getProtectedSpendingImpacts(snapshot, editing, { replacingId: editing.id })
    : [];
  const save = async () => {
    if (!editing || !canEdit || busy.current) return;
    busy.current = true;
    setSaving(true);
    setError('');
    try {
      await saveTransaction(editing);
      setOpened(null);
      setConfirmSave(false);
      success('Transakcija je izmenjena.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Izmena nije sačuvana.');
      setConfirmSave(false);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  const remove = async (transaction: LedgerTransaction) => {
    const undoable = !findArchivedOwner(snapshot, transaction);
    const deleted = await deleteTransaction(transaction.id);
    const { description } = transaction;
    const shortened =
      description.length > 40 ? `${description.slice(0, 39).trimEnd()}…` : description;
    const name = `${shortened}, ${amountLabel(transaction)}`;
    success(
      `Obrisano: ${name}`,
      deleted && undoable
        ? {
            label: 'Vrati',
            onAction: async () => {
              await restoreDeletedTransaction(deleted);
              return `Vraćeno: ${name}`;
            },
          }
        : undefined,
    );
  };
  const removeOpened = async (transaction: LedgerTransaction) => {
    if (busy.current) return;
    if (
      findArchivedOwner(snapshot, transaction) ||
      describeDeletionEffects(snapshot, transaction).length
    ) {
      setDeleting(transaction);
      setOpened(null);
      return;
    }
    busy.current = true;
    setSaving(true);
    setError('');
    try {
      await remove(transaction);
      setOpened(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Transakcija nije obrisana.');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  const archivedOwner = deleting && findArchivedOwner(snapshot, deleting);
  const rowLabel = (transaction: LedgerTransaction) =>
    [
      `Detalji ${transaction.description}`,
      amountLabel(transaction),
      formatDate(transaction.date),
      accountsById.get(transaction.accountId)?.name,
      transaction.toAccountId && accountsById.get(transaction.toAccountId)?.name,
    ]
      .filter(Boolean)
      .join(', ');
  const repeat = (transaction: LedgerTransaction) => {
    const { type, amount, accountId, toAccountId, categoryId, description } = transaction;
    if (type === 'adjustment') return;
    setRepeated({ type, amount, accountId, toAccountId, categoryId, description });
    setRepeatOpen(true);
    setOpened(null);
  };
  const categories = snapshot.categories.filter(
    (category) => !category.archived && category.kind === editing?.type,
  );

  return (
    <SettingsLayout
      title="Transakcije"
      description="Stvarna istorija novca. Povezane stavke se uklanjaju zajedno sa svojim izvorom."
    >
      {ledger.length ? (
        <>
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Search
                size={18}
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted"
              />
              <Input
                type="search"
                aria-label="Pretraga"
                className="pl-10"
                value={filter.text ?? ''}
                placeholder="Opis ili iznos"
                onChange={(event) => changeFilter({ text: event.target.value })}
              />
            </div>
            <Button
              ref={filterButton}
              variant="outline"
              className="min-h-12 shrink-0"
              onClick={() => setFiltersOpen(true)}
            >
              <SlidersHorizontal size={18} /> Filteri
            </Button>
          </div>
          {chips.length ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {chips.map(({ label, cleared }) => (
                <Button
                  key={Object.keys(cleared)[0]}
                  size="sm"
                  variant="secondary"
                  className="max-w-full text-sm"
                  aria-label={`Ukloni filter ${label}`}
                  onClick={() => clear(cleared)}
                >
                  <span className="truncate">{label}</span>
                  <X size={16} className="shrink-0" />
                </Button>
              ))}
              <Button
                size="sm"
                variant="ghost"
                className="text-sm text-accent"
                onClick={() => clear(noFilters)}
              >
                Obriši filtere
              </Button>
            </div>
          ) : null}
          <div
            aria-live="polite"
            className="mt-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm"
          >
            <p className="font-semibold">{transactionCountLabel(transactions.length)}</p>
            {searching || chips.length ? (
              <div className="flex flex-wrap tabular-nums gap-x-4 gap-y-1 text-muted">
                {totals.income !== undefined ? (
                  <p>{`Prihodi ${formatSignedRsd(totals.income)}`}</p>
                ) : null}
                {totals.expense !== undefined ? (
                  <p>{`Troškovi −${formatRsd(totals.expense)}`}</p>
                ) : null}
              </div>
            ) : null}
          </div>
        </>
      ) : null}
      {transactions.length ? (
        <>
          {groupByDay(visibleTransactions).map((day) => (
            <section key={day.date} className="mt-6">
              <h2 className="border-b pb-2 text-sm font-bold text-muted">
                {formatDayHeading(day.date, today)}
              </h2>
              <ul className="divide-y border-b">
                {day.transactions.map((transaction) => (
                  <li
                    key={transaction.id}
                    className="relative flex items-center gap-2 py-3 transition-colors hover:bg-surface-2"
                  >
                    <TransactionSummary
                      transaction={transaction}
                      accounts={accountsById}
                      category={transaction.categoryId && categoryNames.get(transaction.categoryId)}
                      showDate={false}
                    />
                    <ChevronRight size={17} aria-hidden="true" className="shrink-0 text-muted" />
                    <button
                      type="button"
                      className="absolute inset-0 rounded-lg"
                      aria-label={rowLabel(transaction)}
                      onClick={() => {
                        setOpened({ id: transaction.id, edits: {} });
                        setError('');
                      }}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {visibleTransactions.length < transactions.length ? (
            <Button
              className="mt-4 w-full"
              variant="secondary"
              onClick={() => setVisibleCount((value) => value + PAGE_SIZE)}
            >
              Učitaj još ({transactions.length - visibleTransactions.length} preostalo)
            </Button>
          ) : null}
        </>
      ) : ledger.length ? (
        <div className="mt-6">
          <EmptyState
            icon={SearchX}
            title="Nema takvih transakcija"
            description={
              searching
                ? 'Proverite kako je opis napisan ili tražite po iznosu, računu ili kategoriji.'
                : 'Nijedna transakcija ne odgovara svim izabranim filterima.'
            }
            action={
              <Button variant="secondary" onClick={() => clear({ ...noFilters, text: undefined })}>
                {!chips.length
                  ? 'Obriši pretragu'
                  : searching
                    ? 'Obriši pretragu i filtere'
                    : 'Prikaži sve transakcije'}
              </Button>
            }
          />
        </div>
      ) : (
        <EmptyState
          icon={ReceiptText}
          title="Još nema transakcija"
          description="Prvi prihod, trošak ili transfer dodajte dugmetom + na početnoj strani."
        />
      )}

      <TransactionFilterSheet
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        snapshot={snapshot}
        filter={filter}
        onChange={changeFilter}
        resultCount={transactions.length}
      />
      <QuickAddSheet
        open={repeatOpen}
        onOpenChange={setRepeatOpen}
        snapshot={snapshot}
        repeat={repeated}
      />

      <Sheet
        open={Boolean(opened)}
        onOpenChange={(open) => !open && !busy.current && setOpened(null)}
        title={canEdit ? 'Izmeni transakciju' : 'Detalji transakcije'}
        description={
          editing && !canEdit
            ? 'Ovu transakciju je kreirao povezani tok. Možete je obrisati, ali ne i odvojeno menjati.'
            : undefined
        }
      >
        {editing ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canEdit) return;
              if (impacts.length) setConfirmSave(true);
              else void save();
            }}
          >
            {saved && isRepeatable(saved) ? (
              <div className="grid gap-1.5">
                <Button
                  variant="outline"
                  disabled={unsaved}
                  aria-describedby={unsaved ? 'repeat-reason' : undefined}
                  onClick={() => repeat(saved)}
                >
                  <Repeat2 size={18} /> Ponovi
                </Button>
                {unsaved ? (
                  <p id="repeat-reason" className="text-xs text-muted">
                    Sačuvajte izmene da biste ponovili transakciju.
                  </p>
                ) : null}
              </div>
            ) : null}
            <Field label="Tip">
              <Select
                disabled={!canEdit}
                value={editing.type}
                onChange={(event) =>
                  edit({
                    type: event.target.value as LedgerTransaction['type'],
                    categoryId: undefined,
                    toAccountId: undefined,
                  })
                }
              >
                <option value="expense">Trošak</option>
                <option value="income">Prihod</option>
                <option value="transfer">Transfer</option>
                <option value="adjustment">Usklađivanje</option>
              </Select>
            </Field>
            <Field label="Iznos">
              <Input
                disabled={!canEdit}
                inputMode="numeric"
                value={editing.amount}
                onChange={(event) => edit({ amount: parseIntegerInput(event.target.value) })}
              />
            </Field>
            <Field label={editing.type === 'transfer' ? 'Sa računa' : 'Račun'}>
              <AccountPicker
                snapshot={snapshot}
                accountIds={snapshot.accounts.map((a) => a.id)}
                disabled={!canEdit}
                value={editing.accountId}
                onChange={(e) => edit({ accountId: e.target.value })}
              />
            </Field>
            {editing.type === 'transfer' ? (
              <Field label="Na račun">
                <AccountPicker
                  snapshot={snapshot}
                  accountIds={snapshot.accounts
                    .filter((a) => a.id !== editing.accountId)
                    .map((a) => a.id)}
                  disabled={!canEdit}
                  value={editing.toAccountId ?? ''}
                  onChange={(e) => edit({ toAccountId: e.target.value })}
                />
              </Field>
            ) : editing.type !== 'adjustment' ? (
              <Field label="Kategorija">
                <Select
                  disabled={!canEdit}
                  value={editing.categoryId ?? ''}
                  onChange={(event) => edit({ categoryId: event.target.value })}
                >
                  <option value="">Izaberite</option>
                  {categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            <Field label="Opis">
              <Input
                disabled={!canEdit}
                value={editing.description}
                onChange={(event) => edit({ description: event.target.value })}
              />
            </Field>
            <Field label="Datum">
              <Input
                disabled={!canEdit}
                type="date"
                value={editing.date}
                onChange={(event) => edit({ date: event.target.value })}
              />
            </Field>
            <Field label="Beleška">
              <Textarea
                disabled={!canEdit}
                value={editing.notes ?? ''}
                onChange={(event) => edit({ notes: event.target.value })}
              />
            </Field>
            {error ? (
              <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
                {error}
              </p>
            ) : null}
            <ProtectedSpendingPreview impacts={canEdit ? impacts : []} />
            {canEdit ? (
              <Button type="submit" size="lg" disabled={saving}>
                Sačuvaj izmene
              </Button>
            ) : null}
            {editing.occurrenceKey &&
            snapshot.transactions.some(
              (t) => t.occurrenceKey === commitmentFundingKey(editing.occurrenceKey!),
            ) ? (
              <p className="text-sm text-muted">
                Ovo plaćanje je povezano sa prenosom iz štednje. Brisanjem se zajedno poništavaju
                plaćanje i prenos; odvajanje nije dostupno.
              </p>
            ) : null}
            {editing.source === 'commitment' && editing.occurrenceKey ? (
              <Button
                variant="outline"
                disabled={
                  saving ||
                  snapshot.transactions.some(
                    (t) => t.occurrenceKey === commitmentFundingKey(editing.occurrenceKey!),
                  )
                }
                onClick={() => {
                  if (busy.current) return;
                  busy.current = true;
                  setSaving(true);
                  void unlinkCommitmentPayment(editing.id)
                    .then(() => {
                      setOpened(null);
                      success('Veza je uklonjena. Trošak ostaje sačuvan.');
                    })
                    .catch((e: unknown) =>
                      setError(e instanceof Error ? e.message : 'Veza nije uklonjena.'),
                    )
                    .finally(() => {
                      busy.current = false;
                      setSaving(false);
                    });
                }}
              >
                Odvoji od obaveze
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              className="text-danger"
              disabled={saving}
              onClick={() => saved && void removeOpened(saved)}
            >
              <Trash2 size={17} /> Obriši transakciju
            </Button>
          </form>
        ) : opened ? (
          <p className="pb-4 text-sm">Ova transakcija je u međuvremenu obrisana.</p>
        ) : null}
      </Sheet>

      <ConfirmDialog
        open={confirmSave && canEdit}
        onOpenChange={setConfirmSave}
        title="Potvrdi korišćenje štednje"
        description={protectedSpendingDescription(impacts)}
        confirmLabel="Potvrdi i sačuvaj"
        onConfirm={save}
        pending={saving}
        closeOnConfirm={false}
      />
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={
          deleting
            ? `Obrisati „${deleting.description}”, ${amountLabel(deleting)}?`
            : 'Obrisati transakciju?'
        }
        description={
          deleting
            ? [
                ...describeDeletionEffects(snapshot, deleting),
                archivedOwner
                  ? `${archivedOwner}, pa se ovo brisanje ne može poništiti.`
                  : 'Odmah posle brisanja možete sve da vratite.',
              ].join(' ')
            : ''
        }
        danger
        confirmLabel="Obriši transakciju"
        onConfirm={async () => {
          if (!deleting) return;
          await remove(deleting);
          setDeleting(null);
        }}
      />
    </SettingsLayout>
  );
};
