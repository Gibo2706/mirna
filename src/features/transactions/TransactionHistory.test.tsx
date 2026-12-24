import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ToastProvider';
import { deleteTransaction, saveTransaction } from '@/db/commands';
import type { Category, FinanceSnapshot, LedgerTransaction } from '@/domain/types';
import { todayIso } from '@/lib/dates';
import {
  checking,
  emptyFinanceData,
  expenseCategory,
  incomeCategory,
  savings,
  settings,
  tx,
} from '@/tests/factories';
import { TransactionsManager } from './TransactionsManager';

vi.mock('@/db/commands', () => ({
  saveTransaction: vi.fn(() => Promise.resolve()),
  deleteTransaction: vi.fn(() => Promise.resolve()),
  unlinkCommitmentPayment: vi.fn(() => Promise.resolve()),
}));

const food: Category = { ...expenseCategory, id: 'food', name: 'Hrana' };
const market = tx({
  id: 'market',
  type: 'expense',
  amount: 4_850,
  description: 'Pijaca',
  notes: 'Kruške',
  categoryId: food.id,
  date: '2026-07-10',
});
const salary = tx({
  id: 'salary',
  type: 'income',
  amount: 120_000,
  description: 'Plata za jul',
  categoryId: incomeCategory.id,
  date: '2026-07-10',
});
const transfer = tx({
  id: 'transfer',
  type: 'transfer',
  amount: 9_000,
  description: 'Za more',
  toAccountId: savings.id,
  date: '2026-06-02',
});

const page = (transactions: LedgerTransaction[], overrides: Partial<FinanceSnapshot> = {}) => (
  <MemoryRouter>
    <ToastProvider>
      <TransactionsManager
        snapshot={{
          ...emptyFinanceData(),
          categories: [food, incomeCategory],
          settingsRecord: settings,
          transactions,
          ...overrides,
        }}
      />
    </ToastProvider>
  </MemoryRouter>
);
const show = (...args: Parameters<typeof page>) => render(page(...args));
const rows = () => screen.queryAllByRole('button', { name: /^Detalji/ });
const search = (value: string) =>
  fireEvent.change(screen.getByLabelText('Pretraga'), { target: { value } });
