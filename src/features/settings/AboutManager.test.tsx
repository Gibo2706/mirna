import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AboutManager } from './AboutManager';

describe('AboutManager', () => {
  it('presents Mirna 2.5.0 as local-first with optional encrypted sync', () => {
    render(
      <MemoryRouter>
        <AboutManager />
      </MemoryRouter>,
    );

    expect(screen.getByText('Mirna 2.5.0')).toBeVisible();
    expect(screen.getByText(/sinhronizacija je po vašem izboru/i)).toBeVisible();
    expect(screen.getByText(/server čuva šifrovanu kopiju podataka/i)).toBeVisible();
    expect(screen.getByText(/ne može da je pročita jer nema vaše ključeve/i)).toBeVisible();
  });
});
