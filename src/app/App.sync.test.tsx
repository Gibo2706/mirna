import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type * as UiServices from '@/features/sync/ui-services';
import type { SyncUiServices } from '@/features/sync/ui-services';

vi.mock('@/db/queries', () => ({
  useFinanceSnapshot: () => null,
}));

const statusReads = vi.hoisted((): Promise<unknown>[] => []);
// The real services, with their first read of the local status kept so that a test can outlast it.
vi.mock('@/features/sync/ui-services', async (importOriginal) => {
  const actual = await importOriginal<typeof UiServices>();
  return {
    ...actual,
    createDefaultSyncUiServices: () => {
      const services = actual.createDefaultSyncUiServices();
      return {
        ...services,
        loadLocalStatus: () => {
          const read = services.loadLocalStatus();
          statusReads.push(read);
          return read;
        },
      };
    },
  };
});

vi.mock('@/features/sync/SyncManager', () => ({
  SyncManager: ({ preOnboarding }: { preOnboarding?: boolean }) => (
    <div>
      <h1>Test sync ulaz</h1>
      <p>{preOnboarding ? 'pre-onboarding' : 'onboarded'}</p>
    </div>
  ),
}));

describe('pre-onboarding sync route', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_MIRNA_SYNC_ENABLED', 'true');
    vi.stubEnv('VITE_MIRNA_SYNC_API_URL', 'http://localhost');
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '1x00000000000000000000AA');
    vi.stubEnv('VITE_MIRNA_APP_ENV', 'local');
  });

  afterEach(async () => {
    // Ending earlier would let the provider finish the read after the test environment is gone.
    await act(() => Promise.allSettled(statusReads.splice(0)));
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('opens pairing and recovery entry before onboarding when the flag is enabled', async () => {
    render(
      <MemoryRouter initialEntries={['/more/sync']}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Test sync ulaz' })).toBeVisible();
    expect(screen.getByText('pre-onboarding')).toBeVisible();
    expect(statusReads).toHaveLength(1);
  });

  it('does not construct a runtime or make sync requests when the feature is disabled', () => {
    vi.stubEnv('VITE_MIRNA_SYNC_ENABLED', 'false');
    const loadLocalStatus = vi.fn();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    render(
      <MemoryRouter initialEntries={['/']}>
        <App syncServices={{ loadLocalStatus } as unknown as SyncUiServices} />
      </MemoryRouter>,
    );

    expect(loadLocalStatus).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.queryByText('Test sync ulaz')).not.toBeInTheDocument();
  });

  it('does not render a global beta banner in the stable production experience', () => {
    vi.stubEnv('VITE_MIRNA_APP_ENV', 'production');

    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );

    expect(screen.queryByText(/Mirna Sync — Beta/i)).not.toBeInTheDocument();
  });
});
