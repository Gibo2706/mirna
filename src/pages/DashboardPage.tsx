import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronRight, Download, Info, Wallet } from 'lucide-react';
import { Link } from 'react-router';
import type { CommitmentOccurrence, FinanceSnapshot, PlannedEvent } from '@/domain/types';
import {
  calculateAccountBalances,
  calculateGoalProgress,
  calculateMonthlyFinancialSummary,
  calculateSafeToSpend,
  calculateSpendableBalance,
} from '@/domain/calculations';
import { getAllCommitmentOccurrences } from '@/domain/recurrence';
import { currentMonthKey, formatDate, formatMonth, todayIso } from '@/lib/dates';
import { formatRsd } from '@/lib/format';
import { useCurrentDate } from '@/lib/useCurrentDate';
import { updateSettings } from '@/db/commands';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Progress } from '@/components/ui/Progress';
import { Sheet } from '@/components/ui/Sheet';
import { isWithin30Days, shouldRemindBackup } from '@/features/export/backupReminder';
import { useOptionalSyncRuntime } from '@/features/sync/runtime/SyncRuntimeProvider';
import { TransactionSummary } from '@/features/transactions/TransactionSummary';
import { useToast } from '@/components/ToastProvider';
import { CommitmentPaymentSheet } from '@/features/commitments/CommitmentPaymentSheet';
import { EventPaymentSheet } from '@/features/events/EventPaymentSheet';
import { MoneyValue } from '@/components/ui/MoneyValue';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const SectionLink = ({ title, to, action }: { title: string; to: string; action: string }) => (
  <div className="flex items-center justify-between gap-2 border-b">
    <h2 className="text-lg font-extrabold tracking-tight">{title}</h2>
    <Link
      className="flex min-h-11 shrink-0 items-center gap-1 text-sm font-bold text-accent hover:underline"
      to={to}
    >
      {action} <ChevronRight size={16} />
    </Link>
  </div>
);

