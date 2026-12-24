import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FinanceData, PlannedEvent } from '@/domain/types';
import { ToastProvider } from '@/components/ToastProvider';
import { markPlannedIncomeReceived } from '@/db/commands';
import { EventsManager } from '@/features/events/EventsManager';
import { currentMonthKey } from '@/lib/dates';
import {
  checking,
  emptyFinanceData,
  expenseCategory,
  incomeCategory,
  savings,
  settings,
  tx,
} from '@/tests/factories';
import { MonthPage } from './MonthPage';

vi.mock('@/db/commands', { spy: true });

const month = currentMonthKey();
const event = (overrides: Partial<PlannedEvent>): PlannedEvent => ({
  id: 'gift',
  title: 'Poklon',
  date: `${month}-28`,
  plannedAmount: 0,
  categoryId: expenseCategory.id,
  accountId: checking.id,
  createdAt: checking.createdAt,
  ...overrides,
});
const show = (Page: typeof MonthPage, data: Partial<FinanceData>) =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <Page snapshot={{ ...emptyFinanceData(), ...data, settingsRecord: settings }} />
      </ToastProvider>
    </MemoryRouter>,
  );
const paid = (plannedAmount: number): Partial<FinanceData> => ({
  plannedEvents: [event({ plannedAmount, paidTransactionId: 'paid' })],
  transactions: [
    tx({
      id: 'paid',
      type: 'expense',
      amount: 12_500,
      date: `${month}-20`,
      categoryId: expenseCategory.id,
      source: 'planned-event',
      plannedEventId: 'gift',
    }),
  ],
});

beforeEach(() => {
  vi.mocked(markPlannedIncomeReceived).mockClear();
});

describe('paid event amounts', () => {
  it.each([
    ['month', MonthPage, 'month-planned-event-row'],
    ['events', EventsManager, 'planned-event-row'],
  ] as const)('shows what was really paid on the %s screen', (_label, Page, rowId) => {
    const { unmount } = show(Page, paid(0));
    expect(screen.getByTestId(rowId)).toHaveTextContent('12.500 RSD');
    unmount();
    show(Page, paid(10_000));
    expect(screen.getByTestId(rowId)).toHaveTextContent('12.500 RSD');
    expect(screen.getByTestId(rowId)).toHaveTextContent('Planirano 10.000 RSD');
  });

  it('shows the paid and the planned amount in the event details', () => {
    show(EventsManager, paid(10_000));
    fireEvent.click(screen.getByRole('button', { name: 'Detalji događaja Poklon' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('12.500 RSD');
    expect(dialog).toHaveTextContent('Planirano10.000 RSD');
  });

  it('starts the payment of an event without a planned amount', () => {
    show(MonthPage, { plannedEvents: [event({})] });
    fireEvent.click(screen.getByRole('button', { name: 'Označi kao plaćeno: Poklon' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Stvarni iznos');
  });
});

describe('receiving income planned on an archived account', () => {
  it('asks for an active account before it confirms', () => {
    show(MonthPage, {
      accounts: [checking, savings, { ...checking, id: 'old', name: 'Stari', archived: true }],
      plannedIncomes: [
        {
          id: 'salary',
          name: 'Plata',
          amount: 80_000,
          categoryId: incomeCategory.id,
          accountId: 'old',
          frequency: 'monthly',
          startDate: `${month}-01`,
          active: true,
          isPrimarySalary: true,
          createdAt: checking.createdAt,
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Primljeno' }));
    const dialog = within(screen.getByRole('dialog'));
    const account = dialog.getByRole('combobox', { name: /Račun/ });
    const confirm = dialog.getByRole('button', { name: 'Potvrdi prijem' });
    expect(account).toHaveDisplayValue('Izaberite račun');
    expect(dialog.getByText(/„Stari” iz plana je arhiviran/)).toBeVisible();
    expect(confirm).toBeDisabled();

    fireEvent.change(account, { target: { value: checking.id } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    expect(markPlannedIncomeReceived).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: checking.id }),
    );
  });
});
