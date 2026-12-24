import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from '@/components/ToastProvider';
import { emptyFinanceData, monthlyCommitment, settings } from '@/tests/factories';
import { CategoriesManager } from './CategoriesManager';

describe('category kind control', () => {
  it('is locked with an explanation only while the category is used', () => {
    const data = { ...emptyFinanceData(), commitments: [monthlyCommitment] };
    render(
      <MemoryRouter>
        <ToastProvider>
          <CategoriesManager snapshot={{ ...data, settingsRecord: settings }} />
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Izmeni Trošak' }));
    expect(screen.getByLabelText(/^Vrsta/)).toBeDisabled();
    expect(screen.getByText(/Vrsta ne može da se promeni/)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Izmeni Prihod', hidden: true }));
    expect(screen.getByLabelText(/^Vrsta/)).toBeEnabled();
  });
});
