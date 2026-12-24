import type { FinanceData } from '@/domain/types';
import { db, financeTables, type FinanceDatabase } from '../database';
import { readRawFinanceDataInTransaction, validateFinanceData } from '../finance-data';
import {
  ConflictChoiceUnavailableError,
  groupPendingConflicts,
  planConflictResolution,
  type ConflictResolutionSelection,
  type PendingConflictGroup,
} from './conflict-plan';
import { findEntity, mergeFinanceChanges, type FinanceEntityChange } from './finance-entities';
import { createdSettlementIds } from './settlements';
import { auditedFinanceTransaction } from './mutation-audit';
import { readLocalSyncSetup } from './repository';
import type { SyncConflictRecord, SyncInboxRecord } from './records';

export type { ConflictResolutionSelection } from './conflict-plan';

const OPERATION_ID = /^[A-Za-z0-9_-]{22}$/u;
const MAX_RESOLVED_OPERATION_IDS = 20;

export interface PendingConflictReview {
  readonly groups: readonly PendingConflictGroup[];
  readonly data: FinanceData;
  /** Transactions known to have come into being as a payment of an obligation. */
  readonly created: ReadonlySet<string>;
}

/** Everything one decision reads and writes, so an answer applies only to what was shown. */
export const conflictFingerprint = (
  { data, created }: Pick<PendingConflictReview, 'data' | 'created'>,
  group: PendingConflictGroup,
): string => {
  const plan = (selection: ConflictResolutionSelection): FinanceEntityChange[] | null => {
    try {
      return planConflictResolution(data, group, selection, created);
    } catch (error) {
      if (error instanceof ConflictChoiceUnavailableError) return null;
      throw error;
    }
  };
  const choices = [plan('local'), plan('remote')];
  return JSON.stringify([
    group.conflicts.map(({ id, remoteCanonicalProposal }) => [id, remoteCanonicalProposal]),
    choices,
    choices
      .flatMap((changes) => changes ?? [])
      .map(({ entityType, entityId }) => findEntity(data, entityType, entityId) ?? null),
  ]);
};

export class ConflictChangedError extends Error {
  constructor() {
    super('Razlika se u međuvremenu promenila. Zatvorite i pregledajte je ponovo.');
    this.name = 'ConflictChangedError';
  }
}

export class SyncConflictRepository {
  constructor(
    private readonly database: FinanceDatabase = db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  pending(vaultId: string): Promise<SyncConflictRecord[]> {
    return this.database.syncConflicts
      .where('[vaultId+resolutionState]')
      .equals([vaultId, 'pending'])
      .sortBy('detectedAt');
  }

  /** The decisions to make and the local data they are compared with. */
  async review(conflicts: readonly SyncConflictRecord[]): Promise<PendingConflictReview> {
    return this.database.transaction(
      'r',
      [
        ...financeTables(this.database),
        this.database.syncInbox,
        this.database.syncEntityStates,
        this.database.syncOutbox,
      ],
      async () => {
        const data = await readRawFinanceDataInTransaction(this.database);
        return {
          groups: await this.#group(conflicts),
          data,
          created: await this.#createdSettlements(data),
        };
      },
    );
  }

  async #createdSettlements(data: FinanceData): Promise<Set<string>> {
    return createdSettlementIds(
      await this.database.syncEntityStates.toArray(),
      await this.database.syncOutbox.toArray(),
      data,
    );
  }

