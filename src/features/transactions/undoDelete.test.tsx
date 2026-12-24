import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { ToastProvider } from '@/components/ToastProvider';
import {
  markCommitmentPaid,
  markPlannedEventPaid,
  recordDebtPayment,
  saveTransaction,
} from '@/db/commands';
import { db, financeTables } from '@/db/database';
import { readFinanceData, useFinanceSnapshot } from '@/db/queries';
import {
  checking,
  expenseCategory,
  incomeCategory,
  monthlyCommitment,
  savings,
  settings,
  tx,
} from '@/tests/factories';
import { TransactionsManager } from './TransactionsManager';

const Page = () => {
  const snapshot = useFinanceSnapshot();
  return snapshot ? <TransactionsManager snapshot={snapshot} /> : null;
};
const openDetails = async (name: RegExp) => {
  render(
    <MemoryRouter>
      <ToastProvider>
        <Page />
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name }));
};
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const coffee = tx({
  id: 'coffee',
  type: 'expense',
  amount: 300,
  categoryId: expenseCategory.id,
  description: 'Kafa',
});
const fund = { ...savings, openingBalance: 1_500 };

beforeEach(async () => {
  await Promise.all(financeTables().map((table) => table.clear()));
  await db.accounts.bulkAdd([checking, fund]);
  await db.categories.bulkAdd([expenseCategory, incomeCategory]);
  await db.settings.add(settings);
});

const payRent = async () => {
  await db.commitments.add({ ...monthlyCommitment, amount: 1_000 });
  await markCommitmentPaid({
    occurrenceKey: 'commitment:2026-07-31',
    name: 'Rata',
    amount: 1_000,
    date: '2026-07-31',
    accountId: checking.id,
    categoryId: expenseCategory.id,
    fundingAccountId: fund.id,
  });
};

describe('deleting with undo', () => {
  it('deletes a manual entry at once, names it and brings it back', async () => {
    await saveTransaction(coffee);
    const before = await readFinanceData();
    await openDetails(/^Detalji Kafa/);
    press('Obriši transakciju');

    const undo = await screen.findByRole('button', { name: 'Vrati' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(undo).toHaveAccessibleDescription('Obrisano: Kafa, −300 RSD');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await db.transactions.count()).toBe(0);

    fireEvent.click(undo);
    fireEvent.click(undo);
    expect(await screen.findByText('Vraćeno: Kafa, −300 RSD')).toBeVisible();
    expect(await readFinanceData()).toEqual(before);
    expect(await screen.findByRole('button', { name: /^Detalji Kafa/ })).toBeVisible();
  });

  it('confirms a linked deletion, says what else changes and still offers undo', async () => {
    await payRent();
    const before = await readFinanceData();
    await openDetails(/^Detalji Rata/);
    press('Obriši transakciju');

    const dialog = screen.getByRole('alertdialog', { name: 'Obrisati „Rata”, −1.000 RSD?' });
    expect(dialog).toHaveTextContent('Obaveza „Rata” ponovo će biti neplaćena.');
    expect(dialog).toHaveTextContent(
      'Briše se i prenos iz štednje: 1.000 RSD vraća se na račun „Štednja”.',
    );
    expect(dialog).not.toHaveTextContent('ne može');
    expect(await db.transactions.count()).toBe(2);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Obriši transakciju' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Vrati' }));
    expect(await screen.findByText('Vraćeno: Rata, −1.000 RSD')).toBeVisible();
    expect(await readFinanceData()).toEqual(before);
  });

  it('explains a refused undo in the message', async () => {
    await payRent();
    await openDetails(/^Detalji Rata/);
    press('Obriši transakciju');
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Obriši transakciju' }),
    );
    const undo = await screen.findByRole('button', { name: 'Vrati' });
    await db.commitments.clear();
    await payRent();
    fireEvent.click(undo);
    expect(await screen.findByText(/je u međuvremenu ponovo plaćena/)).toBeVisible();
    expect(await db.transactions.count()).toBe(2);
  });

  it('names the event, the goal and the top-up that change with a payment', async () => {
    await db.goals.add({
      id: 'goal',
      name: 'More',
      emoji: 'M',
      targetAmount: 2_000,
      linkedAccountId: fund.id,
      plannedMonthlyContribution: 0,
      contributionOverrides: {},
      goalType: 'sinking',
      archived: false,
      createdAt: checking.createdAt,
    });
    await db.plannedEvents.add({
      id: 'event',
      title: 'Put',
      date: '2026-08-10',
      plannedAmount: 2_000,
      categoryId: expenseCategory.id,
      accountId: fund.id,
      linkedGoalId: 'goal',
      createdAt: checking.createdAt,
    });
    await markPlannedEventPaid({ eventId: 'event', topUpFromAccountId: checking.id });
    await openDetails(/^Detalji Put/);
    press('Obriši transakciju');
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('Događaj „Put” ponovo će biti neplaćen.');
    expect(dialog).toHaveTextContent('Cilj „More” više neće biti označen kao iskorišćen.');
    expect(dialog).toHaveTextContent('Briše se i dopuna: 500 RSD vraća se na račun „Tekući”.');
  });

  it('names the debt that grows again', async () => {
    await db.debts.add({
      id: 'debt',
      creditor: 'Banka',
      originalAmount: 5_000,
      priority: 'medium',
      status: 'open',
      paymentOverrides: {},
      createdAt: checking.createdAt,
    });
    await recordDebtPayment({
      debtId: 'debt',
      accountId: checking.id,
      categoryId: expenseCategory.id,
      amount: 5_000,
      date: '2026-07-20',
    });
    await openDetails(/^Detalji Otplata duga/);
    press('Obriši transakciju');
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Dug prema „Banka” ponovo će iznositi 5.000 RSD.',
    );
  });

  it('keeps the amount readable after a very long description', async () => {
    await saveTransaction({ ...coffee, description: 'Kafa sa kolegama '.repeat(8).trim() });
    await openDetails(/^Detalji Kafa/);
    press('Obriši transakciju');
    expect(
      await screen.findByText('Obrisano: Kafa sa kolegama Kafa sa kolegama Kafa…, −300 RSD'),
    ).toBeVisible();
  });

  it('warns before a deletion that cannot be undone and offers no undo', async () => {
    await saveTransaction(coffee);
    await db.accounts.update(checking.id, { archived: true });
    await openDetails(/^Detalji Kafa/);
    press('Obriši transakciju');
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent(
      'Račun „Tekući” je arhiviran, pa se ovo brisanje ne može poništiti.',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Obriši transakciju' }));
    expect(await screen.findByText('Obrisano: Kafa, −300 RSD')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Vrati' })).toBeNull();
  });

  it('warns when the savings account behind a payment is archived', async () => {
    await payRent();
    await db.accounts.update(fund.id, { archived: true });
    await openDetails(/^Detalji Rata/);
    press('Obriši transakciju');
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Račun „Štednja” je arhiviran, pa se ovo brisanje ne može poništiti.',
    );
  });

  it('keeps the sheet open with the reason when the deletion is refused', async () => {
    await saveTransaction(
      tx({ id: 'pay', type: 'income', amount: 1_000, categoryId: 'income', description: 'Uplata' }),
    );
    await saveTransaction({ ...coffee, amount: 100_500 });
    await openDetails(/^Detalji Uplata/);
    press('Obriši transakciju');
    expect(await screen.findByRole('alert')).toHaveTextContent('ispod nule');
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(await db.transactions.count()).toBe(2);
  });
});
