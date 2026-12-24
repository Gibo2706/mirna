import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { markCommitmentPaid } from '@/db/commands';
import type { Account } from '@/domain/types';
import { checking, emptyFinanceData, expenseCategory, savings, settings } from '@/tests/factories';
import { CommitmentPaymentSheet } from './CommitmentPaymentSheet';

vi.mock('@/db/commands', () => ({
  markCommitmentPaid: vi.fn(),
  linkTransactionToCommitment: vi.fn(),
}));

const old = { ...checking, id: 'old', name: 'Stari račun', archived: true };
const props = (accounts: Account[], accountId = old.id) => ({
  occurrence: {
    key: 'rent:2026-07-15',
    commitmentId: 'rent',
    name: 'Kirija',
    amount: 1_000,
    date: '2026-07-15',
    accountId,
    categoryId: expenseCategory.id,
  },
  snapshot: { ...emptyFinanceData(), accounts, settingsRecord: settings },
  open: true,
  onOpenChange: vi.fn(),
  onPaid: vi.fn(),
});
const account = () => screen.getByLabelText(/Račun plaćanja/);
const pay = () => screen.getByRole('button', { name: 'Potvrdi plaćanje' });
const choose = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });

describe('CommitmentPaymentSheet accounts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(markCommitmentPaid).mockResolvedValue('paid');
  });

  it.each([
    ['archived', [checking, old]],
    ['missing', [checking]],
  ])('asks for an account when the planned one is %s', async (_label, accounts) => {
    render(<CommitmentPaymentSheet {...props(accounts)} />);
    expect(account()).toHaveDisplayValue('Izaberite račun');
    expect(screen.getByText('Račun više nije dostupan. Izaberite drugi račun.')).toBeVisible();
    expect(screen.queryByText(/Nema dovoljno sredstava/)).toBeNull();
    expect(pay()).toBeDisabled();

    choose(account(), checking.id);
    expect(screen.queryByText(/više nije dostupan/)).toBeNull();
    expect(pay()).toBeEnabled();
    fireEvent.click(pay());
    await waitFor(() =>
      expect(markCommitmentPaid).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: old.id, paymentAccountId: checking.id }),
      ),
    );
  });

  it('asks again when a chosen account is archived while the sheet is open', () => {
    const fund = { ...savings, openingBalance: 5_000 };
    const { rerender } = render(
      <CommitmentPaymentSheet {...props([checking, fund], checking.id)} />,
    );
    fireEvent.click(screen.getByLabelText('Koristi štednju'));
    choose(screen.getByLabelText(/Iz štednje/), fund.id);
    expect(pay()).toBeEnabled();
    const other = { ...fund, id: 'other', name: 'Druga štednja' };
    rerender(
      <CommitmentPaymentSheet
        {...props([checking, { ...fund, archived: true }, other], checking.id)}
      />,
    );
    expect(screen.getByLabelText(/Iz štednje/)).toHaveDisplayValue('Izaberite račun');
    expect(pay()).toBeDisabled();
  });

  it('continues without savings when the last savings account is archived', async () => {
    const fund = { ...savings, openingBalance: 5_000 };
    const { rerender } = render(
      <CommitmentPaymentSheet {...props([checking, fund], checking.id)} />,
    );
    fireEvent.click(screen.getByLabelText('Koristi štednju'));
    choose(screen.getByLabelText(/Iz štednje/), fund.id);
    rerender(
      <CommitmentPaymentSheet {...props([checking, { ...fund, archived: true }], checking.id)} />,
    );
    expect(screen.queryByLabelText(/Iz štednje/)).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Štednja više nije dostupna. Ceo iznos ide sa računa plaćanja.',
    );
    expect(pay()).toBeEnabled();
    fireEvent.click(pay());
    await waitFor(() =>
      expect(markCommitmentPaid).toHaveBeenCalledWith(
        expect.objectContaining({ paymentAccountId: checking.id, fundingAccountId: undefined }),
      ),
    );
  });
});
