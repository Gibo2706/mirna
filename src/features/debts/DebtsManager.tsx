import { useRef, useState } from 'react';
import { addMonths, format, parseISO } from 'date-fns';
import { CircleDollarSign, Edit3, Plus, Trash2 } from 'lucide-react';
import type { Debt, DebtPayment, FinanceSnapshot } from '@/domain/types';
import { calculateDebtProgress, getDebtStateAtMonth } from '@/domain/calculations';
import { deleteDebt, deleteExternalDebtPayment, recordDebtPayment, saveDebt } from '@/db/commands';
import { createId } from '@/lib/id';
import { currentMonthKey, formatDate, formatMonth, todayIso } from '@/lib/dates';
import { formatRsd, parseIntegerInput } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Field, Input, Select, Textarea } from '@/components/ui/Field';
import { Progress } from '@/components/ui/Progress';
import { Sheet } from '@/components/ui/Sheet';
import { SettingsLayout } from '@/components/SettingsLayout';
import { ProtectedSpendingPreview } from '@/features/transactions/ProtectedSpendingPreview';
import { getProtectedSpendingImpacts } from '@/features/transactions/protectedSpending';
import { calculateAccountBalances } from '@/domain/calculations';
import { useToast } from '@/components/ToastProvider';

const newDebt = (): Debt => ({
  id: createId('debt'),
  creditor: '',
  originalAmount: 0,
  priority: 'medium',
  status: 'open',
  paymentOverrides: {},
  createdAt: new Date().toISOString(),
});

