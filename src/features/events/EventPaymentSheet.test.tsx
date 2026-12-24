import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { markPlannedEventPaid } from '@/db/commands';
import { todayIso } from '@/lib/dates';
import { checking, emptyFinanceData, expenseCategory, savings, settings } from '@/tests/factories';
import { EventPaymentSheet } from './EventPaymentSheet';

vi.mock('@/db/commands', () => ({ markPlannedEventPaid: vi.fn() }));

const event = {
  id: 'trip',
  title: 'Put',
  date: '2026-07-01',
  plannedAmount: 1500,
  accountId: savings.id,
  categoryId: expenseCategory.id,
  createdAt: savings.createdAt,
};
const cash = { ...checking, id: 'cash', name: 'Gotovina', openingBalance: 800 };
const snapshot = {
  ...emptyFinanceData(),
  accounts: [checking, savings, cash],
  settingsRecord: settings,
  plannedEvents: [event],
};
const props = { event, snapshot, open: true, onOpenChange: vi.fn(), onPaid: vi.fn() };
const amount = () => screen.getByLabelText(/Stvarni iznos/);
const date = () => screen.getByLabelText('Datum plaćanja');
const change = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });
const pay = () => screen.getByRole('button', { name: /^(Plati sa|Dopuni iz|Knjižim)/ });

