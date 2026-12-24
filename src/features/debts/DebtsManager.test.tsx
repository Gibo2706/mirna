import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import type { FinanceData } from '@/domain/types';
import { ToastProvider } from '@/components/ToastProvider';
import { db, financeTables } from '@/db/database';
import { checking, emptyFinanceData, settings } from '@/tests/factories';
import { DebtsManager } from './DebtsManager';

const data: FinanceData = {
  ...emptyFinanceData(),
  debts: [
    {
      id: 'debt',
      creditor: 'Poverilac A',
      originalAmount: 5_000,
      priority: 'medium',
      status: 'paid',
      paymentOverrides: {},
      createdAt: checking.createdAt,
    },
  ],
  debtPayments: [
    {
      id: 'external',
      debtId: 'debt',
      amount: 5_000,
      date: '2026-07-15',
      source: 'external',
      createdAt: checking.createdAt,
    },
  ],
};

describe('external debt payment correction', () => {
  beforeEach(async () => {
    await db.transaction('rw', financeTables(), async () => {
      await Promise.all(financeTables().map((table) => table.clear()));
      await db.debts.bulkAdd(data.debts);
      await db.debtPayments.bulkAdd(data.debtPayments);
    });
  });

  it('names the amount before deleting and reopens the debt', async () => {
    render(
      <MemoryRouter>
        <ToastProvider>
          <DebtsManager snapshot={{ ...data, settingsRecord: settings }} />
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Izmeni dug prema Poverilac A' }));
    fireEvent.click(screen.getByRole('button', { name: /Obriši uplatu od 5\.000/ }));

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('5.000');
    expect(dialog).toHaveTextContent('Poverilac A');
    expect(await db.debtPayments.count()).toBe(1);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Obriši uplatu' }));
    await waitFor(async () => expect(await db.debtPayments.count()).toBe(0));
    expect((await db.debts.get('debt'))?.status).toBe('open');
  });

  const openDebt = () => {
    render(
      <MemoryRouter>
        <ToastProvider>
          <DebtsManager snapshot={{ ...data, settingsRecord: settings }} />
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Izmeni dug prema Poverilac A' }));
    fireEvent.change(screen.getByLabelText('Kome dugujete'), { target: { value: 'Novo ime' } });
  };

  it.each([/Obriši uplatu od 5\.000/, 'Obriši dug'])(
    'keeps the draft when deleting with %s is cancelled',
    async (name) => {
      openDebt();
      fireEvent.click(screen.getByRole('button', { name }));
      fireEvent.click(await screen.findByRole('button', { name: 'Otkaži' }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.getByLabelText('Kome dugujete')).toHaveValue('Novo ime');
    },
  );

  it('saves the draft after the payment that closed the debt is deleted', async () => {
    openDebt();
    fireEvent.click(screen.getByRole('button', { name: /Obriši uplatu od 5\.000/ }));
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Obriši uplatu' }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Sačuvaj dug' }));
    await waitFor(async () =>
      expect(await db.debts.get('debt')).toMatchObject({ creditor: 'Novo ime', status: 'open' }),
    );
  });
});
