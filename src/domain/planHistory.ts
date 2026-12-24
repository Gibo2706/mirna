import { addMonths, differenceInCalendarDays, format, parseISO } from 'date-fns';
import { getPriorUnpaid, isCommitmentPayment, isPlannedIncomeReceipt } from './recurrence';
import type {
  Account,
  CommitmentFrequency,
  FinanceData,
  FixedCommitment,
  LedgerTransaction,
  MonthKey,
  PlannedEvent,
  PlannedIncome,
  SavingsGoal,
} from './types';

interface RecurringPlan {
  name: string;
  frequency: CommitmentFrequency;
  startDate: string;
}

/**
 * Monthly and yearly entries are matched by period, so their dates may move.
 * A new frequency or weekly weekday has no such match and would reopen them.
 */
const assertRecurrenceKeepsHistory = (
  previous: RecurringPlan,
  next: RecurringPlan,
  settled: LedgerTransaction[],
): void => {
  if (settled.length === 0) return;
  const breaks =
    previous.frequency !== next.frequency ||
    (next.frequency === 'weekly' &&
      differenceInCalendarDays(parseISO(next.startDate), parseISO(previous.startDate)) % 7 !== 0);
  if (breaks) {
    throw new Error(
      `Plan „${previous.name}” već ima evidentirane stavke, pa učestalost i dan u nedelji ne mogu da se menjaju. Upišite kraj ovog plana i dodajte novi.`,
    );
  }
};

export const assertCommitmentKeepsHistory = (
  previous: FixedCommitment,
  next: FixedCommitment,
  transactions: LedgerTransaction[],
): void =>
  assertRecurrenceKeepsHistory(
    previous,
    next,
    transactions.filter((transaction) => isCommitmentPayment(transaction, previous.id)),
  );

export const assertPlannedIncomeKeepsHistory = (
  previous: PlannedIncome,
  next: PlannedIncome,
  transactions: LedgerTransaction[],
): void =>
  assertRecurrenceKeepsHistory(
    previous,
    next,
    transactions.filter((transaction) => isPlannedIncomeReceipt(transaction, previous.id)),
  );

export function assertGoalKeepsAccount(
  previous: SavingsGoal,
  next: SavingsGoal,
  transactions: LedgerTransaction[],
): void {
  if (
    previous.linkedAccountId !== next.linkedAccountId &&
    transactions.some(
      (transaction) =>
        transaction.accountId === previous.linkedAccountId ||
        transaction.toAccountId === previous.linkedAccountId,
    )
  ) {
    throw new Error(
      'Cilj sa istorijom zadržava svoj štedni račun. Dodajte novi cilj za drugi račun.',
    );
  }
}

type AccountPlans = Pick<
  FinanceData,
  'goals' | 'commitments' | 'plannedIncomes' | 'plannedEvents' | 'transactions'
>;

/** Which account a plan needs, and whether money is still expected to move there. */
export interface PlanAccountUse {
  accountId: string;
  open: boolean;
}

export const goalAccountUse = (goal: SavingsGoal): PlanAccountUse => ({
  accountId: goal.linkedAccountId,
  open: !goal.archived && !goal.usedAt,
});

const hasOpenPayments = (
  commitment: FixedCommitment,
  transactions: LedgerTransaction[],
): boolean => {
  if (!commitment.active) return false;
  if (!commitment.endDate) return true;
  const afterEnd = format(addMonths(parseISO(commitment.endDate), 1), 'yyyy-MM');
  return getPriorUnpaid([commitment], [], afterEnd, transactions).occurrences.length > 0;
};

export const commitmentAccountUse = (
  commitment: FixedCommitment,
  transactions: LedgerTransaction[],
): PlanAccountUse => ({
  accountId: commitment.accountId,
  open: hasOpenPayments(commitment, transactions),
});

export const plannedIncomeAccountUse = (
  income: PlannedIncome,
  currentMonth: MonthKey,
): PlanAccountUse => ({
  accountId: income.accountId,
  open: income.active && (!income.endDate || income.endDate >= `${currentMonth}-01`),
});

export const eventAccountUse = (event: PlannedEvent): PlanAccountUse => ({
  accountId: event.accountId,
  open: !event.paidTransactionId,
});