const chooseFilter = (label: string, value: string) => {
  fireEvent.click(screen.getByRole('button', { name: /^Filteri/ }));
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: /^Prikaži/ }));
};
const openRepeat = (description: string) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Detalji ${description}`) }));
  fireEvent.click(screen.getByRole('button', { name: 'Ponovi' }));
  return within(screen.getByRole('dialog', { name: 'Ponovi transakciju' }));
};

beforeEach(() => vi.clearAllMocks());

describe('finding a transaction', () => {
  it('groups rows under one heading per day', () => {
    show([market, salary, transfer]);
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(2);
    expect(rows()).toHaveLength(3);
  });

  it('counts the found transactions and keeps income and expense apart', () => {
    show([market, salary, transfer]);
    search('racun');
    expect(rows()).toHaveLength(0);
    search('jul');
    expect(screen.getByText('1 transakcija')).toBeVisible();
    expect(screen.getByText('Prihodi +120.000 RSD')).toBeVisible();
    expect(screen.queryByText(/^Troškovi/)).not.toBeInTheDocument();
  });

  it('adds up income and expense separately without transfers and adjustments', () => {
    show([
      market,
      { ...market, id: 'second', amount: 150 },
      salary,
      { ...salary, id: 'bonus', amount: 1_000 },
      transfer,
      tx({ id: 'fix', type: 'adjustment', amount: -700 }),
    ]);
    chooseFilter('Račun', checking.id);
    expect(screen.getByText('6 transakcija')).toBeVisible();
    expect(screen.getByText('Prihodi +121.000 RSD')).toBeVisible();
    expect(screen.getByText('Troškovi −5.000 RSD')).toBeVisible();
  });

  it('names equal expenses apart by date and account', () => {
    show([market, { ...market, id: 'other', accountId: savings.id }]);
    expect(rows().map((row) => row.getAttribute('aria-label'))).toEqual([
      'Detalji Pijaca, −4.850 RSD, 10.07.2026, Tekući',
      'Detalji Pijaca, −4.850 RSD, 10.07.2026, Štednja',
    ]);
  });

  it('keeps a chosen month, account and category visible after their data disappears', () => {
    const { rerender } = show([market, salary, transfer]);
    chooseFilter('Mesec', '2026-07');
    chooseFilter('Račun', checking.id);
    chooseFilter('Kategorija', food.id);
    rerender(page([transfer], { accounts: [savings], categories: [incomeCategory] }));

    expect(rows()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Ukloni filter jul 2026' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /^Filteri/ }));
    const sheet = within(screen.getByRole('dialog'));
    expect(sheet.getByLabelText('Mesec')).toHaveDisplayValue('jul 2026');
    expect(sheet.getByLabelText('Račun')).toHaveDisplayValue('Uklonjen račun');
    expect(sheet.getByLabelText('Kategorija')).toHaveDisplayValue('Uklonjena kategorija');
  });

  it('shows no totals when only transfers match', () => {
    show([market, salary, transfer]);
    chooseFilter('Tip', 'transfer');
    expect(screen.getByText('1 transakcija')).toBeVisible();
    expect(screen.queryByText(/^(Prihodi|Troškovi)/)).not.toBeInTheDocument();
  });

  it('shows active filters as chips that can be removed one by one or together', () => {
    show([market, salary, transfer]);
    chooseFilter('Račun', savings.id);
    chooseFilter('Mesec', '2026-06');
    expect(rows()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Ukloni filter Štednja' }));
    expect(screen.queryByRole('button', { name: 'Ukloni filter Štednja' })).not.toBeInTheDocument();
    expect(rows()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Obriši filtere' }));
    expect(rows()).toHaveLength(3);
    expect(screen.queryByRole('button', { name: /^Ukloni filter/ })).not.toBeInTheDocument();
  });

  it('drops a category that does not belong to the chosen type', () => {
    show([market, salary, transfer]);
    chooseFilter('Kategorija', food.id);
    chooseFilter('Tip', 'income');
    expect(screen.queryByRole('button', { name: 'Ukloni filter Hrana' })).not.toBeInTheDocument();
    expect(rows()).toHaveLength(1);
  });

  it('separates nothing yet from nothing found', () => {
    const { unmount } = show([]);
    expect(screen.getByText('Još nema transakcija')).toBeVisible();
    unmount();

    show([market]);
    search('nepostojeće');
    expect(screen.queryByText('Još nema transakcija')).not.toBeInTheDocument();
    expect(screen.getByText('Nema takvih transakcija')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Obriši pretragu' }));
    expect(rows()).toHaveLength(1);
  });
});

describe('repeating a transaction', () => {
  it('prefills a new entry for today and copies neither the note nor the ID', async () => {
    show([market]);
    const sheet = openRepeat('Pijaca');
    expect(sheet.getByLabelText(/^Iznos/)).toHaveValue('4850');
    expect(sheet.getByLabelText(/^Račun/)).toHaveValue(checking.id);
    expect(sheet.getByLabelText(/^Kategorija/)).toHaveValue(food.id);
    expect(sheet.getByLabelText(/^Opis/)).toHaveValue('Pijaca');
    expect(sheet.getByLabelText(/^Datum/)).toHaveValue(todayIso());
    expect(sheet.getByLabelText(/^Beleška/)).toHaveValue('');

    fireEvent.click(sheet.getByRole('button', { name: /^Sačuvaj/ }));
    expect(saveTransaction).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Potvrdi i sačuvaj' }));

    expect(saveTransaction).toHaveBeenCalledOnce();
    const saved = vi.mocked(saveTransaction).mock.calls[0][0];
    expect(saved.id).not.toBe(market.id);
    expect(saved).toEqual({
      id: saved.id,
      createdAt: saved.createdAt,
      type: 'expense',
      amount: 4_850,
      accountId: checking.id,
      categoryId: food.id,
      description: 'Pijaca',
      date: todayIso(),
      source: 'manual',
    });
  });

  it('prefills both accounts of a transfer', () => {
    show([transfer]);
    const sheet = openRepeat('Za more');
    expect(sheet.getByLabelText(/^Sa računa/)).toHaveValue(checking.id);
    expect(sheet.getByLabelText(/^Na račun/)).toHaveValue(savings.id);
  });

  it('leaves archived accounts and categories empty', () => {
    show([market], {
      accounts: [{ ...checking, archived: true }, savings],
      categories: [{ ...food, archived: true }, incomeCategory],
    });
    const sheet = openRepeat('Pijaca');
    expect(sheet.getByLabelText(/^Račun/)).toHaveValue('');
    expect(sheet.getByLabelText(/^Kategorija/)).toHaveValue('');
    expect(sheet.getByRole('button', { name: /^Sačuvaj/ })).toBeDisabled();
  });

  it.each([
    { source: 'commitment' as const },
    { occurrenceKey: 'commitment:2026-07-10' },
    { goalId: 'goal' },
    { plannedEventId: 'event' },
    { debtPaymentId: 'payment' },
    { plannedIncomeId: 'income' },
    { type: 'adjustment' as const, categoryId: undefined },
  ])('is not offered for %o', (overrides) => {
    show([{ ...market, ...overrides }]);
    fireEvent.click(rows()[0]);
    expect(screen.queryByRole('button', { name: 'Ponovi' })).not.toBeInTheDocument();
  });
});

describe('open details', () => {
  const openMarket = () => fireEvent.click(screen.getByRole('button', { name: /^Detalji Pijaca/ }));

  it('does not lose unsaved edits to a repeat', () => {
    show([market]);
    openMarket();
    fireEvent.change(screen.getByLabelText('Iznos'), { target: { value: '5000' } });
    expect(screen.getByRole('button', { name: 'Ponovi' })).toBeDisabled();
    expect(screen.getByText('Sačuvajte izmene da biste ponovili transakciju.')).toBeVisible();

    fireEvent.change(screen.getByLabelText('Iznos'), { target: { value: '4850' } });
    expect(screen.getByRole('button', { name: 'Ponovi' })).toBeEnabled();
  });

  it('treats an unfinished amount as an unsaved edit', () => {
    show([market]);
    openMarket();
    fireEvent.change(screen.getByLabelText(/^Iznos/), { target: { value: '12,50' } });
    expect(screen.getByRole('button', { name: 'Ponovi' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Iznos/), { target: { value: '4850' } });
    expect(screen.getByRole('button', { name: 'Ponovi' })).toBeEnabled();
  });

  it('stops offering edit and repeat once the record becomes linked', () => {
    const { rerender } = show([market]);
    openMarket();
    rerender(page([{ ...market, source: 'commitment', occurrenceKey: 'commitment:2026-07-10' }]));
    expect(screen.queryByRole('button', { name: 'Ponovi' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sačuvaj izmene' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Iznos')).toBeDisabled();
  });

  it('says when the record has been deleted elsewhere', () => {
    const { rerender } = show([market, salary]);
    openMarket();
    rerender(page([salary]));
    expect(screen.getByText('Ova transakcija je u međuvremenu obrisana.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Ponovi' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sačuvaj izmene' })).not.toBeInTheDocument();
  });

  it('saves the edit on top of the latest record', () => {
    const { rerender } = show([market]);
    openMarket();
    fireEvent.change(screen.getByLabelText('Iznos'), { target: { value: '5000' } });
    rerender(page([{ ...market, notes: 'Sa drugog uređaja' }]));
    expect(screen.getByLabelText('Beleška')).toHaveValue('Sa drugog uređaja');
    fireEvent.click(screen.getByRole('button', { name: 'Sačuvaj izmene' }));
    const latest = { ...market, notes: 'Sa drugog uređaja' };
    expect(saveTransaction).toHaveBeenCalledExactlyOnceWith({ ...latest, amount: 5_000 }, latest);
  });
});

describe('a record that changes under an open confirmation', () => {
  const changed = 'Transakcija je u međuvremenu promenjena. Pregledajte je ponovo.';
  const bill = {
    ...market,
    id: 'bill',
    amount: 500,
    description: 'Račun za struju',
    accountId: savings.id,
  };
  const funds = { accounts: [checking, { ...savings, openingBalance: 20_000 }] };
  const linked = { ...bill, source: 'goal' as const, goalId: 'goal' };
  const goal = {
    id: 'goal',
    name: 'More',
    emoji: 'M',
    targetAmount: 2_000,
    linkedAccountId: savings.id,
    plannedMonthlyContribution: 0,
    contributionOverrides: {},
    goalType: 'reserve' as const,
    archived: false,
    createdAt: checking.createdAt,
  };
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const openBill = () =>
    fireEvent.click(screen.getByRole('button', { name: /^Detalji Račun za struju/ }));
  const askToSave = () => {
    openBill();
    fireEvent.change(screen.getByLabelText('Iznos'), { target: { value: '600' } });
    press('Sačuvaj izmene');
    expect(screen.getByRole('alertdialog')).toBeVisible();
  };

  it('saves exactly what was reviewed, together with the record it was based on', async () => {
    show([bill], funds);
    askToSave();
    await act(() => {
      press('Potvrdi i sačuvaj');
      return Promise.resolve();
    });
    expect(saveTransaction).toHaveBeenCalledExactlyOnceWith({ ...bill, amount: 600 }, bill);
  });

  it('keeps the confirmation when the ledger is read again without a change', () => {
    const { rerender } = show([bill], funds);
    askToSave();
    rerender(page([{ ...bill }, salary], funds));
    expect(screen.getByRole('alertdialog')).toBeVisible();
  });

  it('closes the savings confirmation and says why', () => {
    const { rerender } = show([bill], funds);
    askToSave();
    rerender(page([{ ...bill, type: 'income', categoryId: incomeCategory.id }], funds));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(changed);

    // Going back to what it was must not bring the old confirmation back.
    rerender(page([bill], funds));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(saveTransaction).not.toHaveBeenCalled();
  });

  it('closes the savings confirmation when the savings themselves changed', () => {
    const { rerender } = show([bill], funds);
    askToSave();
    rerender(page([bill, { ...transfer, date: '2026-07-01' }], funds));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Stanje štednje se u međuvremenu promenilo. Pregledajte transakciju ponovo.',
    );
  });

  it('forgets the confirmation of a record that disappeared', () => {
    const { rerender } = show([bill], funds);
    askToSave();
    rerender(page([salary], funds));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    press('Zatvori');
    rerender(page([bill, salary], funds));
    openBill();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Izmeni transakciju' })).toBeVisible();
  });

  it('returns to the details when the record to delete changed', () => {
    const { rerender } = show([linked], { ...funds, goals: [goal] });
    openBill();
    press('Obriši transakciju');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('−500 RSD');
    rerender(page([{ ...linked, amount: 9_000 }], { ...funds, goals: [goal] }));

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(changed);
    expect(screen.getByLabelText('Iznos')).toHaveValue('9000');
    expect(deleteTransaction).not.toHaveBeenCalled();
  });

  it('deletes only the reviewed record', async () => {
    show([linked], { ...funds, goals: [goal] });
    openBill();
    press('Obriši transakciju');
    await act(() => {
      press('Obriši transakciju');
      return Promise.resolve();
    });
    expect(deleteTransaction).toHaveBeenCalledExactlyOnceWith(linked.id, linked);
  });
});
