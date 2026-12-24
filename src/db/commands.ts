import { calculateAccountBalances, calculateDebtProgress } from '@/domain/calculations';
import {
  getCommitmentOccurrences,
  getPlannedIncomeOccurrences,
  isCommitmentPayment,
  isPlannedIncomeReceipt,
  settledPeriod,
} from '@/domain/recurrence';
import { canLinkCommitmentExpense, commitmentFundingKey } from '@/domain/payments';
import { isGoalCompletionEvent } from '@/domain/goals';
import { canonicalizeJson } from '@/domain/sync/canonical';
import {
  assertAccountCanBeArchived,
  assertCommitmentKeepsHistory,
  assertGoalKeepsAccount,
  assertPlanAccountActive,
  assertPlanCanReopen,
  assertPlannedIncomeKeepsHistory,
  commitmentAccountUse,
  eventAccountUse,
  goalAccountUse,
  plannedIncomeAccountUse,
} from '@/domain/planHistory';
import {
  accountSchema,
  categorySchema,
  commitmentSchema,
  debtPaymentSchema,
  debtSchema,
  goalSchema,
  plannedEventSchema,
  plannedIncomeSchema,
  presetSchema,
  salaryScenarioSchema,
  syncedAppSettingsSchema,
  transactionSchema,
  variableBudgetSchema,
} from '@/domain/schemas';
import type {
  Account,
  AppSettings,
  Category,
  Debt,
  DebtPayment,
  FixedCommitment,
  LedgerTransaction,
  PlannedEvent,
  PlannedIncome,
  QuickAddPreset,
  SalaryScenario,
  SavingsGoal,
  VariableBudget,
} from '@/domain/types';
import { parseReadable } from '@/domain/validation';
import { currentMonthKey, formatDate } from '@/lib/dates';
import { formatRsd } from '@/lib/format';
import { createId } from '@/lib/id';
import { db, financeTables } from './database';
import {
  auditedFinanceTransaction,
  normalizeSyncJsonValue,
  type SyncMutationAudit,
} from './sync/mutation-audit';

const nowIso = (): string => new Date().toISOString();

const requireAccount = async (accountId: string): Promise<Account> => {
  const account = await db.accounts.get(accountId);
  if (!account) throw new Error('Račun ne postoji.');
  return account;
};

const requireCategory = async (categoryId: string, kind: Category['kind']): Promise<Category> => {
  const category = await db.categories.get(categoryId);
  if (!category) throw new Error('Kategorija ne postoji.');
  if (category.kind !== kind) {
    throw new Error(
      kind === 'income'
        ? 'Planirani prihod mora koristiti prihodnu kategoriju.'
        : 'Trošak mora koristiti rashodnu kategoriju.',
    );
  }
  return category;
};

const eventFundingOccurrenceKey = (eventId: string): string => `event-funding:${eventId}`;

const requireAvailableFunds = async (
  accountId: string,
  amount: number,
  message = 'Nema dovoljno sredstava na izabranom računu.',
): Promise<void> => {
  const [account, accounts, transactions] = await Promise.all([
    requireAccount(accountId),
    db.accounts.toArray(),
    db.transactions.toArray(),
  ]);
  const balance =
    calculateAccountBalances(accounts, transactions)[account.id] ?? account.openingBalance;
  if (balance < amount) throw new Error(message);
};

export async function saveAccount(account: Account): Promise<void> {
  parseReadable(accountSchema, account);
  if (account.openingBalance < 0) {
    throw new Error(
      'Početno stanje ne može biti negativno jer Mirna ne modeluje dozvoljeni minus.',
    );
  }
  const tables = [
    db.accounts,
    db.transactions,
    db.goals,
    db.commitments,
    db.plannedIncomes,
    db.plannedEvents,
  ];
  await auditedFinanceTransaction(tables, async (audit) => {
    const previous = await db.accounts.get(account.id);
    const transactions = await db.transactions.toArray();
    if (
      previous &&
      previous.protected !== account.protected &&
      (transactions.some(
        (item) => item.accountId === account.id || item.toAccountId === account.id,
      ) ||
        (await db.goals.where('linkedAccountId').equals(account.id).count()))
    ) {
      throw new Error(
        'Račun sa istorijom ili ciljem ne može menjati namenu štednje. Dodajte novi račun.',
      );
    }
    const balanceOf = (value: Account) =>
      calculateAccountBalances([value], transactions)[value.id] ?? 0;
    const balance = balanceOf(account);
    // A synced device can already hold a negative balance; its other details stay editable.
    if (balance < 0 && !(previous && balance >= balanceOf(previous))) {
      throw new Error('Početno stanje bi spustilo trenutno stanje računa ispod nule.');
    }
    if (previous && !previous.archived && account.archived) {
      const [goals, commitments, plannedIncomes, plannedEvents] = await Promise.all([
        db.goals.toArray(),
        db.commitments.toArray(),
        db.plannedIncomes.toArray(),
        db.plannedEvents.toArray(),
      ]);
      assertAccountCanBeArchived(
        account,
        { goals, commitments, plannedIncomes, plannedEvents, transactions },
        currentMonthKey(),
      );
    }
    await db.accounts.put(account);
    await audit.upsert('account', previous, account);
  });
}

export async function deleteAccount(accountId: string): Promise<void> {
  const tables = [
    db.accounts,
    db.settings,
    db.transactions,
    db.commitments,
    db.goals,
    db.plannedEvents,
    db.plannedIncomes,
    db.presets,
  ];
  await auditedFinanceTransaction(tables, async (audit) => {
    const settings = await db.settings.get('settings');
    const references = await Promise.all([
      db.transactions
        .filter(
          (transaction) =>
            transaction.accountId === accountId || transaction.toAccountId === accountId,
        )
        .count(),
      db.commitments.where('accountId').equals(accountId).count(),
      db.goals.where('linkedAccountId').equals(accountId).count(),
      db.plannedEvents.where('accountId').equals(accountId).count(),
      db.plannedIncomes.where('accountId').equals(accountId).count(),
      db.presets.filter((preset) => preset.defaultAccountId === accountId).count(),
    ]);
    if (references.some((count) => count > 0) || settings?.defaultAccountId === accountId) {
      throw new Error(
        'Račun ima povezane podatke i ne može biti obrisan. Arhivirajte ga umesto toga.',
      );
    }
    const previous = await db.accounts.get(accountId);
    await db.accounts.delete(accountId);
    await audit.delete('account', previous);
  });
}

const categoryReferenceTables = () => [
  db.transactions,
  db.commitments,
  db.variableBudgets,
  db.plannedEvents,
  db.plannedIncomes,
  db.presets,
];

const isCategoryUsed = async (categoryId: string): Promise<boolean> => {
  const references = await Promise.all([
    db.transactions.where('categoryId').equals(categoryId).count(),
    db.commitments.where('categoryId').equals(categoryId).count(),
    db.variableBudgets.where('categoryId').equals(categoryId).count(),
    db.plannedEvents.where('categoryId').equals(categoryId).count(),
    db.plannedIncomes.where('categoryId').equals(categoryId).count(),
    db.presets.filter((preset) => preset.categoryId === categoryId).count(),
  ]);
  return references.some((count) => count > 0);
};

export async function saveCategory(category: Category): Promise<void> {
  parseReadable(categorySchema, category);
  await auditedFinanceTransaction([db.categories, ...categoryReferenceTables()], async (audit) => {
    const previous = await db.categories.get(category.id);
    if (previous && previous.kind !== category.kind && (await isCategoryUsed(category.id))) {
      throw new Error(
        'Kategorija koja se koristi ne može promeniti tip. Dodajte novu kategoriju drugog tipa.',
      );
    }
    await db.categories.put(category);
    await audit.upsert('category', previous, category);
  });
}

