import type {
  Account,
  Category,
  Debt,
  DebtPayment,
  FinanceData,
  FixedCommitment,
  LedgerTransaction,
  PlannedEvent,
  PlannedIncome,
  QuickAddPreset,
  SalaryScenario,
  SavingsGoal,
  VariableBudget,
} from '@/domain/types';
import {
  ConflictChoiceUnavailableError,
  losesOnlyItsLink,
  planConflictResolution,
  readCausalMetadata,
  remoteChanges,
  rivalSettlements,
  type PendingConflictGroup,
} from '@/db/sync/conflict-plan';
import {
  findEntity,
  withFinanceChanges,
  type FinanceEntityChange,
} from '@/db/sync/finance-entities';
import type { PendingConflictReview } from '@/db/sync/conflict-repository';
import { isCommitmentSettlement } from '@/db/sync/settlements';
import { formatDate, formatMonth } from '@/lib/dates';
import { formatRsd } from '@/lib/format';

type ConflictContext = Pick<PendingConflictReview, 'data' | 'created'>;

export interface ConflictSummary {
  readonly title: string;
  readonly cause: string;
  readonly local: readonly string[];
  readonly remote: readonly string[];
  readonly localEffect: string;
  readonly remoteEffect: string;
  readonly remoteAvailable: boolean;
}

const line = (...parts: Array<string | undefined>): string => parts.filter(Boolean).join(' · ');
const quoted = (notes: string | undefined): string | undefined =>
  notes ? `„${notes}”` : undefined;

const TRANSACTION_KIND = {
  expense: 'trošak',
  income: 'prihod',
  transfer: 'prenos',
  adjustment: 'ispravka stanja',
} as const satisfies Record<LedgerTransaction['type'], string>;

/** One readable line about a record; `data` supplies the names it refers to. */
export const describeRecord = (change: FinanceEntityChange, data: FinanceData): string => {
  if (!change.value) return 'Obrisano ili ne postoji';
  const categoryName = (id: string | undefined) =>
    data.categories.find((item) => item.id === id)?.name;
  const accountName = (id: string | undefined) =>
    data.accounts.find((item) => item.id === id)?.name ?? 'Nepoznat račun';
  const value: unknown = change.value;
  switch (change.entityType) {
    case 'transaction': {
      const item = value as LedgerTransaction;
      return line(
        item.description,
        `${TRANSACTION_KIND[item.type]} ${formatRsd(item.amount)}`,
        categoryName(item.categoryId),
        formatDate(item.date),
        item.toAccountId
          ? `${accountName(item.accountId)} → ${accountName(item.toAccountId)}`
          : accountName(item.accountId),
        quoted(item.notes),
      );
    }
    case 'planned-event': {
      const item = value as PlannedEvent;
      return line(
        `Događaj ${item.title}`,
        formatRsd(item.plannedAmount),
        formatDate(item.date),
        item.paidTransactionId ? 'plaćeno' : 'nije plaćeno',
        quoted(item.notes),
      );
    }
    case 'account': {
      const item = value as Account;
      return line(
        `Račun ${item.name}`,
        `početno stanje ${formatRsd(item.openingBalance)}`,
        item.archived ? 'arhiviran' : undefined,
      );
    }
    case 'category': {
      const item = value as Category;
      return line(
        `Kategorija ${item.name}`,
        item.kind === 'income' ? 'prihod' : 'rashod',
        item.archived ? 'arhivirana' : undefined,
      );
    }
    case 'planned-income': {
      const item = value as PlannedIncome;
      return line(
        `Planirani prihod ${item.name}`,
        formatRsd(item.amount),
        accountName(item.accountId),
        quoted(item.notes),
      );
    }
    case 'commitment': {
      const item = value as FixedCommitment;
      return line(
        `Obaveza ${item.name}`,
        formatRsd(item.amount),
        accountName(item.accountId),
        quoted(item.notes),
      );
    }
    case 'variable-budget': {
      const item = value as VariableBudget;
      return line(`Budžet ${item.name}`, formatRsd(item.defaultAmount));
    }
    case 'goal': {
      const item = value as SavingsGoal;
      return line(
        `Cilj ${item.name}`,
        formatRsd(item.targetAmount),
        item.usedAt ? 'iskorišćen' : undefined,
        quoted(item.notes),
      );
    }
    case 'debt': {
      const item = value as Debt;
      return line(
        `Dug ${item.creditor}`,
        formatRsd(item.originalAmount),
        item.status === 'paid' ? 'otplaćen' : 'otvoren',
        quoted(item.notes),
      );
    }
    case 'debt-payment': {
      const item = value as DebtPayment;
      const debt = data.debts.find((candidate) => candidate.id === item.debtId);
      return line(
        `Uplata duga ${debt?.creditor ?? ''}`.trim(),
        formatRsd(item.amount),
        formatDate(item.date),
        quoted(item.notes),
      );
    }
    case 'quick-add-preset': {
      const item = value as QuickAddPreset;
      return line(
        `Brzi unos ${item.name}`,
        item.amount === undefined ? undefined : formatRsd(item.amount),
      );
    }
    case 'salary-scenario': {
      const item = value as SalaryScenario;
      return line(`Scenario plate ${item.name}`, formatRsd(item.monthlyAmount));
    }
    case 'settings':
      return 'Podešavanja aplikacije';
  }
};

