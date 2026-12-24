import { z } from 'zod';
import { isGoalCompletionEvent } from '@/domain/goals';
import { commitmentFundingKey } from '@/domain/payments';
import {
  SYNC_FINANCIAL_ENTITY_TYPES,
  entityPreconditionSchema,
  entityResultSchema,
  operationTombstoneSchema,
  type SyncFinancialEntityType,
} from '@/domain/sync/operation';
import type { FinanceData, LedgerTransaction, PlannedEvent } from '@/domain/types';
import {
  entityKey,
  findEntity,
  canMergeFinanceChanges,
  keepDeviceSettings,
  lastChangePerEntity,
  withFinanceChanges,
  type EntityValue,
  type FinanceEntityChange,
} from './finance-entities';
import type { SyncConflictRecord, SyncInboxRecord } from './records';
import { isCommitmentSettlement, settleTheSame, withoutObligation } from './settlements';

const entityTypeSchema = z.enum(SYNC_FINANCIAL_ENTITY_TYPES);
const remoteProposalSchema = z.strictObject({
  value: z.unknown().nullable(),
  tombstone: z.unknown().nullable(),
});

/** Where the remote operation came from and the entity state it produced on its device. */
export const remoteOriginSchema = z.object({
  deviceId: z.string(),
  deviceSequence: z.number().int().positive(),
  lamportTime: z.number().int().nonnegative(),
  precondition: entityPreconditionSchema,
  result: entityResultSchema,
});
export type RemoteOrigin = z.infer<typeof remoteOriginSchema>;

const causalMetadataSchema = z.object({
  remoteOrigin: remoteOriginSchema.optional(),
  remotePrecondition: entityPreconditionSchema.optional(),
  remoteResolves: z.array(z.string()).optional(),
  localState: entityPreconditionSchema.nullish(),
  cause: z.enum(['finance-integrity', 'concurrent-change']).optional(),
});

export const readCausalMetadata = (
  conflict: SyncConflictRecord,
): z.infer<typeof causalMetadataSchema> => {
  const parsed = causalMetadataSchema.safeParse(JSON.parse(conflict.causalMetadata) as unknown);
  return parsed.success ? parsed.data : {};
};

export const readRemoteProposal = (conflict: SyncConflictRecord) => {
  const proposal = remoteProposalSchema.parse(
    JSON.parse(conflict.remoteCanonicalProposal) as unknown,
  );
  if ((proposal.value === null) === (proposal.tombstone === null)) {
    throw new Error('Udaljeni predlog konflikta nije konzistentan.');
  }
  if (
    proposal.value !== null &&
    (typeof proposal.value !== 'object' ||
      (proposal.value as { id?: unknown }).id !== conflict.entityId)
  ) {
    throw new Error('Predlog konflikta nema očekivani identitet entiteta.');
  }
  return {
    entityType: entityTypeSchema.parse(conflict.entityType),
    entityId: conflict.entityId,
    value: proposal.value as EntityValue | null,
    tombstone:
      proposal.tombstone === null ? null : operationTombstoneSchema.parse(proposal.tombstone),
  };
};

const existsLocally = (conflict: SyncConflictRecord): boolean =>
  (JSON.parse(conflict.localCanonicalProposal) as { id?: unknown } | null)?.id ===
  conflict.entityId;

/** Mutation groups that only make sense as a single decision. */
export interface PendingConflictGroup {
  readonly id: string;
  /** The device that made the newest of these changes. */
  readonly deviceId?: string;
  /** Oldest remote operation first. */
  readonly conflicts: readonly SyncConflictRecord[];
}

type ConflictOrigin = Pick<
  SyncInboxRecord,
  'operationId' | 'deviceId' | 'deviceSequence' | 'serverCursor'
>;

/**
 * Joins mutation groups from one device when they change the same entity, or when
 * one refers to an entity that so far exists only in the other. Deciding them one
 * by one would answer an older remote state than the one that device already has.
 * A decision made elsewhere joins the changes it answers, whoever made them.
 */
