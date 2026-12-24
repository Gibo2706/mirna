import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from '@/components/ToastProvider';
import { currentMonthKey } from '@/lib/dates';
import { emptyFinanceData, expenseCategory, settings, tx } from '@/tests/factories';
import { MonthPage } from './MonthPage';

const show = (transactions: ReturnType<typeof tx>[]) =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <MonthPage snapshot={{ ...emptyFinanceData(), transactions, settingsRecord: settings }} />
      </ToastProvider>
    </MemoryRouter>,
  );

describe('MonthPage category insights', () => {
  it('shows where the money went after the plan table', () => {
    show([
      tx({
        id: 'a',
        type: 'expense',
        amount: 1_250,
        categoryId: expenseCategory.id,
        date: `${currentMonthKey()}-01`,
      }),
    ]);
    const section = screen.getByRole('region', { name: 'Gde je otišao novac' });
    expect(within(section).getByRole('button', { name: /^Trošak 1\.250 RSD/ })).toBeVisible();
    expect(
      screen
        .getByRole('region', { name: 'Plan i stvarno stanje' })
        .compareDocumentPosition(section),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('keeps one message when the month has neither a plan nor transactions', () => {
    show([]);
    expect(screen.getByText('Za ovaj mesec još nema plana ni transakcija.')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Gde je otišao novac' })).toBeNull();
  });
});
