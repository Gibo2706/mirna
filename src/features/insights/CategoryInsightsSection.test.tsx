import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, LedgerTransaction } from '@/domain/types';
import { checking, expenseCategory, tx } from '@/tests/factories';
import type * as CategoryInsightsModule from '@/domain/categoryInsights';
import { calculateCategoryInsights } from '@/domain/categoryInsights';
import { CategoryInsightsSection } from './CategoryInsightsSection';

vi.mock('@/domain/categoryInsights', async (importOriginal) => {
  const original = await importOriginal<typeof CategoryInsightsModule>();
  return { ...original, calculateCategoryInsights: vi.fn(original.calculateCategoryInsights) };
});
beforeEach(() => {
  vi.mocked(calculateCategoryInsights).mockClear();
});

const categories: Category[] = ['Stan', 'Hrana', 'Prevoz', 'Softver', 'Knjige', 'Stari hobi'].map(
  (name) => ({ ...expenseCategory, id: name, name, archived: name === 'Stari hobi' }),
);
const expense = (id: string, date: string, amount: number, categoryId?: string) =>
  tx({ id, type: 'expense', amount, date, categoryId, description: `Trošak ${id}` });

const show = (transactions: LedgerTransaction[], month = '2026-12') =>
  render(
    <CategoryInsightsSection
      transactions={transactions}
      categories={categories}
      accounts={new Map([[checking.id, checking]])}
      month={month}
      today="2026-12-24"
    />,
  );
const rows = () => within(screen.getByRole('list')).getAllByRole('listitem');

const december = [
  expense('a', '2026-12-02', 6_000, 'Stan'),
  expense('b', '2026-12-03', 5_000, 'Hrana'),
  expense('b2', '2026-12-13', 200, 'Hrana'),
  expense('c', '2026-12-04', 4_000, 'Prevoz'),
  expense('d', '2026-12-05', 3_000, 'Softver'),
  expense('e', '2026-12-06', 2_000, 'Knjige'),
  expense('f', '2026-12-07', 1_000, 'Stari hobi'),
  expense('g', '2026-12-08', 10),
];

describe('CategoryInsightsSection', () => {
  it('shows the five largest categories and the rest on request', () => {
    show([...december, expense('p', '2026-11-20', 4_000, 'Hrana')]);

    expect(screen.getByRole('heading', { name: 'Gde je otišao novac' })).toBeVisible();
    expect(rows()).toHaveLength(5);
    expect(
      screen.getByRole('button', {
        name: 'Hrana 5.200 RSD 1.200 RSD više nego do 24. novembra 25% svih troškova',
      }),
    ).toBeVisible();

    const toggle = screen.getByRole('button', { name: 'Prikaži sve (7)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(rows()).toHaveLength(7);
    expect(screen.getByRole('button', { name: /^Stari hobi \(arhivirana\)/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /^Bez kategorije.*manje od 1%/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Prikaži manje' }));
    expect(rows()).toHaveLength(5);
  });

  it('opens the transactions of one category for that month', () => {
    show([...december, expense('p', '2026-11-20', 4_000, 'Hrana')]);
    fireEvent.click(screen.getByRole('button', { name: /^Hrana/ }));

    const dialog = screen.getByRole('dialog', { name: 'Hrana' });
    expect(dialog).toHaveAccessibleDescription('2 transakcije u decembru 2026, ukupno 5.200 RSD.');
    expect(within(dialog).getByText('Trošak b')).toBeVisible();
    expect(within(dialog).getByText('Trošak b2')).toBeVisible();
    expect(within(dialog).queryByText('Trošak p')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Zatvori' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says once that there is nothing to compare with', () => {
    show(december);
    expect(
      screen.getByText(/Do 24\. novembra nije bilo troškova, pa nema poređenja\./),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Stan 6.000 RSD 28% svih troškova' })).toBeVisible();
  });

  it('does not offer transactions for a category without expenses this month', () => {
    show([december[0], expense('p', '2026-11-20', 4_000, 'Hrana')]);
    expect(rows()[1]).toHaveTextContent('4.000 RSD manje nego do 24. novembra');
    expect(screen.queryByRole('button', { name: /^Hrana/ })).toBeNull();
  });

  it('mentions expenses dated after today', () => {
    show([
      december[0],
      expense('now', '2026-12-10', 100, 'Hrana'),
      expense('later', '2026-12-28', 900, 'Hrana'),
      expense('p', '2026-11-20', 400, 'Hrana'),
    ]);
    expect(
      screen.getByText(/Do danas 6\.100 RSD, 5\.700 RSD više nego do 24\. novembra\./),
    ).toHaveTextContent('Ukupno 7.000 RSD. Do danas');
    expect(
      screen.getByRole('button', {
        name: /^Hrana 1\.000 RSD Do danas 100 RSD, 300 RSD manje nego do 24\. novembra/,
      }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: /^Stan/ })).not.toHaveTextContent('Do danas');
  });

  it('keeps a category with 10,000 transactions bounded and aggregates once', () => {
    show([
      ...december,
      ...Array.from({ length: 10_000 }, (_, index) =>
        expense(`x${index}`, '2026-12-01', 1_000, 'Prevoz'),
      ),
    ]);
    fireEvent.click(screen.getByRole('button', { name: /Prikaži sve/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Prevoz/ }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(100);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Učitaj još (9901 preostalo)' }));
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(200);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Zatvori' }));
    fireEvent.click(screen.getByRole('button', { name: /^Prevoz/ }));
    expect(within(screen.getByRole('dialog')).getAllByRole('listitem')).toHaveLength(100);
    expect(calculateCategoryInsights).toHaveBeenCalledTimes(1);
  });

  it('returns focus to the category after the keyboard closes its transactions', async () => {
    const user = userEvent.setup();
    show(december);
    const row = screen.getByRole('button', { name: /^Hrana/ });
    row.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog', { name: 'Hrana' })).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(row).toHaveFocus());
  });

  it('explains a month without expenses', () => {
    show([expense('p', '2026-11-20', 4_000, 'Hrana')]);
    expect(screen.getByText(/U decembru 2026\. nema zabeleženih troškova\./)).toBeVisible();
    expect(screen.queryByRole('list')).toBeNull();
  });
});
