import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { OnboardingPage } from './OnboardingPage';

describe('OnboardingPage', () => {
  it.each([true, false])(
    'explains available storage options with sync enabled = %s',
    (syncEnabled) => {
      render(
        <MemoryRouter>
          <OnboardingPage syncEnabled={syncEnabled} />
        </MemoryRouter>,
      );
      const link = screen.queryByRole('link', { name: /Poveži uređaj/ });
      if (syncEnabled) expect(link).toHaveAttribute('href', '/more/sync');
      else expect(link).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Nastavi' }));
      const encryption = screen.queryByText(/Ako uključite sinhronizaciju/);
      if (syncEnabled) expect(encryption).toBeVisible();
      else expect(encryption).not.toBeInTheDocument();
    },
  );
});
