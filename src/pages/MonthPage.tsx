import { useEffect, useRef, useState } from 'react';
import { addMonths, format, parseISO } from 'date-fns';
import { BarChart3, ChevronLeft, ChevronRight, CircleCheck, ReceiptText } from 'lucide-react';
import { Link } from 'react-router';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type {
  CommitmentOccurrence,
  FinanceSnapshot,
  PlannedEvent,
  PlannedIncomeOccurrence,
} from '@/domain/types';
import { calculateMonthlyFinancialSummary } from '@/domain/calculations';
import { getAllCommitmentOccurrences, getAllPlannedIncomeOccurrences } from '@/domain/recurrence';
import { currentMonthKey, formatDate, formatMonth, todayIso } from '@/lib/dates';
import { formatCompactRsd, formatRsd, parseIntegerInput } from '@/lib/format';
import { useCurrentDate } from '@/lib/useCurrentDate';
import { markPlannedIncomeReceived } from '@/db/commands';
import { Button } from '@/components/ui/Button';
import { Progress } from '@/components/ui/Progress';
import { TransactionSummary } from '@/features/transactions/TransactionSummary';
import { useToast } from '@/components/ToastProvider';
import { Field, Input, Select, Textarea } from '@/components/ui/Field';
import { Sheet } from '@/components/ui/Sheet';
import { CategoryInsightsSection } from '@/features/insights/CategoryInsightsSection';
import { CommitmentPaymentSheet } from '@/features/commitments/CommitmentPaymentSheet';
import { EventPaymentSheet } from '@/features/events/EventPaymentSheet';
import { MoneyValue } from '@/components/ui/MoneyValue';
import { StatusBadge } from '@/components/ui/StatusBadge';

