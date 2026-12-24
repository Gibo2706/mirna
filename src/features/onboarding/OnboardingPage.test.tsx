import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as backup from '@/features/export/backup';
import { emptyFinanceData } from '@/tests/factories';
import { OnboardingPage } from './OnboardingPage';

describe('OnboardingPage', () => {
  it.each([true, false])(
    'explains available storage options with sync enabled = %s',
    (syncEnabled) => {
      render(
        <MemoryRouter>
          <OnboardingPage syncEnabled={syncEnabled} />
        </MemoryRouter>,
      );
      const link = screen.queryByRole('link', { name: /Poveži uređaj/ });
      if (syncEnabled) expect(link).toHaveAttribute('href', '/more/sync');
      else expect(link).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Nastavi' }));
      const encryption = screen.queryByText(/Ako uključite sinhronizaciju/);
      if (syncEnabled) expect(encryption).toBeVisible();
      else expect(encryption).not.toBeInTheDocument();
    },
  );
});

describe('restoring a copy during onboarding', () => {
  afterEach(() => vi.restoreAllMocks());

  const copyWith = (accountCount: number) => {
    const data = emptyFinanceData();
    data.accounts = data.accounts.slice(0, accountCount);
    data.settings = data.settings.map((item) => ({ ...item, defaultAccountId: undefined }));
    return JSON.stringify(backup.createBackupEnvelope(data));
  };
  const start = () => {
    const { container } = render(
      <MemoryRouter>
        <OnboardingPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Nastavi' }));
    fireEvent.click(screen.getByRole('button', { name: /Razumem/ }));
    fireEvent.click(screen.getByRole('button', { name: /Vrati iz rezervne kopije/ }));
    return (text: () => Promise<string>) =>
      fireEvent.change(container.querySelector('input[type=file]')!, {
        target: { files: [{ text }] },
      });
  };

  it('ignores a slower file chosen earlier and restores the copy that is shown', async () => {
    const replace = vi.spyOn(backup, 'replaceWithBackup').mockReturnValue(new Promise(() => {}));
    const pick = start();
    let finishFirst!: (raw: string) => void;
    pick(() => new Promise((resolve) => (finishFirst = resolve)));
    pick(() => Promise.resolve(copyWith(1)));
    expect(await screen.findByText(/Računa: 1/)).toBeVisible();
    await act(() => {
      finishFirst(copyWith(2));
      return Promise.resolve();
    });
    expect(screen.getByText(/Računa: 1/)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Vrati podatke' }));
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    expect(replace.mock.calls[0][0].counts.accounts).toBe(1);
    expect(screen.getByRole('button', { name: 'Izaberi rezervnu kopiju' })).toBeDisabled();
  });

  it.each([
    ['unreadable', () => Promise.reject(new Error('private')), /^Fajl nije pročitan. Izaberite/],
    ['damaged', () => Promise.resolve('{}'), /^Ovaj fajl nije rezervna kopija/],
  ])('forgets the first copy when the second file is %s', async (_name, text, message) => {
    const pick = start();
    pick(() => Promise.resolve(copyWith(1)));
    await screen.findByRole('button', { name: 'Vrati podatke' });
    pick(text);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('button', { name: 'Vrati podatke' })).toBeNull();
  });
});
