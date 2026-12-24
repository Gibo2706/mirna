import Dexie from 'dexie';
import { canonicalizeJson } from '@/domain/sync/canonical';
import {
  createEncryptedOperation,
  hashEntityState,
  hashSyncOperation,
  nextLamportTime,
  operationResultStateHash,
  parseOperationEnvelope,
  parseSyncOperation,
  protocolOperationDefaults,
  type AcceptedOperationEnvelopeV1,
  type CausalFrontierV1,
  type OperationEnvelopeV1,
  type OperationTombstoneV1,
  type SyncFinancialEntityType,
  type SyncOperationV1,
} from '@/domain/sync/operation';
import { db, financeTables, type FinanceDatabase } from '../database';
import {
  groupPendingConflicts,
  readCausalMetadata,
  readRemoteProposal,
  type RemoteOrigin,
} from './conflict-plan';
import { entityKey, entityTable, mergeFinanceChanges, type EntityValue } from './finance-entities';
import { normalizeSyncJsonValue, parseSyncMutationIntent } from './mutation-audit';
import { nextCreatedAsSettlement, wasCreatedAsSettlement } from './settlements';
import {
  SYNC_METADATA_RECORD_ID,
  type LocalSyncSetup,
  type SyncConflictRecord,
  type SyncEntityStateRecord,
  type SyncInboxRecord,
  type SyncMetadataRecord,
  type SyncOutboxRecord,
  type SyncKeyRecord,
} from './records';
import { readLocalSyncSetup } from './repository';

export class LocalOperationStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalOperationStateError';
  }
}

export class OperationChainGapError extends LocalOperationStateError {
  constructor() {
    super('Prekinut je per-device lanac operacija.');
    this.name = 'OperationChainGapError';
  }
}

export interface OpenedRemoteOperation {
  readonly acceptedEnvelope: AcceptedOperationEnvelopeV1;
  readonly operation: SyncOperationV1;
  readonly operationHash: string;
}

const entityStateId = (
  vaultId: string,
  entityType: SyncFinancialEntityType,
  entityId: string,
): string => `${vaultId}:${entityType}:${entityId}`;

const frontierId = (vaultId: string, deviceId: string): string => `${vaultId}:${deviceId}`;

const stateFromValue = async (
  vaultId: string,
  entityType: SyncFinancialEntityType,
  entityId: string,
  valueInput: unknown,
  updatedAt: string,
): Promise<SyncEntityStateRecord> => {
  const value = normalizeSyncJsonValue(valueInput);
  return {
    id: entityStateId(vaultId, entityType, entityId),
    vaultId,
    entityType,
    entityId,
    entityVersion: 1,
    stateHash: await hashEntityState({
      entityType,
      entityId,
      entityVersion: 1,
      value,
      tombstone: null,
    }),
    tombstone: false,
    canonicalTombstone: undefined,
    lastOperationId: null,
    lastDeviceId: null,
    lastDeviceSequence: 0,
    lastLamportTime: 0,
    updatedAt,
  };
};

/** The fields that decide whether one remote change may follow the local entity state. */
interface RemoteStep {
  readonly operationId: string;
  readonly entityType: SyncFinancialEntityType;
  readonly entityId: string;
  readonly value: EntityValue | null;
  readonly tombstone: OperationTombstoneV1 | null;
  readonly origin: RemoteOrigin;
  readonly resolves: readonly string[];
}

const remoteStepState = (
  vaultId: string,
  step: RemoteStep,
  updatedAt: string,
): SyncEntityStateRecord => ({
  id: entityStateId(vaultId, step.entityType, step.entityId),
  vaultId,
  entityType: step.entityType,
  entityId: step.entityId,
  entityVersion: step.origin.result.entityVersion,
  stateHash: step.origin.result.stateHash,
  tombstone: step.origin.result.tombstone,
  canonicalTombstone: step.tombstone ? canonicalizeJson(step.tombstone) : undefined,
  lastOperationId: step.operationId,
  lastDeviceId: step.origin.deviceId,
  lastDeviceSequence: step.origin.deviceSequence,
  lastLamportTime: step.origin.lamportTime,
  updatedAt,
});

/** The entity state after an acceptable step, or `null` when a person has to decide. */
const acceptRemoteStep = (
  current: SyncEntityStateRecord | null,
  step: RemoteStep,
  resolvesPendingConflict: boolean,
  next: SyncEntityStateRecord,
): SyncEntityStateRecord | null => {
  const { precondition, result } = step.origin;
  const preconditionMatches = current
    ? precondition.entityVersion === current.entityVersion &&
      precondition.stateHash === current.stateHash &&
      precondition.tombstone === current.tombstone
    : precondition.entityVersion === 0 &&
      precondition.stateHash === null &&
      !precondition.tombstone;
  if (
    current &&
    result.stateHash === current.stateHash &&
    result.tombstone === current.tombstone &&
    result.entityVersion <= current.entityVersion
  ) {
    return current;
  }
  if (current?.tombstone && result.tombstone && !preconditionMatches) {
    // Both devices deleted it. Keep the same tombstone everywhere, whatever the order.
    const currentWins =
      current.entityVersion > result.entityVersion ||
      (current.entityVersion === result.entityVersion && current.stateHash > result.stateHash);
    return currentWins ? current : next;
  }
  const resultMatches =
    current?.stateHash === result.stateHash && current.tombstone === result.tombstone;
  return preconditionMatches || resultMatches || resolvesPendingConflict ? next : null;
};

