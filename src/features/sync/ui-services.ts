import QRCode from 'qrcode';
import { db } from '@/db/database';
import { probeIndexedDbCryptoKeyPersistence } from '@/db/sync/capability';
import { disableSyncOnThisDevice, readLocalSyncSetup } from '@/db/sync/repository';
import { hasPendingPairingFinalization } from '@/db/sync/pairing-finalization-checkpoint';
import type {
  LocalSyncSetup,
  SyncConflictRecord,
  SyncDeviceAliasRecord,
  SyncDeviceKind,
} from '@/db/sync/records';
import { SyncDeviceAliasRepository } from '@/db/sync/device-alias-repository';
import {
  SyncConflictRepository,
  type ConflictResolutionSelection,
} from '@/db/sync/conflict-repository';
import { MirnaSyncApi } from './api';
import { readSyncClientConfig } from './config';
import {
  EnableSyncLifecycle,
  ExistingDevicePairingLifecycle,
  NewDevicePairingLifecycle,
  RecoverDeviceLifecycle,
  type ExistingPairingPreparation,
  type PairingCodePresentation,
  type PairingPollResult,
  type RecoveryCodePresentation,
  type RecoveryStartResult,
} from './lifecycle';
import { SnapshotSyncService } from './snapshot-service';
import { OperationSyncService } from './operation-service';
import { ContinuousSyncService, type ContinuousSyncResult } from './continuous-service';
import { SyncOperationRepository } from '@/db/sync/operation-repository';
import { DeviceSecurityService } from './device-security-service';
import { BrowserTurnstileTokenProvider } from './turnstile-client';
import type { TurnstileUiController } from './turnstile-client';
import type { BetaDiagnosticsSnapshot } from './diagnostics';
import { BetaDiagnosticsService } from './diagnostics';
import type { TurnstilePhase, TurnstileViewState } from './turnstile-client';

type CryptoCapability = Awaited<ReturnType<typeof probeIndexedDbCryptoKeyPersistence>>;

export interface EnableLifecyclePort {
  begin(displayName: string): Promise<RecoveryCodePresentation>;
  confirmRecoveryCodeSaved(): Promise<void>;
  activate(): Promise<LocalSyncSetup>;
}

export interface NewDevicePairingLifecyclePort {
  readonly state?: string;
  start(displayName: string): Promise<PairingCodePresentation>;
  poll(): Promise<PairingPollResult>;
  confirmSas(sas: string): Promise<LocalSyncSetup>;
  resumeFinalization(): Promise<LocalSyncSetup>;
  cancel(): Promise<void>;
}

export interface ExistingDevicePairingLifecyclePort {
  prepare(codeOrQrPayload: string): Promise<ExistingPairingPreparation>;
  approve(confirmedSas: string): Promise<void>;
  reject(): void;
}

export interface RecoverDeviceLifecyclePort {
  begin(recoveryCode: string, displayName: string): Promise<RecoveryStartResult>;
  confirmNewRecoveryCodeSaved(): Promise<LocalSyncSetup>;
}

export interface SyncUiLocalStatus {
  readonly setup?: LocalSyncSetup;
  readonly pendingConflictCount: number;
  readonly pendingLocalOperationCount: number;
  readonly pendingConflicts: readonly SyncConflictRecord[];
  readonly pendingPairingFinalization: boolean;
  readonly deviceAliases: readonly SyncDeviceAliasRecord[];
}