export async function deleteCategory(categoryId: string): Promise<void> {
  await auditedFinanceTransaction([db.categories, ...categoryReferenceTables()], async (audit) => {
    if (await isCategoryUsed(categoryId)) {
      throw new Error('Kategorija se koristi i ne može biti obrisana. Arhivirajte je umesto toga.');
    }
    const previous = await db.categories.get(categoryId);
    await db.categories.delete(categoryId);
    await audit.delete('category', previous);
  });
}

const sameRecord = (left: unknown, right: unknown): boolean =>
  canonicalizeJson(normalizeSyncJsonValue(left ?? null)) ===
  canonicalizeJson(normalizeSyncJsonValue(right ?? null));

/** Sync or another tab may change a record while its details or a confirmation are open. */
const assertStillReviewed = (
  current: LedgerTransaction | undefined,
  reviewed: LedgerTransaction | undefined,
): void => {
  if (reviewed && !sameRecord(current, reviewed)) {
    throw new Error('Transakcija je u međuvremenu promenjena. Pregledajte je ponovo.');
  }
};

/** Pass the record the person saw as `reviewed` to refuse overwriting a newer version of it. */
export async function saveTransaction(
  transaction: LedgerTransaction,
  reviewed?: LedgerTransaction,
): Promise<void> {
  parseReadable(transactionSchema, transaction);
  if (transaction.source !== 'manual' && transaction.source !== 'quick-add') {
    throw new Error('Povezane transakcije menjajte kroz odgovarajući finansijski tok.');
  }
  if (
    transaction.occurrenceKey ||
    transaction.plannedIncomeId ||
    transaction.plannedEventId ||
    transaction.goalId ||
    transaction.debtPaymentId
  ) {
    throw new Error('Ručna transakcija ne sme preuzeti vezu sistemskog plana.');
  }
  await auditedFinanceTransaction([db.accounts, db.categories, db.transactions], async (audit) => {
    const existing = await db.transactions.get(transaction.id);
    assertStillReviewed(existing, reviewed);
    await requireAccount(transaction.accountId);
    if (transaction.toAccountId) await requireAccount(transaction.toAccountId);
    if (transaction.categoryId && transaction.type === 'income') {
      await requireCategory(transaction.categoryId, 'income');
    }
    if (transaction.categoryId && transaction.type === 'expense') {
      await requireCategory(transaction.categoryId, 'expense');
    }

    const [accounts, transactions] = await Promise.all([
      db.accounts.toArray(),
      db.transactions.toArray(),
    ]);
    if (
      existing &&
      ((existing.source !== 'manual' && existing.source !== 'quick-add') ||
        existing.occurrenceKey ||
        existing.plannedIncomeId ||
        existing.plannedEventId ||
        existing.goalId ||
        existing.debtPaymentId)
    ) {
      throw new Error('Povezane transakcije menjajte kroz odgovarajući finansijski tok.');
    }
    for (const accountId of [transaction.accountId, transaction.toAccountId]) {
      const account = accounts.find((value) => value.id === accountId);
      if (
        account?.archived &&
        existing?.accountId !== accountId &&
        existing?.toAccountId !== accountId
      ) {
        throw new Error(`Račun „${account.name}” je arhiviran. Izaberite aktivan račun.`);
      }
    }
    const balances = calculateAccountBalances(accounts, transactions);
    const nextTransactions = [
      ...transactions.filter((value) => value.id !== transaction.id),
      transaction,
    ];
    const nextBalances = calculateAccountBalances(accounts, nextTransactions);
    const affectedAccountIds = new Set(
      [
        existing?.accountId,
        existing?.toAccountId,
        transaction.accountId,
        transaction.toAccountId,
      ].filter((value): value is string => Boolean(value)),
    );
    for (const accountId of affectedAccountIds) {
      const next = nextBalances[accountId] ?? 0;
      if (next < 0 && next < (balances[accountId] ?? 0)) {
        const account = accounts.find((value) => value.id === accountId);
        throw new Error(
          `Transakcija bi spustila račun „${account?.name ?? accountId}” ispod nule.`,
        );
      }
    }
    await db.transactions.put(transaction);
    await audit.upsert('transaction', existing, transaction);
  });
}

/** The records that give a transaction its meaning. */
const readRelatedRecords = async (
  transaction: LedgerTransaction,
  funding?: LedgerTransaction,
  debtPayment?: DebtPayment,
) => {
  const { occurrenceKey = '' } = transaction;
  const eventId =
    transaction.plannedEventId ??
    (occurrenceKey.startsWith('event-funding:')
      ? occurrenceKey.slice('event-funding:'.length)
      : undefined);
  const accountIds = [transaction, funding].flatMap((item) => [item?.accountId, item?.toAccountId]);
  const [accounts, commitment, plannedIncome, event, debt] = await Promise.all([
    db.accounts.bulkGet([...new Set(accountIds.filter((id) => id !== undefined))]),
    transaction.source === 'commitment'
      ? db.commitments.get(occurrenceKey.slice(0, occurrenceKey.lastIndexOf(':')))
      : undefined,
    transaction.plannedIncomeId ? db.plannedIncomes.get(transaction.plannedIncomeId) : undefined,
    eventId ? db.plannedEvents.get(eventId) : undefined,
    debtPayment ? db.debts.get(debtPayment.debtId) : undefined,
  ]);
  const goalId = transaction.goalId ?? event?.linkedGoalId;
  const goal = goalId ? await db.goals.get(goalId) : undefined;
  return { accounts, commitment, plannedIncome, event, goal, debt };
};

/** What one deletion changed. It lives only in memory, for as long as undo is offered. */
export interface DeletedTransaction {
  readonly transaction: LedgerTransaction;
  readonly funding?: LedgerTransaction;
  readonly debtPayment?: DebtPayment;
  /** The event and goal as they were before the deletion changed them. */
  readonly event?: PlannedEvent;
  readonly goal?: SavingsGoal;
  /** Other entries that already settled the same planned period when this one was deleted. */
  readonly settledBy: readonly LedgerTransaction[];
  /** The related records as the deletion left them. */
  readonly related: Awaited<ReturnType<typeof readRelatedRecords>>;
}

const removeDebtPayment = async (audit: SyncMutationAudit, payment: DebtPayment): Promise<void> => {
  await db.debtPayments.delete(payment.id);
  await audit.delete('debt-payment', payment);
  const debt = await db.debts.get(payment.debtId);
  if (!debt) return;
  const remainingPayments = await db.debtPayments.where('debtId').equals(debt.id).toArray();
  const { remaining } = calculateDebtProgress(debt, remainingPayments);
  const updatedDebt = { ...debt, status: remaining === 0 ? ('paid' as const) : ('open' as const) };
  await db.debts.put(updatedDebt);
  await audit.upsert('debt', debt, updatedDebt);
};

/** Correct a mistaken external payment; it never moved money, so no balance changes. */
export async function deleteExternalDebtPayment(paymentId: string): Promise<void> {
  await auditedFinanceTransaction([db.debtPayments, db.debts], async (audit) => {
    const payment = await db.debtPayments.get(paymentId);
    if (!payment) return;
    if (payment.source !== 'external' || payment.transactionId) {
      throw new Error('Ova uplata ima povezani trošak. Obrišite taj trošak u transakcijama.');
    }
    await removeDebtPayment(audit, payment);
  });
}

/** Every other entry that settles the same period of the same plan. */
const findOtherSettlements = (
  transaction: LedgerTransaction,
  {
    commitment,
    plannedIncome,
  }: Pick<DeletedTransaction['related'], 'commitment' | 'plannedIncome'>,
  transactions: LedgerTransaction[],
): LedgerTransaction[] => {
  const plan = commitment ?? plannedIncome;
  if (!plan || !transaction.occurrenceKey) return [];
  const period = settledPeriod(transaction.occurrenceKey, plan.frequency);
  return transactions.filter(
    (item) =>
      item.id !== transaction.id &&
      (commitment ? isCommitmentPayment(item, plan.id) : isPlannedIncomeReceipt(item, plan.id)) &&
      settledPeriod(item.occurrenceKey!, plan.frequency) === period,
  );
};