describe('EventPaymentSheet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(markPlannedEventPaid).mockResolvedValue('expense');
  });

  it('keeps the chosen date and account across writes and resets on reopening', () => {
    const { rerender } = render(<EventPaymentSheet {...props} />);
    change(date(), '2026-07-02');
    fireEvent.click(screen.getByText('Promeni račun'));
    change(screen.getByLabelText(/Račun plaćanja/), checking.id);
    rerender(
      <EventPaymentSheet
        {...props}
        event={{ ...event }}
        snapshot={{ ...snapshot, accounts: [...snapshot.accounts] }}
      />,
    );
    expect(date()).toHaveValue('2026-07-02');
    expect(pay()).toHaveTextContent('Plati sa Tekući');
    rerender(<EventPaymentSheet {...props} open={false} />);
    rerender(<EventPaymentSheet {...props} />);
    expect(date()).toHaveValue(todayIso());
    expect(pay()).toHaveTextContent('Dopuni iz Tekući');
  });

  it('blocks payment when the selected account is archived instead of silently switching back', () => {
    const { rerender } = render(<EventPaymentSheet {...props} />);
    fireEvent.click(screen.getByText('Promeni račun'));
    change(screen.getByLabelText(/Račun plaćanja/), checking.id);
    rerender(
      <EventPaymentSheet
        {...props}
        snapshot={{ ...snapshot, accounts: [{ ...checking, archived: true }, savings, cash] }}
      />,
    );
    expect(pay()).toBeDisabled();
    fireEvent.click(pay());
    expect(markPlannedEventPaid).not.toHaveBeenCalled();
    change(screen.getByLabelText(/Račun plaćanja/), cash.id);
    expect(pay()).toBeDisabled();
    change(screen.getByLabelText(/Račun plaćanja/), savings.id);
    expect(pay()).toBeDisabled();
    change(screen.getByLabelText(/Dopuni sa/), cash.id);
    expect(pay()).toBeEnabled();
  });

  it.each([
    ['archived', [checking, { ...savings, archived: true }]],
    ['missing', [checking]],
  ])('lets the only active account be chosen when the planned one is %s', (_label, accounts) => {
    render(<EventPaymentSheet {...props} snapshot={{ ...snapshot, accounts }} />);
    const selector = screen.getByLabelText(/Račun plaćanja/);
    expect(selector).toHaveDisplayValue('Izaberite račun');
    expect(screen.getByText('Račun više nije dostupan. Izaberite drugi račun.')).toBeVisible();
    expect(pay()).toBeDisabled();
    change(selector, checking.id);
    expect(pay()).toBeEnabled();
  });

  it('keeps focus on the account selector until explicitly closed when opening with an archived account', () => {
    render(
      <EventPaymentSheet
        {...props}
        snapshot={{ ...snapshot, accounts: [checking, cash, { ...savings, archived: true }] }}
      />,
    );
    const selector = screen.getByLabelText(/Račun plaćanja/);
    selector.focus();
    expect(selector).toHaveFocus();
    change(selector, cash.id);
    expect(selector).toHaveFocus();
    change(selector, checking.id);
    expect(selector).toHaveFocus();
    fireEvent.click(screen.getByText('Zadrži izabrani račun'));
    expect(selector).not.toBeInTheDocument();
    expect(pay()).toHaveTextContent('Plati sa Tekući');
  });

  it.each(['0', ''])(
    'associates a nonpositive amount error only after editing to "%s"',
    (value) => {
      render(<EventPaymentSheet {...props} />);
      const field = amount();
      expect(field).not.toHaveAttribute('aria-invalid', 'true');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      change(field, value);
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAccessibleDescription('Unesite iznos veći od nule.');
      expect(screen.getByRole('alert')).toHaveTextContent('Unesite iznos veći od nule.');
      change(field, '750');
      expect(field).not.toHaveAttribute('aria-invalid', 'true');
      expect(field).not.toHaveAttribute('aria-describedby');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it('does not announce a validation error when opened with a zero plan', () => {
    render(<EventPaymentSheet {...props} event={{ ...event, plannedAmount: 0 }} />);
    expect(screen.queryByText('Unesite iznos veći od nule.')).not.toBeInTheDocument();
    expect(amount()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('requires a new top-up source if the chosen one disappears', () => {
    const { rerender } = render(<EventPaymentSheet {...props} />);
    change(screen.getByLabelText(/Dopuni sa/), cash.id);
    rerender(
      <EventPaymentSheet {...props} snapshot={{ ...snapshot, accounts: [checking, savings] }} />,
    );
    expect(pay()).toBeDisabled();
    change(screen.getByLabelText(/Dopuni sa/), checking.id);
    expect(pay()).toBeEnabled();
  });

  it('uses a smaller actual payment for the savings preview and submits once without a top-up', async () => {
    render(<EventPaymentSheet {...props} />);
    expect(amount()).toHaveValue('1500');
    expect(amount()).toHaveAttribute('inputmode', 'numeric');
    expect(amount()).toHaveClass('text-base');
    change(amount(), '700');
    expect(screen.getByText(/800 RSD manje od plana/)).toBeVisible();
    expect(screen.queryByLabelText(/Dopuni sa/)).toBeNull();
    expect(screen.getByText('300 RSD')).toBeVisible();
    const button = pay();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(props.onPaid).toHaveBeenCalledOnce());
    expect(markPlannedEventPaid).toHaveBeenCalledOnce();
    expect(markPlannedEventPaid).toHaveBeenCalledWith({
      eventId: event.id,
      date: todayIso(),
      paymentAccountId: savings.id,
      actualAmount: 700,
      topUpFromAccountId: undefined,
    });
  });

  it('updates the required transfer, checks its source balance and retains edits across sync', async () => {
    const { rerender } = render(<EventPaymentSheet {...props} />);
    change(screen.getByLabelText(/Dopuni sa/), cash.id);
    change(amount(), '2.200 RSD');
    expect(screen.getByText(/700 RSD više od plana/)).toBeVisible();
    expect(screen.getByText(/nedostaje 1.200 RSD/)).toBeVisible();
    expect(screen.getByText('0 RSD')).toBeVisible();
    expect(pay()).toBeDisabled();
    change(amount(), '1800');
    rerender(
      <EventPaymentSheet {...props} snapshot={{ ...snapshot, accounts: [...snapshot.accounts] }} />,
    );
    expect(amount()).toHaveValue('1800');
    expect(screen.getByLabelText(/Dopuni sa/)).toHaveValue(cash.id);
    fireEvent.click(pay());
    await waitFor(() => expect(props.onPaid).toHaveBeenCalledOnce());
    expect(markPlannedEventPaid).toHaveBeenCalledWith(
      expect.objectContaining({ actualAmount: 1800, topUpFromAccountId: cash.id }),
    );
  });

  it('includes any negative balance in the transfer just as the payment command does', () => {
    render(
      <EventPaymentSheet
        {...props}
        snapshot={{ ...snapshot, accounts: [checking, { ...savings, openingBalance: -200 }] }}
      />,
    );
    change(amount(), '700');
    expect(screen.getByText(/nedostaje 900 RSD/)).toBeVisible();
    expect(screen.getByText('0 RSD')).toBeVisible();
  });

  it('rejects empty, nonpositive and fractional drafts and resets on a new event id', () => {
    const { rerender } = render(<EventPaymentSheet {...props} />);
    change(date(), '2026-07-02');
    for (const value of ['', '0', '-25', '12,50']) {
      change(amount(), '250');
      expect(pay()).toBeEnabled();
      change(amount(), value);
      expect(pay()).toBeDisabled();
    }
    rerender(
      <EventPaymentSheet
        {...props}
        event={{ ...event, id: 'new', accountId: checking.id, plannedAmount: 900 }}
      />,
    );
    expect(amount()).toHaveValue('900');
    expect(date()).toHaveValue(todayIso());
    expect(pay()).toHaveTextContent('Plati sa Tekući');
    expect(pay()).toBeEnabled();
  });
});
