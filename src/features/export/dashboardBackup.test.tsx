import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ToastProvider';
import { DashboardPage } from '@/pages/DashboardPage';
import { emptyFinanceData, settings, monthlyCommitment } from '@/tests/factories';

const runtime = vi.hoisted(() => vi.fn());
vi.mock('@/features/sync/runtime/SyncRuntimeProvider', () => ({ useOptionalSyncRuntime: runtime }));
afterEach(() => {
  vi.unstubAllGlobals();
});

it('puts the backup link below the main amount for real activity and hides it after backup or healthy sync', () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const dashboard = (active: boolean, lastBackupAt?: string) => (
    <MemoryRouter>
      <ToastProvider>
        <DashboardPage
          snapshot={{
            ...emptyFinanceData(),
            commitments: active ? [monthlyCommitment] : [],
            settingsRecord: { ...settings, lastBackupAt },
          }}
        />
      </ToastProvider>
    </MemoryRouter>
  );
  const link = () => screen.queryByRole('link', { name: /Sačuvajte kopiju/ });
  const view = render(dashboard(false));
  expect(link()).toBeNull();
  view.rerender(dashboard(true));
  expect(link()).toHaveAttribute('href', '/more/data');
  expect(screen.getByText('Bezbedno za trošenje').compareDocumentPosition(link()!)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  view.rerender(dashboard(true, new Date().toISOString()));
  expect(link()).toBeNull();
  const status = {
    setup: {
      vault: { status: 'active' },
      metadata: { bootstrapMode: 'complete', lastSuccessfulSyncAt: new Date().toISOString() },
    },
    pendingConflictCount: 0,
    pendingLocalOperationCount: 0,
  };
  runtime.mockReturnValue({ activity: { kind: 'synced' }, localStatus: status });
  view.rerender(dashboard(true));
  expect(link()).toBeNull();
  runtime.mockReturnValue({
    activity: { kind: 'syncing' },
    localStatus: { ...status, pendingLocalOperationCount: 3 },
  });
  view.rerender(dashboard(true));
  expect(link()).toBeNull();
  runtime.mockReturnValue({ activity: { kind: 'idle' }, localStatus: undefined });
  view.rerender(dashboard(true));
  expect(link()).toBeNull();
  runtime.mockReturnValue({
    activity: { kind: 'synced' },
    localStatus: { ...status, pendingConflictCount: 1 },
  });
  view.rerender(dashboard(true));
  expect(link()).toBeVisible();
  const stale = new Date(Date.now() - 31 * 86_400_000).toISOString();
  for (const kind of ['syncing', 'attention', 'synced']) {
    runtime.mockReturnValue({
      activity: { kind },
      localStatus: {
        ...status,
        setup: {
          ...status.setup,
          metadata: { ...status.setup.metadata, lastSuccessfulSyncAt: stale },
        },
        pendingLocalOperationCount: 400,
      },
    });
    view.rerender(dashboard(true));
    expect(link()).toBeVisible();
  }
});