  /**
   * Decides every pending group that depends on this one; see `groupPendingConflicts`.
   * With `shown`, nothing happens unless the decision still covers exactly those records.
   */
  async resolveOperationGroup(
    vaultId: string,
    mutationGroupId: string,
    selection: ConflictResolutionSelection,
    shown?: string,
  ): Promise<void> {
    const setup = await readLocalSyncSetup(this.database);
    if (!setup || setup.vault.vaultId !== vaultId) {
      throw new Error('Lokalno sync podešavanje ne pripada konfliktu.');
    }
    await auditedFinanceTransaction(
      [
        ...financeTables(this.database),
        this.database.syncConflicts,
        this.database.syncInbox,
        this.database.syncEntityStates,
      ],
      async (audit) => {
        const group = (await this.#group(await this.pending(vaultId))).find(({ conflicts }) =>
          conflicts.some((conflict) => conflict.mutationGroupId === mutationGroupId),
        );
        if (!group) throw new Error('Ova razlika je već rešena.');
        await this.#assertCompleteGroups(vaultId, group);

        const data = await readRawFinanceDataInTransaction(this.database);
        validateFinanceData(data);
        const created = await this.#createdSettlements(data);
        if (shown !== undefined && conflictFingerprint({ data, created }, group) !== shown) {
          throw new ConflictChangedError();
        }
        const planned = planConflictResolution(data, group, selection, created);
        // Deletions go first: they free the occurrence that a kept payment needs.
        const changes = [
          ...planned.filter((change) => change.value === null),
          ...planned.filter((change) => change.value !== null),
        ];
        if (!(await mergeFinanceChanges(this.database, changes))) {
          throw new ConflictChoiceUnavailableError();
        }
        const outbox = await this.database.syncOutbox.where('vaultId').equals(vaultId).toArray();
        const resolvedAt = this.now().toISOString();
        for (const { entityType, entityId, value } of changes) {
          const conflicts = group.conflicts.filter(
            (conflict) => conflict.entityType === entityType && conflict.entityId === entityId,
          );
          const state = await this.database.syncEntityStates.get(
            `${vaultId}:${entityType}:${entityId}`,
          );
          const answered = [
            state?.lastOperationId,
            ...conflicts.map((conflict) => conflict.remoteOperationId).reverse(),
            ...outbox
              .filter((record) => record.entityType === entityType && record.entityId === entityId)
              .map((record) => record.operationId),
            ...conflicts.map((conflict) => conflict.localOperationId),
          ].filter((id): id is string => Boolean(id && OPERATION_ID.test(id)));
          const resolutionOperationId = await audit.resolve(
            entityType,
            entityId,
            findEntity(data, entityType, entityId),
            value,
            [...new Set(answered)].slice(0, MAX_RESOLVED_OPERATION_IDS),
          );
          for (const conflict of conflicts) {
            await this.database.syncConflicts.put({
              ...conflict,
              resolutionState: selection === 'local' ? 'resolved-local' : 'resolved-remote',
              resolvedAt,
              resolutionOperationId,
            });
          }
        }
      },
      this.database,
      this.now,
    );
  }

  async #group(conflicts: readonly SyncConflictRecord[]): Promise<PendingConflictGroup[]> {
    const inbox = await this.database.syncInbox.bulkGet(
      conflicts.map((conflict) => conflict.remoteOperationId),
    );
    return groupPendingConflicts(
      conflicts,
      inbox.filter((record): record is SyncInboxRecord => record !== undefined),
    );
  }

  /** Part of a group may already be decided, but no record of it may be missing. */
  async #assertCompleteGroups(vaultId: string, group: PendingConflictGroup): Promise<void> {
    for (const mutationGroupId of new Set(
      group.conflicts.map((conflict) => conflict.mutationGroupId!),
    )) {
      const records = (
        await this.database.syncConflicts
          .where('[vaultId+mutationGroupId]')
          .equals([vaultId, mutationGroupId])
          .toArray()
      ).sort((left, right) => (left.mutationGroupIndex ?? 0) - (right.mutationGroupIndex ?? 0));
      if (
        records.length !== records[0]?.mutationGroupSize ||
        records.some((record, index) => record.mutationGroupIndex !== index)
      ) {
        throw new Error('Podaci o ovoj razlici nisu potpuni. Sinhronizujte pa pokušajte ponovo.');
      }
    }
  }
}