/** An archived account has no open plans, so removing a payment may not create one there. */
const assertPaymentCanBeRemoved = async (transaction: LedgerTransaction): Promise<void> => {
  const { source, occurrenceKey, plannedEventId } = transaction;
  if (source === 'commitment' && occurrenceKey) {
    const commitmentId = occurrenceKey.slice(0, occurrenceKey.lastIndexOf(':'));
    const commitment = await db.commitments.get(commitmentId);
    if (!commitment) return;
    const payments = await db.transactions
      .where('occurrenceKey')
      .startsWith(`${commitmentId}:`)
      .toArray();
    assertPlanCanReopen(
      await db.accounts.get(commitment.accountId),
      `obaveza „${commitment.name}”`,
      commitmentAccountUse(commitment, payments),
      commitmentAccountUse(
        commitment,
        payments.filter(({ id }) => id !== transaction.id),
      ),
    );
  }
  const event = plannedEventId ? await db.plannedEvents.get(plannedEventId) : undefined;
  if (event?.paidTransactionId === transaction.id) {
    assertPlanCanReopen(
      await db.accounts.get(event.accountId),
      `događaj „${event.title}”`,
      eventAccountUse(event),
      eventAccountUse({ ...event, paidTransactionId: undefined }),
    );
  }
};

/**
 * Returns what `restoreDeletedTransaction` needs, or nothing if it was already deleted.
 * Pass the record the person saw as `reviewed` to refuse deleting a newer version of it.
 */
export async function deleteTransaction(
  transactionId: string,
  reviewed?: LedgerTransaction,
): Promise<DeletedTransaction | undefined> {
  return auditedFinanceTransaction(
    [
      db.accounts,
      db.transactions,
      db.commitments,
      db.plannedIncomes,
      db.plannedEvents,
      db.goals,
      db.debtPayments,
      db.debts,
    ],
    async (audit) => {
      const transaction = await db.transactions.get(transactionId);
      if (!transaction) return undefined;
      assertStillReviewed(transaction, reviewed);
      await assertPaymentCanBeRemoved(transaction);
      let removedFunding: LedgerTransaction | undefined;
      let removedPayment: DebtPayment | undefined;
      let previousEvent: PlannedEvent | undefined;
      let previousGoal: SavingsGoal | undefined;
      const accounts = await db.accounts.toArray();
      const before = calculateAccountBalances(accounts, await db.transactions.toArray());
      if (transaction.occurrenceKey?.startsWith('commitment-funding:')) {
        const paymentKey = transaction.occurrenceKey.slice('commitment-funding:'.length);
        if (await db.transactions.where('occurrenceKey').equals(paymentKey).first()) {
          throw new Error('Prvo obrišite povezano plaćanje obaveze.');
        }
      }
      if (transaction.source === 'commitment' && transaction.occurrenceKey) {
        const funding = await db.transactions
          .where('occurrenceKey')
          .equals(commitmentFundingKey(transaction.occurrenceKey))
          .first();
        if (funding) {
          await db.transactions.delete(funding.id);
          await audit.delete('transaction', funding);
          removedFunding = funding;
        }
      }
      if (transaction.occurrenceKey?.startsWith('event-funding:')) {
        const eventId = transaction.occurrenceKey.slice('event-funding:'.length);
        const event = await db.plannedEvents.get(eventId);
        if (event?.paidTransactionId) {
          throw new Error('Prvo obrišite povezani trošak događaja.');
        }
      }
      if (transaction.plannedEventId) {
        const event = await db.plannedEvents.get(transaction.plannedEventId);
        if (event?.paidTransactionId === transaction.id) {
          const updatedEvent = { ...event, paidTransactionId: undefined };
          await db.plannedEvents.put(updatedEvent);
          await audit.upsert('planned-event', event, updatedEvent);
          previousEvent = event;
          const goal = event.linkedGoalId ? await db.goals.get(event.linkedGoalId) : undefined;
          if (goal?.usedAt && isGoalCompletionEvent(goal, event)) {
            const otherCompletion = (
              await db.plannedEvents.where('linkedGoalId').equals(goal.id).toArray()
            ).some(
              (candidate) =>
                candidate.id !== event.id &&
                Boolean(candidate.paidTransactionId) &&
                isGoalCompletionEvent(goal, candidate),
            );
            if (!otherCompletion) {
              const updatedGoal = { ...goal, usedAt: undefined };
              await db.goals.put(updatedGoal);
              await audit.upsert('goal', goal, updatedGoal);
              previousGoal = goal;
            }
          }
          const fundingTransfer = await db.transactions
            .where('occurrenceKey')
            .equals(eventFundingOccurrenceKey(event.id))
            .first();
          if (fundingTransfer) {
            await db.transactions.delete(fundingTransfer.id);
            await audit.delete('transaction', fundingTransfer);
            removedFunding = fundingTransfer;
          }
        }
      }
      if (transaction.debtPaymentId) {
        const payment = await db.debtPayments.get(transaction.debtPaymentId);
        if (payment?.transactionId === transaction.id) {
          await removeDebtPayment(audit, payment);
          removedPayment = payment;
        }
      }
      await db.transactions.delete(transactionId);
      await audit.delete('transaction', transaction);
      const remaining = await db.transactions.toArray();
      const after = calculateAccountBalances(accounts, remaining);
      // Synced devices can already share a negative balance; only a worse one is refused.
      if (accounts.some(({ id }) => after[id] < 0 && after[id] < before[id])) {
        throw new Error(
          'Brisanje bi spustilo stanje računa ispod nule. Prvo ispravite povezano trošenje.',
        );
      }
      const related = await readRelatedRecords(transaction, removedFunding, removedPayment);
      return {
        transaction,
        funding: removedFunding,
        debtPayment: removedPayment,
        event: previousEvent,
        goal: previousGoal,
        settledBy: findOtherSettlements(transaction, related, remaining),
        related,
      };
    },
  );
}

const assertNotSettledAgain = (
  { transaction, funding, settledBy }: DeletedTransaction,
  { commitment, plannedIncome, event }: DeletedTransaction['related'],
  transactions: LedgerTransaction[],
): void => {
  // An old backup may hold two payments for one period. They must be as the deletion left them.
  const settledNow = findOtherSettlements(transaction, { commitment, plannedIncome }, transactions);
  const settledSince = settledNow.some(({ id }) => !settledBy.some((item) => item.id === id));
  if (commitment && settledSince) {
    throw new Error(
      `Obaveza „${commitment.name}” je u međuvremenu ponovo plaćena, pa obrisano plaćanje nije vraćeno.`,
    );
  }
  if (plannedIncome && settledSince) {
    throw new Error(
      `Prihod „${plannedIncome.name}” je u međuvremenu ponovo primljen, pa obrisana uplata nije vraćena.`,
    );
  }
  const plan = commitment ?? plannedIncome;
  if (
    plan &&
    (settledNow.length !== settledBy.length ||
      settledBy.some(
        (item) =>
          !sameRecord(
            item,
            settledNow.find(({ id }) => id === item.id),
          ),
      ))
  ) {
    throw new Error(
      `${commitment ? 'Plaćanja' : 'Uplate'} za „${plan.name}” su u međuvremenu promenjen${commitment ? 'a' : 'e'}, pa transakcija nije vraćena.`,
    );
  }
  if (
    event?.paidTransactionId ||
    (event && transactions.some((item) => item.plannedEventId === event.id))
  ) {
    throw new Error(
      `Događaj „${event.title}” je u međuvremenu ponovo plaćen, pa obrisano plaćanje nije vraćeno.`,
    );
  }
  const keys = [transaction.occurrenceKey, funding?.occurrenceKey].filter(Boolean);
  if (transactions.some((item) => keys.includes(item.occurrenceKey))) {
    throw new Error('Isti termin je u međuvremenu ponovo evidentiran, pa ništa nije vraćeno.');
  }
};

