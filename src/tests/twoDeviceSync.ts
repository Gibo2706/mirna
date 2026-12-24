import Dexie from 'dexie';
import { FinanceDatabase, financeTables } from '@/db/database';
import { replaceFinanceDataInTransaction } from '@/db/finance-data';
import { SyncConflictRepository } from '@/db/sync/conflict-repository';
import { SyncOperationRepository } from '@/db/sync/operation-repository';
import {
  ACTIVE_SYNC_VAULT_RECORD_ID,
  LOCAL_SYNC_DEVICE_RECORD_ID,
  SYNC_METADATA_RECORD_ID,
  localVaultKeyRecordId,
  type LocalSyncSetup,
} from '@/db/sync/records';
import { writeLocalSyncSetup } from '@/db/sync/repository';
import { SyncSnapshotRepository } from '@/db/sync/snapshot-repository';
import { SYNC_CRYPTO_SUITE } from '@/domain/sync/constants';
import {
  createEncryptedKeyEnvelope,
  createOpaqueId,
  exportPublicEcKey,
  generateDeviceKeyPairs,
  generateLocalWrappingKey,
  generateRecoverySigningKeyPair,
  randomBytes,
} from '@/domain/sync/crypto';
import { createInitialManifest, manifestBodyHash, signVaultManifest } from '@/domain/sync/manifest';
import type { OperationEnvelopeV1 } from '@/domain/sync/operation';
import {
  createBaselineSnapshotEntityStates,
  createSyncFinanceData,
  createSyncSnapshot,
  parseSyncSnapshot,
} from '@/domain/sync/snapshot';
import type { FinanceData } from '@/domain/types';
import { OperationSyncService, type OperationSyncApiPort } from '@/features/sync/operation-service';

export interface TestDevice {
  readonly database: FinanceDatabase;
  readonly setup: LocalSyncSetup;
  readonly api: SharedServerApi;
  readonly operations: SyncOperationRepository;
  readonly conflicts: SyncConflictRepository;
  readonly snapshots: SyncSnapshotRepository;
  sync(): ReturnType<OperationSyncService['synchronize']>;
}

/** One ordered log shared by every device, like the real service. */
class SharedServerApi implements OperationSyncApiPort {
  readonly hasActiveSession = true;
  replayFromStart = false;

  constructor(private readonly log: OperationEnvelopeV1[]) {}

  requestAuthChallenge = (): Promise<never> => Promise.reject(new Error('Not used.'));
  createSession = (): Promise<never> => Promise.reject(new Error('Not used.'));
  acknowledgeChanges = (): Promise<unknown> => Promise.resolve({});
  clearSession = (): void => undefined;

  uploadOperation(envelope: OperationEnvelopeV1) {
    let index = this.log.findIndex((item) => item.operationId === envelope.operationId);
    if (index < 0) index = this.log.push(structuredClone(envelope)) - 1;
    return Promise.resolve({
      operationId: envelope.operationId,
      serverCursor: index + 1,
      accepted: true as const,
    });
  }

  getChanges(after: number) {
    const from = this.replayFromStart ? 0 : after;
    this.replayFromStart = false;
    return Promise.resolve({
      protocolVersion: 1 as const,
      changes: this.log.slice(from).map((envelope, index) => ({
        ...structuredClone(envelope),
        serverCursor: from + index + 1,
      })),
      nextCursor: this.log.length,
      hasMore: false,
    });
  }
}

const databases: FinanceDatabase[] = [];

export const closeTestDevices = async (): Promise<void> => {
  for (const database of databases.splice(0)) {
    database.close();
    await Dexie.delete(database.name);
  }
};

