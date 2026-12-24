import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowRightLeft, ArrowUpRight, Check, WalletCards } from 'lucide-react';
import type {
  FinanceSnapshot,
  LedgerTransaction,
  QuickAddPreset,
  TransactionType,
} from '@/domain/types';
import { AccountPicker } from './AccountPicker';
import { getProtectedSpendingImpacts, protectedSpendingDescription } from './protectedSpending';
import { saveTransaction } from '@/db/commands';
import { createId } from '@/lib/id';
import { formatDate, todayIso } from '@/lib/dates';
import { formatRsd, parseIntegerInput } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Field, Input, Select, Textarea } from '@/components/ui/Field';
import { Sheet } from '@/components/ui/Sheet';
import { useToast } from '@/components/ToastProvider';

type EntryType = Extract<TransactionType, 'income' | 'expense' | 'transfer'>;

/** The only fields a repeated entry takes over; links to plans, goals and debts never pass. */
export type RepeatedEntry = Pick<
  LedgerTransaction,
  'amount' | 'accountId' | 'toAccountId' | 'categoryId' | 'description'
> & { type: EntryType };

const repeatPreset = (entry: RepeatedEntry): QuickAddPreset => ({
  id: 'repeat',
  name: 'Ponovi transakciju',
  emoji: '•',
  type: 'expense',
  amount: entry.amount,
  position: 99,
  active: true,
});