const assertRelatedUnchanged = (
  left: DeletedTransaction['related'],
  current: DeletedTransaction['related'],
): void => {
  const check = (before: unknown, now: unknown, subject: string, gender: 'm' | 'f') => {
    if (before && !now) {
      throw new Error(`${subject} više ne postoji, pa transakcija nije vraćena.`);
    }
    if (!sameRecord(before, now)) {
      throw new Error(
        `${subject} je u međuvremenu ${gender === 'f' ? 'promenjena' : 'promenjen'}, pa transakcija nije vraćena.`,
      );
    }
  };
  left.accounts.forEach((before, index) => {
    const now = current.accounts[index];
    if (now?.archived) {
      throw new Error(`Račun „${now.name}” je arhiviran, pa transakcija nije vraćena.`);
    }
    check(before, now, `Račun „${before?.name}”`, 'm');
  });
  check(left.commitment, current.commitment, `Obaveza „${left.commitment?.name}”`, 'f');
  check(left.plannedIncome, current.plannedIncome, `Prihod „${left.plannedIncome?.name}”`, 'm');
  check(left.event, current.event, `Događaj „${left.event?.title}”`, 'm');
  check(left.goal, current.goal, `Cilj „${left.goal?.name}”`, 'm');
  check(left.debt, current.debt, `Dug prema „${left.debt?.creditor}”`, 'm');
};

/**
 * Undo one deletion under the same identities. A synced device has already seen the
 * tombstones, and an upsert over a tombstone is an ordinary next version of the record.
 * Nothing is written when anything the transaction depends on has changed since.
 */
export async function restoreDeletedTransaction(deleted: DeletedTransaction): Promise<void> {
  const { transaction, funding, debtPayment, event, goal } = deleted;
  const restored = funding ? [funding, transaction] : [transaction];
  await auditedFinanceTransaction(
    [
      db.accounts,
      db.categories,
      db.transactions,
      db.commitments,
      db.plannedIncomes,
      db.plannedEvents,
      db.goals,
      db.debtPayments,
      db.debts,
    ],
    async (audit) => {
      const transactions = await db.transactions.toArray();
      if (transactions.some(({ id }) => restored.some((item) => item.id === id))) {
        throw new Error('Transakcija je već vraćena.');
      }
      const current = await readRelatedRecords(transaction, funding, debtPayment);
      assertNotSettledAgain(deleted, current, transactions);

      let updatedDebt: Debt | undefined;
      if (debtPayment && current.debt) {
        const payments = await db.debtPayments.where('debtId').equals(debtPayment.debtId).toArray();
        const remaining =
          calculateDebtProgress(current.debt, payments).remaining - debtPayment.amount;
        if (remaining < 0) {
          throw new Error(
            `Dug prema „${current.debt.creditor}” je u međuvremenu otplaćen toliko da obrisana uplata više ne može da se vrati.`,
          );
        }
        updatedDebt = { ...current.debt, status: remaining === 0 ? 'paid' : 'open' };
      }
      assertRelatedUnchanged(deleted.related, current);

      if (
        transaction.categoryId &&
        (transaction.type === 'income' || transaction.type === 'expense')
      ) {
        const category = await requireCategory(transaction.categoryId, transaction.type);
        if (category.archived) {
          throw new Error(
            `Kategorija „${category.name}” je arhivirana, pa transakcija nije vraćena.`,
          );
        }
      }
      const accounts = await db.accounts.toArray();
      const before = calculateAccountBalances(accounts, transactions);
      const after = calculateAccountBalances(accounts, [...transactions, ...restored]);
      const short = accounts.find(({ id }) => after[id] < 0 && after[id] < before[id]);
      if (short) {
        throw new Error(
          `Na računu „${short.name}” više nema dovoljno novca, pa transakcija nije vraćena.`,
        );
      }

      for (const item of restored) {
        await db.transactions.add(item);
        await audit.upsert('transaction', null, item);
      }
      if (event) {
        await db.plannedEvents.put(event);
        await audit.upsert('planned-event', current.event, event);
      }
      if (goal) {
        await db.goals.put(goal);
        await audit.upsert('goal', current.goal, goal);
      }
      if (debtPayment) {
        await db.debtPayments.add(debtPayment);
        await audit.upsert('debt-payment', null, debtPayment);
      }
      if (updatedDebt) {
        await db.debts.put(updatedDebt);
        await audit.upsert('debt', current.debt, updatedDebt);
      }
    },
  );
}

export async function adjustAccountBalance(
  accountId: string,
  targetBalance: number,
  date: string,
  note: string,
): Promise<void> {
  if (!Number.isSafeInteger(targetBalance)) throw new Error('Stanje mora biti ceo broj dinara.');
  if (targetBalance < 0) {
    throw new Error('Stanje ne može biti negativno jer Mirna ne modeluje dozvoljeni minus.');
  }
  await auditedFinanceTransaction([db.accounts, db.transactions], async (audit) => {
    const [account, accounts, transactions] = await Promise.all([
      db.accounts.get(accountId),
      db.accounts.toArray(),
      db.transactions.toArray(),
    ]);
    if (!account) throw new Error('Račun ne postoji.');
    const current =
      calculateAccountBalances(accounts, transactions)[account.id] ?? account.openingBalance;
    const delta = targetBalance - current;
    if (delta === 0) return;
    const transaction: LedgerTransaction = {
      id: createId('tx'),
      type: 'adjustment',
      amount: delta,
      accountId,
      date,
      description: `Usklađivanje stanja — ${account.name}`,
      notes: note || `Prethodno stanje: ${current}; novo stanje: ${targetBalance}`,
      source: 'adjustment',
      createdAt: nowIso(),
    };
    await db.transactions.add(transaction);
    await audit.upsert('transaction', null, transaction);
  });
}

const requireCommitmentOccurrence = async (key: string) => {
  const separator = key.lastIndexOf(':');
  const commitmentId = key.slice(0, separator);
  const dueDate = key.slice(separator + 1);
  if (separator <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    throw new Error('Termin obaveze nije validan.');
  }
  const commitment = await db.commitments.get(commitmentId);
  if (!commitment) throw new Error('Fiksna obaveza ne postoji.');
  const payments = await db.transactions
    .where('occurrenceKey')
    .startsWith(`${commitmentId}:`)
    .toArray();
  const occurrence = getCommitmentOccurrences(commitment, dueDate.slice(0, 7), payments).find(
    (value) => value.key === key,
  );
  if (!occurrence) throw new Error('Obaveza nije planirana za izabrani termin.');
  return occurrence;
};

export async function markCommitmentPaid(input: {
  occurrenceKey: string;
  name: string;
  amount: number;
  date: string;
  accountId: string;
  categoryId: string;
  actualAmount?: number;
  paymentDate?: string;
  paymentAccountId?: string;
  fundingAccountId?: string;
  notes?: string;
}): Promise<string> {
  return auditedFinanceTransaction(
    [db.commitments, db.accounts, db.categories, db.transactions],
    async (audit) => {
      const commitment = await requireCommitmentOccurrence(input.occurrenceKey);
      if (
        commitment.name !== input.name ||
        commitment.amount !== input.amount ||
        commitment.accountId !== input.accountId ||
        commitment.categoryId !== input.categoryId
      ) {
        throw new Error('Plan obaveze je promenjen. Osvežite ekran i pokušajte ponovo.');
      }
      const accountId = input.paymentAccountId ?? commitment.accountId;
      const paymentAccount = await requireAccount(accountId);
      if (paymentAccount.archived) throw new Error('Izaberite aktivan račun za plaćanje.');
      await requireCategory(commitment.categoryId, 'expense');
      if (commitment.paidTransactionId) return commitment.paidTransactionId;
      const amount = input.actualAmount ?? commitment.amount;
      const date = input.paymentDate ?? input.date;
      const transaction: LedgerTransaction = {
        id: createId('tx'),
        type: 'expense',
        amount,
        accountId,
        categoryId: input.categoryId,
        date,
        description: input.name,
        source: 'commitment',
        occurrenceKey: input.occurrenceKey,
        notes: input.notes?.trim() || undefined,
        createdAt: nowIso(),
      };
      parseReadable(transactionSchema, transaction);
      if (input.fundingAccountId) {
        const source = await requireAccount(input.fundingAccountId);
        if (
          !source.protected ||
          source.archived ||
          paymentAccount.protected ||
          source.id === accountId
        ) {
          throw new Error('Štednju prebacite sa aktivnog štednog na raspoloživi račun.');
        }
        await requireAvailableFunds(source.id, amount, 'Nema dovoljno novca u izabranoj štednji.');
        const funding: LedgerTransaction = {
          id: createId('tx'),
          type: 'transfer',
          amount,
          accountId: source.id,
          toAccountId: accountId,
          date,
          description: `Štednja za obavezu — ${commitment.name}`,
          source: 'manual',
          occurrenceKey: commitmentFundingKey(input.occurrenceKey),
          createdAt: nowIso(),
        };
        parseReadable(transactionSchema, funding);
        await db.transactions.add(funding);
        await audit.upsert('transaction', null, funding);
      }
      await requireAvailableFunds(accountId, amount);
      await db.transactions.add(transaction);
      await audit.upsert('transaction', null, transaction);
      return transaction.id;
    },
  );
}

