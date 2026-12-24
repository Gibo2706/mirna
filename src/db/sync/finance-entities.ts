import type { Table } from 'dexie';
import type { SyncFinancialEntityType } from '@/domain/sync/operation';
import type { AppSettings, FinanceData } from '@/domain/types';
import type { FinanceDatabase } from '../database';
import { addsRivalSettlement } from './settlements';
import { readRawFinanceDataInTransaction, validateFinanceData } from '../finance-data';

export type EntityValue = { id: string } & Record<string, unknown>;

/** The final value of one entity; `null` means that the entity is deleted. */
export interface FinanceEntityChange {
  readonly entityType: SyncFinancialEntityType;
  readonly entityId: string;
  readonly value: EntityValue | null;
}

const COLLECTIONS = {
  account: 'accounts',
  transaction: 'transactions',
  category: 'categories',
  'planned-income': 'plannedIncomes',
  commitment: 'commitments',
  'variable-budget': 'variableBudgets',
  goal: 'goals',
  debt: 'debts',
  'debt-payment': 'debtPayments',
  'planned-event': 'plannedEvents',
  'quick-add-preset': 'presets',
  'salary-scenario': 'salaryScenarios',
  settings: 'settings',
} as const satisfies Record<SyncFinancialEntityType, keyof FinanceData>;

export const entityKey = (entityType: string, entityId: string): string =>
  `${entityType}\u0000${entityId}`;

export const entityTable = (
  database: FinanceDatabase,
  entityType: SyncFinancialEntityType,
): Table<{ id: string }, string> =>
  database[COLLECTIONS[entityType]] as unknown as Table<{ id: string }, string>;

export const findEntity = (
  data: FinanceData,
  entityType: SyncFinancialEntityType,
  entityId: string,
): EntityValue | undefined =>
  (data[COLLECTIONS[entityType]] as unknown as EntityValue[]).find(
    (value) => value.id === entityId,
  );

/** Appearance, install hint and backup time belong to one device and never travel. */
export const keepDeviceSettings = (
  change: FinanceEntityChange,
  local: AppSettings | undefined,
): FinanceEntityChange =>
  change.entityType === 'settings' && change.value && local
    ? {
        ...change,
        value: {
          ...change.value,
          appearance: local.appearance,
          installHintDismissed: local.installHintDismissed,
          ...(local.lastBackupAt ? { lastBackupAt: local.lastBackupAt } : {}),
        },
      }
    : change;

export const lastChangePerEntity = (
  changes: readonly FinanceEntityChange[],
): FinanceEntityChange[] => [
  ...new Map(
    changes.map((change) => [entityKey(change.entityType, change.entityId), change]),
  ).values(),
];

export const withFinanceChanges = (
  data: FinanceData,
  changes: readonly FinanceEntityChange[],
): FinanceData => {
  const next = { ...data } as unknown as Record<string, EntityValue[]>;
  for (const { entityType, entityId, value } of lastChangePerEntity(changes)) {
    const collection = COLLECTIONS[entityType];
    next[collection] = next[collection].filter((entity) => entity.id !== entityId);
    if (value) next[collection].push(value);
  }
  return next as unknown as FinanceData;
};

export const isValidFinanceData = (data: FinanceData): boolean => {
  try {
    validateFinanceData(data);
    return true;
  } catch {
    return false;
  }
};

/** The result is valid and does not settle one obligation or income a second time. */
export const canMergeFinanceChanges = (
  data: FinanceData,
  changes: readonly FinanceEntityChange[],
): boolean => {
  const merged = withFinanceChanges(data, changes);
  return isValidFinanceData(merged) && !addsRivalSettlement(data, merged, changes);
};

/**
 * Writes the changes only when the complete result passes the finance integrity
 * boundary. The result is checked in memory first: IndexedDB cannot undo part of
 * a transaction, so nothing may be written before the answer is known.
 */
export const mergeFinanceChanges = async (
  database: FinanceDatabase,
  incoming: readonly FinanceEntityChange[],
): Promise<boolean> => {
  const data = await readRawFinanceDataInTransaction(database);
  const changes = lastChangePerEntity(incoming).map((change) =>
    keepDeviceSettings(change, data.settings[0]),
  );
  if (!canMergeFinanceChanges(data, changes)) {
    // Damaged local data is not a disagreement between devices; report it as an error.
    validateFinanceData(data);
    return false;
  }
  // Free every unique key first so the order inside the group cannot matter.
  for (const { entityType, entityId } of changes) {
    await entityTable(database, entityType).delete(entityId);
  }
  for (const { entityType, value } of changes) {
    if (value) await entityTable(database, entityType).put(value);
  }
  return true;
};