export const groupPendingConflicts = (
  conflicts: readonly SyncConflictRecord[],
  inbox: readonly ConflictOrigin[] = [],
): PendingConflictGroup[] => {
  const inboxById = new Map(inbox.map((record) => [record.operationId, record]));
  const described = conflicts
    .filter((conflict) => conflict.mutationGroupId && conflict.entityType !== 'snapshot')
    .map((conflict) => {
      const metadata = readCausalMetadata(conflict);
      const received = inboxById.get(conflict.remoteOperationId);
      const origin = metadata.remoteOrigin ?? received;
      return {
        conflict,
        deviceId: origin?.deviceId,
        sequence: origin?.deviceSequence ?? 0,
        cursor: received?.serverCursor ?? 0,
        answers: metadata.remoteResolves ?? [],
      };
    })
    .sort(
      (left, right) =>
        left.cursor - right.cursor ||
        left.conflict.detectedAt.localeCompare(right.conflict.detectedAt) ||
        left.sequence - right.sequence ||
        (left.conflict.mutationGroupIndex ?? 0) - (right.conflict.mutationGroupIndex ?? 0),
    );
  type Item = (typeof described)[number];
  const belongTogether = (left: Item, right: Item): boolean =>
    left.conflict.mutationGroupId === right.conflict.mutationGroupId ||
    right.answers.includes(left.conflict.remoteOperationId) ||
    (left.deviceId !== undefined &&
      left.deviceId === right.deviceId &&
      ((left.conflict.entityType === right.conflict.entityType &&
        left.conflict.entityId === right.conflict.entityId) ||
        (!existsLocally(left.conflict) &&
          right.conflict.remoteCanonicalProposal.includes(left.conflict.entityId))));
  let groups: Item[][] = [];
  for (const item of described) {
    const linked = groups.filter((group) => group.some((other) => belongTogether(other, item)));
    groups = [...groups.filter((group) => !linked.includes(group)), [...linked.flat(), item]];
  }
  return groups.map((group) => {
    const ordered = described.filter((item) => group.includes(item));
    return {
      id: ordered[0].conflict.mutationGroupId!,
      deviceId: ordered.at(-1)!.deviceId,
      conflicts: ordered.map(({ conflict }) => conflict),
    };
  });
};

export const remoteChanges = (group: PendingConflictGroup): FinanceEntityChange[] =>
  lastChangePerEntity(group.conflicts.map(readRemoteProposal));

const eventFundingKey = (eventId: string): string => `event-funding:${eventId}`;

/** Transfers that exist only because this payment was made. */
const fundingOf = (payment: LedgerTransaction, data: FinanceData): LedgerTransaction[] => {
  const keys = [
    ...(payment.source === 'commitment' && payment.occurrenceKey
      ? [commitmentFundingKey(payment.occurrenceKey)]
      : []),
    ...(payment.plannedEventId ? [eventFundingKey(payment.plannedEventId)] : []),
  ];
  return data.transactions.filter(
    (item) => item.occurrenceKey && keys.includes(item.occurrenceKey),
  );
};

/** Local settlements of the periods and events that the remote group also settles. */
export const rivalSettlements = (
  data: FinanceData,
  remote: readonly FinanceEntityChange[],
): LedgerTransaction[] => {
  const incoming = remote.flatMap(({ entityType, value }) =>
    entityType === 'transaction' && value ? [value as unknown as LedgerTransaction] : [],
  );
  const decided = new Set(remote.map((change) => entityKey(change.entityType, change.entityId)));
  const merged = withFinanceChanges(data, remote);
  const rivals = data.transactions.filter((local) =>
    incoming.some(
      (candidate) => candidate.id !== local.id && settleTheSame(local, candidate, merged),
    ),
  );
  return [...new Set(rivals.flatMap((rival) => [rival, ...fundingOf(rival, data)]))].filter(
    (rival) => !decided.has(entityKey('transaction', rival.id)),
  );
};

/**
 * A payment that loses to another one. If the expense existed before it was linked to the
 * obligation, or that is not known, the money was spent and only the link goes away.
 */
export const losesOnlyItsLink = (
  rival: LedgerTransaction,
  data: FinanceData,
  created: ReadonlySet<string>,
): boolean =>
  isCommitmentSettlement(rival) && !created.has(rival.id) && fundingOf(rival, data).length === 0;

/**
 * Expenses another device linked to an obligation settled here. Keeping the local payment
 * must not erase them, although this device has never stored them as ordinary expenses.
 */
const remoteExpensesToKeep = (
  data: FinanceData,
  group: PendingConflictGroup,
  created: ReadonlySet<string>,
): LedgerTransaction[] =>
  remoteChanges(group).flatMap(({ entityType, entityId, value }) => {
    if (entityType !== 'transaction' || !isCommitmentSettlement(value)) return [];
    if (findEntity(data, entityType, entityId)) return [];
    const first = group.conflicts.find(
      (conflict) => conflict.entityType === entityType && conflict.entityId === entityId,
    )!;
    const { remoteOrigin, remotePrecondition } = readCausalMetadata(first);
    const met = remoteOrigin?.precondition ?? remotePrecondition;
    // Deleted here while it was changed there: keeping this device's choice deletes it.
    if (met && met.entityVersion > 0 && !met.tombstone) return [];
    const paidIntoBeing =
      met?.entityVersion === 0 && isCommitmentSettlement(readRemoteProposal(first).value);
    const payment = value as unknown as LedgerTransaction;
    const funded = remoteChanges(group).some(
      (change) =>
        (change.value as { occurrenceKey?: string } | null)?.occurrenceKey ===
        commitmentFundingKey(payment.occurrenceKey!),
    );
    return paidIntoBeing || funded || created.has(entityId) ? [] : [withoutObligation(payment)];
  });