export async function linkTransactionToCommitment(input: {
  occurrenceKey: string;
  transactionId: string;
  confirmAmountMismatch?: boolean;
}): Promise<string> {
  return auditedFinanceTransaction([db.commitments, db.transactions], async (audit) => {
    const occurrence = await requireCommitmentOccurrence(input.occurrenceKey);
    if (occurrence.paidTransactionId) {
      throw new Error('Ovaj termin obaveze je već plaćen.');
    }
    const transaction = await db.transactions.get(input.transactionId);
    if (!transaction || !canLinkCommitmentExpense(transaction)) {
      throw new Error('Izaberite samostalan trošak koji nije povezan sa drugim plaćanjem.');
    }
    if (transaction.amount !== occurrence.amount && !input.confirmAmountMismatch) {
      throw new Error('Potvrdite razliku između planiranog i plaćenog iznosa.');
    }
    const updated = {
      ...transaction,
      source: 'commitment' as const,
      occurrenceKey: occurrence.key,
    };
    parseReadable(transactionSchema, updated);
    await db.transactions.put(updated);
    await audit.upsert('transaction', transaction, updated);
    return transaction.id;
  });
}

/** Remove the plan association while preserving the original expense and its identity. */
export async function unlinkCommitmentPayment(transactionId: string): Promise<void> {
  await auditedFinanceTransaction([db.accounts, db.commitments, db.transactions], async (audit) => {
    const previous = await db.transactions.get(transactionId);
    if (!previous || previous.source !== 'commitment' || !previous.occurrenceKey) {
      throw new Error('Plaćanje obaveze ne postoji.');
    }
    await assertPaymentCanBeRemoved(previous);
    if (
      await db.transactions
        .where('occurrenceKey')
        .equals(commitmentFundingKey(previous.occurrenceKey))
        .first()
    ) {
      throw new Error('Plaćanje iz štednje i transfer se uklanjaju zajedno.');
    }
    const value = { ...previous, source: 'manual' as const, occurrenceKey: undefined };
    await db.transactions.put(value);
    await audit.upsert('transaction', previous, value);
  });
}

export async function withdrawFromGoal(input: {
  goalId: string;
  toAccountId: string;
  amount: number;
  date: string;
  notes?: string;
}): Promise<string> {
  return auditedFinanceTransaction([db.goals, db.accounts, db.transactions], async (audit) => {
    const goal = await db.goals.get(input.goalId);
    if (!goal || goal.archived || goal.usedAt) throw new Error('Izaberite aktivan cilj.');
    const source = await requireAccount(goal.linkedAccountId);
    const destination = await requireAccount(input.toAccountId);
    if (!source.protected || source.archived || destination.protected || destination.archived) {
      throw new Error('Izaberite aktivnu štednju i raspoloživi odredišni račun.');
    }
    const transaction: LedgerTransaction = {
      id: createId('tx'),
      type: 'transfer',
      amount: input.amount,
      accountId: source.id,
      toAccountId: destination.id,
      date: input.date,
      description: `Iskorišćena štednja — ${goal.name}`,
      notes: input.notes?.trim() || undefined,
      source: 'manual',
      createdAt: nowIso(),
    };
    parseReadable(transactionSchema, transaction);
    await requireAvailableFunds(
      source.id,
      input.amount,
      'Nema dovoljno sačuvanog novca za ovaj prenos.',
    );
    await db.transactions.add(transaction);
    await audit.upsert('transaction', null, transaction);
    return transaction.id;
  });
}

export async function markPlannedIncomeReceived(input: {
  plannedIncomeId: string;
  occurrenceKey: string;
  month: string;
  receivedDate: string;
  amount?: number;
  accountId?: string;
  notes?: string;
}): Promise<string> {
  return auditedFinanceTransaction(
    [db.plannedIncomes, db.accounts, db.categories, db.transactions],
    async (audit) => {
      const existing = await db.transactions
        .where('occurrenceKey')
        .equals(input.occurrenceKey)
        .first();
      if (existing) return existing.id;

      const plannedIncome = await db.plannedIncomes.get(input.plannedIncomeId);
      if (!plannedIncome) throw new Error('Planirani prihod ne postoji.');
      const accountId = input.accountId ?? plannedIncome.accountId;
      const account = await requireAccount(accountId);
      await requireCategory(plannedIncome.categoryId, 'income');
      const receipts = await db.transactions
        .where('plannedIncomeId')
        .equals(plannedIncome.id)
        .toArray();
      const occurrence = getPlannedIncomeOccurrences(plannedIncome, input.month, receipts).find(
        (value) => value.key === input.occurrenceKey,
      );
      if (!occurrence) {
        throw new Error('Ovaj prihod nije planiran za izabrani mesec.');
      }
      if (occurrence.receivedTransactionId) return occurrence.receivedTransactionId;
      if (account.archived) throw new Error('Izaberite aktivan račun na koji je novac stigao.');
      const amount = input.amount ?? occurrence.amount;
      const transaction: LedgerTransaction = {
        id: createId('tx'),
        type: 'income',
        amount,
        accountId,
        categoryId: occurrence.categoryId,
        date: input.receivedDate,
        description: occurrence.name,
        notes: input.notes?.trim() || undefined,
        source: 'planned-income',
        occurrenceKey: occurrence.key,
        plannedIncomeId: plannedIncome.id,
        createdAt: nowIso(),
      };
      parseReadable(transactionSchema, transaction);
      try {
        await db.transactions.add(transaction);
        await audit.upsert('transaction', null, transaction);
      } catch (caught) {
        const concurrent = await db.transactions
          .where('occurrenceKey')
          .equals(occurrence.key)
          .first();
        if (concurrent) return concurrent.id;
        throw caught;
      }
      return transaction.id;
    },
  );
}