export const DebtsManager = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const { success } = useToast();
  const [editing, setEditing] = useState<Debt | null>(null);
  const [repaying, setRepaying] = useState<Debt | null>(null);
  const [deleting, setDeleting] = useState<Debt | null>(null);
  const [deletingPayment, setDeletingPayment] = useState<DebtPayment | null>(null);
  const [amount, setAmount] = useState(0);
  const [accountId, setAccountId] = useState(snapshot.settingsRecord.defaultAccountId ?? '');
  const [date, setDate] = useState(todayIso());
  const [notes, setNotes] = useState('');
  const [paymentSource, setPaymentSource] = useState<'self' | 'external'>('self');
  const [error, setError] = useState('');
  const [repaymentSaving, setRepaymentSaving] = useState(false);
  const repaymentSavingRef = useRef(false);
  const debtCategoryId =
    snapshot.categories.find((category) => category.id === 'cat_debt')?.id ??
    snapshot.categories.find((category) => category.kind === 'expense')?.id ??
    '';
  const externalPayments = snapshot.debtPayments
    .filter((payment) => payment.debtId === editing?.id && payment.source === 'external')
    .sort((left, right) => right.date.localeCompare(left.date));
  const paymentMonths = Array.from({ length: 6 }, (_, offset) =>
    format(addMonths(parseISO(`${currentMonthKey()}-01`), offset), 'yyyy-MM'),
  );

  return (
    <SettingsLayout
      title="Dugovi"
      description="Koliko još dugujete i koliko ste već vratili."
      action={
        <Button
          onClick={() => {
            setEditing(newDebt());
            setError('');
          }}
        >
          <Plus size={18} /> Novi dug
        </Button>
      }
    >
      {error && !editing && !repaying ? (
        <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {snapshot.debts.length ? (
        <div className="max-w-2xl divide-y border-y">
          {snapshot.debts.map((debt) => {
            const progress = calculateDebtProgress(debt, snapshot.debtPayments);
            const currentMonth = currentMonthKey();
            const paymentState = getDebtStateAtMonth(debt, currentMonth, snapshot.debtPayments);
            return (
              <section key={debt.id} className="py-5" data-testid="debt-row">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <h2 className="break-words font-bold">{debt.creditor}</h2>
                    <p className="money mt-1 text-3xl font-extrabold">
                      {formatRsd(progress.remaining)}
                    </p>
                    <p className="mt-1 text-sm text-muted">
                      {debt.status === 'paid' ? 'dug je vraćen' : 'ostalo da vratite'}
                    </p>
                  </div>
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => {
                      setEditing(debt);
                      setError('');
                    }}
                    aria-label={`Izmeni dug prema ${debt.creditor}`}
                  >
                    <Edit3 size={17} />
                  </Button>
                </div>
                <Progress
                  className="mt-4"
                  value={progress.percentage}
                  label={`Vraćeno: ${debt.creditor}`}
                />
                <p className="mt-2 text-sm text-muted">
                  Vraćeno {progress.percentage}% od {formatRsd(debt.originalAmount)} ·{' '}
                  {debt.priority === 'high'
                    ? 'visok prioritet'
                    : debt.priority === 'low'
                      ? 'nizak prioritet'
                      : 'srednji prioritet'}
                </p>
                <dl className="mt-3 text-sm">
                  {[
                    ['Plan za ovaj mesec', paymentState.planned],
                    ['Plaćeno ovog meseca', paymentState.actual],
                    ['Još za ovaj mesec', paymentState.remainingPlan],
                  ].map(([label, value]) => (
                    <div key={label} className="flex justify-between gap-4 py-1">
                      <dt className="text-muted">{label}</dt>
                      <dd className="money font-semibold">{formatRsd(Number(value))}</dd>
                    </div>
                  ))}
                </dl>
                {progress.remaining > 0 ? (
                  <Button
                    className="mt-4 w-full sm:w-auto"
                    variant="secondary"
                    onClick={() => {
                      setRepaying(debt);
                      setPaymentSource('self');
                      setAmount(0);
                      setDate(todayIso());
                      setNotes('');
                      setError('');
                      setRepaymentSaving(false);
                      repaymentSavingRef.current = false;
                    }}
                  >
                    Zabeleži otplatu
                  </Button>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : (
        <EmptyState
          icon={CircleDollarSign}
          title="Nema dugova"
          description="Dodajte dug i pratite koliko vam je ostalo da vratite."
        />
      )}

      <Sheet
        open={Boolean(editing)}
        onOpenChange={(open) => !open && setEditing(null)}
        title={editing?.creditor ? 'Izmeni dug' : 'Novi dug'}
      >
        {editing ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void (async () => {
                setError('');
                try {
                  await saveDebt(editing);
                  setEditing(null);
                  success('Dug je sačuvan.');
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : 'Dug nije sačuvan.');
                }
              })();
            }}
          >
            <Field label="Kome dugujete">
              <Input
                value={editing.creditor}
                onChange={(event) => setEditing({ ...editing, creditor: event.target.value })}
              />
            </Field>
            <Field
              label="Početni dug"
              hint={
                snapshot.debtPayments.some((payment) => payment.debtId === editing.id)
                  ? 'Ne može da se menja jer na ovaj dug već postoje uplate.'
                  : undefined
              }
            >
              <Input
                inputMode="numeric"
                disabled={snapshot.debtPayments.some((payment) => payment.debtId === editing.id)}
                value={editing.originalAmount || ''}
                onChange={(event) =>
                  setEditing({ ...editing, originalAmount: parseIntegerInput(event.target.value) })
                }
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Rok (opciono)">
                <Input
                  type="date"
                  value={editing.dueDate ?? ''}
                  onChange={(event) =>
                    setEditing({ ...editing, dueDate: event.target.value || undefined })
                  }
                />
              </Field>
              <Field label="Prioritet">
                <Select
                  value={editing.priority}
                  onChange={(event) =>
                    setEditing({ ...editing, priority: event.target.value as Debt['priority'] })
                  }
                >
                  <option value="low">Nizak</option>
                  <option value="medium">Srednji</option>
                  <option value="high">Visok</option>
                </Select>
              </Field>
              <Field label="Planirana mesečna otplata">
                <Input
                  inputMode="numeric"
                  value={editing.plannedMonthlyPayment ?? ''}
                  onChange={(event) => {
                    const value = parseIntegerInput(event.target.value);
                    setEditing({
                      ...editing,
                      plannedMonthlyPayment: value > 0 ? value : undefined,
                    });
                  }}
                />
              </Field>
              <Field label="Dan otplate u mesecu">
                <Input
                  type="number"
                  min={1}
                  max={31}
                  value={editing.paymentDay ?? ''}
                  onChange={(event) =>
                    setEditing({
                      ...editing,
                      paymentDay: event.target.value ? Number(event.target.value) : undefined,
                    })
                  }
                />
              </Field>
            </div>
            <div className="border-y py-4">
              <h3 className="font-bold">Otplata u narednih 6 meseci</h3>
              <p className="mt-1 text-sm leading-6 text-muted">
                Ako mesec ostavite prazan, važi planirana mesečna otplata. Unesite 0 da ga
                preskočite.
              </p>
              <div className="mt-4 grid gap-3">
                {paymentMonths.map((month) => (
                  <Field key={month} label={formatMonth(month)}>
                    <Input
                      inputMode="numeric"
                      placeholder={String(editing.plannedMonthlyPayment ?? 0)}
                      value={editing.paymentOverrides[month] ?? ''}
                      onChange={(event) => {
                        const overrides = { ...editing.paymentOverrides };
                        if (event.target.value === '') delete overrides[month];
                        else overrides[month] = parseIntegerInput(event.target.value);
                        setEditing({ ...editing, paymentOverrides: overrides });
                      }}
                    />
                  </Field>
                ))}
              </div>
            </div>
            <Field label="Beleška">
              <Textarea
                value={editing.notes ?? ''}
                onChange={(event) => setEditing({ ...editing, notes: event.target.value })}
              />
            </Field>
            {externalPayments.length ? (
              <section aria-labelledby="external-payments-title">
                <h3 id="external-payments-title" className="font-bold">
                  Uplate drugih osoba
                </h3>
                <p className="mt-1 text-xs text-muted">
                  Pogrešno unetu uplatu možete obrisati. Vaši računi se ne menjaju.
                </p>
                <ul className="mt-2 divide-y border-y">
                  {externalPayments.map((payment) => (
                    <li
                      key={payment.id}
                      className="flex flex-wrap items-center justify-between gap-x-3 py-2"
                    >
                      <span className="min-w-0">
                        <span className="money block font-semibold">
                          {formatRsd(payment.amount)}
                        </span>
                        <span className="block break-words text-xs text-muted">
                          {formatDate(payment.date)}
                          {payment.notes ? ` · ${payment.notes}` : ''}
                        </span>
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        className="text-danger"
                        aria-label={`Obriši uplatu od ${formatRsd(payment.amount)}, ${formatDate(payment.date)}`}
                        onClick={() => setDeletingPayment(payment)}
                      >
                        <Trash2 size={17} /> Obriši uplatu
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {error ? (
              <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
                {error}
              </p>
            ) : null}
            <Button
              type="submit"
              size="lg"
              disabled={!editing.creditor || editing.originalAmount <= 0}
            >
              Sačuvaj dug
            </Button>
            {snapshot.debts.some((value) => value.id === editing.id) ? (
              <Button
                type="button"
                variant="ghost"
                className="text-danger"
                onClick={() => setDeleting(editing)}
              >
                <Trash2 size={17} /> Obriši dug
              </Button>
            ) : null}
          </form>
        ) : null}
      </Sheet>

      <Sheet
        open={Boolean(repaying)}
        onOpenChange={(open) => !open && setRepaying(null)}
        title={`Otplata — ${repaying?.creditor ?? ''}`}
        description={
          paymentSource === 'self'
            ? 'Novac se skida sa vašeg računa i beleži kao trošak.'
            : 'Dug se smanjuje, a vaši računi i troškovi ostaju isti.'
        }
      >
        {repaying ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void (async () => {
                if (repaymentSavingRef.current) return;
                repaymentSavingRef.current = true;
                setRepaymentSaving(true);
                try {
                  await recordDebtPayment({
                    debtId: repaying.id,
                    source: paymentSource,
                    accountId: paymentSource === 'self' ? accountId : undefined,
                    categoryId: paymentSource === 'self' ? debtCategoryId : undefined,
                    amount,
                    date,
                    notes: notes || undefined,
                  });
                  setRepaying(null);
                  success('Otplata je zabeležena.');
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : 'Otplata nije sačuvana.');
                  repaymentSavingRef.current = false;
                  setRepaymentSaving(false);
                }
              })();
            }}
          >
            <Field label="Ko je platio">
              <Select
                value={paymentSource}
                onChange={(event) => setPaymentSource(event.target.value as 'self' | 'external')}
              >
                <option value="self">Ja, sa svog računa</option>
                <option value="external">Neko drugi</option>
              </Select>
            </Field>
            <Field label="Iznos">
              <Input
                autoFocus
                inputMode="numeric"
                className="money h-16 text-2xl font-extrabold"
                value={amount || ''}
                onChange={(event) => setAmount(parseIntegerInput(event.target.value))}
              />
            </Field>
            {paymentSource === 'self' ? (
              <Field label="Račun">
                <Select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
                  {snapshot.accounts
                    .filter((account) => !account.archived)
                    .map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name} ·{' '}
                        {formatRsd(
                          calculateAccountBalances(snapshot.accounts, snapshot.transactions)[
                            account.id
                          ] ?? 0,
                        )}
                        {account.protected ? ' · štednja' : ''}
                      </option>
                    ))}
                </Select>
              </Field>
            ) : null}
            <Field label="Datum">
              <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
            </Field>
            <Field label="Beleška">
              <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} />
            </Field>
            {paymentSource === 'self' ? (
              <ProtectedSpendingPreview
                impacts={getProtectedSpendingImpacts(snapshot, {
                  type: 'expense',
                  accountId,
                  amount,
                })}
              />
            ) : null}
            {error ? (
              <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
                {error}
              </p>
            ) : null}
            <Button
              type="submit"
              size="lg"
              disabled={
                amount <= 0 ||
                repaymentSaving ||
                (paymentSource === 'self' && (!accountId || !debtCategoryId))
              }
            >
              {repaymentSaving ? 'Čuvam…' : 'Sačuvaj otplatu'}
            </Button>
          </form>
        ) : null}
      </Sheet>
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Obrisati dug prema „${deleting?.creditor ?? ''}“?`}
        description="Možete obrisati samo dug na koji još ništa nije uplaćeno."
        danger
        confirmLabel="Obriši dug"
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await deleteDebt(deleting.id);
          } catch (caught) {
            setDeleting(null);
            setError(caught instanceof Error ? caught.message : 'Dug nije obrisan.');
            return;
          }
          setDeleting(null);
          setEditing(null);
          success('Dug je obrisan.');
        }}
      />
      <ConfirmDialog
        open={Boolean(deletingPayment)}
        onOpenChange={(open) => !open && setDeletingPayment(null)}
        title={`Obrisati uplatu od ${formatRsd(deletingPayment?.amount ?? 0)}?`}
        description={`Dug prema „${
          snapshot.debts.find((debt) => debt.id === deletingPayment?.debtId)?.creditor ?? ''
        }“ povećaće se za taj iznos. Stanja vaših računa ostaju ista.`}
        danger
        confirmLabel="Obriši uplatu"
        onConfirm={async () => {
          if (!deletingPayment) return;
          await deleteExternalDebtPayment(deletingPayment.id);
          // The debt is open again; the draft kept below must not bring the old status back.
          setEditing((current) => current && { ...current, status: 'open' });
          success('Uplata je obrisana.');
        }}
      />
    </SettingsLayout>
  );
};
