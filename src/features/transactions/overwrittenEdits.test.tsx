import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ToastProvider';
import { checking, emptyFinanceData, expenseCategory, settings, tx } from '@/tests/factories';
import type { LedgerTransaction } from '@/domain/types';
import { TransactionsManager } from './TransactionsManager';

const saveTransaction = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('@/db/commands', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  saveTransaction,
}));
beforeEach(() => saveTransaction.mockClear());

const coffee = tx({
  id: 'coffee',
  type: 'expense',
  amount: 180,
  description: 'Kafa',
  categoryId: expenseCategory.id,
});
const screenWith = (transaction: LedgerTransaction) => (
  <MemoryRouter>
    <ToastProvider>
      <TransactionsManager
        snapshot={{
          ...emptyFinanceData(),
          accounts: [checking],
          categories: [expenseCategory],
          transactions: [transaction],
          settingsRecord: settings,
        }}
      />
    </ToastProvider>
  </MemoryRouter>
);
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Sačuvaj izmene' }));
const writeNote = (value: string) =>
  fireEvent.change(screen.getByLabelText('Beleška'), { target: { value } });

it('shows a note written elsewhere before replacing it', async () => {
  const view = render(screenWith(coffee));
  fireEvent.click(screen.getByRole('button', { name: /^Detalji Kafa/ }));
  writeNote('sa posla');
  view.rerender(screenWith({ ...coffee, notes: 'sa telefona' }));

  save();
  expect(await screen.findByRole('alert')).toHaveTextContent('beleška („sa telefona”)');
  expect(screen.getByLabelText('Beleška')).toHaveValue('sa posla');
  expect(saveTransaction).not.toHaveBeenCalled();

  save();
  await waitFor(() => expect(saveTransaction).toHaveBeenCalledTimes(1));
  expect(saveTransaction).toHaveBeenCalledWith(
    expect.objectContaining({ notes: 'sa posla' }),
    expect.objectContaining({ notes: 'sa telefona' }),
  );
});

it('keeps a change made elsewhere to a field that was not edited here', async () => {
  const view = render(screenWith(coffee));
  fireEvent.click(screen.getByRole('button', { name: /^Detalji Kafa/ }));
  writeNote('sa posla');
  view.rerender(screenWith({ ...coffee, amount: 200 }));
  save();
  await waitFor(() =>
    expect(saveTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ notes: 'sa posla', amount: 200 }),
      expect.anything(),
    ),
  );
});