export async function markPlannedEventPaid(input: {
  eventId: string;
  date?: string;
  actualAmount?: number;
  paymentAccountId?: string;
  topUpFromAccountId?: string;
}): Promise<string> {
  const outcome = await auditedFinanceTransaction(
    [db.plannedEvents, db.goals, db.accounts, db.categories, db.transactions],
    async (audit): Promise<{ id: string; conflict?: string }> => {
      const event = await db.plannedEvents.get(input.eventId);
      if (!event) throw new Error('Planirani događaj ne postoji.');
      const amount = input.actualAmount ?? event.plannedAmount;
      const date = input.date ?? event.date;
      const paymentAccountId = input.paymentAccountId ?? event.accountId;
      const existing = await db.transactions.where('plannedEventId').equals(event.id).first();
      const conflict = async (paid: LedgerTransaction): Promise<string | undefined> => {
        const funding = await db.transactions
          .where('occurrenceKey')
          .equals(eventFundingOccurrenceKey(event.id))
          .first();
        const samePayment =
          paid.amount === amount &&
          paid.date === date &&
          paid.accountId === paymentAccountId &&
          (!funding || funding.accountId === input.topUpFromAccountId);
        return samePayment
          ? undefined
          : `Događaj „${event.title}” je već plaćen: ${formatRsd(paid.amount)}, ${formatDate(paid.date)}. Nova uplata nije sačuvana.`;
      };
      if (event.paidTransactionId) {
        if (existing?.id !== event.paidTransactionId) {
          throw new Error('Plaćeni događaj nema ispravnu povezanu transakciju.');
        }
        return { id: existing.id, conflict: await conflict(existing) };
      }
      if (existing) {
        const updatedEvent = { ...event, paidTransactionId: existing.id };
        await db.plannedEvents.put(updatedEvent);
        await audit.upsert('planned-event', event, updatedEvent);
        const linkedGoal = event.linkedGoalId ? await db.goals.get(event.linkedGoalId) : undefined;
        if (
          linkedGoal &&
          existing.accountId === event.accountId &&
          isGoalCompletionEvent(linkedGoal, event)
        ) {
          const updatedGoal = { ...linkedGoal, usedAt: existing.date };
          await db.goals.put(updatedGoal);
          await audit.upsert('goal', linkedGoal, updatedGoal);
        }
        return { id: existing.id, conflict: await conflict(existing) };
      }
      if (!Number.isSafeInteger(amount) || amount <= 0) {
        throw new Error('Unesite iznos plaćanja kao ceo broj dinara veći od nule.');
      }
      const paymentAccount = await requireAccount(paymentAccountId);
      if (paymentAccount.archived) throw new Error('Izaberite aktivan račun za plaćanje.');
      await requireCategory(event.categoryId, 'expense');
      const [accounts, transactions] = await Promise.all([
        db.accounts.toArray(),
        db.transactions.toArray(),
      ]);
      const balances = calculateAccountBalances(accounts, transactions);
      const available = balances[paymentAccount.id] ?? paymentAccount.openingBalance;
      const shortfall = Math.max(0, amount - available);

      if (shortfall > 0) {
        if (!paymentAccount.protected || !input.topUpFromAccountId) {
          throw new Error(
            paymentAccount.protected
              ? 'Zaštićeni račun nema dovoljno sredstava. Izaberite račun za dopunu.'
              : 'Nema dovoljno sredstava na izabranom računu.',
          );
        }
        const sourceAccount = await requireAccount(input.topUpFromAccountId);
        if (sourceAccount.archived) throw new Error('Izaberite aktivan račun za dopunu.');
        if (sourceAccount.protected || sourceAccount.id === paymentAccount.id) {
          throw new Error('Dopuna mora doći sa drugog raspoloživog računa.');
        }
        const sourceBalance = balances[sourceAccount.id] ?? sourceAccount.openingBalance;
        if (sourceBalance < shortfall) {
          throw new Error('Nema dovoljno sredstava na izabranom računu.');
        }
        const existingFunding = await db.transactions
          .where('occurrenceKey')
          .equals(eventFundingOccurrenceKey(event.id))
          .first();
        if (existingFunding) {
          throw new Error('Postoji nedovršena dopuna za ovaj događaj. Osvežite ekran.');
        }
        const fundingTransfer: LedgerTransaction = {
          id: createId('tx'),
          type: 'transfer',
          amount: shortfall,
          accountId: sourceAccount.id,
          toAccountId: paymentAccount.id,
          date,
          description: `Dopuna za događaj — ${event.title}`,
          notes: `Automatska dopuna zaštićenog računa „${paymentAccount.name}”.`,
          source: 'manual',
          occurrenceKey: eventFundingOccurrenceKey(event.id),
          createdAt: nowIso(),
        };
        parseReadable(transactionSchema, fundingTransfer);
        await db.transactions.add(fundingTransfer);
        await audit.upsert('transaction', null, fundingTransfer);
      }

      const transaction: LedgerTransaction = {
        id: createId('tx'),
        type: 'expense',
        amount,
        accountId: paymentAccount.id,
        categoryId: event.categoryId,
        date,
        description: event.title,
        notes: event.notes,
        source: 'planned-event',
        plannedEventId: event.id,
        createdAt: nowIso(),
      };
      parseReadable(transactionSchema, transaction);
      await db.transactions.add(transaction);
      await audit.upsert('transaction', null, transaction);
      const updatedEvent = {
        ...event,
        accountId: paymentAccount.id,
        paidTransactionId: transaction.id,
      };
      await db.plannedEvents.put(updatedEvent);
      await audit.upsert('planned-event', event, updatedEvent);
      const linkedGoal = event.linkedGoalId ? await db.goals.get(event.linkedGoalId) : undefined;
      if (
        linkedGoal &&
        paymentAccount.id === event.accountId &&
        isGoalCompletionEvent(linkedGoal, event)
      ) {
        const updatedGoal = { ...linkedGoal, usedAt: transaction.date };
        await db.goals.put(updatedGoal);
        await audit.upsert('goal', linkedGoal, updatedGoal);
      }
      return { id: transaction.id };
    },
  );
  // Thrown after the commit so that a repaired event link is kept.
  if (outcome.conflict) throw new Error(outcome.conflict);
  return outcome.id;
}

export async function contributeToGoal(input: {
  goalId: string;
  fromAccountId: string;
  amount: number;
  date: string;
}): Promise<string> {
  return auditedFinanceTransaction([db.goals, db.accounts, db.transactions], async (audit) => {
    const goal = await db.goals.get(input.goalId);
    if (!goal) throw new Error('Cilj ne postoji.');
    if (goal.archived) throw new Error('Arhivirani cilj ne prima nove uplate.');
    if (goal.goalType === 'sinking' && goal.usedAt) {
      throw new Error('Iskorišćeni namenski cilj ne prima nove uplate.');
    }
    const sourceAccount = await requireAccount(input.fromAccountId);
    if (sourceAccount.protected) {
      throw new Error('Uplata cilja mora doći sa raspoloživog računa.');
    }
    const linkedAccount = await requireAccount(goal.linkedAccountId);
    if (sourceAccount.archived || linkedAccount.archived) {
      throw new Error('Izaberite aktivan račun za uplatu u cilj.');
    }
    if (!linkedAccount.protected) {
      throw new Error('Namenski račun cilja mora biti zaštićen.');
    }
    if (goal.linkedAccountId === input.fromAccountId) {
      throw new Error('Izvorni i ciljni račun moraju biti različiti.');
    }
    const transactions = await db.transactions.toArray();
    const accounts = await db.accounts.toArray();
    const balance =
      calculateAccountBalances(accounts, transactions)[linkedAccount.id] ??
      linkedAccount.openingBalance;
    const remaining = Math.max(0, goal.targetAmount - Math.max(0, balance));
    if (remaining === 0) throw new Error('Cilj je već popunjen.');
    if (input.amount <= 0 || input.amount > remaining) {
      throw new Error(`Uplata mora biti između 1 i ${remaining} RSD.`);
    }
    await requireAvailableFunds(input.fromAccountId, input.amount);
    const transaction: LedgerTransaction = {
      id: createId('tx'),
      type: 'transfer',
      amount: input.amount,
      accountId: input.fromAccountId,
      toAccountId: goal.linkedAccountId,
      date: input.date,
      description: `Uplata za cilj — ${goal.name}`,
      source: 'goal',
      goalId: goal.id,
      createdAt: nowIso(),
    };
    parseReadable(transactionSchema, transaction);
    await db.transactions.add(transaction);
    await audit.upsert('transaction', null, transaction);
    return transaction.id;
  });
}

