import { canonicalizeJson } from '@/domain/sync/canonical';
import type { FinanceData } from '@/domain/types';
import { db, financeTables, type FinanceDatabase } from '../database';
import {
  readFinanceDataInTransaction,
  readRawFinanceDataInTransaction,
  replaceFinanceDataInTransaction,
  validateFinanceData,
} from '../finance-data';
import { readLocalSyncSetup, writeAdvancedLocalSyncSetup, writeLocalSyncSetup } from './repository';
import {
  SYNC_CHECKPOINT_RECORD_ID,
  SYNC_METADATA_RECORD_ID,
  type LocalSyncSetup,
  type SyncInboxRecord,
  type SyncMetadataRecord,
} from './records';
import type { SnapshotCausalFrontierV1 } from '@/domain/sync/snapshot';
import {
  createBaselineSnapshotEntityStates,
  createSyncFinanceData,
  snapshotEntityStatesSchema,
  type SnapshotEntityStateV1,
} from '@/domain/sync/snapshot';
import { operationTombstoneSchema } from '@/domain/sync/operation';

export class LocalSnapshotRaceError extends Error {
  constructor() {
    super('Lokalno sync stanje se promenilo tokom obrade snimka.');
    this.name = 'LocalSnapshotRaceError';
  }
}

export type SnapshotMetadataChanges = Pick<
  SyncMetadataRecord,
  | 'bootstrapMode'
  | 'firstUploadConsent'
  | 'lastServerCursor'
  | 'lastSnapshotServerCursor'
  | 'lastSnapshotRevision'
  | 'lastSnapshotId'
  | 'lastSnapshotHash'
  | 'lastSnapshotContentHash'
  | 'lastLocalDataHash'
  | 'pendingKeyRotationSnapshotEpoch'
> &
  Partial<
    Pick<
      SyncMetadataRecord,
      'lastSyncAt' | 'lastSuccessfulSyncAt' | 'lastErrorCode' | 'syncBlockReason'
    >
  >;

const sameBlock = (
  current: SyncMetadataRecord,
  expected: Pick<SyncMetadataRecord, 'syncBlockReason' | 'lastErrorCode'>,
): boolean =>
  current.syncBlockReason === expected.syncBlockReason &&
  current.lastErrorCode === expected.lastErrorCode;

const storedSnapshotEntityState = (
  vaultId: string,
  state: SnapshotEntityStateV1,
  updatedAt: string,
) => ({
  id: `${vaultId}:${state.entityType}:${state.entityId}`,
  vaultId,
  entityType: state.entityType,
  entityId: state.entityId,
  entityVersion: state.entityVersion,
  stateHash: state.stateHash,
  tombstone: state.tombstone,
  canonicalTombstone: state.tombstoneMetadata
    ? canonicalizeJson(state.tombstoneMetadata)
    : undefined,
  lastOperationId: state.lastOperationId,
  lastDeviceId: state.lastDeviceId,
  lastDeviceSequence: state.lastDeviceSequence,
  lastLamportTime: state.lastLamportTime,
  updatedAt,
});

/** Once no conflict is pending, a conflicted operation was answered by a later decision. */
const isProcessed = (record: SyncInboxRecord | undefined): boolean =>
  record?.state === 'applied' || record?.state === 'conflicted';

export class SyncSnapshotRepository {
  constructor(private readonly database: FinanceDatabase = db) {}

  readSetup(): Promise<LocalSyncSetup | undefined> {
    return readLocalSyncSetup(this.database);
  }

  writeSetup(setup: LocalSyncSetup): Promise<void> {
    return writeLocalSyncSetup(setup, this.database);
  }

  advanceSetup(current: LocalSyncSetup, next: LocalSyncSetup): Promise<LocalSyncSetup> {
    return writeAdvancedLocalSyncSetup(current, next, this.database);
  }

  readFinanceData(): Promise<FinanceData> {
    return this.database.transaction('r', financeTables(this.database), () =>
      readFinanceDataInTransaction(this.database),
    );
  }

  readFinanceDataForRemoteBootstrap(): Promise<FinanceData | null> {
    return this.database.transaction('r', financeTables(this.database), async () => {
      const data = await readRawFinanceDataInTransaction(this.database);
      if (Object.values(data).every((records) => records.length === 0)) return null;
      return validateFinanceData(data);
    });
  }