/** Whether a transaction came into being as a payment, judged from pending remote changes. */
const createdInConflicts = (conflicts: readonly SyncConflictRecord[]): boolean => {
  const steps = conflicts
    .map((conflict) => ({
      value: readRemoteProposal(conflict).value,
      precondition: readCausalMetadata(conflict).remoteOrigin?.precondition,
    }))
    .sort(
      (left, right) =>
        (left.precondition?.entityVersion ?? 1) - (right.precondition?.entityVersion ?? 1),
    );
  return steps.reduce(
    (created, { value, precondition }) =>
      nextCreatedAsSettlement(created, precondition?.entityVersion !== 0, value),
    false,
  );
};

/** The state after a change, with the local note about how the transaction came to be. */
const withSettlementOrigin = (
  next: SyncEntityStateRecord,
  previous: {
    readonly state: SyncEntityStateRecord | null | undefined;
    readonly value: unknown;
    readonly answered: readonly SyncConflictRecord[];
  },
  value: unknown,
): SyncEntityStateRecord =>
  next.entityType === 'transaction'
    ? {
        ...next,
        createdAsSettlement: nextCreatedAsSettlement(
          previous.state
            ? wasCreatedAsSettlement(previous.state, previous.value)
            : createdInConflicts(previous.answered),
          next.entityVersion > 1,
          value,
        ),
      }
    : next;

const stepFromOperation = (operation: SyncOperationV1): RemoteStep => ({
  operationId: operation.operationId,
  entityType: operation.command.entityType,
  entityId: operation.command.entityId,
  value: operation.command.value as EntityValue | null,
  tombstone: operation.command.tombstone,
  origin: {
    deviceId: operation.deviceId,
    deviceSequence: operation.deviceSequence,
    lamportTime: operation.lamportTime,
    precondition: operation.command.precondition,
    result: operation.command.result,
  },
  resolves: operation.resolvesOperationIds ?? [],
});

const operationEnvelopeFromRecord = (record: SyncOutboxRecord): OperationEnvelopeV1 => {
  if (!record.encryptedEnvelope) {
    throw new LocalOperationStateError('Outbox operacija nema šifrovani envelope.');
  }
  try {
    const envelope = parseOperationEnvelope(JSON.parse(record.encryptedEnvelope) as unknown);
    if (
      envelope.operationId !== record.operationId ||
      envelope.deviceId !== record.deviceId ||
      envelope.deviceSequence !== record.deviceSequence ||
      envelope.keyEpoch !== record.keyEpoch
    ) {
      throw new Error('mismatch');
    }
    return envelope;
  } catch {
    throw new LocalOperationStateError('Outbox envelope je neispravan.');
  }
};

const compareOutbox = (left: SyncOutboxRecord, right: SyncOutboxRecord): number =>
  left.createdAt.localeCompare(right.createdAt) ||
  left.mutationGroupId.localeCompare(right.mutationGroupId) ||
  left.mutationGroupIndex - right.mutationGroupIndex;

const assertCompleteGroup = (records: readonly SyncOutboxRecord[]): void => {
  const first = records[0];
  if (
    !first ||
    records.length !== first.mutationGroupSize ||
    records.some(
      (record, index) =>
        record.mutationGroupId !== first.mutationGroupId ||
        record.mutationGroupSize !== first.mutationGroupSize ||
        record.mutationGroupIndex !== index,
    )
  ) {
    throw new LocalOperationStateError('Outbox mutation grupa nije kompletna.');
  }
};

const assertConsistentGroupRemainder = (records: readonly SyncOutboxRecord[]): void => {
  const first = records[0];
  const indexes = new Set(records.map((record) => record.mutationGroupIndex));
  if (
    !first ||
    indexes.size !== records.length ||
    records.some(
      (record) =>
        record.mutationGroupId !== first.mutationGroupId ||
        record.mutationGroupSize !== first.mutationGroupSize ||
        record.mutationGroupIndex < 0 ||
        record.mutationGroupIndex >= first.mutationGroupSize,
    )
  ) {
    throw new LocalOperationStateError('Preostali outbox mutation zapisi nisu konzistentni.');
  }
};

const causalFrontierFromRows = (
  rows: readonly {
    deviceId: string;
    lastDeviceSequence: number;
    lastOperationHash: string | null;
  }[],
): CausalFrontierV1 =>
  rows
    .filter((row) => row.lastDeviceSequence > 0 && row.lastOperationHash !== null)
    .map((row) => ({
      deviceId: row.deviceId,
      deviceSequence: row.lastDeviceSequence,
      operationHash: row.lastOperationHash!,
    }))
    // The protocol orders device IDs by code unit; a locale would sort "a" before "B".
    .sort((left, right) => (left.deviceId < right.deviceId ? -1 : 1));

export class SyncOperationRepository {
  constructor(
    private readonly database: FinanceDatabase = db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  readSetup(): Promise<LocalSyncSetup | undefined> {
    return readLocalSyncSetup(this.database);
  }

  readMetadata(): Promise<SyncMetadataRecord | undefined> {
    return this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);
  }

  readVaultKey(vaultId: string, keyEpoch: number): Promise<SyncKeyRecord | undefined> {
    return this.database.syncKeys.where('[vaultId+keyEpoch]').equals([vaultId, keyEpoch]).first();
  }

  pendingLocalOperationCount(vaultId: string): Promise<number> {
    return this.database.syncOutbox.where('vaultId').equals(vaultId).count();
  }

  async compactionStats(
    vaultId: string,
    afterServerCursor: number,
  ): Promise<{
    readonly operationCount: number;
    readonly encryptedBytes: number;
    readonly pendingConflictCount: number;
  }> {
    const [records, pendingConflictCount] = await Promise.all([
      this.database.syncInbox
        .where('vaultId')
        .equals(vaultId)
        .filter((record) => record.serverCursor > afterServerCursor)
        .toArray(),
      this.database.syncConflicts
        .where('[vaultId+resolutionState]')
        .equals([vaultId, 'pending'])
        .count(),
    ]);
    return {
      operationCount: records.length,
      encryptedBytes: records.reduce(
        (total, record) => total + new TextEncoder().encode(record.encryptedEnvelope).byteLength,
        0,
      ),
      pendingConflictCount,
    };
  }