export async function recordDebtPayment(input: {
  debtId: string;
  source?: 'self' | 'external';
  accountId?: string;
  categoryId?: string;
  amount: number;
  date: string;
  notes?: string;
}): Promise<string> {
  return auditedFinanceTransaction(
    [db.debts, db.debtPayments, db.accounts, db.categories, db.transactions],
    async (audit) => {
      const debt = await db.debts.get(input.debtId);
      if (!debt) throw new Error('Dug ne postoji.');
      const payments = await db.debtPayments.where('debtId').equals(debt.id).toArray();
      const { remaining } = calculateDebtProgress(debt, payments);
      if (remaining === 0) {
        throw new Error('Nema dovoljno preostalog duga za ovu uplatu.');
      }
      if (input.amount <= 0 || input.amount > remaining) {
        throw new Error(`Uplata mora biti između 1 i ${remaining} RSD.`);
      }

      const source = input.source ?? 'self';
      const paymentId = createId('payment');
      const transactionId = source === 'self' ? createId('tx') : undefined;
      if (source === 'self') {
        if (!input.accountId || !input.categoryId) {
          throw new Error('Lična otplata mora imati račun i kategoriju.');
        }
        const account = await requireAccount(input.accountId);
        if (account.archived) throw new Error('Izaberite aktivan račun za otplatu.');
        await requireCategory(input.categoryId, 'expense');
        await requireAvailableFunds(input.accountId, input.amount);
        const transaction: LedgerTransaction = {
          id: transactionId!,
          type: 'expense',
          amount: input.amount,
          accountId: input.accountId,
          categoryId: input.categoryId,
          date: input.date,
          description: `Otplata duga — ${debt.creditor}`,
          notes: input.notes,
          source: 'debt',
          debtPaymentId: paymentId,
          createdAt: nowIso(),
        };
        parseReadable(transactionSchema, transaction);
        await db.transactions.add(transaction);
        await audit.upsert('transaction', null, transaction);
      }
      const payment = {
        id: paymentId,
        debtId: debt.id,
        amount: input.amount,
        date: input.date,
        source,
        transactionId,
        notes: input.notes,
        createdAt: nowIso(),
      };
      parseReadable(debtPaymentSchema, payment);
      await db.debtPayments.add(payment);
      await audit.upsert('debt-payment', null, payment);
      if (input.amount === remaining) {
        const updatedDebt = { ...debt, status: 'paid' as const };
        await db.debts.put(updatedDebt);
        await audit.upsert('debt', debt, updatedDebt);
      }
      return transactionId ?? paymentId;
    },
  );
}

export async function saveCommitment(value: FixedCommitment): Promise<void> {
  parseReadable(commitmentSchema, value);
  await auditedFinanceTransaction(
    [db.commitments, db.accounts, db.categories, db.transactions],
    async (audit) => {
      const account = await requireAccount(value.accountId);
      await requireCategory(value.categoryId, 'expense');
      const previous = await db.commitments.get(value.id);
      const payments = await db.transactions
        .where('occurrenceKey')
        .startsWith(`${value.id}:`)
        .toArray();
      if (previous) assertCommitmentKeepsHistory(previous, value, payments);
      assertPlanAccountActive(
        account,
        previous && commitmentAccountUse(previous, payments),
        commitmentAccountUse(value, payments),
      );
      await db.commitments.put(value);
      await audit.upsert('commitment', previous, value);
    },
  );
}

export async function saveVariableBudget(value: VariableBudget): Promise<void> {
  parseReadable(variableBudgetSchema, value);
  await auditedFinanceTransaction([db.variableBudgets, db.categories], async (audit) => {
    await requireCategory(value.categoryId, 'expense');
    const previous = await db.variableBudgets.get(value.id);
    await db.variableBudgets.put(value);
    await audit.upsert('variable-budget', previous, value);
  });
}

export async function saveGoal(value: SavingsGoal): Promise<void> {
  parseReadable(goalSchema, value);
  await auditedFinanceTransaction(
    [db.goals, db.accounts, db.plannedEvents, db.transactions],
    async (audit) => {
      const previous = await db.goals.get(value.id);
      // Only paying or reopening the linked event changes usedAt; a reserve has none.
      if (previous && value.goalType === 'sinking' && previous.usedAt !== value.usedAt) {
        throw new Error(
          'Status cilja je u međuvremenu promenjen, pa izmena nije sačuvana. Zatvorite obrazac i pogledajte novo stanje.',
        );
      }
      const duplicate = await db.goals
        .where('linkedAccountId')
        .equals(value.linkedAccountId)
        .filter((goal) => goal.id !== value.id)
        .first();
      if (duplicate) {
        throw new Error('Jedan namenski štedni račun može biti povezan samo sa jednim ciljem.');
      }
      const account = await requireAccount(value.linkedAccountId);
      if (!account.protected) throw new Error('Namenski račun cilja mora biti zaštićen.');
      if (value.usedAt) {
        const hasCompletion = (
          await db.plannedEvents.where('linkedGoalId').equals(value.id).toArray()
        ).some((event) => Boolean(event.paidTransactionId) && isGoalCompletionEvent(value, event));
        if (!hasCompletion) {
          throw new Error('Iskorišćeni namenski cilj mora imati plaćen povezani događaj.');
        }
      }
      if (previous) assertGoalKeepsAccount(previous, value, await db.transactions.toArray());
      assertPlanAccountActive(account, previous && goalAccountUse(previous), goalAccountUse(value));
      await db.goals.put(value);
      await audit.upsert('goal', previous, value);
    },
  );
}

export async function saveDebt(value: Debt): Promise<void> {
  parseReadable(debtSchema, value);
  await auditedFinanceTransaction([db.debts, db.debtPayments], async (audit) => {
    const previous = await db.debts.get(value.id);
    const payments = await db.debtPayments.where('debtId').equals(value.id).toArray();
    const paid = payments.reduce((sum, payment) => sum + payment.amount, 0);
    if (paid > value.originalAmount) {
      throw new Error('Originalni iznos ne može biti manji od evidentiranih uplata.');
    }
    if (value.status !== (paid === value.originalAmount ? 'paid' : 'open')) {
      throw new Error(
        previous && previous.status !== value.status
          ? 'Uplate ovog duga su u međuvremenu promenjene, pa izmena nije sačuvana. Zatvorite obrazac i pogledajte novo stanje.'
          : 'Status duga nije usklađen sa evidentiranim uplatama.',
      );
    }
    await db.debts.put(value);
    await audit.upsert('debt', previous, value);
  });
}

export async function savePlannedEvent(value: PlannedEvent): Promise<void> {
  parseReadable(plannedEventSchema, value);
  await auditedFinanceTransaction(
    [db.plannedEvents, db.accounts, db.categories, db.goals, db.transactions],
    async (audit) => {
      const current = await db.plannedEvents.get(value.id);
      if (current?.paidTransactionId) {
        if (current.paidTransactionId !== value.paidTransactionId) {
          throw new Error(
            'Događaj je u međuvremenu plaćen, pa izmena nije sačuvana. Zatvorite obrazac i pogledajte novo stanje.',
          );
        }
        if (current.accountId !== value.accountId || current.linkedGoalId !== value.linkedGoalId) {
          throw new Error('Prvo obrišite povezanu transakciju pre promene izvora događaja.');
        }
      }
      const account = await requireAccount(value.accountId);
      await requireCategory(value.categoryId, 'expense');
      if (value.linkedGoalId && !(await db.goals.get(value.linkedGoalId))) {
        throw new Error('Povezani cilj ne postoji.');
      }
      if (value.paidTransactionId) {
        const transaction = await db.transactions.get(value.paidTransactionId);
        if (
          !transaction ||
          transaction.plannedEventId !== value.id ||
          transaction.source !== 'planned-event' ||
          transaction.type !== 'expense'
        ) {
          throw new Error('Plaćeni događaj nema ispravnu povezanu transakciju.');
        }
      }
      assertPlanAccountActive(account, current && eventAccountUse(current), eventAccountUse(value));
      await db.plannedEvents.put(value);
      await audit.upsert('planned-event', current, value);
    },
  );
}

export async function savePreset(value: QuickAddPreset): Promise<void> {
  parseReadable(presetSchema, value);
  await auditedFinanceTransaction([db.presets, db.accounts, db.categories], async (audit) => {
    if (value.defaultAccountId) await requireAccount(value.defaultAccountId);
    if (value.categoryId) await requireCategory(value.categoryId, value.type);
    const previous = await db.presets.get(value.id);
    await db.presets.put(value);
    await audit.upsert('quick-add-preset', previous, value);
  });
}