  async readCausalFrontier(vaultId: string): Promise<SnapshotCausalFrontierV1> {
    const rows = await this.database.syncFrontier.where('vaultId').equals(vaultId).toArray();
    return {
      serverCursor: rows.reduce(
        (maximum, row) => Math.max(maximum, row.acknowledgedServerCursor),
        0,
      ),
      devices: rows
        .filter((row) => row.lastDeviceSequence > 0 && row.lastOperationHash !== null)
        .map((row) => ({
          deviceId: row.deviceId,
          deviceSequence: row.lastDeviceSequence,
          lastOperationHash: row.lastOperationHash!,
        })),
    };
  }

  async readEntityStatesForSnapshot(
    vaultId: string,
    data: FinanceData,
  ): Promise<SnapshotEntityStateV1[]> {
    const baseline = await createBaselineSnapshotEntityStates(createSyncFinanceData(data));
    const states = new Map(
      baseline.map((state) => [`${state.entityType}\u0000${state.entityId}`, state] as const),
    );
    const stored = await this.database.syncEntityStates.where('vaultId').equals(vaultId).toArray();
    for (const state of stored) {
      states.set(`${state.entityType}\u0000${state.entityId}`, {
        entityType: state.entityType,
        entityId: state.entityId,
        entityVersion: state.entityVersion,
        stateHash: state.stateHash,
        tombstone: state.tombstone,
        tombstoneMetadata: state.canonicalTombstone
          ? operationTombstoneSchema.parse(JSON.parse(state.canonicalTombstone) as unknown)
          : null,
        lastOperationId: state.lastOperationId,
        lastDeviceId: state.lastDeviceId,
        lastDeviceSequence: state.lastDeviceSequence,
        lastLamportTime: state.lastLamportTime,
      });
    }
    return snapshotEntityStatesSchema.parse(
      [...states.values()].sort(
        (left, right) =>
          left.entityType.localeCompare(right.entityType) ||
          left.entityId.localeCompare(right.entityId),
      ),
    );
  }

  async preparePairedDeviceBootstrap(
    setup: LocalSyncSetup,
    createdAt: string,
  ): Promise<LocalSyncSetup> {
    const data = validateFinanceData(await this.readFinanceData());

    const nextMetadata: SyncMetadataRecord = {
      ...setup.metadata,
      bootstrapMode: 'paired-download',
      firstUploadConsent: 'declined',
      lastSyncAt: createdAt,
      lastErrorCode: undefined,
      syncBlockReason: undefined,
    };

    await this.database.transaction(
      'rw',
      [
        this.database.syncCheckpoints,
        this.database.syncOutbox,
        this.database.syncInbox,
        this.database.syncFrontier,
        this.database.syncEntityStates,
        this.database.syncConflicts,
        this.database.syncMetadata,
      ],
      async () => {
        const current = await this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);

        if (
          !current ||
          current.vaultId !== setup.vault.vaultId ||
          current.lastSnapshotRevision !== 0 ||
          current.lastSnapshotHash !== null ||
          current.lastSnapshotId === null
        ) {
          throw new LocalSnapshotRaceError();
        }

        // Čuva trenutno lokalno stanje pre nego što remote snapshot zameni podatke.
        await this.database.syncCheckpoints.put({
          id: SYNC_CHECKPOINT_RECORD_ID,
          vaultId: setup.vault.vaultId,
          replacedSnapshotRevision: 0,
          data,
          createdAt,
        });

        await this.database.syncOutbox.where('vaultId').equals(setup.vault.vaultId).delete();

        await this.database.syncInbox.where('vaultId').equals(setup.vault.vaultId).delete();

        await this.database.syncFrontier.where('vaultId').equals(setup.vault.vaultId).delete();

        await this.database.syncEntityStates.where('vaultId').equals(setup.vault.vaultId).delete();

        await this.database.syncConflicts.where('vaultId').equals(setup.vault.vaultId).delete();

        await this.database.syncMetadata.put(nextMetadata);
      },
    );

