import { fireEvent, render, screen } from '@testing-library/react';
import { addDays, format } from 'date-fns';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ToastProvider';
import { saveTransaction } from '@/db/commands';
import type * as Calculations from '@/domain/calculations';
import { calculateAccountBalances } from '@/domain/calculations';
import type { Account, Category, FinanceSnapshot, QuickAddPreset } from '@/domain/types';
import {
  checking,
  emptyFinanceData,
  expenseCategory,
  incomeCategory,
  savings,
  settings,
} from '@/tests/factories';
import { QuickAddSheet } from './QuickAddSheet';

vi.mock('@/db/commands', () => ({ saveTransaction: vi.fn(() => Promise.resolve()) }));

vi.mock('@/domain/calculations', async (importOriginal) => {
  const actual = await importOriginal<typeof Calculations>();
  return { ...actual, calculateAccountBalances: vi.fn(actual.calculateAccountBalances) };
});

const cash: Account = { ...checking, id: 'cash', name: 'Keš', kind: 'cash' };
const coffee: QuickAddPreset = {
  id: 'coffee',
  name: 'Kafa',
  emoji: '•',
  type: 'expense',
  amount: 360,
  categoryId: expenseCategory.id,
  position: 1,
  active: true,
};
const archive = <T extends Account | Category>(item: T): T => ({ ...item, archived: true });

const show = (overrides: Partial<FinanceSnapshot>, open = true) =>
  render(
    <ToastProvider>
      <QuickAddSheet
        open={open}
        onOpenChange={() => undefined}
        snapshot={{
          ...emptyFinanceData(),
          presets: [coffee],
          settingsRecord: settings,
          ...overrides,
        }}
      />
    </ToastProvider>,
  );
const choosePreset = () => fireEvent.click(screen.getByRole('button', { name: /Kafa/ }));
const saveButton = () => screen.getByRole('button', { name: /Sačuvaj 360/ });

beforeEach(() => vi.clearAllMocks());

it('does not go through the ledger while closed', () => {
  show({}, false);
  expect(calculateAccountBalances).not.toHaveBeenCalled();
});

describe('Quick Add with archived choices', () => {
  it('asks for an account when the default one is archived', async () => {
    show({ accounts: [archive(checking), cash, savings] });
    choosePreset();

    expect(screen.getByLabelText(/^Račun/)).toHaveValue('');
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText('Raniji račun je arhiviran. Izaberite drugi.')).toBeVisible();

    fireEvent.change(screen.getByLabelText(/^Račun/), { target: { value: cash.id } });
    fireEvent.click(saveButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Potvrdi i sačuvaj' }));
    expect(saveTransaction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ accountId: cash.id, amount: 360 }),
    );
  });

  it('asks for an account when the one in the preset is archived', () => {
    show({
      accounts: [checking, archive(cash)],
      presets: [{ ...coffee, defaultAccountId: cash.id }],
    });
    choosePreset();
    expect(screen.getByLabelText(/^Račun/)).toHaveValue('');
    expect(saveButton()).toBeDisabled();
  });

  it('asks for a category when the one in the preset is archived', () => {
    show({ categories: [archive(expenseCategory), incomeCategory] });
    choosePreset();
    expect(screen.getByLabelText(/^Kategorija/)).toHaveValue('');
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText('Ranija kategorija je arhivirana. Izaberite drugu.')).toBeVisible();
  });
});

describe('Quick Add with a future date', () => {
  const notice = 'Datum je u budućnosti, ali se iznos odmah računa u stanje.';

  it('says that the amount counts immediately and still allows saving', () => {
    show({});
    choosePreset();
    expect(screen.queryByText(notice)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Datum/), {
      target: { value: format(addDays(new Date(), 1), 'yyyy-MM-dd') },
    });
    expect(screen.getByText(notice)).toBeVisible();
    expect(saveButton()).toBeEnabled();
  });
});