export const QuickAddSheet = ({
  open,
  onOpenChange,
  snapshot,
  repeat,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot: FinanceSnapshot;
  repeat?: RepeatedEntry | null;
}) => {
  const { success } = useToast();
  const [preset, setPreset] = useState<QuickAddPreset | null>(null);
  const [type, setType] = useState<EntryType>('expense');
  const [amount, setAmount] = useState(0);
  const [chosenAccountId, setAccountId] = useState('');
  const [chosenToAccountId, setToAccountId] = useState('');
  const [chosenCategoryId, setCategoryId] = useState('');
  const [date, setDate] = useState(todayIso());
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState('');
  const savingRef = useRef(false);

  const accounts = snapshot.accounts.filter((account) => !account.archived);
  const categories = snapshot.categories.filter(
    (category) => !category.archived && category.kind === type,
  );
  // Only an offered choice counts. A default, preset or repeated entry may point to something
  // archived, and the form must then ask instead of using it unseen.
  const accountId = accounts.find((account) => account.id === chosenAccountId)?.id ?? '';
  const destinations = accounts.filter((account) => account.id !== accountId);
  const toAccountId = destinations.find((account) => account.id === chosenToAccountId)?.id ?? '';
  const categoryId = categories.find((category) => category.id === chosenCategoryId)?.id ?? '';
  const accountHint = (id: string) =>
    snapshot.accounts.some((account) => account.id === id && account.archived)
      ? 'Raniji račun je arhiviran. Izaberite drugi.'
      : undefined;
  const categoryHint = snapshot.categories.some(
    (category) => category.id === chosenCategoryId && category.archived,
  )
    ? 'Ranija kategorija je arhivirana. Izaberite drugu.'
    : undefined;
  // Reads the whole ledger, so only while its result is on screen.
  const savingsImpact = confirmOpen
    ? protectedSpendingDescription(
        getProtectedSpendingImpacts(snapshot, { type, accountId, toAccountId, amount }),
      )
    : '';
  const presets = [...snapshot.presets]
    .filter((item) => item.active)
    .sort((left, right) => left.position - right.position);

  const reset = () => {
    setPreset(repeat ? repeatPreset(repeat) : null);
    setType(repeat?.type ?? 'expense');
    setAmount(repeat?.amount ?? 0);
    setAccountId(
      repeat?.accountId ?? snapshot.settingsRecord.defaultAccountId ?? accounts[0]?.id ?? '',
    );
    setToAccountId(repeat?.toAccountId ?? '');
    setCategoryId(repeat?.categoryId ?? '');
    setDate(todayIso());
    setDescription(repeat?.description ?? '');
    setNotes('');
    setSaving(false);
    setConfirmOpen(false);
    setError('');
    savingRef.current = false;
  };

  useEffect(() => {
    if (open) reset();
    // Reset must run only as the sheet opens; snapshot reactivity must not erase form input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const choosePreset = (item: QuickAddPreset) => {
    setPreset(item);
    setType(item.type);
    setAmount(item.amount ?? 0);
    // A shortcut without an account says "Biram pri unosu", so the form asks.
    setAccountId(item.defaultAccountId ?? '');
    setCategoryId(item.categoryId ?? '');
    setDescription(item.name === 'Drugo' ? '' : item.name);
    setError('');
  };

  const valid = useMemo(() => {
    if (amount <= 0 || !Number.isSafeInteger(amount) || !accountId || !date || !description.trim())
      return false;
    if (type === 'transfer') return Boolean(toAccountId && toAccountId !== accountId);
    return Boolean(categoryId);
  }, [accountId, amount, categoryId, date, description, toAccountId, type]);

  const requestConfirmation = () => {
    if (!valid) {
      setError('Popunite iznos, račun, opis i odgovarajuću kategoriju.');
      return;
    }
    setError('');
    setConfirmOpen(true);
  };

  const saveConfirmedTransaction = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      await saveTransaction({
        id: createId('tx'),
        type,
        amount,
        accountId,
        toAccountId: type === 'transfer' ? toAccountId : undefined,
        categoryId: type === 'transfer' ? undefined : categoryId,
        date,
        description: description.trim(),
        notes: notes.trim() || undefined,
        source: preset && !repeat ? 'quick-add' : 'manual',
        createdAt: new Date().toISOString(),
      });
      success(type === 'transfer' ? 'Transfer je sačuvan.' : 'Transakcija je sačuvana.');
      setConfirmOpen(false);
      onOpenChange(false);
      reset();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Transakcija nije sačuvana.');
      setConfirmOpen(false);
      setSaving(false);
      savingRef.current = false;
    }
  };

  const accountName =
    accounts.find((account) => account.id === accountId)?.name ?? 'izabrani račun';
  const destinationName =
    accounts.find((account) => account.id === toAccountId)?.name ?? 'izabrani račun';
  const transactionLabel =
    type === 'expense' ? 'trošak' : type === 'income' ? 'prihod' : 'transfer';
  const confirmationDate = date ? formatDate(date) : 'izabrani datum';
  const confirmationDescription =
    type === 'transfer'
      ? `Prebaciti ${formatRsd(amount)} sa računa „${accountName}” na „${destinationName}” dana ${confirmationDate}?`
      : `Sačuvati ${transactionLabel} „${description.trim()}” od ${formatRsd(amount)} na računu „${accountName}” dana ${confirmationDate}?`;

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(nextOpen) => {
          if (!savingRef.current) onOpenChange(nextOpen);
        }}
        title={preset ? preset.name : 'Brzi unos'}
        description={preset ? 'Proverite detalje i sačuvajte.' : undefined}
      >
        {!preset ? (
          <>
            {accounts.length === 0 ? (
              <div className="rounded-2xl bg-warning-soft p-4 text-sm text-warning">
                Najpre dodajte račun u sekciji Više → Računi.
              </div>
            ) : (
              <div className="divide-y border-y">
                {presets.map((item) => (
                  <button
                    key={item.id}
                    className="flex min-h-14 w-full items-center gap-3 py-2 text-left transition-colors hover:bg-surface-2"
                    onClick={() => choosePreset(item)}
                  >
                    <span aria-hidden="true" className="w-6 shrink-0 text-center text-lg">
                      {item.emoji}
                    </span>
                    <span className="min-w-0 flex-1 wrap-anywhere text-sm font-bold">
                      {item.name}
                    </span>
                    <span className="money text-right text-sm text-muted">
                      {item.amount ? formatRsd(item.amount) : 'Unesite iznos'}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <Button
              variant="primary"
              className="mt-4 w-full"
              onClick={() => {
                reset();
                setPreset({
                  id: 'manual',
                  name: 'Druga transakcija',
                  emoji: '•',
                  type: 'expense',
                  position: 99,
                  active: true,
                });
              }}
            >
              Druga transakcija
            </Button>
          </>
        ) : (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              requestConfirmation();
            }}
          >
            <div className="grid grid-cols-3 gap-2 rounded-2xl bg-surface-2 p-1">
              {(
                [
                  ['expense', 'Trošak', ArrowUpRight],
                  ['income', 'Prihod', ArrowDownLeft],
                  ['transfer', 'Transfer', ArrowRightLeft],
                ] as const
              ).map(([value, label, Icon]) => (
                <button
                  key={value}
                  type="button"
                  className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl text-xs font-bold transition ${type === value ? 'bg-surface shadow-sm' : 'text-muted'}`}
                  onClick={() => {
                    setType(value);
                    setCategoryId('');
                  }}
                >
                  <Icon size={16} /> {label}
                </button>
              ))}
            </div>
            <Field label="Iznos (ceo broj RSD)">
              <Input
                autoFocus={!preset.amount}
                className="money h-16 text-2xl font-extrabold"
                inputMode="numeric"
                value={amount || ''}
                onChange={(event) => setAmount(parseIntegerInput(event.target.value))}
                placeholder="0"
              />
            </Field>
            <Field
              label={type === 'transfer' ? 'Sa računa' : 'Račun'}
              hint={accountHint(chosenAccountId)}
            >
              <AccountPicker
                snapshot={snapshot}
                value={accountId}
                onChange={(event) => setAccountId(event.target.value)}
              />
            </Field>
            {type === 'transfer' ? (
              <>
                <Field
                  label="Na račun"
                  hint={
                    accountHint(chosenToAccountId) ?? 'Transfer se ne računa kao prihod ili trošak.'
                  }
                >
                  <AccountPicker
                    snapshot={snapshot}
                    accountIds={destinations.map((account) => account.id)}
                    placeholder="Izaberite ciljni račun"
                    value={toAccountId}
                    onChange={(event) => setToAccountId(event.target.value)}
                  />
                </Field>
              </>
            ) : (
              <Field label="Kategorija" hint={categoryHint}>
                <Select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
                  <option value="">Izaberite kategoriju</option>
                  {categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.icon} {category.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Opis">
              <Input
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Na šta se odnosi?"
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2 sm:items-start">
              <Field
                label="Datum"
                hint={
                  date > todayIso()
                    ? 'Datum je u budućnosti, ali se iznos odmah računa u stanje.'
                    : undefined
                }
              >
                <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
              </Field>
              <Field label="Beleška (opciono)">
                <Textarea
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Dodatni kontekst"
                />
              </Field>
            </div>
            {error ? (
              <p
                role="alert"
                className="rounded-xl bg-danger-soft p-3 text-sm font-medium text-danger"
              >
                {error}
              </p>
            ) : null}
            <div className="sheet-actions">
              <Button type="submit" size="lg" className="mt-1 w-full" disabled={!valid || saving}>
                {saving ? (
                  'Čuvam…'
                ) : (
                  <>
                    <Check size={19} /> Sačuvaj {amount > 0 ? formatRsd(amount) : ''}
                  </>
                )}
              </Button>
            </div>
            {repeat ? null : (
              <Button type="button" variant="ghost" onClick={() => setPreset(null)}>
                <WalletCards size={18} /> Nazad na prečice
              </Button>
            )}
          </form>
        )}
      </Sheet>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={(nextOpen) => {
          if (!savingRef.current) setConfirmOpen(nextOpen);
        }}
        title={`Potvrditi ${transactionLabel}?`}
        description={[confirmationDescription, savingsImpact].filter(Boolean).join(' ')}
        confirmLabel="Potvrdi i sačuvaj"
        onConfirm={saveConfirmedTransaction}
        pending={saving}
        closeOnConfirm={false}
      />
    </>
  );
};
