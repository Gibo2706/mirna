import { isCommitmentPayment, isPlannedIncomeReceipt, settledPeriod } from '@/domain/recurrence';
import type { FinanceData, LedgerTransaction } from '@/domain/types';
import type { FinanceEntityChange } from './finance-entities';
import type { SyncEntityStateRecord, SyncOutboxRecord } from './records';
import { parseSyncMutationIntent } from './mutation-audit';

type Settlement = Pick<LedgerTransaction, 'source' | 'occurrenceKey'>;

/** The plan and period a transaction settles, or `undefined` when `data` has no such plan. */
const settledPlanPeriod = (
  transaction: LedgerTransaction,
  data: FinanceData,
): string | undefined => {
  const commitment = data.commitments.find((plan) => isCommitmentPayment(transaction, plan.id));
  const plan =
    commitment ?? data.plannedIncomes.find((item) => isPlannedIncomeReceipt(transaction, item.id));
  return plan
    ? `${plan.id}\u0000${settledPeriod(transaction.occurrenceKey!, plan.frequency)}`
    : undefined;
};

/**
 * Two records settle the same thing when they share an occurrence or an event, or when
 * they fall into one period of the same plan. `data` holds the plan as it will be after
 * the merge, because that version decides which periods this device counts as settled.
 */
export const settleTheSame = (
  left: LedgerTransaction,
  right: LedgerTransaction,
  data: FinanceData,
): boolean => {
  if (left.occurrenceKey && left.occurrenceKey === right.occurrenceKey) return true;
  if (left.plannedEventId && left.plannedEventId === right.plannedEventId) return true;
  const period = settledPlanPeriod(left, data);
  return period !== undefined && period === settledPlanPeriod(right, data);
};

/**
 * True when the changes add a settlement next to a different one that is already here.
 * Two settlements that were both here before stay as they are, whatever else changes.
 */
export const addsRivalSettlement = (
  before: FinanceData,
  after: FinanceData,
  changes: readonly FinanceEntityChange[],
): boolean => {
  const beforeById = new Map(before.transactions.map((item) => [item.id, item]));
  return changes.some(({ entityType, entityId, value }) => {
    if (entityType !== 'transaction' || !value) return false;
    const added = value as unknown as LedgerTransaction;
    if (!added.occurrenceKey && !added.plannedEventId) return false;
    const previous = beforeById.get(entityId);
    if (previous && settleTheSame(previous, added, after)) return false;
    return after.transactions.some((other) => {
      const present = beforeById.get(other.id);
      return (
        other.id !== entityId &&
        present !== undefined &&
        settleTheSame(present, added, after) &&
        settleTheSame(other, added, after)
      );
    });
  });
};

export const isCommitmentSettlement = (value: unknown): boolean => {
  const { source, occurrenceKey } = (value ?? {}) as Partial<Settlement>;
  return source === 'commitment' && Boolean(occurrenceKey);
};

/** The same expense without its obligation, exactly like unlinking it by hand. */
export const withoutObligation = (transaction: LedgerTransaction): LedgerTransaction => {
  const { occurrenceKey: _occurrenceKey, ...expense } = transaction;
  void _occurrenceKey;
  return { ...expense, source: 'manual' };
};

/**
 * Whether the record was created by paying an obligation. A record that was an ordinary
 * expense first is real money and may only lose its link. Unknown counts as an expense.
 */
export const wasCreatedAsSettlement = (
  state: SyncEntityStateRecord | null | undefined,
  value: unknown,
): boolean =>
  state?.createdAsSettlement ??
  (state?.entityVersion === 1 && state.lastOperationId !== null && isCommitmentSettlement(value));

/** The same fact after one more change; `existed` is false only for a brand new record. */
export const nextCreatedAsSettlement = (
  createdBefore: boolean,
  existed: boolean,
  value: unknown,
): boolean => {
  if (value === null) return createdBefore;
  return isCommitmentSettlement(value) && (createdBefore || !existed);
};

/** IDs of records, deleted ones included, known to have been created by a payment. */
export const createdSettlementIds = (
  states: readonly SyncEntityStateRecord[],
  outbox: readonly SyncOutboxRecord[],
  data: FinanceData,
): Set<string> => {
  const values = new Map(data.transactions.map((item) => [item.id, item]));
  const known = new Map<string, boolean>();
  for (const state of states) {
    if (state.entityType !== 'transaction') continue;
    known.set(state.entityId, wasCreatedAsSettlement(state, values.get(state.entityId)));
  }
  const unsent = outbox
    .filter((record) => record.entityType === 'transaction' && !record.encryptedEnvelope)
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.mutationGroupIndex - right.mutationGroupIndex,
    );
  for (const record of unsent) {
    const { value } = parseSyncMutationIntent(record.canonicalPayload);
    const before = known.get(record.entityId);
    known.set(
      record.entityId,
      nextCreatedAsSettlement(before ?? false, before !== undefined, value),
    );
  }
  return new Set([...known].flatMap(([id, created]) => (created ? [id] : [])));
};
