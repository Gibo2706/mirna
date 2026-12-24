import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FinanceSnapshot, PlannedEvent } from '@/domain/types';
import { calculateAccountBalances } from '@/domain/calculations';
import { ProtectedSpendingPreview } from '@/features/transactions/ProtectedSpendingPreview';
import { getProtectedSpendingImpacts } from '@/features/transactions/protectedSpending';
import { markPlannedEventPaid } from '@/db/commands';
import { formatDate, todayIso } from '@/lib/dates';
import { formatRsd, parseIntegerInput } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { Field, Input, Select } from '@/components/ui/Field';
import { Sheet } from '@/components/ui/Sheet';

export const EventPaymentSheet = ({
  event,
  snapshot,
  open,
  onOpenChange,
  onPaid,
}: {
  event: PlannedEvent | null;
  snapshot: FinanceSnapshot;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPaid: () => void;
}) => {
  const balances = useMemo(
    () => calculateAccountBalances(snapshot.accounts, snapshot.transactions),
    [snapshot.accounts, snapshot.transactions],
  );
  const activeAccounts = useMemo(
    () => snapshot.accounts.filter((account) => !account.archived),
    [snapshot.accounts],
  );
  const spendableAccounts = useMemo(
    () => activeAccounts.filter((account) => !account.protected),
    [activeAccounts],
  );
  const [paymentAccountId, setPaymentAccountId] = useState('');
  const [topUpFromAccountId, setTopUpFromAccountId] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayIso);
  const [amount, setAmount] = useState(0);
  const [amountEdited, setAmountEdited] = useState(false);
  const amountErrorId = useId();
  const [changingAccount, setChangingAccount] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const savingRef = useRef(false);

  useEffect(() => {
    if (!open || !event) return;
    const defaultSpendable =
      spendableAccounts.find(
        (account) => account.id === snapshot.settingsRecord.defaultAccountId,
      ) ?? spendableAccounts[0];
    setPaymentDate(todayIso());
    setAmount(event.plannedAmount);
    setAmountEdited(false);
    setPaymentAccountId(event.accountId);
    setTopUpFromAccountId(defaultSpendable?.id ?? '');
    setChangingAccount(false);
    setSaving(false);
    setError('');
    savingRef.current = false;
    // Refresh balances on sync without replacing the user's payment details.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, event?.id]);

  if (!event) return null;

  const paymentAccount = activeAccounts.find((account) => account.id === paymentAccountId);
  const available = paymentAccount ? balances[paymentAccount.id] : 0;
  const validAmount = amount > 0 && Number.isSafeInteger(amount);
  const showAmountError = amountEdited && amount <= 0;
  const shortfall = validAmount && paymentAccount ? Math.max(0, amount - available) : 0;
  const needsTopUp = Boolean(paymentAccount?.protected && shortfall > 0);
  const sourceAccount = spendableAccounts.find((account) => account.id === topUpFromAccountId);
  const canTopUp = sourceAccount && balances[sourceAccount.id] >= shortfall;
  const canPay =
    validAmount &&
    Boolean(paymentDate) &&
    Boolean(paymentAccount) &&
    (shortfall === 0 || (needsTopUp && canTopUp));

  const pay = async () => {
    if (!paymentAccount || !canPay || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      await markPlannedEventPaid({
        eventId: event.id,
        date: paymentDate,
        actualAmount: amount,
        paymentAccountId: paymentAccount.id,
        topUpFromAccountId: needsTopUp ? topUpFromAccountId : undefined,
      });
      onPaid();
      onOpenChange(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Događaj nije evidentiran.');
      setSaving(false);
      savingRef.current = false;
    }
  };

  const primaryLabel = needsTopUp
    ? `Dopuni iz ${sourceAccount?.name ?? 'izabranog računa'} i plati`
    : `Plati sa ${paymentAccount?.name ?? 'izabranog računa'}`;

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!savingRef.current) onOpenChange(nextOpen);
      }}
      title={`Platiti „${event.title}”?`}
      description={`${formatDate(event.date)} · ${formatRsd(event.plannedAmount)}`}
    >
      <div className="grid gap-4">
        <div className="grid gap-1.5">
          <Field label="Stvarni iznos (RSD)">
            <Input
              key={event.id}
              inputMode="numeric"
              aria-invalid={showAmountError}
              aria-describedby={showAmountError ? amountErrorId : undefined}
              value={amount || ''}
              // Input keeps invalid drafts locally and only forwards valid changes.
              onChangeCapture={(e) => {
                setAmount(parseIntegerInput(e.currentTarget.value));
                setAmountEdited(true);
                setError('');
              }}
            />
          </Field>
          {showAmountError && (
            <p id={amountErrorId} role="alert" className="text-xs text-danger">
              Unesite iznos veći od nule.
            </p>
          )}
          {validAmount && amount !== event.plannedAmount && (
            <p className="text-sm text-muted" role="status">
              Plaćate {formatRsd(Math.abs(amount - event.plannedAmount))}{' '}
              {amount > event.plannedAmount ? 'više' : 'manje'} od plana.
            </p>
          )}
        </div>
        <Field label="Datum plaćanja">
          <Input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
        </Field>
        {changingAccount || !paymentAccount ? (
          <Field
            label="Račun plaćanja"
            error={!paymentAccount ? 'Račun više nije dostupan. Izaberite drugi račun.' : undefined}
          >
            <Select
              value={paymentAccount?.id ?? ''}
              onChange={(changeEvent) => {
                setPaymentAccountId(changeEvent.target.value);
                setChangingAccount(true);
                setError('');
              }}
            >
              {!paymentAccount && <option value="">Izaberite račun</option>}
              {activeAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} · {formatRsd(balances[account.id] ?? 0)}
                  {account.protected ? ' · štednja' : ''}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        {paymentAccount && (
          <div
            className={`rounded-2xl p-4 ${shortfall > 0 ? 'bg-warning-soft' : 'bg-accent-soft'}`}
          >
            <p className="text-sm font-bold">
              Na računu {paymentAccount.name} imate {formatRsd(available)}.
            </p>
            {shortfall > 0 && (
              <p className="mt-2 text-sm text-warning">
                Za ovaj događaj nedostaje {formatRsd(shortfall)}.
              </p>
            )}
          </div>
        )}

        {needsTopUp ? (
          <Field
            label="Dopuni sa raspoloživog računa"
            error={
              !sourceAccount
                ? 'Izaberite račun za dopunu.'
                : !canTopUp
                  ? 'Na računu za dopunu nema dovoljno sredstava.'
                  : undefined
            }
            hint={`Pre plaćanja ćete preneti ${formatRsd(shortfall)} na račun za plaćanje.`}
          >
            <Select
              value={sourceAccount?.id ?? ''}
              onChange={(changeEvent) => {
                setTopUpFromAccountId(changeEvent.target.value);
                setError('');
              }}
            >
              <option value="">Izaberite račun</option>
              {spendableAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} · {formatRsd(Math.max(0, balances[account.id] ?? 0))}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        {shortfall > 0 && !paymentAccount?.protected ? (
          <p className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
            Raspoloživi račun nema dovoljno sredstava. Izaberite drugi račun ili otkažite.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
            {error}
          </p>
        ) : null}

        {validAmount && paymentAccount && (
          <ProtectedSpendingPreview
            impacts={getProtectedSpendingImpacts(
              snapshot,
              { type: 'expense', accountId: paymentAccountId, amount },
              { topUpAmount: needsTopUp ? shortfall : 0 },
            )}
          />
        )}
        <Button
          size="lg"
          className="w-full"
          disabled={!canPay || saving}
          onClick={() => void pay()}
        >
          {saving ? 'Knjižim…' : primaryLabel}
        </Button>
        {paymentAccount && (
          <Button
            variant="outline"
            className="w-full"
            disabled={saving}
            onClick={() => {
              setChangingAccount((value) => !value);
              setError('');
            }}
          >
            {changingAccount ? 'Zadrži izabrani račun' : 'Promeni račun'}
          </Button>
        )}
        <Button variant="ghost" className="w-full" onClick={() => onOpenChange(false)}>
          Otkaži
        </Button>
      </div>
    </Sheet>
  );
};