const occurrenceMonth = (transaction: LedgerTransaction | undefined): string | undefined => {
  const month = /:(\d{4}-\d{2})(?:-\d{2})?$/u.exec(transaction?.occurrenceKey ?? '')?.[1];
  return month ? formatMonth(month) : undefined;
};

const remoteChoiceIsAvailable = (
  { data, created }: ConflictContext,
  group: PendingConflictGroup,
): boolean => {
  try {
    planConflictResolution(data, group, 'remote', created);
    return true;
  } catch (error) {
    if (error instanceof ConflictChoiceUnavailableError) return false;
    throw error;
  }
};

const KEPT_AS_EXPENSE =
  'ostaje u knjizi kao običan trošak, bez veze sa obavezom. Ako je to isti novac, obrišite ga posle toga.';

export const summarizeConflict = (
  context: ConflictContext,
  group: PendingConflictGroup,
): ConflictSummary => {
  const { data, created } = context;
  const remote = remoteChanges(group);
  // Names of accounts or debts that so far exist only on the other device.
  const remoteData = withFinanceChanges(data, remote);
  const remoteAvailable = remoteChoiceIsAvailable(context, group);
  const rivals = rivalSettlements(data, remote);
  const asChange = (value: LedgerTransaction): FinanceEntityChange => ({
    entityType: 'transaction',
    entityId: value.id,
    value: value as unknown as NonNullable<FinanceEntityChange['value']>,
  });

  if (rivals.length > 0) {
    const settlement =
      rivals.find(
        (item) => item.type !== 'transfer' && (item.occurrenceKey || item.plannedEventId),
      ) ?? rivals[0];
    const income = settlement.type === 'income';
    const localStays = losesOnlyItsLink(settlement, data, created);
    const remoteIds = new Set(
      remote.flatMap((change) =>
        change.value && isCommitmentSettlement(change.value) ? [change.entityId] : [],
      ),
    );
    const remoteStays = planConflictResolution(data, group, 'local', created).some(
      (change) => remoteIds.has(change.entityId) && change.value,
    );
    return {
      title: [settlement.description, occurrenceMonth(settlement)].filter(Boolean).join(', '),
      cause: income
        ? 'Isti prihod je zabeležen na dva uređaja. U knjizi može da ostane samo jedan.'
        : localStays || remoteStays
          ? 'Ista obaveza je izmirena na dva uređaja. Samo jedan trošak može da ostane povezan sa njom.'
          : 'Ista uplata je zabeležena na dva uređaja. U knjizi može da ostane samo jedna.',
      local: rivals.map((item) => describeRecord(asChange(item), data)),
      remote: remote
        .filter((change) => change.entityType === 'transaction' && change.value)
        .map((change) => describeRecord(change, remoteData)),
      localEffect: remoteStays
        ? `Trošak sa drugog uređaja ${KEPT_AS_EXPENSE}`
        : 'Zapis sa drugog uređaja se uklanja sa svih uređaja.',
      remoteEffect: localStays
        ? `Trošak sa ovog uređaja ${KEPT_AS_EXPENSE}`
        : 'Zapis sa ovog uređaja se uklanja sa svih uređaja.',
      remoteAvailable,
    };
  }

  const rows = remote.map((change) => {
    const current: FinanceEntityChange = {
      ...change,
      value: findEntity(data, change.entityType, change.entityId) ?? null,
    };
    return {
      local: describeRecord(current, data),
      remote: describeRecord(change, remoteData),
      subject: change.value ? { change, data: remoteData } : { change: current, data },
    };
  });
  const paidDebts = new Set(
    remote.flatMap(({ entityType, value }) =>
      entityType === 'debt-payment' && value ? [(value as unknown as DebtPayment).debtId] : [],
    ),
  );
  const differing = rows.filter((row) => row.local !== row.remote);
  const shown = differing.length > 0 ? differing : rows;
  const [first] = shown;
  const integrity = group.conflicts.some(
    (conflict) => readCausalMetadata(conflict).cause === 'finance-integrity',
  );
  const localPayments = data.debtPayments.filter((payment) => paidDebts.has(payment.debtId));
  const overpaid = integrity && localPayments.length > 0;
  return {
    title: overpaid
      ? `Otplata duga, ${data.debts.find((debt) => paidDebts.has(debt.id))?.creditor ?? ''}`
      : describeRecord(first.subject.change, first.subject.data).split(' · ')[0],
    cause: overpaid
      ? 'Uplate sa oba uređaja zajedno su veće od preostalog duga.'
      : integrity
        ? 'Izmene sa dva uređaja ne mogu da važe zajedno.'
        : differing.length > 0
          ? 'Isti podatak je promenjen na dva uređaja.'
          : 'Isti podatak je promenjen na dva uređaja. Razlika je u detaljima koji ovde nisu prikazani.',
    local: overpaid
      ? localPayments.map((payment) =>
          describeRecord(
            {
              entityType: 'debt-payment',
              entityId: payment.id,
              value: payment as unknown as NonNullable<FinanceEntityChange['value']>,
            },
            data,
          ),
        )
      : shown.map((row) => row.local),
    remote: shown.map((row) => row.remote),
    localEffect: 'Izmene sa drugog uređaja se odbacuju na svim uređajima.',
    remoteEffect: 'Podaci na ovom uređaju se zamenjuju podacima sa drugog.',
    remoteAvailable,
  };
};