  async prepareNextGroup(
    setup: LocalSyncSetup,
    vaultMasterKey: Uint8Array,
  ): Promise<readonly SyncOutboxRecord[]> {
    const pending = (
      await this.database.syncOutbox.where('vaultId').equals(setup.vault.vaultId).toArray()
    )
      .filter((record) => record.state !== 'uploading')
      .sort(compareOutbox);
    const first = pending[0];
    if (!first) return [];
    const group = pending
      .filter((record) => record.mutationGroupId === first.mutationGroupId)
      .sort((left, right) => left.mutationGroupIndex - right.mutationGroupIndex);
    assertConsistentGroupRemainder(group);
    if (group.every((record) => record.encryptedEnvelope)) return group;
    assertCompleteGroup(group);
    if (group.some((record) => record.encryptedEnvelope)) {
      throw new LocalOperationStateError('Outbox mutation grupa je delimično pripremljena.');
    }

    return this.database.transaction(
      'rw',
      [
        ...financeTables(this.database),
        this.database.syncOutbox,
        this.database.syncFrontier,
        this.database.syncEntityStates,
        this.database.syncConflicts,
        this.database.syncInbox,
      ],
      async () => {
        const currentGroup = (
          await this.database.syncOutbox.where('vaultId').equals(setup.vault.vaultId).toArray()
        )
          .filter((record) => record.mutationGroupId === first.mutationGroupId)
          .sort((left, right) => left.mutationGroupIndex - right.mutationGroupIndex);
        assertCompleteGroup(currentGroup);
        const frontierRows = await this.database.syncFrontier
          .where('vaultId')
          .equals(setup.vault.vaultId)
          .toArray();
        const states = await this.database.syncEntityStates
          .where('vaultId')
          .equals(setup.vault.vaultId)
          .toArray();
        let maximumLamport = states.reduce(
          (maximum, state) => Math.max(maximum, state.lastLamportTime),
          0,
        );
        const frontierByDevice = new Map(frontierRows.map((row) => [row.deviceId, row]));
        const stateById = new Map(states.map((state) => [state.id, state]));
        const prepared: SyncOutboxRecord[] = [];

        for (const record of currentGroup) {
          const intent = parseSyncMutationIntent(record.canonicalPayload);
          if (
            intent.mutationGroupId !== record.mutationGroupId ||
            intent.mutationGroupIndex !== record.mutationGroupIndex ||
            intent.mutationGroupSize !== record.mutationGroupSize ||
            intent.entityType !== record.entityType ||
            intent.entityId !== record.entityId ||
            intent.commandType !== record.command
          ) {
            throw new LocalOperationStateError(
              'Outbox intent i indeksirani metapodaci se ne poklapaju.',
            );
          }
          const stateId = entityStateId(setup.vault.vaultId, intent.entityType, intent.entityId);
          const stateBefore = stateById.get(stateId);
          let state = stateBefore;
          if (!state && intent.previousValue !== null) {
            state = await Dexie.waitFor(
              stateFromValue(
                setup.vault.vaultId,
                intent.entityType,
                intent.entityId,
                intent.previousValue,
                record.createdAt,
              ),
            );
          }
          const answered = intent.resolvesOperationIds
            ? await this.#conflictsClosedBy(setup.vault.vaultId, record.operationId)
            : [];
          const resolvedState = await this.#newestRemoteState(setup.vault.vaultId, answered);
          if (resolvedState && resolvedState.entityVersion > (state?.entityVersion ?? 0)) {
            // A decision follows the newest version it answers, so the other device can
            // accept it. The intent already carries the complete chosen value.
            state = resolvedState;
            maximumLamport = Math.max(maximumLamport, resolvedState.lastLamportTime);
          } else if (state && !state.tombstone) {
            if (intent.previousValue === null) {
              throw new LocalOperationStateError(
                'Outbox precondition nema prethodnu živu vrednost.',
              );
            }
            const previousHash = await Dexie.waitFor(
              hashEntityState({
                entityType: intent.entityType,
                entityId: intent.entityId,
                entityVersion: state.entityVersion,
                value: intent.previousValue,
                tombstone: null,
              }),
            );
            if (previousHash !== state.stateHash) {
              throw new LocalOperationStateError(
                'Lokalni entitet se promenio mimo outbox redosleda.',
              );
            }
          }
          const precondition = state
            ? {
                entityVersion: state.entityVersion,
                stateHash: state.stateHash,
                tombstone: state.tombstone,
              }
            : { entityVersion: 0, stateHash: null, tombstone: false };
          const ownFrontier = frontierByDevice.get(setup.device.deviceId);
          const deviceSequence = (ownFrontier?.lastDeviceSequence ?? 0) + 1;
          const previousOperationHash = ownFrontier?.lastOperationHash ?? null;
          const causalFrontier = causalFrontierFromRows([...frontierByDevice.values()]);
          maximumLamport = nextLamportTime(maximumLamport);
          const createdAt = record.createdAt;
          const tombstone = intent.commandType.endsWith('.delete')
            ? {
                entityType: intent.entityType,
                entityId: intent.entityId,
                entityVersion: precondition.entityVersion + 1,
                previousStateHash: precondition.stateHash!,
                deletionOperationId: record.operationId,
                deletingDeviceId: setup.device.deviceId,
                deviceSequence,
                lamportTime: maximumLamport,
                causalFrontier,
                deletedAt: createdAt,
              }
            : null;
          const provisional = parseSyncOperation({
            ...protocolOperationDefaults,
            vaultId: setup.vault.vaultId,
            operationId: record.operationId,
            mutationGroupId: record.mutationGroupId,
            mutationGroupIndex: record.mutationGroupIndex,
            mutationGroupSize: record.mutationGroupSize,
            deviceId: setup.device.deviceId,
            deviceSequence,
            lamportTime: maximumLamport,
            causalFrontier,
            ...(intent.resolvesOperationIds
              ? { resolvesOperationIds: intent.resolvesOperationIds }
              : {}),
            command: {
              type: intent.commandType,
              entityType: intent.entityType,
              entityId: intent.entityId,
              precondition,
              result: {
                entityVersion: precondition.entityVersion + 1,
                stateHash: 'A'.repeat(43),
                tombstone: tombstone !== null,
              },
              value: intent.value,
              tombstone,
            },
            previousOperationHash,
            keyEpoch: setup.vault.keyEpoch,
            createdAt,
          });
          const operation = parseSyncOperation({
            ...provisional,
            command: {
              ...provisional.command,
              result: {
                ...provisional.command.result,
                stateHash: await Dexie.waitFor(operationResultStateHash(provisional)),
              },
            },
          });
          const envelope = await Dexie.waitFor(
            createEncryptedOperation({
              operation,
              vaultMasterKey,
              signingPrivateKey: setup.device.signingPrivateKey,
            }),
          );
          const operationHash = await Dexie.waitFor(hashSyncOperation(operation));
          const now = this.now().toISOString();
          const nextRecord: SyncOutboxRecord = {
            ...record,
            deviceSequence,
            state: 'encrypted',
            encryptedEnvelope: canonicalizeJson(envelope),
            updatedAt: now,
          };
          const nextState = withSettlementOrigin(
            {
              id: stateId,
              vaultId: setup.vault.vaultId,
              entityType: intent.entityType,
              entityId: intent.entityId,
              entityVersion: operation.command.result.entityVersion,
              stateHash: operation.command.result.stateHash,
              tombstone: operation.command.result.tombstone,
              canonicalTombstone: operation.command.tombstone
                ? canonicalizeJson(operation.command.tombstone)
                : undefined,
              lastOperationId: operation.operationId,
              lastDeviceId: operation.deviceId,
              lastDeviceSequence: operation.deviceSequence,
              lastLamportTime: operation.lamportTime,
              updatedAt: now,
            },
            { state: stateBefore, value: intent.previousValue, answered },
            intent.value,
          );
          const nextFrontier = {
            id: frontierId(setup.vault.vaultId, setup.device.deviceId),
            vaultId: setup.vault.vaultId,
            deviceId: setup.device.deviceId,
            lastDeviceSequence: deviceSequence,
            lastOperationHash: operationHash,
            acknowledgedServerCursor: ownFrontier?.acknowledgedServerCursor ?? 0,
            updatedAt: now,
          };
          await Promise.all([
            this.database.syncOutbox.put(nextRecord),
            this.database.syncEntityStates.put(nextState),
            this.database.syncFrontier.put(nextFrontier),
          ]);
          prepared.push(nextRecord);
          stateById.set(stateId, nextState);
          frontierByDevice.set(setup.device.deviceId, nextFrontier);
        }
        return prepared;
      },
    );
  }