export async function savePlannedIncome(value: PlannedIncome): Promise<void> {
  parseReadable(plannedIncomeSchema, value);
  await auditedFinanceTransaction(
    [db.plannedIncomes, db.accounts, db.categories, db.transactions],
    async (audit) => {
      const account = await requireAccount(value.accountId);
      await requireCategory(value.categoryId, 'income');
      if (value.isPrimarySalary) {
        const duplicate = await db.plannedIncomes
          .filter((plannedIncome) => plannedIncome.isPrimarySalary && plannedIncome.id !== value.id)
          .first();
        if (duplicate) throw new Error('Može postojati samo jedan primarni plan plate.');
      }
      const previous = await db.plannedIncomes.get(value.id);
      if (previous) {
        const receipts = await db.transactions.where('plannedIncomeId').equals(value.id).toArray();
        assertPlannedIncomeKeepsHistory(previous, value, receipts);
      }
      assertPlanAccountActive(
        account,
        previous && plannedIncomeAccountUse(previous, currentMonthKey()),
        plannedIncomeAccountUse(value, currentMonthKey()),
      );
      await db.plannedIncomes.put(value);
      await audit.upsert('planned-income', previous, value);
    },
  );
}

export async function saveSalaryScenario(value: SalaryScenario): Promise<void> {
  parseReadable(salaryScenarioSchema, value);
  await auditedFinanceTransaction([db.salaryScenarios], async (audit) => {
    const previous = await db.salaryScenarios.get(value.id);
    await db.salaryScenarios.put(value);
    await audit.upsert('salary-scenario', previous, value);
  });
}

export async function deleteGoal(goalId: string): Promise<'deleted' | 'archived'> {
  return auditedFinanceTransaction([db.goals, db.transactions, db.plannedEvents], async (audit) => {
    const goal = await db.goals.get(goalId);
    if (!goal) return 'deleted';
    const [transactionCount, eventCount] = await Promise.all([
      db.transactions
        .filter(
          (transaction) =>
            transaction.goalId === goalId ||
            transaction.accountId === goal.linkedAccountId ||
            transaction.toAccountId === goal.linkedAccountId,
        )
        .count(),
      db.plannedEvents.where('linkedGoalId').equals(goalId).count(),
    ]);
    if (transactionCount > 0 || eventCount > 0) {
      const updatedGoal = { ...goal, archived: true };
      await db.goals.put(updatedGoal);
      await audit.upsert('goal', goal, updatedGoal);
      return 'archived';
    }
    await db.goals.delete(goalId);
    await audit.delete('goal', goal);
    return 'deleted';
  });
}

export async function deleteDebt(debtId: string): Promise<void> {
  await auditedFinanceTransaction([db.debts, db.debtPayments], async (audit) => {
    if (await db.debtPayments.where('debtId').equals(debtId).count()) {
      throw new Error('Dug sa istorijom uplata ne može biti obrisan.');
    }
    const previous = await db.debts.get(debtId);
    await db.debts.delete(debtId);
    await audit.delete('debt', previous);
  });
}

export async function deletePlannedEvent(eventId: string): Promise<void> {
  await auditedFinanceTransaction([db.plannedEvents], async (audit) => {
    const event = await db.plannedEvents.get(eventId);
    if (event?.paidTransactionId) {
      throw new Error('Prvo obrišite povezanu transakciju.');
    }
    await db.plannedEvents.delete(eventId);
    await audit.delete('planned-event', event);
  });
}

export async function deleteCommitment(commitmentId: string): Promise<void> {
  await auditedFinanceTransaction([db.commitments, db.transactions], async (audit) => {
    const previous = await db.commitments.get(commitmentId);
    if (!previous) return;
    const hasHistory = await db.transactions
      .where('occurrenceKey')
      .startsWith(`${commitmentId}:`)
      .count();
    if (hasHistory) {
      const updated = { ...previous, active: false };
      await db.commitments.put(updated);
      await audit.upsert('commitment', previous, updated);
      return;
    }
    await db.commitments.delete(commitmentId);
    await audit.delete('commitment', previous);
  });
}

export async function deleteVariableBudget(budgetId: string): Promise<void> {
  await auditedFinanceTransaction([db.variableBudgets], async (audit) => {
    const previous = await db.variableBudgets.get(budgetId);
    await db.variableBudgets.delete(budgetId);
    await audit.delete('variable-budget', previous);
  });
}

export async function deletePreset(presetId: string): Promise<void> {
  await auditedFinanceTransaction([db.presets], async (audit) => {
    const previous = await db.presets.get(presetId);
    await db.presets.delete(presetId);
    await audit.delete('quick-add-preset', previous);
  });
}

export async function deletePlannedIncome(plannedIncomeId: string): Promise<void> {
  await auditedFinanceTransaction([db.plannedIncomes, db.transactions], async (audit) => {
    const previous = await db.plannedIncomes.get(plannedIncomeId);
    if (!previous) return;
    if (await db.transactions.where('plannedIncomeId').equals(plannedIncomeId).count()) {
      const updated = { ...previous, active: false };
      await db.plannedIncomes.put(updated);
      await audit.upsert('planned-income', previous, updated);
      return;
    }
    await db.plannedIncomes.delete(plannedIncomeId);
    await audit.delete('planned-income', previous);
  });
}

export async function deleteSalaryScenario(scenarioId: string): Promise<void> {
  await auditedFinanceTransaction([db.salaryScenarios, db.settings], async (audit) => {
    const previousScenario = await db.salaryScenarios.get(scenarioId);
    await db.salaryScenarios.delete(scenarioId);
    await audit.delete('salary-scenario', previousScenario);
    const settings = await db.settings.get('settings');
    if (settings?.activeSalaryScenarioId === scenarioId) {
      const updatedSettings = {
        ...settings,
        activeSalaryScenarioId: undefined,
        updatedAt: nowIso(),
      };
      await db.settings.put(updatedSettings);
      await audit.upsert('settings', settings, updatedSettings);
    }
  });
}

export async function updateSettings(
  changes: Partial<Omit<AppSettings, 'id' | 'createdAt' | 'updatedAt'>>,
): Promise<void> {
  await auditedFinanceTransaction([db.settings, db.accounts, db.salaryScenarios], async (audit) => {
    if (changes.defaultAccountId) await requireAccount(changes.defaultAccountId);
    if (
      changes.activeSalaryScenarioId &&
      !(await db.salaryScenarios.get(changes.activeSalaryScenarioId))
    ) {
      throw new Error('Scenario plate ne postoji.');
    }
    const previous = await db.settings.get('settings');
    if (!previous) throw new Error('Podešavanja ne postoje.');
    // The change time travels with the shared settings, so a device-only change keeps it.
    const merged = { ...previous, ...changes };
    const sharedChange = (Object.keys(changes) as Array<keyof typeof changes>).some(
      (key) => key in syncedAppSettingsSchema.shape && merged[key] !== previous[key],
    );
    const updated = sharedChange ? { ...merged, updatedAt: nowIso() } : merged;
    await db.settings.put(updated);
    await audit.upsert('settings', previous, updated);
  });
}

export async function resetAllFinanceData(): Promise<void> {
  await auditedFinanceTransaction(financeTables(), async (audit) => {
    const existing = await Promise.all(financeTables().map((table) => table.toArray()));
    await Promise.all(financeTables().map((table) => table.clear()));
    const entityTypes = [
      'transaction',
      'debt-payment',
      'account',
      'category',
      'planned-income',
      'commitment',
      'variable-budget',
      'goal',
      'debt',
      'planned-event',
      'quick-add-preset',
      'salary-scenario',
      'settings',
    ] as const;
    for (const [index, values] of existing.entries()) {
      for (const value of values as { id: string }[]) {
        await audit.delete(entityTypes[index], value);
      }
    }
  });
}
