import { useMemo, useState } from 'react';
import { CalendarRange, ChevronDown } from 'lucide-react';
import { Link } from 'react-router';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { FinanceSnapshot } from '@/domain/types';
import { calculateAccountBalances, calculateMonthlyActuals } from '@/domain/calculations';
import { calculateForecast } from '@/domain/forecast';
import { currentMonthKey, formatMonth } from '@/lib/dates';
import { formatCompactRsd, formatRsd } from '@/lib/format';
import { useCurrentDate } from '@/lib/useCurrentDate';
import { saveSalaryScenario, updateSettings } from '@/db/commands';
import { Field, Input, Select } from '@/components/ui/Field';
import { PageHeader } from '@/components/PageHeader';

export const ForecastPage = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const currentDate = useCurrentDate();
  const currentMonth = currentMonthKey(currentDate);
  const [scenarioId, setScenarioId] = useState(
    snapshot.settingsRecord.activeSalaryScenarioId ?? '',
  );
  const [expanded, setExpanded] = useState<string | null>(null);
  const [error, setError] = useState('');
  const scenario = snapshot.salaryScenarios.find((value) => value.id === scenarioId);
  const balances = useMemo(
    () => calculateAccountBalances(snapshot.accounts, snapshot.transactions),
    [snapshot.accounts, snapshot.transactions],
  );
  const forecast = calculateForecast({
    startMonth: currentMonth,
    months: 12,
    accounts: snapshot.accounts,
    accountBalances: balances,
    plannedIncomes: snapshot.plannedIncomes,
    scenario,
    commitments: snapshot.commitments,
    variableBudgets: snapshot.variableBudgets,
    plannedEvents: snapshot.plannedEvents,
    goals: snapshot.goals,
    debts: snapshot.debts,
    debtPayments: snapshot.debtPayments,
    transactions: snapshot.transactions,
  });
  const tightest = [...forecast].sort(
    (left, right) => left.monthlyPlanBalance - right.monthlyPlanBalance,
  )[0];
  const lowest = [...forecast].sort(
    (left, right) => left.projectedSpendableBalance - right.projectedSpendableBalance,
  )[0];
  const deposited = calculateMonthlyActuals(
    snapshot.transactions,
    snapshot.accounts,
    currentMonth,
  ).savingsContributions;
  const chartData = forecast.map((item) => ({
    ...item,
    label: formatMonth(item.month).slice(0, 3),
    outflow: item.priorUnpaid + item.plannedExpenses + item.savingsContributions,
  }));
  const hasPlan =
    snapshot.plannedIncomes.some((value) => value.active) ||
    snapshot.commitments.some((value) => value.active) ||
    snapshot.variableBudgets.some((value) => value.active) ||
    snapshot.plannedEvents.some((value) => !value.paidTransactionId) ||
    snapshot.goals.some((value) => !value.archived) ||
    snapshot.debts.some((value) => value.status === 'open');

  const updateScenarioStart = async (startMonth: string) => {
    if (!scenario) return;
    setError('');
    try {
      await saveSalaryScenario({ ...scenario, startMonth });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Početak scenarija nije sačuvan.');
    }
  };

  const selectScenario = async (nextScenarioId: string) => {
    const previous = scenarioId;
    setScenarioId(nextScenarioId);
    setError('');
    try {
      await updateSettings({
        activeSalaryScenarioId: nextScenarioId || undefined,
      });
    } catch (caught) {
      setScenarioId(previous);
      setError(caught instanceof Error ? caught.message : 'Scenario nije aktiviran.');
    }
  };

  if (!hasPlan) {
    return (
      <main className="screen">
        <PageHeader
          title="Prognoza"
          description="Šta vas čeka u narednih 12 meseci po trenutnom planu."
        />
        <section className="border-dashed py-10 text-center">
          <CalendarRange className="mx-auto text-muted" size={28} />
          <h2 className="mt-4 text-lg font-bold">Dodajte prvi plan za prognozu</h2>
          <p className="mt-2 text-sm leading-6 text-muted">
            Počnite od prihoda i redovnih troškova.
          </p>
          <Link
            to="/more"
            className="mt-5 inline-flex min-h-11 items-center rounded-xl bg-accent px-4 text-sm font-semibold text-white dark:text-background"
          >
            Postavi plan
          </Link>
        </section>
      </main>
    );
  }

  return (
    <main className="screen">
      <PageHeader title="Prognoza" />
      <section className="mb-6 grid items-end gap-3 sm:grid-cols-2 sm:gap-x-6">
        <Field label="Scenario plate">
          <Select value={scenarioId} onChange={(event) => void selectScenario(event.target.value)}>
            <option value="">Osnovni plan</option>
            {snapshot.salaryScenarios.map((value) => (
              <option key={value.id} value={value.id}>
                {value.name} — {formatRsd(value.monthlyAmount)}
              </option>
            ))}
          </Select>
        </Field>
        {scenario && (
          <Field label="Scenario važi od meseca">
            <Input
              type="month"
              value={scenario.startMonth}
              onChange={(event) => void updateScenarioStart(event.target.value)}
            />
          </Field>
        )}
        <p className="text-xs leading-5 text-muted sm:col-span-2">
          Izbor scenarija menja samo prognozu za narednih 12 meseci.
        </p>
      </section>
      {error ? (
        <p role="alert" className="mb-5 rounded-xl bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      ) : null}

      <dl className="grid gap-5 border-y py-5 sm:grid-cols-2">
        <div>
          <dt className="text-sm font-semibold text-muted">Najniže stanje na kraju meseca</dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span
              className={`money text-2xl font-extrabold ${lowest.projectedSpendableBalance < 0 ? 'text-danger' : ''}`}
            >
              {formatRsd(lowest.projectedSpendableBalance)}
            </span>
            <span className="text-sm capitalize">{formatMonth(lowest.month)}</span>
          </dd>
        </div>
        <div>
          <dt className="text-sm font-semibold text-muted">Najniži saldo plana</dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span
              className={`money text-2xl font-extrabold ${tightest.monthlyPlanBalance < 0 ? 'text-warning' : ''}`}
            >
              {formatRsd(tightest.monthlyPlanBalance)}
            </span>
            <span className="text-sm capitalize">{formatMonth(tightest.month)}</span>
          </dd>
        </div>
      </dl>

      <section className="mt-6">
        <h2 className="text-lg font-bold">Kretanje novca</h2>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-xs font-semibold text-muted">
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 bg-accent" />
            Očekivani prihod
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 bg-muted/70" />
            Planirani odlivi
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 bg-warning" />
            Stanje
          </span>
        </div>
        <div className="mt-4 h-56 w-full sm:h-72" aria-label="Grafik prognoze za 12 meseci">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chartData} margin={{ left: -4, right: 4, top: 8 }}>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey="label"
                interval={1}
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
              <Bar
                dataKey="plannedIncome"
                name="Očekivani prihod"
                fill="var(--accent)"
                radius={[5, 5, 0, 0]}
              />
              <Bar
                dataKey="outflow"
                name="Planirani odlivi"
                fill="var(--muted)"
                fillOpacity={0.7}
                radius={[5, 5, 0, 0]}
              />
              <Line
                type="monotone"
                dataKey="projectedSpendableBalance"
                name="Raspoloživo stanje"
                stroke="var(--warning)"
                strokeWidth={3}
                dot={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="mt-5">
        <h2 className="mb-3 text-lg font-bold">Mesec po mesec</h2>
        <section className="divide-y p-0">
          {forecast.map((item) => {
            const isExpanded = expanded === item.month;
            const shortfallTotal = Object.values(item.goalShortfalls).reduce(
              (sum, value) => sum + value,
              0,
            );
            return (
              <button
                key={item.month}
                className="w-full py-4 text-left hover:bg-surface-2"
                onClick={() => setExpanded(isExpanded ? null : item.month)}
                aria-expanded={isExpanded}
              >
                <div className="flex items-center gap-3">
                  <span
                    className={`size-2.5 shrink-0 rounded-full ${item.status === 'negative' ? 'bg-danger' : item.status === 'tight' ? 'bg-warning' : 'bg-accent'}`}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="font-bold capitalize">{formatMonth(item.month)}</p>
                    <p className="money text-xs text-muted">
                      {item.month === currentMonth ? 'Saldo do kraja meseca' : 'Saldo plana'}{' '}
                      {formatRsd(item.monthlyPlanBalance)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p
                      className={`money text-sm font-extrabold ${item.projectedSpendableBalance < 0 ? 'text-danger' : ''}`}
                    >
                      {formatRsd(item.projectedSpendableBalance)}
                    </p>
                    <p className="text-xs text-muted">
                      {item.status === 'negative'
                        ? 'Nedostaje novac'
                        : item.status === 'tight'
                          ? 'Malo prostora'
                          : 'na kraju meseca'}
                    </p>
                  </div>
                  <ChevronDown
                    size={18}
                    className={`text-muted transition ${isExpanded ? 'rotate-180' : ''}`}
                  />
                </div>
                {isExpanded ? (
                  <div className="mt-4 grid grid-cols-2 gap-2 border-b py-3 text-xs sm:grid-cols-4">
                    {item.month === currentMonth && (
                      <p className="col-span-2 text-sm leading-6 sm:col-span-4">
                        Primljeno <strong className="money">{formatRsd(item.actualIncome)}</strong>
                        {' · '}Uplaćeno u štednju{' '}
                        <strong className="money">{formatRsd(deposited)}</strong>
                        <span className="mt-1 block text-muted">
                          Prognoza računa samo preostale uplate i isplate.
                        </span>
                      </p>
                    )}
                    {[
                      [
                        item.month === currentMonth ? 'Očekivani prihod' : 'Prihod meseca',
                        item.plannedIncome,
                      ],
                      ...(item.priorUnpaid > 0 ? [['Iz ranijih meseci', item.priorUnpaid]] : []),
                      ['Fiksno', item.fixedCommitments],
                      ['Promenljivo', item.variableBudgets],
                      ['Događaji', item.plannedEvents],
                      [
                        item.month === currentMonth ? 'Još za štednju' : 'Štednja',
                        item.savingsContributions,
                      ],
                      ['Dugovi', item.debtRepayments],
                      ['Zaštićeno stanje', item.projectedProtectedBalance],
                      ['Ukupan keš', item.projectedTotalCash],
                    ].map(([label, value]) => (
                      <div key={String(label)}>
                        <p className="text-muted">{label}</p>
                        <p className="money mt-1 font-bold">{formatRsd(Number(value))}</p>
                      </div>
                    ))}
                    {shortfallTotal > 0 ? (
                      <p className="col-span-2 rounded-lg bg-warning-soft p-2 text-warning sm:col-span-4">
                        Projektovani manjak ciljeva do roka: {formatRsd(shortfallTotal)}. Plan nije
                        automatski povećan.
                      </p>
                    ) : null}
                    {item.eventFunding.map((funding) => {
                      const account = snapshot.accounts.find(
                        (value) => value.id === funding.accountId,
                      );
                      return (
                        <p
                          key={funding.eventId}
                          className={`col-span-2 rounded-lg p-2 sm:col-span-4 ${
                            funding.status === 'fully-funded'
                              ? 'bg-accent-soft text-accent'
                              : 'bg-warning-soft text-warning'
                          }`}
                        >
                          {funding.title} · {account?.name ?? funding.accountId}:{' '}
                          {funding.status === 'fully-funded'
                            ? `u potpunosti pokriveno (${formatRsd(funding.plannedAmount)})`
                            : `${funding.status === 'partially-funded' ? 'delimično pokriveno' : 'nije pokriveno'} · manjak izvora ${formatRsd(funding.fundingGap)}`}
                        </p>
                      );
                    })}
                  </div>
                ) : null}
              </button>
            );
          })}
        </section>
      </section>
    </main>
  );
};