export const DashboardPage = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const now = useCurrentDate();
  const month = currentMonthKey(now);
  const sync = useOptionalSyncRuntime();
  const { success } = useToast();
  const [safeInfoOpen, setSafeInfoOpen] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [standalone, setStandalone] = useState(false);
  const [actionError, setActionError] = useState('');
  const [payingCommitment, setPayingCommitment] = useState<CommitmentOccurrence | null>(null);
  const [payingEvent, setPayingEvent] = useState<PlannedEvent | null>(null);
  const balances = useMemo(
    () => calculateAccountBalances(snapshot.accounts, snapshot.transactions),
    [snapshot.accounts, snapshot.transactions],
  );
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
  const occurrences = getAllCommitmentOccurrences(
    snapshot.commitments,
    month,
    snapshot.transactions,
  );
  const remainingFixed = summary.fixed.remainingSpendable;
  const budgetProgress = summary.budgetRows;
  const remainingVariable = summary.variable.remaining;
  const events = snapshot.plannedEvents
    .filter((event) => event.date.startsWith(month) && !event.paidTransactionId)
    .sort((left, right) => left.date.localeCompare(right.date));
  const upcomingEvents = summary.events.remainingSpendable;
  const remainingSavingsPlan = summary.savings.remaining;
  const spendableBalance = calculateSpendableBalance(snapshot.accounts, balances);
  const safeToSpend = calculateSafeToSpend({
    spendableBalance,
    remainingFixed,
    remainingVariable,
    upcomingEvents,
    remainingSavingsPlan,
    remainingDebtPlan: summary.debt.remaining,
    priorUnpaid: summary.priorUnpaid.remainingSpendable,
  });
  const reserved = spendableBalance - safeToSpend;
  const goals = snapshot.goals.filter((goal) => !goal.archived);
  const accountsById = new Map(snapshot.accounts.map((account) => [account.id, account]));
  const today = todayIso();
  const upcoming = [
    ...[...summary.priorUnpaid.occurrences, ...occurrences]
      .filter((occurrence) => !occurrence.paidTransactionId)
      .map((occurrence) => ({ kind: 'commitment' as const, ...occurrence })),
    ...[...summary.priorUnpaid.events, ...events].map((event) => ({
      kind: 'event' as const,
      key: event.id,
      name: event.title,
      amount: event.plannedAmount,
      date: event.date,
      eventId: event.id,
    })),
  ]
    .sort((left, right) => left.date.localeCompare(right.date))
    .slice(0, 4);
  const recentTransactions = [...snapshot.transactions]
    .sort(
      (left, right) =>
        right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt),
    )
    .slice(0, 5);
  const hasPlan =
    snapshot.plannedIncomes.some((value) => value.active) ||
    snapshot.commitments.some((value) => value.active) ||
    snapshot.variableBudgets.some((value) => value.active) ||
    snapshot.goals.some((value) => !value.archived) ||
    snapshot.debts.some((value) => value.status === 'open') ||
    snapshot.plannedEvents.some((value) => !value.paidTransactionId);
  const hasFinancialActivity = hasPlan || snapshot.transactions.length > 0;
  const setup = sync?.localStatus?.setup;
  // Transient states (loading, a running cycle, queued changes) must not toggle the row.
  const syncLoading = Boolean(sync && !sync.localStatus && !sync.loadError);
  const showBackupReminder =
    !syncLoading &&
    shouldRemindBackup({
      now,
      lastBackupAt: snapshot.settingsRecord.lastBackupAt,
      hasActivity: hasFinancialActivity || snapshot.debtPayments.length > 0,
      healthySync:
        setup?.vault.status === 'active' &&
        setup.metadata.bootstrapMode === 'complete' &&
        !setup.metadata.syncBlockReason &&
        !setup.metadata.lastErrorCode &&
        isWithin30Days(now, setup.metadata.lastSuccessfulSyncAt) &&
        sync?.localStatus?.pendingConflictCount === 0,
    });

  useEffect(() => {
    const displayMode = window.matchMedia('(display-mode: standalone)');
    const syncStandalone = () =>
      setStandalone(
        displayMode.matches ||
          Boolean((navigator as Navigator & { standalone?: boolean }).standalone),
      );
    syncStandalone();
    const listener = (event: Event) => {
      if (displayMode.matches) return;
      event.preventDefault();
      setInstallPrompt(event as InstallPromptEvent);
    };
    const installed = () => {
      setStandalone(true);
      setInstallPrompt(null);
    };
    displayMode.addEventListener('change', syncStandalone);
    window.addEventListener('beforeinstallprompt', listener);
    window.addEventListener('appinstalled', installed);
    return () => {
      displayMode.removeEventListener('change', syncStandalone);
      window.removeEventListener('beforeinstallprompt', listener);
      window.removeEventListener('appinstalled', installed);
    };
  }, []);

  const install = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') success('Mirna se instalira na uređaj.');
    setInstallPrompt(null);
    await updateSettings({
      installHintDismissed: true,
    });
  };

  const markPaid = (item: (typeof upcoming)[number]) => {
    setActionError('');
    try {
      if (item.kind === 'commitment') {
        setPayingCommitment(item);
        return;
      } else {
        const event = snapshot.plannedEvents.find((value) => value.id === item.eventId);
        if (!event) throw new Error('Planirani događaj više ne postoji.');
        setPayingEvent(event);
        return;
      }
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Stavka nije evidentirana.');
    }
  };

  return (
    <main className="screen">
      <header className="mobile-safe-top mb-4 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold tracking-tight first-letter:uppercase sm:text-3xl">
          {formatMonth(month)}
        </h1>
        <Link
          to="/more/accounts"
          className="flex min-h-11 items-center gap-2 text-sm font-bold text-accent hover:underline"
        >
          <Wallet size={18} /> Računi
        </Link>
      </header>
      {actionError ? (
        <p role="alert" className="mb-4 rounded-xl bg-danger-soft p-3 text-sm text-danger">
          {actionError}
        </p>
      ) : null}

      {snapshot.settingsRecord.seedReviewRecommended ? (
        <Card className="mb-5 flex items-start gap-3 border-warning bg-warning-soft">
          <AlertTriangle className="mt-0.5 shrink-0 text-warning" size={20} />
          <div className="flex-1">
            <p className="font-bold">Pregledajte podatke iz ranije verzije</p>
            <p className="mt-1 text-xs leading-5 text-muted">
              Stariji plan može sadržati stavke koje nova verzija može preciznije modelovati. Vaše
              vrednosti nisu automatski menjane.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Link
                to="/more/events"
                className="inline-flex min-h-11 items-center rounded-lg bg-surface-2 px-3 text-xs font-semibold"
              >
                Pregledaj događaje
              </Link>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void updateSettings({ seedReviewRecommended: false })}
              >
                Pregledano
              </Button>
            </div>
          </div>
        </Card>
      ) : null}

      <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[1.15fr_1fr] lg:gap-12">
        <div className="section-stack">
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => setSafeInfoOpen(true)}
            className={`grid w-full gap-4 rounded-card p-5 text-left text-white hover:brightness-105 sm:p-6 ${safeToSpend < 0 ? 'bg-(--shortfall)' : 'bg-(--balance)'}`}
          >
            <span className="flex items-center justify-between gap-2 text-sm font-semibold">
              {safeToSpend < 0 ? 'Nedostaje do kraja meseca' : 'Bezbedno za trošenje'}
              <Info size={18} aria-label="Kako se računa" />
            </span>
            <span className="money flex flex-wrap items-baseline gap-x-2 text-4xl leading-tight font-extrabold tracking-tight sm:text-5xl">
              <span className="wrap-anywhere">
                {Math.abs(safeToSpend).toLocaleString('sr-Latn-RS')}
              </span>
              <span className="text-lg font-semibold text-white/80">RSD</span>
            </span>
            <span className="grid gap-2 border-t border-white/25 pt-4 text-sm">
              <span className="flex flex-wrap justify-between gap-x-2">
                <span className="text-white/85">Raspoloživo</span>
                <span className="money font-bold">{formatRsd(spendableBalance)}</span>
              </span>
              <span className="flex flex-wrap justify-between gap-x-2">
                <span className="text-white/85">Preostala izdvajanja</span>
                <span className="money font-bold">
                  {reserved > 0 && '−'}
                  {formatRsd(reserved)}
                </span>
              </span>
            </span>
          </button>

          {showBackupReminder && (
            <Link
              to="/more/data"
              className="flex min-h-11 items-center justify-between gap-2 border-b text-sm text-muted"
            >
              Sačuvajte kopiju podataka
              <span className="flex shrink-0 items-center font-bold text-accent">
                Sačuvaj <ChevronRight size={16} aria-hidden="true" />
              </span>
            </Link>
          )}

          {!hasPlan && (
            <section>
              <h2 className="text-lg font-bold">Mesečni plan</h2>
              <p className="mt-1 text-sm leading-6 text-muted">
                Unesite obaveze i budžete da biste videli koliko vam ostaje do kraja meseca.
              </p>
              <Link
                to="/more"
                className="inline-flex min-h-11 items-center text-sm font-bold text-accent"
              >
                Postavi plan <ChevronRight size={16} />
              </Link>
            </section>
          )}

          {hasPlan && (
            <section>
              <SectionLink title="Za plaćanje" to="/month" action="Ceo mesec" />
              <div className="divide-y">
                {upcoming.map((item) => (
                  <div
                    key={`${item.kind}-${item.key}`}
                    className="flex items-center gap-2 py-3 sm:gap-4"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 wrap-anywhere text-sm font-bold">{item.name}</p>
                      <p
                        className={`mt-1 text-xs font-medium ${item.date < today ? 'text-warning' : 'text-muted'}`}
                      >
                        {item.date < today ? 'Kasni · ' : item.date === today ? 'Danas · ' : ''}
                        {formatDate(item.date)}
                      </p>
                    </div>
                    <MoneyValue value={item.amount} className="text-sm" />
                    <Button
                      size="sm"
                      variant="ghost"
                      className="px-2 text-sm font-bold text-accent"
                      onClick={() => markPaid(item)}
                      aria-label={`Označi kao plaćeno: ${item.name}`}
                    >
                      Zabeleži
                    </Button>
                  </div>
                ))}
                {summary.debt.remaining > 0 && (
                  <Link
                    to="/more/debts"
                    className="flex min-h-11 items-center gap-2 py-4 text-sm font-bold hover:bg-surface-2"
                  >
                    <span className="min-w-0 flex-1">Otplata dugova</span>
                    <MoneyValue value={summary.debt.remaining} className="text-sm" />
                    <ChevronRight size={16} className="shrink-0 text-accent" />
                  </Link>
                )}
              </div>
              {!upcoming.length && !summary.debt.remaining && (
                <p className="pt-3 text-sm text-muted">Nema neplaćenih stavki ovog meseca.</p>
              )}
            </section>
          )}

          <section>
            <SectionLink title="Poslednje transakcije" to="/more/transactions" action="Sve" />
            <div className="divide-y">
              {recentTransactions.map((transaction) => (
                <div key={transaction.id} className="py-3">
                  <TransactionSummary transaction={transaction} accounts={accountsById} />
                </div>
              ))}
            </div>
            {!recentTransactions.length && (
              <p className="pt-3 text-sm text-muted">Za prvi unos izaberite dugme +.</p>
            )}
          </section>
        </div>
        <div className="section-stack">
          {hasFinancialActivity && (
            <section>
              <SectionLink title="Ovog meseca" to="/month" action="Plan i ostvarenje" />
              <dl className="divide-y text-sm">
                {(
                  [
                    ['Primljeno', summary.income.actual],
                    ['Potrošeno', summary.actualExpenses],
                    ['Uplaćeno u štednju', summary.savings.actual],
                  ] as const
                ).map(([label, amount]) => (
                  <div key={label} className="flex flex-wrap justify-between gap-x-3 py-3">
                    <dt>{label}</dt>
                    <dd className="money font-bold">{formatRsd(amount)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          <section>
            <SectionLink
              title="Ciljevi"
              to="/goals"
              action={goals.length ? 'Svi ciljevi' : 'Dodaj cilj'}
            />
            {goals.length ? (
              <div className="grid divide-y">
                {goals.slice(0, 3).map((goal) => {
                  const progress = calculateGoalProgress(
                    goal,
                    balances[goal.linkedAccountId] ?? 0,
                    new Date(),
                  );
                  return (
                    <Link key={goal.id} to="/goals" className="min-w-0 py-3 hover:bg-surface-2">
                      <div className="flex items-center justify-between gap-2 text-sm">
                        <span className="wrap-anywhere font-bold">{goal.name}</span>
                        <span className="money font-bold text-accent">{progress.percentage}%</span>
                      </div>
                      <p className="money mt-1 text-xs text-muted">
                        {formatRsd(progress.current)} od {formatRsd(goal.targetAmount)}
                      </p>
                      <Progress
                        label={goal.name}
                        className="mt-2.5 h-1.5"
                        value={progress.percentage}
                      />
                    </Link>
                  );
                })}
              </div>
            ) : (
              <p className="pt-3 text-sm text-muted">Još nemate cilj štednje.</p>
            )}
          </section>
          {budgetProgress.length > 0 && (
            <section>
              <SectionLink title="Budžeti" to="/month" action="Svi budžeti" />
              <p className="money my-3 text-sm text-muted">
                Potrošeno{' '}
                <strong className="text-foreground">{formatRsd(summary.variable.actual)}</strong> od{' '}
                {formatRsd(summary.variable.planned)}
              </p>
              <div className="grid gap-4">
                {budgetProgress.slice(0, 3).map(({ budget, progress }) => (
                  <div key={budget.id}>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
                      <span className="wrap-anywhere font-semibold">{budget.name}</span>
                      <span
                        className={`money text-xs ${progress.overBudget > 0 ? 'text-danger' : 'text-muted'}`}
                      >
                        {formatRsd(progress.actual)} / {formatRsd(progress.plan)}
                      </span>
                    </div>
                    <Progress
                      label={budget.name}
                      className="mt-2 h-1.5"
                      value={progress.percentage}
                      tone={progress.overBudget > 0 ? 'danger' : 'accent'}
                    />
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {installPrompt && !standalone && !snapshot.settingsRecord.installHintDismissed ? (
        <Card className="mt-5 flex items-center gap-3 bg-accent-soft">
          <Download className="shrink-0 text-accent" />
          <div className="flex-1">
            <p className="text-sm font-bold">Dodajte Mirnu na početni ekran</p>
            <p className="text-xs text-muted">Brže otvaranje i pouzdan offline rad.</p>
          </div>
          <Button size="sm" onClick={() => void install()}>
            Instaliraj
          </Button>
        </Card>
      ) : null}

      <Sheet
        open={safeInfoOpen}
        onOpenChange={setSafeInfoOpen}
        title="Koliko ostaje do kraja meseca?"
        description="Raspoloživo stanje ne uključuje novac na zaštićenim računima."
      >
        <div className="grid gap-3">
          {[
            ['Raspoloživo', spendableBalance, false],
            ...(summary.priorUnpaid.total
              ? [['Iz ranijih meseci', summary.priorUnpaid.remainingSpendable, true]]
              : []),
            ['Fiksne obaveze', remainingFixed, true],
            ['Budžeti', remainingVariable, true],
            ['Događaji koje štednja ne pokriva', upcomingEvents, true],
            ['Još za štednju', remainingSavingsPlan, true],
            ['Za otplatu dugova', summary.debt.remaining, true],
          ].map(([label, value, negative]) => (
            <div
              key={String(label)}
              className="flex items-center justify-between gap-4 border-b py-3"
            >
              <span className="text-sm text-muted">{label}</span>
              <span className="money shrink-0 text-sm font-bold">
                {negative && Number(value) > 0 ? '−' : ''}
                {formatRsd(Number(value))}
              </span>
            </div>
          ))}
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 pt-2">
            <span className="font-bold">
              {safeToSpend < 0 ? 'Nedostaje' : 'Bezbedno za trošenje'}
            </span>
            <span className="money text-lg font-extrabold">{formatRsd(Math.abs(safeToSpend))}</span>
          </div>
          <p className="text-xs leading-5 text-muted">
            Oduzimamo samo ono što još treba platiti ili izdvojiti. Za obaveze i događaje iz štednje
            oduzimamo samo iznos koji štednja ne pokriva.
          </p>
        </div>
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
