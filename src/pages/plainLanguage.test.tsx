import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ToastProvider';
import type { FinanceSnapshot } from '@/domain/types';
import { AccountsManager } from '@/features/accounts/AccountsManager';
import { AIPlanManager } from '@/features/ai-plan/AIPlanManager';
import { BlueprintWorkflow } from '@/features/ai-plan/BlueprintWorkflow';
import { EventsManager } from '@/features/events/EventsManager';
import { DataManager } from '@/features/export/DataManager';
import { AboutManager } from '@/features/settings/AboutManager';
import { AppearanceManager } from '@/features/settings/AppearanceManager';
import { HelpManager } from '@/features/settings/HelpManager';
import { emptyFinanceData, settings } from '@/tests/factories';
import { MorePage } from './MorePage';

const snapshot: FinanceSnapshot = { ...emptyFinanceData(), settingsRecord: settings };
const internalTerms =
  /backup|blueprint|patch|\bjson\b|markdown|web share|prompt|kontekst|referenc|parsir|determinist|auditabil|local-first|app shell|\bPWA\b|\bAPI\b|onboarding|kvot|skladišt/i;

const show = (screenElement: ReactElement) =>
  render(
    <MemoryRouter>
      <ToastProvider>{screenElement}</ToastProvider>
    </MemoryRouter>,
  );
const wordsOnScreen = () =>
  [
    document.body.textContent,
    ...[...document.querySelectorAll('[aria-label], [placeholder]')].flatMap((element) => [
      element.getAttribute('aria-label'),
      element.getAttribute('placeholder'),
    ]),
  ].join(' ');
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const paste = (value: unknown) =>
  fireEvent.change(screen.getByLabelText('Odgovor koji ste dobili'), {
    target: { value: JSON.stringify(value) },
  });

describe('plain language on secondary screens', () => {
  it.each<[string, ReactElement]>([
    ['more', <MorePage snapshot={snapshot} />],
    ['data', <DataManager snapshot={snapshot} />],
    ['ai plan', <AIPlanManager snapshot={snapshot} />],
    ['about', <AboutManager />],
    ['help', <HelpManager />],
    ['appearance', <AppearanceManager snapshot={snapshot} />],
    ['accounts', <AccountsManager snapshot={snapshot} />],
    ['events', <EventsManager snapshot={snapshot} />],
  ])('uses no internal terms on %s', (_name, element) => {
    show(element);
    expect(wordsOnScreen()).not.toMatch(internalTerms);
  });

  it('explains changes to a plan without technical names in every step', () => {
    show(<AIPlanManager snapshot={snapshot} />);
    click(/Izmeni postojeći plan/);
    expect(wordsOnScreen()).not.toMatch(internalTerms);
    expect(screen.getByText(/Ko dobije tekst, može da ga pročita/)).toBeVisible();
    click('Imam odgovor');
    expect(wordsOnScreen()).not.toMatch(internalTerms);
    paste({
      planPatchVersion: 1,
      operations: [
        {
          op: 'create',
          entity: 'salaryScenario',
          value: { name: 'Veća plata', monthlyAmount: 90_000, startMonth: '2032-08' },
        },
        {
          op: 'create',
          entity: 'fixedCommitment',
          value: {
            name: 'Osiguranje',
            amount: 12_000,
            frequency: 'yearly',
            startDate: '2032-07-01',
            dueDay: 5,
            accountRef: `account:${snapshot.accounts[0].id}`,
            categoryRef: `category:${snapshot.categories.find(({ kind }) => kind === 'expense')!.id}`,
          },
        },
      ],
    });
    click('Prikaži izmene');
    expect(screen.getByRole('heading', { name: 'Proverite svaku izmenu' })).toBeVisible();
    expect(screen.getByText('Novo · Scenario plate')).toBeVisible();
    expect(screen.getByText('Godišnje')).toBeVisible();
    expect(screen.getByText(snapshot.accounts[0].name)).toBeVisible();
    expect(wordsOnScreen()).not.toMatch(/yearly|frequency|dueDay|Ref\b|account:|category:/);
    expect(wordsOnScreen()).not.toMatch(internalTerms);
  });

  it('says what to do when the pasted answer is refused', () => {
    show(<AIPlanManager snapshot={snapshot} />);
    click(/Izmeni postojeći plan/);
    click('Imam odgovor');
    fireEvent.change(screen.getByLabelText('Odgovor koji ste dobili'), {
      target: { value: 'nije plan' },
    });
    click('Prikaži izmene');
    expect(screen.getByRole('alert')).toHaveTextContent(
      /Odgovor nije prihvaćen.*istom razgovoru.*zatražite ispravku/,
    );
  });

  it('explains a new plan and shows how often an amount repeats in Serbian', () => {
    show(<BlueprintWorkflow onImported={vi.fn()} />);
    expect(wordsOnScreen()).not.toMatch(internalTerms);
    click('Imam odgovor');
    expect(wordsOnScreen()).not.toMatch(internalTerms);
    paste({
      planBlueprintVersion: 1,
      currency: 'RSD',
      accounts: [
        {
          key: 'main',
          name: 'Glavni račun',
          kind: 'checking',
          startingBalance: 1_000,
          protected: false,
        },
      ],
      categories: [{ key: 'home', name: 'Dom', kind: 'expense' }],
      plannedIncomes: [],
      variableBudgets: [],
      goals: [],
      fixedCommitments: [
        {
          key: 'insurance',
          name: 'Osiguranje',
          amount: 12_000,
          frequency: 'yearly',
          startDate: '2032-07-01',
          dueDay: 1,
          active: true,
          categoryKey: 'home',
          accountKey: 'main',
        },
      ],
      debts: [],
      plannedEvents: [],
      salaryScenarios: [],
      quickAddPresets: [],
    });
    click('Proveri plan');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('12.000 RSD · godišnje')).toBeVisible();
    expect(wordsOnScreen()).not.toMatch(internalTerms);
  });
});
