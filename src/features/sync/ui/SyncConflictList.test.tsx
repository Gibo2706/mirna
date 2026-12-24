import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, financeTables } from '@/db/database';
import { replaceFinanceDataInTransaction } from '@/db/finance-data';
import type { SyncConflictRecord } from '@/db/sync/records';
import type { SyncFinancialEntityType } from '@/domain/sync/operation';
import type { Debt, FinanceData, LedgerTransaction } from '@/domain/types';
import {
  checking,
  emptyFinanceData,
  expenseCategory,
  monthlyCommitment,
  savings,
  tx,
} from '@/tests/factories';
import { SyncConflictList } from './SyncConflictList';

const vaultId = 'V'.repeat(22);
const deviceId = 'D'.repeat(22);
const occurrenceKey = `${monthlyCommitment.id}:2026-07-05`;

const rent = (id: string, amount: number, accountId = checking.id): LedgerTransaction =>
  tx({
    id,
    type: 'expense',
    amount,
    accountId,
    categoryId: expenseCategory.id,
    date: '2026-07-05',
    description: 'Kirija',
    source: 'commitment',
    occurrenceKey,
  });

const debt: Debt = {
  id: 'debt',
  creditor: 'Marko',
  originalAmount: 10_000,
  priority: 'medium',
  status: 'open',
  paymentOverrides: {},
  createdAt: '2026-07-01T00:00:00.000Z',
};

const conflict = (
  index: number,
  size: number,
  entityType: SyncFinancialEntityType,
  value: { id: string },
  local: unknown = null,
): SyncConflictRecord => ({
  id: `conflict-${index}`,
  vaultId,
  entityType,
  entityId: value.id,
  localOperationId: 'snapshot-baseline',
  remoteOperationId: `${index}`.repeat(22),
  mutationGroupId: 'G'.repeat(22),
  mutationGroupIndex: index,
  mutationGroupSize: size,
  localCanonicalProposal: JSON.stringify(local ?? { stateHash: null, tombstone: false }),
  remoteCanonicalProposal: JSON.stringify({ value, tombstone: null }),
  causalMetadata: JSON.stringify({
    cause: local ? 'concurrent-change' : 'finance-integrity',
    remoteOrigin: {
      deviceId,
      deviceSequence: index + 1,
      lamportTime: 1,
      precondition: { entityVersion: 0, stateHash: null, tombstone: false },
      result: { entityVersion: 1, stateHash: 'A'.repeat(43), tombstone: false },
    },
  }),
  resolutionState: 'pending',
  detectedAt: '2026-07-06T10:00:00.000Z',
});

const seed = async (data: Partial<FinanceData>, conflicts: SyncConflictRecord[]) => {
  await db.transaction('rw', financeTables(), () =>
    replaceFinanceDataInTransaction(db, {
      ...emptyFinanceData(),
      commitments: [monthlyCommitment],
      ...data,
    }),
  );
  await db.syncConflicts.bulkPut(conflicts);
};

const renderList = (conflicts: SyncConflictRecord[]) => {
  const onResolve = vi.fn(() => Promise.resolve());
  render(
    <SyncConflictList
      conflicts={conflicts}
      deviceLabel={(id) => (id === deviceId ? 'Telefon' : undefined)}
      onResolve={onResolve}
    />,
  );
  return onResolve;
};

describe('conflict list', () => {
  beforeEach(() => Promise.all([...financeTables(), db.syncConflicts].map((t) => t.clear())));
  afterEach(() => vi.restoreAllMocks());

  it('explains a bill paid on two devices and names what each choice keeps and removes', async () => {
    const user = userEvent.setup();
    const conflicts = [conflict(0, 1, 'transaction', rent('remote', 41_000, savings.id))];
    await seed({ transactions: [rent('local', 40_000)] }, conflicts);
    const onResolve = renderList(conflicts);

    expect(await screen.findByRole('heading', { name: 'Kirija, jul 2026' })).toBeVisible();
    expect(screen.getByText(/Ista uplata je zabeležena na dva uređaja/)).toBeVisible();
    expect(screen.getByText('Kirija · 40.000 RSD · 05.07.2026 · Tekući')).toBeVisible();
    expect(screen.getByText('Telefon')).toBeVisible();
    expect(screen.getByText('Kirija · 41.000 RSD · 05.07.2026 · Štednja')).toBeVisible();
    expect(screen.getByText('Tehnički detalji').closest('details')).not.toHaveAttribute('open');

    await user.click(screen.getByRole('button', { name: 'Preuzmi sa drugog uređaja' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Ostaje: Kirija · 41.000 RSD');
    expect(dialog).toHaveTextContent('Zapis sa ovog uređaja se uklanja sa svih uređaja.');
    await user.click(within(dialog).getByRole('button', { name: 'Preuzmi' }));
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith('G'.repeat(22), 'remote'));
  });

  it('offers only the safe choice and says how to keep the other version', async () => {
    const payment = (id: string, amount: number) => ({
      id: `payment-${id}`,
      debtId: debt.id,
      amount,
      date: '2026-07-15',
      source: 'external' as const,
      createdAt: '2026-07-15T12:00:00.000Z',
    });
    const conflicts = [conflict(0, 1, 'debt-payment', payment('remote', 7_000))];
    await seed({ debts: [debt], debtPayments: [payment('local', 10_000)] }, conflicts);
    renderList(conflicts);

    expect(await screen.findByRole('heading', { name: 'Otplata duga, Marko' })).toBeVisible();
    expect(screen.getByText('Uplata duga Marko · 10.000 RSD · 15.07.2026')).toBeVisible();
    expect(screen.getByText('Uplata duga Marko · 7.000 RSD · 15.07.2026')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Zadrži sa ovog uređaja' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Preuzmi sa drugog uređaja' })).toBeNull();
    expect(screen.getByText(/otvorite Mirnu na drugom uređaju/)).toBeVisible();
  });

  it('shows how an ordinary edit differs', async () => {
    const coffee = (notes: string) =>
      tx({ id: 'coffee', type: 'expense', amount: 180, description: 'Kafa', notes });
    const conflicts = [conflict(0, 1, 'transaction', coffee('sa telefona'), coffee('odavde'))];
    await seed({ transactions: [coffee('odavde')] }, conflicts);
    renderList(conflicts);

    expect(await screen.findByRole('heading', { name: 'Kafa' })).toBeVisible();
    expect(screen.getByText('Isti podatak je promenjen na dva uređaja.')).toBeVisible();
    expect(screen.getByText(/„odavde”/)).toBeVisible();
    expect(screen.getByText(/„sa telefona”/)).toBeVisible();
  });

  it('does not apply an answer to a difference that changed after it was shown', async () => {
    const user = userEvent.setup();
    const conflicts = [conflict(0, 1, 'transaction', rent('remote', 41_000))];
    await seed({ transactions: [rent('local', 40_000)] }, conflicts);
    const onResolve = renderList(conflicts);
    await user.click(await screen.findByRole('button', { name: 'Zadrži sa ovog uređaja' }));
    await db.transactions.put(rent('local', 39_000));
    await user.click(screen.getByRole('button', { name: 'Zadrži' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('u međuvremenu promenila');
    expect(onResolve).not.toHaveBeenCalled();
  });
});