  envelopes(records: readonly SyncOutboxRecord[]): readonly OperationEnvelopeV1[] {
    return records.map(operationEnvelopeFromRecord);
  }

  async markUploadFailed(operationId: string): Promise<void> {
    const record = await this.database.syncOutbox.get(operationId);
    if (!record) return;
    await this.database.syncOutbox.put({
      ...record,
      state: 'failed',
      attemptCount: record.attemptCount + 1,
      updatedAt: this.now().toISOString(),
    });
  }

  async recordAcceptedLocal(
    setup: LocalSyncSetup,
    record: SyncOutboxRecord,
    serverCursor: number,
    operationHash: string,
  ): Promise<void> {
    const envelope = operationEnvelopeFromRecord(record);
    const now = this.now().toISOString();
    await this.database.transaction(
      'rw',
      [this.database.syncOutbox, this.database.syncInbox],
      async () => {
        const current = await this.database.syncOutbox.get(record.id);
        if (!current || current.encryptedEnvelope !== record.encryptedEnvelope) {
          throw new LocalOperationStateError('Outbox operacija se promenila tokom slanja.');
        }
        await this.database.syncInbox.put({
          id: record.operationId,
          vaultId: setup.vault.vaultId,
          operationId: record.operationId,
          serverCursor,
          deviceId: record.deviceId,
          deviceSequence: record.deviceSequence,
          operationHash,
          mutationGroupId: record.mutationGroupId,
          mutationGroupIndex: record.mutationGroupIndex,
          mutationGroupSize: record.mutationGroupSize,
          state: 'applied',
          encryptedEnvelope: canonicalizeJson(envelope),
          receivedAt: now,
          processedAt: now,
        });
        await this.database.syncOutbox.delete(record.id);
      },
    );
  }