/** Everything linked to a settlement; the other device may have rejected all of it. */
const linkedSettlementRecords = (
  data: FinanceData,
  remote: readonly FinanceEntityChange[],
): FinanceEntityChange[] => {
  const linked = new Map<string, FinanceEntityChange>();
  const include = (entityType: SyncFinancialEntityType, value: { id: string } | undefined) => {
    if (!value || linked.has(entityKey(entityType, value.id))) return;
    linked.set(entityKey(entityType, value.id), {
      entityType,
      entityId: value.id,
      value: value,
    });
    if (entityType === 'transaction') {
      const transaction = value as LedgerTransaction;
      for (const funding of fundingOf(transaction, data)) include('transaction', funding);
      include(
        'planned-event',
        data.plannedEvents.find((item) => item.id === transaction.plannedEventId),
      );
      include(
        'debt-payment',
        data.debtPayments.find((item) => item.id === transaction.debtPaymentId),
      );
    } else if (entityType === 'planned-event') {
      const event = value as PlannedEvent;
      include(
        'transaction',
        data.transactions.find((item) => item.id === event.paidTransactionId),
      );
      include(
        'goal',
        data.goals.find((item) => item.id === event.linkedGoalId && item.usedAt),
      );
    } else if (entityType === 'debt-payment') {
      const { transactionId } = value as { id: string; transactionId?: string };
      include(
        'transaction',
        data.transactions.find((item) => item.id === transactionId),
      );
    }
  };
  for (const { entityType, entityId } of remote) {
    include(entityType, findEntity(data, entityType, entityId));
  }
  for (const rival of rivalSettlements(data, remote)) include('transaction', rival);
  return [...linked.values()];
};

export class ConflictChoiceUnavailableError extends Error {
  constructor() {
    super(
      'Izmena sa drugog uređaja se ne slaže sa podacima na ovom uređaju. ' +
        'Ako želite nju, zadržite je na uređaju na kojem je napravljena.',
    );
    this.name = 'ConflictChoiceUnavailableError';
  }
}

export type ConflictResolutionSelection = 'local' | 'remote';

/**
 * The complete final value of every record the decision covers. The caller sends all
 * of them in one signed group, so the other device reaches the same result or none.
 * `created` names the transactions known to have come into being as a payment.
 */
export const planConflictResolution = (
  data: FinanceData,
  group: PendingConflictGroup,
  selection: ConflictResolutionSelection,
  created: ReadonlySet<string>,
): FinanceEntityChange[] => {
  const remote = remoteChanges(group).map((change) => keepDeviceSettings(change, data.settings[0]));
  if (selection === 'local') {
    const kept = remote.map(({ entityType, entityId }) => ({
      entityType,
      entityId,
      value: findEntity(data, entityType, entityId) ?? null,
    }));
    const decided = new Set(kept.map((change) => entityKey(change.entityType, change.entityId)));
    const local = [
      ...kept,
      ...linkedSettlementRecords(data, remote).filter(
        (change) => !decided.has(entityKey(change.entityType, change.entityId)),
      ),
    ];
    const withExpenses = lastChangePerEntity([
      ...local,
      ...remoteExpensesToKeep(data, group, created).map((value) => ({
        entityType: 'transaction' as const,
        entityId: value.id,
        value: value as unknown as EntityValue,
      })),
    ]);
    return canMergeFinanceChanges(data, withExpenses) ? withExpenses : local;
  }

  const withdrawn = rivalSettlements(data, remote).map((rival) => ({
    entityType: 'transaction' as const,
    entityId: rival.id,
    value: losesOnlyItsLink(rival, data, created)
      ? (withoutObligation(rival) as unknown as EntityValue)
      : null,
  }));
  const changes: FinanceEntityChange[] = [...remote, ...withdrawn];
  const merged = withFinanceChanges(data, changes);
  // A goal counts as used only while a paid event from its own account exists.
  for (const goal of merged.goals) {
    if (
      goal.usedAt &&
      withdrawn.length > 0 &&
      !merged.plannedEvents.some(
        (event) => event.paidTransactionId && isGoalCompletionEvent(goal, event),
      )
    ) {
      const { usedAt: _usedAt, ...reopened } = goal;
      void _usedAt;
      changes.push({ entityType: 'goal', entityId: goal.id, value: reopened });
    }
  }
  if (!canMergeFinanceChanges(data, changes)) {
    throw new ConflictChoiceUnavailableError();
  }
  return lastChangePerEntity(changes);
};