/** Paired devices that start from the same accepted data. */
export const createPairedDevices = async (
  data: FinanceData,
  count = 2,
  deviceIds: readonly string[] = [],
): Promise<{ devices: TestDevice[]; log: OperationEnvelopeV1[] }> => {
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + 30 * 24 * 60 * 60 * 1_000).toISOString();
  const vaultId = createOpaqueId();
  const recovery = await generateRecoverySigningKeyPair();
  const material = await Promise.all(
    Array.from({ length: count }, async (_, index) => ({
      deviceId: deviceIds[index] ?? createOpaqueId(),
      keys: await generateDeviceKeyPairs(),
      wrappingKey: await generateLocalWrappingKey(),
    })),
  );
  const members = await Promise.all(
    material.map(async ({ deviceId, keys }) => ({
      deviceId,
      publicKeys: {
        signing: await exportPublicEcKey(keys.signing.publicKey),
        agreement: await exportPublicEcKey(keys.agreement.publicKey),
      },
      authorizedAt: createdAt,
      authorizationExpiresAt: expiresAt,
    })),
  );
  let manifest = await createInitialManifest({
    vaultId,
    recoveryLookupId: createOpaqueId(),
    transitionId: createOpaqueId(),
    device: members[0],
    recoverySigningPublicKey: recovery.publicKey,
    signingPrivateKey: material[0].keys.signing.privateKey,
    createdAt,
  });
  for (const member of members.slice(1)) {
    const { signature: _signature, ...body } = manifest;
    void _signature;
    manifest = await signVaultManifest(
      {
        ...body,
        manifestVersion: body.manifestVersion + 1,
        previousManifestHash: await manifestBodyHash(manifest),
        devices: [...body.devices, member].sort((a, b) => (a.deviceId < b.deviceId ? -1 : 1)),
        transition: {
          transitionId: createOpaqueId(),
          kind: 'add-device',
          authorizationKind: 'device',
          authorizingDeviceId: members[0].deviceId,
          affectedDeviceId: member.deviceId,
          occurredAt: createdAt,
        },
      },
      material[0].keys.signing.privateKey,
    );
  }
  const manifestHash = await manifestBodyHash(manifest);
  const vaultMasterKey = randomBytes(32);
  const baseline = await createBaselineSnapshotEntityStates(createSyncFinanceData(data));
  const log: OperationEnvelopeV1[] = [];

  const devices = await Promise.all(
    material.map(async ({ deviceId, keys, wrappingKey }, index): Promise<TestDevice> => {
      const setup: LocalSyncSetup = {
        vault: {
          id: ACTIVE_SYNC_VAULT_RECORD_ID,
          vaultId,
          protocolVersion: 1,
          cryptoSuite: SYNC_CRYPTO_SUITE,
          keyEpoch: 1,
          status: 'active',
          manifest,
          createdAt,
          updatedAt: createdAt,
        },
        device: {
          id: LOCAL_SYNC_DEVICE_RECORD_ID,
          vaultId,
          deviceId,
          displayName: `Uređaj ${index + 1}`,
          signingPrivateKey: keys.signing.privateKey,
          signingPublicKey: keys.signing.publicKey,
          agreementPrivateKey: keys.agreement.privateKey,
          agreementPublicKey: keys.agreement.publicKey,
          localWrappingKey: wrappingKey,
          authorizationExpiresAt: expiresAt,
          createdAt,
          updatedAt: createdAt,
        },
        vaultKey: {
          id: localVaultKeyRecordId(vaultId, 1),
          vaultId,
          keyEpoch: 1,
          purpose: 'vault-master-key',
          encryptedKey: await createEncryptedKeyEnvelope(vaultMasterKey, wrappingKey, {
            protocolVersion: 1,
            suite: SYNC_CRYPTO_SUITE,
            vaultId,
            keyEpoch: 1,
            objectType: 'local-vault-key',
            objectId: createOpaqueId(),
            creatingDeviceId: deviceId,
            recoveryLookupId: null,
            parentManifestHash: manifestHash,
          }),
          createdAt,
        },
        metadata: {
          id: SYNC_METADATA_RECORD_ID,
          vaultId,
          localSchemaVersion: 1,
          bootstrapMode: 'complete',
          firstUploadConsent: 'accepted',
          lastServerCursor: 0,
          lastSnapshotServerCursor: 0,
          lastSnapshotRevision: 0,
          lastSnapshotId: null,
          lastSnapshotHash: null,
          lastSnapshotContentHash: null,
          lastManifestHash: manifestHash,
          lastLocalDataHash: null,
          enabledAt: createdAt,
        },
      };
      const database = new FinanceDatabase(`mirna-two-device-${crypto.randomUUID()}`);
      databases.push(database);
      await writeLocalSyncSetup(setup, database);
      await database.transaction('rw', financeTables(database), () =>
        replaceFinanceDataInTransaction(database, structuredClone(data)),
      );
      await database.syncEntityStates.bulkPut(
        baseline.map((state) => ({
          entityType: state.entityType,
          entityId: state.entityId,
          entityVersion: state.entityVersion,
          stateHash: state.stateHash,
          tombstone: state.tombstone,
          lastOperationId: state.lastOperationId,
          lastDeviceId: state.lastDeviceId,
          lastDeviceSequence: state.lastDeviceSequence,
          lastLamportTime: state.lastLamportTime,
          id: `${vaultId}:${state.entityType}:${state.entityId}`,
          vaultId,
          updatedAt: createdAt,
        })),
      );
      const operations = new SyncOperationRepository(database);
      const snapshots = new SyncSnapshotRepository(database);
      const api = new SharedServerApi(log);
      const service = new OperationSyncService({
        api,
        origin: 'https://mirna.test',
        repository: operations,
        snapshotRepository: snapshots,
      });
      return {
        database,
        setup,
        api,
        operations,
        conflicts: new SyncConflictRepository(database),
        snapshots,
        sync: () => service.synchronize(),
      };
    }),
  );
  return { devices, log };
};

/** Creates and fully validates a snapshot on `from`, then lets `to` accept it. */
export const compactAcross = async (from: TestDevice, to: TestDevice): Promise<boolean> => {
  const vaultId = from.setup.vault.vaultId;
  const data = await from.snapshots.readFinanceData();
  const setup = (await from.snapshots.readSetup())!;
  const snapshot = await parseSyncSnapshot(
    await createSyncSnapshot({
      data,
      entityStates: await from.snapshots.readEntityStatesForSnapshot(vaultId, data),
      vaultId,
      snapshotId: createOpaqueId(),
      revision: 1,
      baseRevision: 0,
      keyEpoch: 1,
      creatingDeviceId: from.setup.device.deviceId,
      createdAt: new Date().toISOString(),
      parentManifestHash: setup.metadata.lastManifestHash,
      previousSnapshotHash: null,
      causalFrontier: await from.snapshots.readCausalFrontier(vaultId),
    }),
  );
  const receiver = (await to.snapshots.readSetup())!;
  return to.snapshots.acceptCompactionSnapshot(
    receiver,
    receiver.metadata,
    snapshot.causalFrontier,
    snapshot.entityStates,
  );
};