  async stageRemoteOperations(
    setup: LocalSyncSetup,
    operations: readonly OpenedRemoteOperation[],
    nextCursor: number,
  ): Promise<void> {
    await this.database.transaction(
      'rw',
      [this.database.syncInbox, this.database.syncFrontier, this.database.syncMetadata],
      async () => {
        const metadata = await this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);
        if (!metadata || metadata.vaultId !== setup.vault.vaultId) {
          throw new LocalOperationStateError('Sync metadata nedostaje.');
        }
        for (const opened of operations) {
          const { operation, acceptedEnvelope, operationHash } = opened;
          const { serverCursor: acceptedServerCursor, ...rawEnvelope } = acceptedEnvelope;
          const envelope = parseOperationEnvelope(rawEnvelope);
          const existing = await this.database.syncInbox.get(operation.operationId);
          if (existing) {
            if (
              existing.serverCursor !== acceptedServerCursor ||
              existing.encryptedEnvelope !== canonicalizeJson(envelope)
            ) {
              throw new LocalOperationStateError('Server je vratio fork postojeće operacije.');
            }
            continue;
          }
          if (operation.deviceSequence > 1) {
            const predecessor = await this.database.syncInbox
              .where('[vaultId+deviceId+deviceSequence]')
              .equals([setup.vault.vaultId, operation.deviceId, operation.deviceSequence - 1])
              .first();
            const appliedFrontier = await this.database.syncFrontier.get(
              frontierId(setup.vault.vaultId, operation.deviceId),
            );
            const predecessorHash =
              predecessor?.operationHash ??
              (appliedFrontier?.lastDeviceSequence === operation.deviceSequence - 1
                ? appliedFrontier.lastOperationHash
                : null);
            if (predecessorHash !== operation.previousOperationHash) {
              throw new OperationChainGapError();
            }
          }
          for (const causal of operation.causalFrontier) {
            const frontier = await this.database.syncFrontier.get(
              frontierId(setup.vault.vaultId, causal.deviceId),
            );
            if (
              frontier &&
              frontier.lastDeviceSequence === causal.deviceSequence &&
              frontier.lastOperationHash === causal.operationHash
            ) {
              continue;
            }
            const referenced = await this.database.syncInbox
              .where('[vaultId+deviceId+deviceSequence]')
              .equals([setup.vault.vaultId, causal.deviceId, causal.deviceSequence])
              .first();
            if (
              !referenced ||
              referenced.operationHash !== causal.operationHash ||
              referenced.serverCursor >= acceptedServerCursor
            ) {
              throw new LocalOperationStateError('Causal frontier operacije nije lokalno dokaziv.');
            }
          }
          const now = this.now().toISOString();
          await this.database.syncInbox.add({
            id: operation.operationId,
            vaultId: setup.vault.vaultId,
            operationId: operation.operationId,
            serverCursor: acceptedServerCursor,
            deviceId: operation.deviceId,
            deviceSequence: operation.deviceSequence,
            operationHash,
            mutationGroupId: operation.mutationGroupId,
            mutationGroupIndex: operation.mutationGroupIndex,
            mutationGroupSize: operation.mutationGroupSize,
            state: 'received',
            encryptedEnvelope: canonicalizeJson(envelope),
            receivedAt: now,
          });
        }
        if (nextCursor < metadata.lastServerCursor) {
          throw new LocalOperationStateError('Server cursor pokušava rollback.');
        }
        await this.database.syncMetadata.put({
          ...metadata,
          lastServerCursor: nextCursor,
          lastSyncAt: this.now().toISOString(),
        });
      },
    );
  }

  async receivedGroups(vaultId: string): Promise<readonly SyncInboxRecord[][]> {
    const received = await this.database.syncInbox
      .where('[vaultId+state]')
      .equals([vaultId, 'received'])
      .toArray();
    const grouped = new Map<string, SyncInboxRecord[]>();
    for (const record of received) {
      if (!record.mutationGroupId) {
        throw new LocalOperationStateError('Primljene operacije nisu kompletne.');
      }
      const records = grouped.get(record.mutationGroupId) ?? [];
      records.push(record);
      grouped.set(record.mutationGroupId, records);
    }
    if ([...grouped.values()].some((records) => records.length !== records[0]?.mutationGroupSize)) {
      throw new LocalOperationStateError('Primljene operacije nisu kompletne.');
    }
    return [...grouped.values()]
      .map((records) =>
        records.sort(
          (left, right) => (left.mutationGroupIndex ?? 0) - (right.mutationGroupIndex ?? 0),
        ),
      )
      .sort((left, right) => left[0].serverCursor - right[0].serverCursor);
  }

  async applyRemoteGroup(
    setup: LocalSyncSetup,
    openedGroup: readonly OpenedRemoteOperation[],
  ): Promise<'applied' | 'conflicted'> {
    const ordered = [...openedGroup].sort(
      (left, right) => left.operation.mutationGroupIndex - right.operation.mutationGroupIndex,
    );
    const first = ordered[0]?.operation;
    if (
      !first ||
      ordered.length !== first.mutationGroupSize ||
      ordered.some(
        ({ operation }, index) =>
          operation.mutationGroupId !== first.mutationGroupId ||
          operation.mutationGroupSize !== first.mutationGroupSize ||
          operation.mutationGroupIndex !== index,
      )
    ) {
      throw new LocalOperationStateError('Primljena mutation grupa nije kompletna.');
    }
    return this.database.transaction('rw', this.#remoteApplyTables(), async () => {
      const now = this.now().toISOString();
      const vaultId = setup.vault.vaultId;
      const workingStates = new Map<string, SyncEntityStateRecord>();
      const workingValues = new Map<string, EntityValue | null>();
      const proposals: Array<{
        operation: SyncOperationV1;
        step: RemoteStep;
        current: SyncEntityStateRecord | null;
        localValue: { id: string } | undefined;
        resolvedConflicts: readonly SyncConflictRecord[];
        accepted: boolean;
      }> = [];
      const unsent = await this.#unsentEntities(vaultId);
      for (const { operation } of ordered) {
        const step = stepFromOperation(operation);
        if (unsent.has(entityKey(step.entityType, step.entityId))) {
          // Edited here after this run finished sending. The next run sends that edit
          // first; writing now would erase it and break the outbox chain.
          throw new LocalOperationStateError(
            'Podatak je promenjen tokom sinhronizacije. Sinhronizacija će se ponoviti.',
          );
        }
        const stateId = entityStateId(vaultId, step.entityType, step.entityId);
        const localValue = await entityTable(this.database, step.entityType).get(step.entityId);
        const current = workingStates.get(stateId) ?? (await this.#localState(vaultId, step, now));
        const { conflicts: resolvedConflicts, answersState } = await this.#answeredBy(
          vaultId,
          step,
          current,
        );
        const next = acceptRemoteStep(
          current,
          step,
          answersState,
          withSettlementOrigin(
            remoteStepState(vaultId, step, now),
            {
              state: current,
              value: workingValues.has(stateId) ? workingValues.get(stateId) : localValue,
              answered: resolvedConflicts,
            },
            step.value,
          ),
        );
        proposals.push({
          operation,
          step,
          current,
          localValue,
          resolvedConflicts,
          accepted: next !== null,
        });
        if (next) workingStates.set(stateId, next);
        workingValues.set(stateId, step.value);
      }

      // A group that verifies but cannot join the local finance data is a disagreement
      // for a person to decide, not an error: throwing here would stop every later group.
      const acceptedByState = proposals.every((proposal) => proposal.accepted);
      const applied =
        acceptedByState &&
        (await mergeFinanceChanges(
          this.database,
          proposals.map(({ step }) => step),
        ));
      if (applied) {
        await this.database.syncEntityStates.bulkPut([...workingStates.values()]);
        for (const { operation, resolvedConflicts } of proposals) {
          for (const conflict of resolvedConflicts) {
            await this.database.syncConflicts.put({
              ...conflict,
              resolutionState: 'resolved-custom',
              resolvedAt: now,
              resolutionOperationId: operation.operationId,
            });
          }
        }
      } else {
        for (const { operation, step, current, localValue } of proposals) {
          await this.database.syncConflicts.put({
            id: `${vaultId}:${operation.operationId}`,
            vaultId,
            entityType: step.entityType,
            entityId: step.entityId,
            localOperationId: current?.lastOperationId ?? 'snapshot-baseline',
            remoteOperationId: operation.operationId,
            mutationGroupId: operation.mutationGroupId,
            mutationGroupIndex: operation.mutationGroupIndex,
            mutationGroupSize: operation.mutationGroupSize,
            localCanonicalProposal: canonicalizeJson(
              normalizeSyncJsonValue(
                localValue ?? {
                  tombstone: current?.tombstone ?? false,
                  stateHash: current?.stateHash ?? null,
                },
              ),
            ),
            remoteCanonicalProposal: canonicalizeJson({
              value: operation.command.value,
              tombstone: operation.command.tombstone,
            }),
            causalMetadata: canonicalizeJson({
              mutationGroupId: operation.mutationGroupId,
              mutationGroupIndex: operation.mutationGroupIndex,
              mutationGroupSize: operation.mutationGroupSize,
              localState: current
                ? {
                    entityVersion: current.entityVersion,
                    stateHash: current.stateHash,
                    tombstone: current.tombstone,
                  }
                : null,
              remotePrecondition: operation.command.precondition,
              remoteFrontier: operation.causalFrontier,
              remoteOrigin: step.origin,
              remoteResolves: [...step.resolves],
              cause: acceptedByState ? 'finance-integrity' : 'concurrent-change',
            }),
            resolutionState: 'pending',
            detectedAt: now,
          });
        }
      }

      for (const opened of ordered) {
        const { operation, operationHash } = opened;
        const currentFrontier = await this.database.syncFrontier.get(
          frontierId(setup.vault.vaultId, operation.deviceId),
        );
        if (
          currentFrontier &&
          operation.deviceSequence !== currentFrontier.lastDeviceSequence + 1
        ) {
          throw new LocalOperationStateError('Primena bi preskočila per-device sequence.');
        }
        await this.database.syncFrontier.put({
          id: frontierId(setup.vault.vaultId, operation.deviceId),
          vaultId: setup.vault.vaultId,
          deviceId: operation.deviceId,
          lastDeviceSequence: operation.deviceSequence,
          lastOperationHash: operationHash,
          acknowledgedServerCursor: currentFrontier?.acknowledgedServerCursor ?? 0,
          updatedAt: now,
        });
        const inbox = await this.database.syncInbox.get(operation.operationId);
        if (!inbox) throw new LocalOperationStateError('Primljena operacija nije staged.');
        await this.database.syncInbox.put({
          ...inbox,
          state: applied ? 'applied' : 'conflicted',
          processedAt: now,
        });
      }
      const merged = await this.#mergeUnblocked(vaultId, unsent, now);
      return applied || merged.has(first.mutationGroupId) ? 'applied' : 'conflicted';
    });
  }

  /**
   * Pending conflicts that a resolution answers: the operations it names, everything
   * those answered themselves, and older operations of the same devices on the same
   * entity, which the named ones already include.
   *
   * `answersState` tells whether the decision may replace `current`. It may not when the
   * record changed here in a way the decision does not name: then a person decides again.
   */
  async #answeredBy(
    vaultId: string,
    step: RemoteStep,
    current: SyncEntityStateRecord | null,
  ): Promise<{ conflicts: SyncConflictRecord[]; answersState: boolean }> {
    if (step.resolves.length === 0) return { conflicts: [], answersState: false };
    const pending = await this.database.syncConflicts
      .where('[vaultId+resolutionState]')
      .equals([vaultId, 'pending'])
      .filter(
        (conflict) =>
          conflict.entityType === step.entityType &&
          conflict.entityId === step.entityId &&
          conflict.remoteOperationId !== step.operationId,
      )
      .toArray();
    const resolved = new Map<string, SyncConflictRecord>();
    const covered = new Map([[step.origin.deviceId, step.origin.deviceSequence]]);
    const unread = pending.length > 0 ? [...step.resolves] : [];
    for (let id = unread.pop(); id !== undefined; id = unread.pop()) {
      const named = await this.database.syncInbox.get(id);
      if (named?.deviceId && named.deviceSequence) {
        covered.set(
          named.deviceId,
          Math.max(covered.get(named.deviceId) ?? 0, named.deviceSequence),
        );
      }
      for (const conflict of pending) {
        if (conflict.remoteOperationId !== id || resolved.has(conflict.id)) continue;
        resolved.set(conflict.id, conflict);
        unread.push(...(readCausalMetadata(conflict).remoteResolves ?? []));
      }
    }
    for (const conflict of pending) {
      const remote = await this.database.syncInbox.get(conflict.remoteOperationId);
      if (
        remote?.deviceId &&
        remote.deviceSequence &&
        remote.deviceSequence <= (covered.get(remote.deviceId) ?? 0)
      ) {
        resolved.set(conflict.id, conflict);
      }
    }
    const conflicts = [...resolved.values()];
    return {
      conflicts,
      answersState:
        conflicts.some((conflict) => step.resolves.includes(conflict.remoteOperationId)) &&
        (!current?.lastDeviceId ||
          current.lastDeviceSequence <= (covered.get(current.lastDeviceId) ?? 0)),
    };
  }

  #conflictsClosedBy(
    vaultId: string,
    resolutionOperationId: string,
  ): Promise<SyncConflictRecord[]> {
    return this.database.syncConflicts
      .where('vaultId')
      .equals(vaultId)
      .filter((conflict) => conflict.resolutionOperationId === resolutionOperationId)
      .toArray();
  }

  async #newestRemoteState(
    vaultId: string,
    conflicts: readonly SyncConflictRecord[],
  ): Promise<SyncEntityStateRecord | null> {
    let newest: SyncEntityStateRecord | null = null;
    for (const conflict of conflicts) {
      const step = await this.#remoteStep(conflict);
      if (step && step.origin.result.entityVersion > (newest?.entityVersion ?? 0)) {
        newest = remoteStepState(vaultId, step, conflict.detectedAt);
      }
    }
    return newest;
  }

  async #remoteStep(conflict: SyncConflictRecord): Promise<RemoteStep | null> {
    const { remoteOrigin, remotePrecondition, remoteResolves } = readCausalMetadata(conflict);
    const proposal = readRemoteProposal(conflict);
    const base = {
      ...proposal,
      operationId: conflict.remoteOperationId,
      resolves: remoteResolves ?? [],
    };
    if (remoteOrigin) return { ...base, origin: remoteOrigin };
    // Conflicts recorded by older versions did not keep the resulting state.
    const inbox = await this.database.syncInbox.get(conflict.remoteOperationId);
    if (!remotePrecondition || !inbox?.deviceId || !inbox.deviceSequence) return null;
    const entityVersion = remotePrecondition.entityVersion + 1;
    return {
      ...base,
      origin: {
        deviceId: inbox.deviceId,
        deviceSequence: inbox.deviceSequence,
        lamportTime: proposal.tombstone?.lamportTime ?? 0,
        precondition: remotePrecondition,
        result: {
          entityVersion,
          stateHash: await Dexie.waitFor(
            hashEntityState({
              entityType: proposal.entityType,
              entityId: proposal.entityId,
              entityVersion,
              value: proposal.value === null ? null : normalizeSyncJsonValue(proposal.value),
              tombstone: proposal.tombstone,
            }),
          ),
          tombstone: proposal.tombstone !== null,
        },
      },
    };
  }

  #remoteApplyTables() {
    return [
      ...financeTables(this.database),
      this.database.syncEntityStates,
      this.database.syncFrontier,
      this.database.syncInbox,
      this.database.syncOutbox,
      this.database.syncConflicts,
    ];
  }

  async #unsentEntities(vaultId: string): Promise<ReadonlySet<string>> {
    const outbox = await this.database.syncOutbox.where('vaultId').equals(vaultId).toArray();
    return new Set(outbox.map((record) => entityKey(record.entityType, record.entityId)));
  }

  /**
   * Settles questions whose obstacle the person removed here, for example by deleting
   * their own duplicate. Nothing has to arrive for that, so every run calls it once.
   */
  async mergeUnblockedConflicts(setup: LocalSyncSetup): Promise<void> {
    const { vaultId } = setup.vault;
    await this.database.transaction('rw', this.#remoteApplyTables(), async () => {
      await this.#mergeUnblocked(
        vaultId,
        await this.#unsentEntities(vaultId),
        this.now().toISOString(),
      );
    });
  }

  /**
   * Applies conflicts whose obstacle is gone, exactly as if they had just arrived.
   * Without this, a decision made on one device would ask the other one again.
   */
  async #mergeUnblocked(
    vaultId: string,
    unsent: ReadonlySet<string>,
    now: string,
  ): Promise<ReadonlySet<string>> {
    const merged = new Set<string>();
    for (;;) {
      const pending = await this.database.syncConflicts
        .where('[vaultId+resolutionState]')
        .equals([vaultId, 'pending'])
        .toArray();
      let progressed = false;
      const received = await this.database.syncInbox.bulkGet(
        pending.map((conflict) => conflict.remoteOperationId),
      );
      const groups = groupPendingConflicts(
        pending,
        received.filter((record): record is SyncInboxRecord => record !== undefined),
      );
      for (const group of groups) {
        const steps: RemoteStep[] = [];
        for (const conflict of group.conflicts) {
          const { remoteOrigin } = readCausalMetadata(conflict);
          const step = remoteOrigin ? await this.#remoteStep(conflict) : null;
          if (step) steps.push(step);
        }
        const complete =
          steps.length === group.conflicts.length &&
          !steps.some((step) => unsent.has(entityKey(step.entityType, step.entityId)));
        if (!complete) continue;

        // A change that a later decision already answers does not apply on its own.
        const answered = new Map<string, SyncConflictRecord>();
        for (const step of steps) {
          for (const item of (await this.#answeredBy(vaultId, step, null)).conflicts) {
            answered.set(item.remoteOperationId, {
              ...item,
              resolutionOperationId: step.operationId,
            });
          }
        }
        const remaining = steps.filter((step) => !answered.has(step.operationId));
        const states = new Map<string, SyncEntityStateRecord>();
        const values = new Map<string, EntityValue | null>();
        let acceptable = true;
        for (const step of remaining) {
          const id = entityStateId(vaultId, step.entityType, step.entityId);
          const current = states.get(id) ?? (await this.#localState(vaultId, step, now));
          const { conflicts, answersState } = await this.#answeredBy(vaultId, step, current);
          const value = values.has(id)
            ? values.get(id)
            : await entityTable(this.database, step.entityType).get(step.entityId);
          const accepted = acceptRemoteStep(
            current,
            step,
            answersState,
            withSettlementOrigin(
              remoteStepState(vaultId, step, now),
              { state: current, value, answered: conflicts },
              step.value,
            ),
          );
          acceptable = accepted !== null;
          if (!accepted) break;
          states.set(id, accepted);
          values.set(id, step.value);
        }
        if (!acceptable || !(await mergeFinanceChanges(this.database, remaining))) continue;
        await this.database.syncEntityStates.bulkPut([...states.values()]);
        for (const conflict of answered.values()) {
          await this.database.syncConflicts.put({
            ...conflict,
            resolutionState: 'resolved-custom',
            resolvedAt: now,
          });
        }
        for (const conflict of group.conflicts) {
          if (answered.has(conflict.remoteOperationId)) continue;
          await this.database.syncConflicts.put({
            ...conflict,
            resolutionState: 'resolved-remote',
            resolvedAt: now,
            resolutionOperationId: conflict.remoteOperationId,
          });
          await this.database.syncInbox.update(conflict.remoteOperationId, { state: 'applied' });
          merged.add(conflict.mutationGroupId!);
        }
        progressed = true;
        break;
      }
      if (!progressed) return merged;
    }
  }

  async #localState(
    vaultId: string,
    { entityType, entityId }: Pick<RemoteStep, 'entityType' | 'entityId'>,
    now: string,
  ): Promise<SyncEntityStateRecord | null> {
    const stored = await this.database.syncEntityStates.get(
      entityStateId(vaultId, entityType, entityId),
    );
    if (stored) return stored;
    const value = await entityTable(this.database, entityType).get(entityId);
    return value ? Dexie.waitFor(stateFromValue(vaultId, entityType, entityId, value, now)) : null;
  }

  async recordCompletedSync(vaultId: string, acknowledgedServerCursor: number): Promise<boolean> {
    return this.database.transaction(
      'rw',
      [
        this.database.syncMetadata,
        this.database.syncOutbox,
        this.database.syncInbox,
        this.database.syncConflicts,
      ],
      async () => {
        const metadata = await this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);
        if (
          !metadata ||
          metadata.vaultId !== vaultId ||
          metadata.syncBlockReason ||
          metadata.lastServerCursor !== acknowledgedServerCursor ||
          (await this.database.syncOutbox.where('vaultId').equals(vaultId).count()) > 0 ||
          (await this.database.syncInbox
            .where('[vaultId+state]')
            .equals([vaultId, 'received'])
            .count()) > 0 ||
          (await this.database.syncConflicts
            .where('[vaultId+resolutionState]')
            .equals([vaultId, 'pending'])
            .count()) > 0
        ) {
          return false;
        }
        const completedAt = this.now().toISOString();
        await this.database.syncMetadata.put({
          ...metadata,
          lastSyncAt: completedAt,
          lastSuccessfulSyncAt: completedAt,
          lastErrorCode: undefined,
        });
        return true;
      },
    );
  }

  async advanceAcknowledgedCursor(setup: LocalSyncSetup): Promise<number> {
    return this.database.transaction(
      'rw',
      [this.database.syncInbox, this.database.syncFrontier, this.database.syncMetadata],
      async () => {
        const metadata = await this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);
        if (!metadata || metadata.vaultId !== setup.vault.vaultId) return 0;
        const pending = await this.database.syncInbox
          .where('[vaultId+state]')
          .equals([setup.vault.vaultId, 'received'])
          .sortBy('serverCursor');
        const cursor = pending[0]
          ? Math.max(
              0,
              ...(
                await this.database.syncInbox
                  .where('vaultId')
                  .equals(setup.vault.vaultId)
                  .filter((record) => record.serverCursor < pending[0].serverCursor)
                  .toArray()
              ).map((record) => record.serverCursor),
            )
          : metadata.lastServerCursor;
        const id = frontierId(setup.vault.vaultId, setup.device.deviceId);
        const frontier = await this.database.syncFrontier.get(id);
        await this.database.syncFrontier.put({
          id,
          vaultId: setup.vault.vaultId,
          deviceId: setup.device.deviceId,
          lastDeviceSequence: frontier?.lastDeviceSequence ?? 0,
          lastOperationHash: frontier?.lastOperationHash ?? null,
          acknowledgedServerCursor: Math.max(frontier?.acknowledgedServerCursor ?? 0, cursor),
          updatedAt: this.now().toISOString(),
        });
        return cursor;
      },
    );
  }
}