export interface SyncUiServices {
  readonly dispose?: () => void;
  readonly probeCapability: () => Promise<CryptoCapability>;
  readonly loadLocalStatus: () => Promise<SyncUiLocalStatus>;
  readonly disableLocalDevice: () => Promise<void>;
  readonly clearSession: () => void;
  readonly resolveConflictGroup: (
    vaultId: string,
    mutationGroupId: string,
    selection: ConflictResolutionSelection,
    shown?: string,
  ) => Promise<void>;
  readonly synchronize: (
    allowInitialUpload?: boolean,
    forceCompaction?: boolean,
  ) => Promise<ContinuousSyncResult>;
  readonly renewDevice: (deviceId: string) => Promise<void>;
  readonly saveDeviceAlias: (
    vaultId: string,
    deviceId: string,
    label: string,
    kind?: SyncDeviceKind,
  ) => Promise<void>;
  readonly secureRevokeDevice: (deviceId: string, recoveryCode: string) => Promise<void>;
  readonly deleteCloudVault: (recoveryCode: string, typedConfirmation: string) => Promise<void>;
  readonly createEnableLifecycle: () => EnableLifecyclePort;
  readonly createNewDevicePairingLifecycle: () => NewDevicePairingLifecyclePort;
  readonly createExistingDevicePairingLifecycle: () => ExistingDevicePairingLifecyclePort;
  readonly createRecoveryLifecycle: () => RecoverDeviceLifecyclePort;
  readonly createQrDataUrl: (payload: string) => Promise<string>;
  readonly copySecret: (secret: string) => Promise<void>;
  readonly downloadSecret: (filename: string, secret: string) => void;
  readonly printSecret: () => void;
  readonly turnstile?: TurnstileUiController;
  readonly diagnostics?: {
    supportId(): Promise<string>;
    snapshot(): Promise<BetaDiagnosticsSnapshot>;
    subscribe(listener: () => void): () => void;
    clear(): Promise<void>;
    record?(input: Parameters<BetaDiagnosticsService['record']>[0]): Promise<void>;
    health(): ReturnType<MirnaSyncApi['health']>;
  };
}

const downloadSecretFile = (filename: string, secret: string): void => {
  const content = [
    'Mirna recovery kod',
    '',
    secret,
    '',
    'Čuvajte ovaj kod van uređaja. Mirna ne može da ga vrati ako ga izgubite.',
  ].join('\n');
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.click();
  URL.revokeObjectURL(url);
};

const copySecretToClipboard = async (secret: string): Promise<void> => {
  if (!navigator.clipboard?.writeText) {
    throw new Error('Kopiranje nije dostupno u ovom pregledaču.');
  }
  await navigator.clipboard.writeText(secret);
};