export const MonthPage = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const currentDate = useCurrentDate();
  const liveCurrentMonth = currentMonthKey(currentDate);
  const [month, setMonth] = useState(liveCurrentMonth);
  const previousCurrentMonth = useRef(liveCurrentMonth);
  const { success } = useToast();
  const [actionError, setActionError] = useState('');
  const [payingCommitment, setPayingCommitment] = useState<CommitmentOccurrence | null>(null);
  const [payingEvent, setPayingEvent] = useState<PlannedEvent | null>(null);
  const [receivingIncome, setReceivingIncome] = useState<PlannedIncomeOccurrence | null>(null);
  const [receivedAmount, setReceivedAmount] = useState(0);
  const [receivedDate, setReceivedDate] = useState('');
  const [receivedAccountId, setReceivedAccountId] = useState('');
  const [receivedNote, setReceivedNote] = useState('');
  const [futureIncomeConfirmed, setFutureIncomeConfirmed] = useState(false);
  const [incomeSaving, setIncomeSaving] = useState(false);
  const incomeSavingRef = useRef(false);
  useEffect(() => {
    if (month === previousCurrentMonth.current) setMonth(liveCurrentMonth);
    previousCurrentMonth.current = liveCurrentMonth;
  }, [liveCurrentMonth, month]);
  const moveMonth = (offset: number) =>
    setMonth(format(addMonths(parseISO(`${month}-01`), offset), 'yyyy-MM'));
  const summary = calculateMonthlyFinancialSummary({
    month,
    accounts: snapshot.accounts,
    plannedIncomes: snapshot.plannedIncomes,
    commitments: snapshot.commitments,
    variableBudgets: snapshot.variableBudgets,
    goals: snapshot.goals,
    debts: snapshot.debts,
    debtPayments: snapshot.debtPayments,
    events: snapshot.plannedEvents,
    transactions: snapshot.transactions,
  });
  const receipts = new Map(snapshot.transactions.map((item) => [item.id, item]));
  const accountsById = new Map(snapshot.accounts.map((account) => [account.id, account]));
  // A plan may still name an archived account. Money can only arrive on an active one.
  const receivedAccount = accountsById.get(receivedAccountId);
  const activeReceivedAccountId =
    receivedAccount && !receivedAccount.archived ? receivedAccountId : '';
  const incomeOccurrences = getAllPlannedIncomeOccurrences(
    snapshot.plannedIncomes,
    month,
    snapshot.transactions,
  );
  const occurrences = getAllCommitmentOccurrences(
    snapshot.commitments,
    month,
    snapshot.transactions,
  );
  const budgets = summary.budgetRows;
  const events = snapshot.plannedEvents
    .filter((event) => event.date.startsWith(month))
    .sort((left, right) => left.date.localeCompare(right.date));
  const recent = snapshot.transactions
    .filter((transaction) => transaction.date.startsWith(month))
    .sort((left, right) => right.date.localeCompare(left.date));
  const unplannedTransactionIds = new Set(summary.unplanned.transactionIds);
  const unplannedTransactions = recent.filter((transaction) =>
    unplannedTransactionIds.has(transaction.id),
  );
  const monthRows = [
    { name: 'Prihod', ...summary.income },
    { name: 'Obaveze', ...summary.fixed },
    { name: 'Budžeti', ...summary.variable },
    { name: 'Događaji', ...summary.events },
    { name: 'Štednja', ...summary.savings },
    { name: 'Dugovi', ...summary.debt },
    { name: 'Van plana', planned: 0, actual: summary.unplanned.actual, remaining: 0 },
  ];
  const overdue =
    month === liveCurrentMonth
      ? [
          ...summary.priorUnpaid.occurrences.map((item) => ({
            key: 'bill-' + item.key,
            date: item.date,
            name: item.name,
            amount: item.amount,
            pay: () => setPayingCommitment(item),
          })),
          ...summary.priorUnpaid.events.map((item) => ({
            key: 'event-' + item.id,
            date: item.date,
            name: item.title,
            amount: item.plannedAmount,
            pay: () => setPayingEvent(item),
          })),
        ].sort((a, b) => a.date.localeCompare(b.date))
      : [];
  const hasPlan =
    incomeOccurrences.length > 0 ||
    occurrences.length > 0 ||
    budgets.length > 0 ||
    events.length > 0 ||
    summary.savings.planned > 0 ||
    summary.debt.planned > 0;

  const payOccurrence = (occurrence: CommitmentOccurrence) => setPayingCommitment(occurrence);

  const openReceiveIncome = (occurrence: (typeof incomeOccurrences)[number]) => {
    setActionError('');
    setReceivingIncome(occurrence);
    setReceivedAmount(occurrence.amount);
    setReceivedDate(occurrence.month < liveCurrentMonth ? occurrence.expectedDate : todayIso());
    setReceivedAccountId(occurrence.accountId);
    setReceivedNote('');
    setFutureIncomeConfirmed(false);
    setIncomeSaving(false);
    incomeSavingRef.current = false;
  };

  const receiveIncome = async () => {
    if (!receivingIncome || incomeSavingRef.current) return;
    incomeSavingRef.current = true;
    setIncomeSaving(true);
    setActionError('');
    try {
      await markPlannedIncomeReceived({
        plannedIncomeId: receivingIncome.plannedIncomeId,
        occurrenceKey: receivingIncome.key,
        month: receivingIncome.month,
        receivedDate,
        amount: receivedAmount,
        accountId: activeReceivedAccountId,
        notes: receivedNote,
      });
      setReceivingIncome(null);
      success('Prihod je evidentiran kao primljen.');
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Prihod nije evidentiran.');
      setIncomeSaving(false);
      incomeSavingRef.current = false;
    }
  };

  const payEvent = (eventId: string) => {
    setActionError('');
    const event = snapshot.plannedEvents.find((value) => value.id === eventId);
    if (!event) {
      setActionError('Planirani događaj više ne postoji.');
      return;
    }
    setPayingEvent(event);
  };

  return (
    <main className="screen">
      <header className="mobile-safe-top mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">Mesečni pregled</h1>
        <div className="flex items-center justify-between rounded-xl border bg-surface sm:w-64">
          <Button
            size="icon"
            variant="ghost"
            onClick={() => moveMonth(-1)}
            aria-label="Prethodni mesec"
          >
            <ChevronLeft size={19} />
          </Button>
          <label className="relative flex min-h-11 flex-1 items-center justify-center rounded-lg text-sm font-bold capitalize focus-within:outline-2 focus-within:outline-accent">
            {formatMonth(month)}
            <input
              className="absolute inset-0 h-full w-full min-w-0 cursor-pointer text-base opacity-0"
              type="month"
              value={month}
              onChange={(event) => {
                if (event.target.value) setMonth(event.target.value);
              }}
              aria-label="Izaberi mesec"
            />
          </label>
          <Button
            size="icon"
            variant="ghost"
            onClick={() => moveMonth(1)}
            aria-label="Sledeći mesec"
          >
            <ChevronRight size={19} />
          </Button>
        </div>
      </header>
      {actionError ? (
        <p role="alert" className="mb-4 rounded-xl bg-danger-soft p-3 text-sm text-danger">
          {actionError}
        </p>
      ) : null}
      {overdue.length > 0 && (
        <details className="mb-5 border-y">
          <summary className="flex min-h-12 cursor-pointer items-center justify-between gap-3 py-2 text-sm font-bold text-warning">
            <span>Neplaćeno iz ranijih meseci ({overdue.length})</span>
            <span className="money">{formatRsd(summary.priorUnpaid.total)}</span>
          </summary>
          <p className="pb-2 text-sm text-muted">
            Uračunato u iznos za trošenje. Svaka stavka ostaje u planu meseca u kojem je dospela.
          </p>
          <div className="divide-y">
            {overdue.map((item) => (
              <div key={item.key} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0 text-sm">
                  <p className="wrap-anywhere font-bold">{item.name}</p>
                  <p className="text-muted">
                    {formatDate(item.date)} · {formatRsd(item.amount)}
                  </p>
                </div>
                <Button size="sm" variant="secondary" onClick={item.pay}>
                  Zabeleži
                </Button>
              </div>
            ))}
          </div>
        </details>
      )}
      {!hasPlan && recent.length === 0 && !overdue.length ? (
        <div className="my-6">
          <p className="font-bold">Za ovaj mesec još nema plana ni transakcija.</p>
          <Link
            to="/more"
            className="mt-3 inline-flex min-h-11 items-center text-sm font-bold text-accent"
          >
            Postavi plan
          </Link>
        </div>
      ) : null}
      {hasPlan || recent.length ? (
        <section aria-label="Plan i stvarno stanje">
          <div className="overflow-x-auto">
            <table
              className="w-full text-right text-xs sm:text-sm"
              aria-label="Mesečni iznosi u RSD"
            >
              <thead className="border-b text-muted">
                <tr>
                  <th scope="col" className="py-3 text-left font-semibold">
                    Stavka
                  </th>
                  {['Plan', 'Stvarno', 'Preostalo'].map((label) => (
                    <th key={label} scope="col" className="w-[24%] pl-1 font-semibold">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y border-b">
                {monthRows.map(({ name, planned, actual, remaining }) => (
                  <tr key={name}>
                    <th scope="row" className="py-3 text-left font-semibold whitespace-nowrap">
                      {name}
                    </th>
                    <td className="money pl-1 text-muted">
                      {planned.toLocaleString('sr-Latn-RS')}
                    </td>
                    <td className="money bg-accent-soft/60 pl-1 font-extrabold">
                      {actual.toLocaleString('sr-Latn-RS')}
                    </td>
                    <td className="money pl-1">{remaining.toLocaleString('sr-Latn-RS')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs leading-5 text-muted">
            Svi iznosi su u RSD. Prenos u štednju se ne računa kao trošak.
          </p>
        </section>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_1fr] lg:gap-12">
        <section className="section-stack">
          {hasPlan || recent.length ? (
            <CategoryInsightsSection
              key={month}
              transactions={snapshot.transactions}
              categories={snapshot.categories}
              accounts={accountsById}
              month={month}
              today={format(currentDate, 'yyyy-MM-dd')}
            />
          ) : null}

          <section className="min-w-0">
            <div className="pb-3">
              <p className="text-sm font-semibold text-muted">Planirani prihod</p>
              <h2 className="mt-1 font-bold">
                {formatRsd(summary.income.actualPlanned)} primljeno ·{' '}
                {formatRsd(summary.income.remaining)} preostalo
              </h2>
            </div>
            <div className="divide-y border-t">
              {incomeOccurrences.map((occurrence) => (
                <div key={occurrence.key} className="flex items-center gap-3 py-3">
                  <span
                    className={`grid w-5 shrink-0 place-items-center ${
                      occurrence.receivedTransactionId
                        ? 'bg-accent-soft text-accent'
                        : 'bg-surface-2 text-muted'
                    }`}
                  >
                    {occurrence.receivedTransactionId ? (
                      <CircleCheck size={19} />
                    ) : (
                      <ReceiptText size={19} />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold">{occurrence.name}</p>
                    <p className="text-xs text-muted">
                      očekivano {formatDate(occurrence.expectedDate)} ·{' '}
                      {formatRsd(occurrence.amount)}
                    </p>
                  </div>
                  {occurrence.receivedTransactionId ? (
                    <span className="text-right text-xs font-bold text-accent">
                      Primljeno{' '}
                      {formatRsd(
                        receipts.get(occurrence.receivedTransactionId)?.amount ?? occurrence.amount,
                      )}
                      <span className="mt-0.5 block font-medium text-muted">
                        {formatDate(
                          receipts.get(occurrence.receivedTransactionId)?.date ??
                            occurrence.expectedDate,
                        )}
                      </span>
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => openReceiveIncome(occurrence)}
                    >
                      Primljeno
                    </Button>
                  )}
                </div>
              ))}
              {!incomeOccurrences.length ? (
                <p className="p-6 text-center text-sm text-muted">
                  Nema planiranih prihoda za ovaj mesec.
                </p>
              ) : null}
            </div>
          </section>

          {hasPlan || recent.length ? (
            <details className="min-w-0">
              <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold">
                <BarChart3 className="text-accent" size={20} />
                Uporedi plan i ostvarenje na grafikonu
              </summary>
              <div className="h-64 w-full" aria-label="Grafik plana i stvarnog">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={monthRows} margin={{ left: -18, right: 4 }}>
                    <CartesianGrid vertical={false} stroke="var(--border)" />
                    <XAxis
                      dataKey="name"
                      tick={{ fontSize: 11, fill: 'var(--muted)' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tickFormatter={formatCompactRsd}
                      tick={{ fontSize: 10, fill: 'var(--muted)' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      formatter={(value) => formatRsd(Number(value))}
                      contentStyle={{
                        borderRadius: 14,
                        borderColor: 'var(--border)',
                        background: 'var(--surface)',
                        color: 'var(--foreground)',
                      }}
                    />
                    <Bar dataKey="planned" name="Plan" fill="var(--border)" radius={[5, 5, 0, 0]} />
                    <Bar
                      dataKey="actual"
                      name="Stvarno"
                      fill="var(--accent)"
                      radius={[5, 5, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </details>
          ) : null}

          <section className="min-w-0">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3">
              <div>
                <p className="text-sm font-semibold text-muted">Troškovi van plana</p>
                <h2 className="money mt-1 text-lg font-extrabold">
                  {formatRsd(summary.unplanned.actual)}
                </h2>
                <p className="mt-1 text-xs text-muted">
                  Ovde su troškovi koje niste povezali s planom.
                </p>
              </div>
              {summary.expenseReconciliation.status !== 'OK' ? (
                <p role="alert" className="text-sm font-semibold text-warning">
                  Zbir troškova se ne poklapa. Proverite transakcije.
                </p>
              ) : null}
            </div>
            <div className="max-h-72 divide-y overflow-y-auto border-t">
              {unplannedTransactions.map((transaction) => (
                <div key={transaction.id} className="flex items-center gap-3 py-3 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{transaction.description}</p>
                    <p className="text-xs text-muted">
                      {formatDate(transaction.date)}
                      {transaction.notes ? ` · ${transaction.notes}` : ''}
                    </p>
                  </div>
                  <p className="money font-bold text-danger">−{formatRsd(transaction.amount)}</p>
                </div>
              ))}
              {!unplannedTransactions.length ? (
                <p className="p-5 text-center text-sm text-muted">
                  Nema troškova van plana u ovom mesecu.
                </p>
              ) : null}
            </div>
          </section>

          <section className="min-w-0">
            <div className="flex items-center justify-between gap-2 pb-3">
              <div>
                <p className="text-sm font-semibold text-muted">Fiksne obaveze</p>
                <h2 className="mt-1 font-bold">
                  {occurrences.filter((value) => value.paidTransactionId).length} /{' '}
                  {occurrences.length} plaćeno
                </h2>
              </div>
              <p className="money text-sm font-bold">
                {formatRsd(summary.fixed.remaining)} preostalo
              </p>
            </div>
            <div className="divide-y border-t">
              {occurrences.map((occurrence) => (
                <div key={occurrence.key} className="flex items-center gap-3 py-3">
                  <span
                    className={`grid w-5 shrink-0 place-items-center ${occurrence.paidTransactionId ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-muted'}`}
                  >
                    {occurrence.paidTransactionId ? (
                      <CircleCheck size={19} />
                    ) : (
                      <ReceiptText size={19} />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold">{occurrence.name}</p>
                    <p className="text-xs text-muted">
                      {formatDate(occurrence.date)} · {formatRsd(occurrence.amount)}
                    </p>
                  </div>
                  {!occurrence.paidTransactionId ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void payOccurrence(occurrence)}
                    >
                      Plaćeno
                    </Button>
                  ) : (
                    <span className="text-xs font-bold text-accent">Završeno</span>
                  )}
                </div>
              ))}
              {!occurrences.length ? (
                <p className="p-6 text-center text-sm text-muted">Nema obaveza za ovaj mesec.</p>
              ) : null}
            </div>
          </section>
        </section>

        <section className="section-stack">
          <section className="min-w-0">
            <div className="mb-4">
              <h2 className="text-lg font-bold">Budžeti po kategorijama</h2>
              <p className="mt-1 text-sm leading-6 text-muted">
                Koliko je ostalo od plana. Plaćene obaveze, događaji i dugovi se ovde ne računaju.
              </p>
            </div>
            <div className="grid gap-5">
              {budgets.map(({ budget, progress }) => (
                <div key={budget.id}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-bold">
                        {
                          snapshot.categories.find((category) => category.id === budget.categoryId)
                            ?.icon
                        }{' '}
                        {budget.name}
                      </p>
                      <p className="money mt-1 text-sm text-muted">
                        {formatRsd(progress.actual)} / {formatRsd(progress.plan)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p
                        className={`text-sm font-extrabold ${
                          progress.overBudget > 0 ? 'text-danger' : 'text-accent'
                        }`}
                      >
                        {progress.percentage}%
                      </p>
                      <p className="text-xs text-muted">
                        {progress.overBudget > 0
                          ? `${formatRsd(progress.overBudget)} preko`
                          : `${formatRsd(progress.remaining)} ostalo`}
                      </p>
                    </div>
                  </div>
                  <Progress
                    label={budget.name}
                    className="mt-2.5 h-1.5"
                    value={progress.percentage}
                    tone={
                      progress.percentage > 100
                        ? 'danger'
                        : progress.percentage > 85
                          ? 'warning'
                          : 'accent'
                    }
                  />
                </div>
              ))}
              {!budgets.length ? (
                <p className="text-sm text-muted">Još nema aktivnih promenljivih budžeta.</p>
              ) : null}
            </div>
          </section>

          <section className="min-w-0">
            <div className="pb-3">
              <h2 className="mt-1 font-bold">Planirani događaji</h2>
            </div>
            <div className="divide-y border-t">
              {events.map((event) => {
                const overdue = !event.paidTransactionId && event.date < todayIso();
                const amount =
                  receipts.get(event.paidTransactionId ?? '')?.amount ?? event.plannedAmount;
                return (
                  <div
                    key={event.id}
                    className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-start gap-3 py-3"
                    data-testid="month-planned-event-row"
                  >
                    <span
                      className={`grid w-5 shrink-0 place-items-center ${event.paidTransactionId ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-muted'}`}
                    >
                      {event.paidTransactionId ? <CircleCheck size={19} /> : '•'}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 break-words text-sm font-bold">{event.title}</p>
                      <p className="mt-1 text-xs text-muted">{formatDate(event.date)}</p>
                      {amount !== event.plannedAmount ? (
                        <p className="mt-1 text-xs text-muted">
                          Planirano {formatRsd(event.plannedAmount)}
                        </p>
                      ) : null}
                      <StatusBadge
                        className="mt-2"
                        tone={
                          event.paidTransactionId ? 'positive' : overdue ? 'warning' : 'neutral'
                        }
                      >
                        {event.paidTransactionId ? 'Plaćeno' : overdue ? 'Kasni' : 'Predstoji'}
                      </StatusBadge>
                    </div>
                    <div className="grid justify-items-end gap-2">
                      <MoneyValue value={amount} className="text-sm" />
                      {!event.paidTransactionId ? (
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() => void payEvent(event.id)}
                          aria-label={`Označi kao plaćeno: ${event.title}`}
                        >
                          <CircleCheck size={18} />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              {!events.length ? (
                <p className="p-6 text-center text-sm text-muted">Nema planiranih događaja.</p>
              ) : null}
            </div>
          </section>

          <section className="min-w-0">
            <h2 className="border-b pb-3 text-lg font-bold">Štednja i saldo plana</h2>
            <dl className="divide-y text-sm">
              {(
                [
                  ['Plan štednje', summary.savings.planned],
                  ['Prebačeno u štednju', summary.savings.actual],
                  ['Preostali doprinos', summary.savings.remaining],
                  ['Saldo plana', summary.plannedFreeCash],
                ] as const
              ).map(([label, amount]) => (
                <div className="flex flex-wrap justify-between gap-x-2 py-3" key={label}>
                  <dt>{label}</dt>
                  <dd className={`money font-bold ${amount < 0 ? 'text-danger' : ''}`}>
                    {formatRsd(amount)}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-xs leading-5 text-muted">
              Saldo plana je razlika između planiranih prihoda i svih planiranih izdvajanja.
            </p>
          </section>

          <section className="min-w-0">
            <div className="pb-3">
              <h2 className="mt-1 font-bold">Transakcije u mesecu</h2>
            </div>
            <div className="max-h-80 divide-y overflow-y-auto border-t">
              {recent.map((transaction) => (
                <div key={transaction.id} className="py-3">
                  <TransactionSummary transaction={transaction} accounts={accountsById} />
                </div>
              ))}
              {!recent.length ? (
                <p className="p-6 text-center text-sm text-muted">
                  Još nema transakcija u ovom mesecu.
                </p>
              ) : null}
            </div>
          </section>
        </section>
      </div>
      <Sheet
        open={Boolean(receivingIncome)}
        onOpenChange={(open) => {
          if (!open && !incomeSavingRef.current) setReceivingIncome(null);
        }}
        title={`Primljen prihod — ${receivingIncome?.name ?? ''}`}
        description="Plan ostaje vezan za svoj mesec, a stvarni priliv pripada datumu kada je novac zaista primljen."
      >
        {receivingIncome ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void receiveIncome();
            }}
          >
            <Field label="Iznos (RSD)">
              <Input
                inputMode="numeric"
                value={receivedAmount || ''}
                onChange={(event) => setReceivedAmount(parseIntegerInput(event.target.value))}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Datum prijema">
                <Input
                  type="date"
                  value={receivedDate}
                  onChange={(event) => setReceivedDate(event.target.value)}
                />
              </Field>
              <Field
                label="Račun"
                hint={
                  receivedAccount?.archived
                    ? `Račun „${receivedAccount.name}” iz plana je arhiviran. Izaberite gde je novac stigao.`
                    : undefined
                }
              >
                <Select
                  value={activeReceivedAccountId}
                  onChange={(event) => setReceivedAccountId(event.target.value)}
                >
                  {!activeReceivedAccountId ? <option value="">Izaberite račun</option> : null}
                  {snapshot.accounts
                    .filter((account) => !account.archived)
                    .map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                </Select>
              </Field>
            </div>
            <Field label="Beleška (opciono)">
              <Textarea
                value={receivedNote}
                onChange={(event) => setReceivedNote(event.target.value)}
              />
            </Field>
            {receivingIncome.month > liveCurrentMonth ? (
              <label className="flex min-h-12 items-start gap-3 rounded-xl bg-warning-soft p-3 text-sm">
                <input
                  className="mt-1"
                  type="checkbox"
                  checked={futureIncomeConfirmed}
                  onChange={(event) => setFutureIncomeConfirmed(event.target.checked)}
                />
                Potvrđujem da je budući planirani prihod već stvarno primljen na uneti datum.
              </label>
            ) : null}
            {actionError ? (
              <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
                {actionError}
              </p>
            ) : null}
            <Button
              type="submit"
              size="lg"
              disabled={
                incomeSaving ||
                receivedAmount <= 0 ||
                !receivedDate ||
                !activeReceivedAccountId ||
                (receivingIncome.month > liveCurrentMonth && !futureIncomeConfirmed)
              }
            >
              {incomeSaving ? 'Knjižim…' : 'Potvrdi prijem'}
            </Button>
          </form>
        ) : null}
      </Sheet>
      <CommitmentPaymentSheet
        occurrence={payingCommitment}
        snapshot={snapshot}
        open={Boolean(payingCommitment)}
        onOpenChange={(open) => !open && setPayingCommitment(null)}
        onPaid={() => success('Označeno kao plaćeno.')}
      />
      <EventPaymentSheet
        event={payingEvent}
        snapshot={snapshot}
        open={Boolean(payingEvent)}
        onOpenChange={(open) => !open && setPayingEvent(null)}
        onPaid={() => {
          setPayingEvent(null);
          success('Događaj je označen kao plaćen.');
        }}
      />
    </main>
  );
};