    return {
      ...setup,
      metadata: nextMetadata,
    };
  }

  async writeSafetyCheckpoint(
    setup: LocalSyncSetup,
    data: FinanceData,
    createdAt: string,
  ): Promise<void> {
    const validated = validateFinanceData(data);
    await this.database.syncCheckpoints.put({
      id: SYNC_CHECKPOINT_RECORD_ID,
      vaultId: setup.vault.vaultId,
      replacedSnapshotRevision: setup.metadata.lastSnapshotRevision,
      data: validated,
      createdAt,
    });
  }

  /** Only call after complete snapshot and manifest proof. Never clear a newer block. */
  async clearRevalidatedManifestBlock(setup: LocalSyncSetup): Promise<LocalSyncSetup> {
    return this.database.transaction('rw', this.database.syncMetadata, async () => {
      const current = await this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);
      if (
        !current ||
        current.vaultId !== setup.vault.vaultId ||
        current.lastManifestHash !== setup.metadata.lastManifestHash ||
        current.lastSnapshotRevision !== setup.metadata.lastSnapshotRevision ||
        current.lastSnapshotHash !== setup.metadata.lastSnapshotHash ||
        current.syncBlockReason !== 'fork-detected' ||
        current.lastErrorCode !== 'SNAPSHOT_MANIFEST_PIN_MISMATCH'
      ) {
        throw new LocalSnapshotRaceError();
      }
      const metadata = { ...current, syncBlockReason: undefined, lastErrorCode: undefined };
      await this.database.syncMetadata.put(metadata);
      return { ...setup, metadata };
    });
  }

  async updateMetadata(
    vaultId: string,
    expectedSnapshotRevision: number,
    expectedManifestHash: string,
    changes: SnapshotMetadataChanges,
    expectedBlock?: Pick<SyncMetadataRecord, 'syncBlockReason' | 'lastErrorCode'>,
  ): Promise<void> {
    await this.database.transaction('rw', this.database.syncMetadata, async () => {
      const current = await this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);
      if (
        !current ||
        current.vaultId !== vaultId ||
        current.lastSnapshotRevision !== expectedSnapshotRevision ||
        (expectedBlock !== undefined && !sameBlock(current, expectedBlock)) ||
        current.lastManifestHash !== expectedManifestHash
      ) {
        throw new LocalSnapshotRaceError();
      }
      await this.database.syncMetadata.put({ ...current, ...changes });
    });
  }

  async commitLocalSnapshot(
    setup: LocalSyncSetup,
    changes: SnapshotMetadataChanges,
    entityStates: readonly SnapshotEntityStateV1[],
  ): Promise<void> {
    await this.database.transaction(
      'rw',
      [this.database.syncMetadata, this.database.syncEntityStates],
      async () => {
        const current = await this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);
        if (
          !current ||
          current.vaultId !== setup.vault.vaultId ||
          current.lastSnapshotRevision !== setup.metadata.lastSnapshotRevision ||
          current.lastSnapshotHash !== setup.metadata.lastSnapshotHash ||
          !sameBlock(current, setup.metadata) ||
          current.lastManifestHash !== setup.metadata.lastManifestHash
        ) {
          throw new LocalSnapshotRaceError();
        }
        await this.database.syncEntityStates.where('vaultId').equals(setup.vault.vaultId).delete();
        await this.database.syncEntityStates.bulkPut(
          entityStates.map((state) =>
            storedSnapshotEntityState(
              setup.vault.vaultId,
              state,
              changes.lastSyncAt ?? new Date().toISOString(),
            ),
          ),
        );
        await this.database.syncMetadata.put({ ...current, ...changes });
      },
    );
  }

  async applyRemoteSnapshot(
    setup: LocalSyncSetup,
    data: FinanceData,
    changes: SnapshotMetadataChanges,
    entityStates?: readonly SnapshotEntityStateV1[],
    causalFrontier?: SnapshotCausalFrontierV1,
  ): Promise<void> {
    const validated = validateFinanceData(data);
    const snapshotStates =
      entityStates ?? (await createBaselineSnapshotEntityStates(createSyncFinanceData(validated)));
    await this.database.transaction(
      'rw',
      [
        ...financeTables(this.database),
        this.database.syncMetadata,
        this.database.syncEntityStates,
        this.database.syncFrontier,
      ],
      async () => {
        const current = await this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);
        if (
          !current ||
          current.vaultId !== setup.vault.vaultId ||
          current.lastSnapshotRevision !== setup.metadata.lastSnapshotRevision ||
          current.lastSnapshotHash !== setup.metadata.lastSnapshotHash ||
          !sameBlock(current, setup.metadata) ||
          current.lastManifestHash !== setup.metadata.lastManifestHash
        ) {
          throw new LocalSnapshotRaceError();
        }
        await replaceFinanceDataInTransaction(this.database, validated);
        await this.database.syncEntityStates.where('vaultId').equals(setup.vault.vaultId).delete();
        await this.database.syncEntityStates.bulkPut(
          snapshotStates.map((state) =>
            storedSnapshotEntityState(
              setup.vault.vaultId,
              state,
              changes.lastSyncAt ?? new Date().toISOString(),
            ),
          ),
        );
        if (causalFrontier) {
          if (causalFrontier.serverCursor !== changes.lastSnapshotServerCursor) {
            throw new LocalSnapshotRaceError();
          }
          await this.#seedVerifiedFrontier(
            setup.vault.vaultId,
            causalFrontier,
            changes.lastSyncAt ?? new Date().toISOString(),
          );
        }
        await this.database.syncMetadata.put({ ...current, ...changes });
      },
    );
  }

  async restorePinnedSnapshotFrontier(input: {
    setup: LocalSyncSetup;
    snapshotId: string;
    revision: number;
    snapshotHash: string;
    causalFrontier: SnapshotCausalFrontierV1;
  }): Promise<boolean> {
    return this.database.transaction(
      'rw',
      [this.database.syncMetadata, this.database.syncFrontier],
      async () => {
        const metadata = await this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);
        if (
          !metadata ||
          metadata.vaultId !== input.setup.vault.vaultId ||
          metadata.lastSnapshotId !== input.snapshotId ||
          metadata.lastSnapshotRevision !== input.revision ||
          metadata.lastSnapshotHash !== input.snapshotHash ||
          metadata.lastManifestHash !== input.setup.metadata.lastManifestHash ||
          metadata.lastSnapshotServerCursor !== input.causalFrontier.serverCursor ||
          metadata.lastServerCursor < input.causalFrontier.serverCursor ||
          !sameBlock(metadata, input.setup.metadata)
        ) {
          return false;
        }
        await this.#seedVerifiedFrontier(
          metadata.vaultId,
          input.causalFrontier,
          new Date().toISOString(),
        );
        return true;
      },
    );
  }

  async #seedVerifiedFrontier(
    vaultId: string,
    causalFrontier: SnapshotCausalFrontierV1,
    updatedAt: string,
  ): Promise<void> {
    for (const device of causalFrontier.devices) {
      if (device.deviceSequence === 0) continue;
      const id = `${vaultId}:${device.deviceId}`;
      const existing = await this.database.syncFrontier.get(id);
      if (existing) {
        if (existing.lastDeviceSequence === 0 && existing.lastOperationHash === null) {
          await this.database.syncFrontier.update(id, {
            lastDeviceSequence: device.deviceSequence,
            lastOperationHash: device.lastOperationHash,
            updatedAt,
          });
          continue;
        }
        if (
          existing.lastDeviceSequence < device.deviceSequence ||
          (existing.lastDeviceSequence === device.deviceSequence &&
            existing.lastOperationHash !== device.lastOperationHash)
        ) {
          throw new LocalSnapshotRaceError();
        }
        continue;
      }
      await this.database.syncFrontier.add({
        id,
        vaultId,
        deviceId: device.deviceId,
        lastDeviceSequence: device.deviceSequence,
        lastOperationHash: device.lastOperationHash,
        acknowledgedServerCursor: 0,
        updatedAt,
      });
    }
  }

  async acceptCompactionSnapshot(
    setup: LocalSyncSetup,
    changes: SnapshotMetadataChanges,
    causalFrontier: SnapshotCausalFrontierV1,
    entityStates: readonly SnapshotEntityStateV1[],
  ): Promise<boolean> {
    return this.database.transaction(
      'rw',
      [
        this.database.syncMetadata,
        this.database.syncFrontier,
        this.database.syncInbox,
        this.database.syncEntityStates,
        this.database.syncConflicts,
      ],
      async () => {
        const currentMetadata = await this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);
        if (
          !currentMetadata ||
          currentMetadata.vaultId !== setup.vault.vaultId ||
          currentMetadata.lastSnapshotRevision !== setup.metadata.lastSnapshotRevision ||
          currentMetadata.lastSnapshotHash !== setup.metadata.lastSnapshotHash ||
          !sameBlock(currentMetadata, setup.metadata) ||
          currentMetadata.lastManifestHash !== setup.metadata.lastManifestHash ||
          causalFrontier.serverCursor > currentMetadata.lastServerCursor
        ) {
          return false;
        }
        const unresolvedConflict = await this.database.syncConflicts
          .where('[vaultId+resolutionState]')
          .equals([setup.vault.vaultId, 'pending'])
          .first();
        if (unresolvedConflict) return false;

        for (const device of causalFrontier.devices) {
          const localFrontier = await this.database.syncFrontier.get(
            `${setup.vault.vaultId}:${device.deviceId}`,
          );
          if (
            localFrontier?.lastDeviceSequence === device.deviceSequence &&
            localFrontier.lastOperationHash === device.lastOperationHash
          ) {
            continue;
          }
          const referenced = await this.database.syncInbox
            .where('[vaultId+deviceId+deviceSequence]')
            .equals([setup.vault.vaultId, device.deviceId, device.deviceSequence])
            .first();
          if (referenced?.operationHash !== device.lastOperationHash || !isProcessed(referenced)) {
            return false;
          }
        }

        for (const state of entityStates) {
          const localState = await this.database.syncEntityStates.get(
            `${setup.vault.vaultId}:${state.entityType}:${state.entityId}`,
          );
          if (!localState || localState.entityVersion < state.entityVersion) return false;
          if (
            localState.entityVersion === state.entityVersion &&
            (localState.stateHash !== state.stateHash || localState.tombstone !== state.tombstone)
          ) {
            return false;
          }
          if (state.lastOperationId) {
            const accepted = await this.database.syncInbox.get(state.lastOperationId);
            if (!isProcessed(accepted)) return false;
          }
        }

        await this.database.syncMetadata.put({ ...currentMetadata, ...changes });
        return true;
      },
    );
  }

  async recordSnapshotConflict(input: {
    setup: LocalSyncSetup;
    remoteSnapshotId: string;
    remoteRevision: number;
    remoteHash: string;
    localDataHash: string;
    detectedAt: string;
  }): Promise<void> {
    const { setup } = input;
    await this.database.transaction(
      'rw',
      [this.database.syncConflicts, this.database.syncMetadata],
      async () => {
        await this.database.syncConflicts.put({
          id: `snapshot:${setup.vault.vaultId}:${input.remoteSnapshotId}`,
          vaultId: setup.vault.vaultId,
          entityType: 'snapshot',
          entityId: input.remoteSnapshotId,
          localOperationId: setup.metadata.lastSnapshotId ?? 'local-uncommitted-state',
          remoteOperationId: input.remoteSnapshotId,
          localCanonicalProposal: canonicalizeJson({
            localDataHash: input.localDataHash,
            baseRevision: setup.metadata.lastSnapshotRevision,
          }),
          remoteCanonicalProposal: canonicalizeJson({
            snapshotHash: input.remoteHash,
            revision: input.remoteRevision,
          }),
          causalMetadata: canonicalizeJson({
            localSnapshotHash: setup.metadata.lastSnapshotHash,
            remoteSnapshotHash: input.remoteHash,
          }),
          resolutionState: 'pending',
          detectedAt: input.detectedAt,
        });
        const current = await this.database.syncMetadata.get(SYNC_METADATA_RECORD_ID);
        if (
          !current ||
          current.vaultId !== setup.vault.vaultId ||
          !sameBlock(current, setup.metadata) ||
          current.lastManifestHash !== setup.metadata.lastManifestHash
        ) {
          throw new LocalSnapshotRaceError();
        }
        await this.database.syncMetadata.put({
          ...current,
          lastSyncAt: input.detectedAt,
          lastErrorCode: 'LOCAL_REMOTE_SNAPSHOT_CONFLICT',
          syncBlockReason: 'local-remote-conflict',
        });
      },
    );
  }
}