export const createDefaultSyncUiServices = (): SyncUiServices => {
  const config = readSyncClientConfig();
  if (!config.enabled) throw new Error('Sinhronizacija nije uključena.');

  const diagnostics = new BetaDiagnosticsService(config.apiOrigin);
  const diagnosticEventForPhase: Readonly<Record<TurnstilePhase, string | null>> = {
    idle: null,
    'script-loading': 'turnstile_script_loading',
    'widget-ready': 'turnstile_widget_ready',
    waiting: 'turnstile_waiting',
    'token-received': 'turnstile_token_received',
    'server-verifying': 'turnstile_server_verifying',
    success: 'turnstile_success',
    expired: 'turnstile_expired',
    rejected: 'turnstile_rejected',
    'network-error': 'turnstile_network_error',
    'configuration-error': 'turnstile_configuration_error',
  };
  const turnstile = new BrowserTurnstileTokenProvider(config.turnstileSiteKey, {
    onState: async (state: TurnstileViewState) => {
      const eventType = diagnosticEventForPhase[state.phase];
      if (!eventType) return;
      await diagnostics.record({
        eventType: eventType as Parameters<BetaDiagnosticsService['record']>[0]['eventType'],
        severity:
          state.phase === 'expired' ||
          state.phase === 'rejected' ||
          state.phase === 'network-error' ||
          state.phase === 'configuration-error'
            ? 'error'
            : 'info',
        action: state.action,
        requestId: state.requestId,
        verificationAttemptId: state.verificationAttemptId,
        verificationReason: state.verificationReason,
      });
    },
  });
  const api = new MirnaSyncApi(config, { turnstile, diagnostics });
  const dependencies = { api, origin: window.location.origin } as const;
  const operationRepository = new SyncOperationRepository();
  const conflictRepository = new SyncConflictRepository();
  const deviceAliasRepository = new SyncDeviceAliasRepository();
  const snapshotService = new SnapshotSyncService({
    api,
    origin: window.location.origin,
  });
  const operationService = new OperationSyncService({
    api,
    origin: window.location.origin,
    repository: operationRepository,
  });
  const securityService = new DeviceSecurityService({
    api,
    origin: window.location.origin,
  });
  const continuousService = new ContinuousSyncService({
    operations: operationService,
    snapshots: snapshotService,
    security: securityService,
    repository: operationRepository,
    reportDiagnostic: async ({ phase, outcome, code }) => {
      await diagnostics.record({
        eventType: outcome === 'error' ? 'sync_cycle_error' : 'sync_cycle_result',
        severity: outcome === 'completed' ? 'info' : 'error',
        route: phase,
        safeCode: code,
      });
    },
  });

  return {
    dispose: () => turnstile.dispose(),
    probeCapability: probeIndexedDbCryptoKeyPersistence,
    loadLocalStatus: async () => {
      const [setup, pendingPairingFinalization] = await Promise.all([
        readLocalSyncSetup(),
        hasPendingPairingFinalization(),
      ]);
      const pendingConflicts = setup
        ? await db.syncConflicts
            .where('vaultId')
            .equals(setup.vault.vaultId)
            .filter((conflict) => conflict.resolutionState === 'pending')
            .sortBy('detectedAt')
        : [];
      const pendingLocalOperationCount = setup
        ? await db.syncOutbox.where('vaultId').equals(setup.vault.vaultId).count()
        : 0;
      const deviceAliases = setup ? await deviceAliasRepository.list(setup.vault.vaultId) : [];
      return {
        setup,
        pendingConflictCount: pendingConflicts.length,
        pendingLocalOperationCount,
        pendingConflicts,
        pendingPairingFinalization,
        deviceAliases,
      };
    },
    disableLocalDevice: disableSyncOnThisDevice,
    clearSession: () => {
      api.clearSession();
    },
    synchronize: (allowInitialUpload = false, forceCompaction = false) =>
      continuousService.synchronize({ allowInitialUpload, forceCompaction }),
    renewDevice: async (deviceId) => {
      await securityService.renewDevice(deviceId);
    },
    saveDeviceAlias: async (vaultId, deviceId, label, kind) => {
      await deviceAliasRepository.save({ vaultId, deviceId, label, kind });
    },
    secureRevokeDevice: async (deviceId, recoveryCode) => {
      await securityService.secureRevokeDevice(deviceId, recoveryCode);
      const result = await continuousService.synchronize({ forceCompaction: true });
      if (result.kind !== 'synchronized' || !result.compacted) {
        throw new Error(
          'Uređaj je opozvan i ključ je rotiran, ali novi cloud snimak još nije potvrđen. Pokrenite sync ponovo.',
        );
      }
    },
    deleteCloudVault: async (recoveryCode, typedConfirmation) => {
      await securityService.deleteCloudVault(recoveryCode, typedConfirmation);
      api.clearSession();
      await disableSyncOnThisDevice();
    },
    resolveConflictGroup: (vaultId, mutationGroupId, selection, shown) =>
      conflictRepository.resolveOperationGroup(vaultId, mutationGroupId, selection, shown),
    createEnableLifecycle: () => new EnableSyncLifecycle(dependencies),
    createNewDevicePairingLifecycle: () => new NewDevicePairingLifecycle(dependencies),
    createExistingDevicePairingLifecycle: () => new ExistingDevicePairingLifecycle(dependencies),
    createRecoveryLifecycle: () => new RecoverDeviceLifecycle(dependencies),
    createQrDataUrl: (payload) =>
      QRCode.toDataURL(payload, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 256,
      }),
    copySecret: copySecretToClipboard,
    downloadSecret: downloadSecretFile,
    printSecret: () => window.print(),
    turnstile,
    diagnostics: {
      supportId: () => diagnostics.supportId(),
      snapshot: () => diagnostics.snapshot(),
      subscribe: (listener) => diagnostics.subscribe(listener),
      clear: () => diagnostics.clear(),
      record: (input) => diagnostics.record(input),
      health: () => api.health(),
    },
  };
};
