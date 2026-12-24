import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ToastProvider';
import type { FinanceSnapshot } from '@/domain/types';
import { AccountsManager } from '@/features/accounts/AccountsManager';
import { AIPlanManager } from '@/features/ai-plan/AIPlanManager';
import { parsePlanBlueprint } from '@/features/ai-plan/blueprint';
import { BlueprintWorkflow } from '@/features/ai-plan/BlueprintWorkflow';
import { parsePlanPatch } from '@/features/ai-plan/patch';
import { BudgetsManager } from '@/features/budgets/BudgetsManager';
import { CategoriesManager } from '@/features/categories/CategoriesManager';
import { CommitmentsManager } from '@/features/commitments/CommitmentsManager';
import { DebtsManager } from '@/features/debts/DebtsManager';
import { EventsManager } from '@/features/events/EventsManager';
import { createBackupEnvelope } from '@/features/export/backup';
import { DataManager } from '@/features/export/DataManager';
import { ScenariosManager } from '@/features/forecast/ScenariosManager';
import { PlannedIncomeManager } from '@/features/income/PlannedIncomeManager';
import { OnboardingPage } from '@/features/onboarding/OnboardingPage';
import { ProductTour } from '@/features/onboarding/ProductTour';
import { AboutManager } from '@/features/settings/AboutManager';
import { AppearanceManager } from '@/features/settings/AppearanceManager';
import { HelpManager } from '@/features/settings/HelpManager';
import { PresetsManager } from '@/features/transactions/PresetsManager';
import { emptyFinanceData, monthlyCommitment, settings } from '@/tests/factories';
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

const setupTerms =
  /preset|emoji|validan|priliv|namenski|\bfond\b|podrazumevan|pozicija|\btip\b|zabeleži\b|Odvoji\b|Pogledaj\b/i;
const expectPlain = () => {
  expect(wordsOnScreen()).not.toMatch(internalTerms);
  expect(wordsOnScreen()).not.toMatch(setupTerms);
};
const fill = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const chooseFile = (content: string) => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File([content], 'kopija.json');
  Object.defineProperty(file, 'text', { value: () => Promise.resolve(content) });
  fireEvent.change(input, { target: { files: [file] } });
};

describe('plain language in onboarding, the tour and shortcuts', () => {
  it('speaks plainly on every step of setting up by hand', () => {
    show(<OnboardingPage syncEnabled />);
    expectPlain();
    click('Nastavi');
    expectPlain();
    click(/Razumem/);
    expectPlain();
    click(/Kreni od osnova/);
    fill(/Mesečna plata/, '100000');
    expectPlain();
    click('Nastavi');
    click(/Dodaj budžet/);
    expectPlain();
    click('Nastavi');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dodaj prvi cilj' }));
    expectPlain();
  });

  it('speaks plainly while bringing back a saved copy', async () => {
    show(<OnboardingPage />);
    click('Nastavi');
    click(/Razumem/);
    click(/Vrati iz rezervne kopije/);
    expectPlain();
    chooseFile('nije kopija');
    expect(await screen.findByRole('alert')).toHaveTextContent(/nije rezervna kopija iz Mirne/);
    expectPlain();
    chooseFile(JSON.stringify(createBackupEnvelope(emptyFinanceData())));
    expect(await screen.findByRole('button', { name: 'Vrati podatke' })).toBeVisible();
    expectPlain();
  });

  it('speaks plainly on every step of the tour and at the end', () => {
    show(<OnboardingPage snapshot={snapshot} />);
    for (let step = 0; step < 5; step += 1) {
      expectPlain();
      click('Dalje');
    }
    expectPlain();
    click('Završi');
    expectPlain();
  });

  it('uses the same words for the tour opened from help', () => {
    show(<ProductTour onComplete={vi.fn()} />);
    expectPlain();
  });

  it('speaks plainly about shortcuts', () => {
    show(<PresetsManager snapshot={snapshot} />);
    expectPlain();
    click('Nova prečica za brzi unos');
    expectPlain();
  });

  it('names the shortcut before deleting it', () => {
    const coffee = {
      id: 'coffee',
      name: 'Kafa',
      emoji: '☕',
      type: 'expense' as const,
      position: 0,
      active: true,
    };
    show(<PresetsManager snapshot={{ ...snapshot, presets: [coffee] }} />);
    expectPlain();
    click('Izmeni Kafa');
    expectPlain();
    click(/Obriši prečicu/);
    expect(screen.getByRole('heading', { name: 'Obrisati prečicu „Kafa“?' })).toBeVisible();
    expectPlain();
  });
});