/** An open plan may stay on an account archived earlier, but may not start or resume there. */
export function assertPlanAccountActive(
  account: Account,
  previous: PlanAccountUse | undefined,
  next: PlanAccountUse,
): void {
  if (!account.archived || !next.open) return;
  if (previous?.open && previous.accountId === next.accountId) return;
  throw new Error(
    `Račun „${account.name}” je arhiviran. Izaberite aktivan račun ili prvo vratite ovaj iz arhive.`,
  );
}

/** Removing a payment may not reopen a finished plan on an account archived since. */
export function assertPlanCanReopen(
  account: Account | undefined,
  planLabel: string,
  previous: PlanAccountUse,
  next: PlanAccountUse,
): void {
  if (!account?.archived || previous.open || !next.open) return;
  throw new Error(
    `Račun „${account.name}” je arhiviran, a uklanjanjem plaćanja ponovo se otvara ${planLabel}. Prvo vratite račun iz arhive.`,
  );
}

/** Archived accounts leave the spendable total, so nothing still planned may depend on one. */
export function assertAccountCanBeArchived(
  account: Account,
  plans: AccountPlans,
  currentMonth: MonthKey,
): void {
  const uses = (use: PlanAccountUse) => use.open && use.accountId === account.id;
  const users = [
    ...plans.goals
      .filter((goal) => uses(goalAccountUse(goal)))
      .map((goal) => `cilj „${goal.name}”`),
    ...plans.commitments
      .filter((commitment) => uses(commitmentAccountUse(commitment, plans.transactions)))
      .map((commitment) => `obaveza „${commitment.name}”`),
    ...plans.plannedIncomes
      .filter((income) => uses(plannedIncomeAccountUse(income, currentMonth)))
      .map((income) => `planirani prihod „${income.name}”`),
    ...plans.plannedEvents
      .filter((event) => uses(eventAccountUse(event)))
      .map((event) => `događaj „${event.title}”`),
  ];
  if (users.length > 0) {
    throw new Error(
      `Račun „${account.name}” ne može da se arhivira dok ga koriste aktivni planovi: ${users.join(', ')}. Prvo izaberite drugi račun za te planove ili ih završite.`,
    );
  }
}

/** The history rules of the save commands, applied to a whole set of planning edits. */
export function assertPlanningEditsKeepHistory(
  previous: FinanceData,
  next: FinanceData,
  currentMonth: MonthKey,
): void {
  const forEachEdit = <T extends { id: string }>(
    before: T[],
    after: T[],
    check: (previousValue: T, nextValue: T) => void,
  ) => {
    const byId = new Map(before.map((value) => [value.id, value]));
    for (const value of after) {
      const previousValue = byId.get(value.id);
      if (previousValue) check(previousValue, value);
    }
  };
  forEachEdit(previous.commitments, next.commitments, (before, after) =>
    assertCommitmentKeepsHistory(before, after, next.transactions),
  );
  forEachEdit(previous.plannedIncomes, next.plannedIncomes, (before, after) =>
    assertPlannedIncomeKeepsHistory(before, after, next.transactions),
  );
  forEachEdit(previous.goals, next.goals, (before, after) =>
    assertGoalKeepsAccount(before, after, next.transactions),
  );
  // Accounts archived by these same edits get the message that names every user.
  forEachEdit(previous.accounts, next.accounts, (before, after) => {
    if (!before.archived && after.archived) {
      assertAccountCanBeArchived(after, next, currentMonth);
    }
  });
  const accounts = new Map(next.accounts.map((account) => [account.id, account]));
  const checkAccounts = <T extends { id: string }>(
    before: T[],
    after: T[],
    accountUse: (value: T) => PlanAccountUse,
  ) => {
    const byId = new Map(before.map((value) => [value.id, value]));
    for (const value of after) {
      const nextUse = accountUse(value);
      const account = accounts.get(nextUse.accountId);
      const previousValue = byId.get(value.id);
      if (account) {
        assertPlanAccountActive(account, previousValue && accountUse(previousValue), nextUse);
      }
    }
  };
  checkAccounts(previous.goals, next.goals, goalAccountUse);
  checkAccounts(previous.commitments, next.commitments, (value) =>
    commitmentAccountUse(value, next.transactions),
  );
  checkAccounts(previous.plannedIncomes, next.plannedIncomes, (value) =>
    plannedIncomeAccountUse(value, currentMonth),
  );
  checkAccounts(previous.plannedEvents, next.plannedEvents, eventAccountUse);
}