describe('plain errors when copying, restoring and planning with AI', () => {
  const emptyPlan = {
    planBlueprintVersion: 1,
    currency: 'RSD',
    accounts: [],
    categories: [],
    plannedIncomes: [],
    fixedCommitments: [],
    variableBudgets: [],
    goals: [],
    debts: [],
    plannedEvents: [],
    salaryScenarios: [],
    quickAddPresets: [],
  };

  it('names the item in plain words before any technical detail', () => {
    const account = { key: 'main', name: 'Glavni', kind: 'checking', protected: false };
    expect(() =>
      parsePlanBlueprint(
        JSON.stringify({ ...emptyPlan, accounts: [{ ...account, startingBalance: -1 }] }),
      ),
    ).toThrow(/^Plan nije validan u delu „Računi“, stavka 1 \(„Glavni“\)\./);
  });

  it('counts changes the way the screen does', () => {
    expect(() =>
      parsePlanPatch(JSON.stringify({ planPatchVersion: 1, operations: [{ op: 'archive' }] })),
    ).toThrow(/^Izmena 1 /);
  });

  it('does not show the word ref to people', () => {
    expect(() =>
      parsePlanPatch(
        JSON.stringify({
          planPatchVersion: 1,
          operations: [{ op: 'update', entity: 'goal' }],
        }),
      ),
    ).toThrow(/^Izmena 1: nedostaje/);
  });
});

describe('plain language on the plan screens', () => {
  const createdAt = '2026-07-01T00:00:00.000Z';
  const planned: FinanceSnapshot = {
    ...snapshot,
    commitments: [{ ...monthlyCommitment, active: false }],
    debts: [
      {
        id: 'debt',
        creditor: 'Poverilac A',
        originalAmount: 5_000,
        priority: 'high',
        status: 'open',
        paymentOverrides: {},
        createdAt,
      },
    ],
    debtPayments: [
      {
        id: 'payment',
        debtId: 'debt',
        amount: 1_000,
        date: '2026-07-15',
        source: 'external',
        createdAt,
      },
    ],
    variableBudgets: [
      {
        id: 'budget',
        name: 'Hrana',
        defaultAmount: 20_000,
        categoryId: 'expense',
        overrides: { '2026-08': 25_000 },
        active: true,
        createdAt,
      },
    ],
    salaryScenarios: [
      {
        id: 'scenario',
        name: 'Veća plata',
        monthlyAmount: 90_000,
        startMonth: '2032-08',
        createdAt,
      },
    ],
    plannedIncomes: [
      {
        id: 'salary',
        name: 'Plata',
        amount: 80_000,
        categoryId: 'income',
        accountId: 'checking',
        frequency: 'monthly',
        startDate: '2026-07-01',
        expectedDay: 5,
        active: true,
        isPrimarySalary: true,
        createdAt,
      },
    ],
  };
  const bookkeepingTerms =
    /evidentir|očekivane stavke|stvarni (trošak|podaci|odliv)|primit[ak]k?|odliv|korekcij|istorij|originaln|primarn|bazn|izuze[tc]|nekorišćen|neaktivn|\d{4}-\d{2}\b/i;
  const expectClear = () => {
    expect(wordsOnScreen()).not.toMatch(internalTerms);
    expect(wordsOnScreen()).not.toMatch(bookkeepingTerms);
  };

  it.each<[string, ReactElement, string, RegExp, string]>([
    [
      'debts',
      <DebtsManager snapshot={planned} />,
      'Novi dug',
      /Izmeni dug prema/,
      'Obrisati dug prema „Poverilac A“?',
    ],
    [
      'commitments',
      <CommitmentsManager snapshot={planned} />,
      'Nova obaveza',
      /Detalji obaveze/,
      'Obrisati obavezu „Rata“?',
    ],
    [
      'budgets',
      <BudgetsManager snapshot={planned} />,
      'Novi budžet',
      /Detalji budžeta/,
      'Obrisati budžet „Hrana“?',
    ],
    [
      'categories',
      <CategoriesManager snapshot={planned} />,
      'Nova kategorija',
      /Izmeni Trošak/,
      'Obrisati kategoriju „Trošak“?',
    ],
    [
      'scenarios',
      <ScenariosManager snapshot={planned} />,
      'Novi scenario',
      /Izmeni Veća plata/,
      'Obrisati scenario „Veća plata“?',
    ],
    [
      'income',
      <PlannedIncomeManager snapshot={planned} />,
      'Novi planirani prihod',
      /Izmeni Plata/,
      'Obrisati planirani prihod „Plata“?',
    ],
  ])(
    'names the main action and stays clear through %s',
    (_name, element, action, item, question) => {
      show(element);
      expectClear();
      expect(screen.getByRole('button', { name: action })).toHaveTextContent(action);
      click(item);
      expectClear();
      if (screen.queryByRole('button', { name: 'Izmeni' })) {
        click('Izmeni');
        expectClear();
      }
      click(/^Obriši (dug|obavezu|budžet|kategoriju|scenario|prihod)$/);
      expect(screen.getByRole('heading', { name: question })).toBeVisible();
      expectClear();
    },
  );

  it('shows the amount left before anything else about a debt', () => {
    show(<DebtsManager snapshot={planned} />);
    const row = screen.getByTestId('debt-row');
    expect(row).toHaveTextContent(/^Poverilac A4\.000 RSDostalo da vratite/);
    click('Zabeleži otplatu');
    expectClear();
    fireEvent.change(screen.getByLabelText('Ko je platio'), { target: { value: 'external' } });
    expectClear();
    expect(screen.getByRole('button', { name: 'Sačuvaj otplatu' })).toBeVisible();
  });
});
