import type { z } from 'zod';

type Issue = z.core.$ZodIssue;

const fieldNames: Record<string, string> = {
  name: 'Naziv',
  title: 'Naziv',
  creditor: 'Kome dugujete',
  description: 'Opis',
  amount: 'Iznos',
  plannedAmount: 'Planirani iznos',
  defaultAmount: 'Mesečni budžet',
  targetAmount: 'Ciljni iznos',
  originalAmount: 'Originalni iznos',
  monthlyAmount: 'Mesečni iznos',
  openingBalance: 'Početno stanje',
  plannedMonthlyContribution: 'Mesečni plan štednje',
  plannedMonthlyPayment: 'Planirana mesečna otplata',
  overrides: 'Mesečne izmene',
  contributionOverrides: 'Mesečni plan štednje',
  paymentOverrides: 'Mesečni plan otplate',
  accountId: 'Račun',
  toAccountId: 'Odredišni račun',
  linkedAccountId: 'Štedni račun',
  defaultAccountId: 'Podrazumevani račun',
  categoryId: 'Kategorija',
  accountRef: 'Račun',
  linkedAccountRef: 'Štedni račun',
  defaultAccountRef: 'Podrazumevani račun',
  categoryRef: 'Kategorija',
  linkedGoalRef: 'Povezani cilj',
  accountName: 'Naziv računa',
  goalName: 'Naziv cilja',
  goalType: 'Vrsta cilja',
  priority: 'Prioritet',
  type: 'Tip',
  active: 'Aktivno',
  archived: 'Arhivirano',
  date: 'Datum',
  startDate: 'Početak',
  endDate: 'Kraj',
  dueDate: 'Rok',
  targetDate: 'Ciljni datum',
  startMonth: 'Početni mesec',
  contributionStartMonth: 'Početak štednje',
  contributionEndMonth: 'Kraj štednje',
  dueDay: 'Dan dospeća',
  expectedDay: 'Očekivani dan',
  paymentDay: 'Dan plana',
  frequency: 'Učestalost',
  emoji: 'Ikona',
  icon: 'Ikona',
  color: 'Boja',
  notes: 'Beleška',
};

const describeIssue = (issue: Issue): string => {
  // Rules written in our schemas already carry a Serbian explanation.
  if (issue.code === 'custom') return issue.message;
  if (issue.code === 'unrecognized_keys') {
    return `Polje „${issue.keys[0]}” nije podržano.`;
  }
  const field = issue.path
    .filter((part): part is string => typeof part === 'string' && part in fieldNames)
    .at(-1);
  if (!field) return 'Uneti podaci nisu ispravni. Proverite polja i pokušajte ponovo.';
  const label = `„${fieldNames[field]}”`;
  if (issue.code === 'too_small') {
    if (issue.origin === 'string') return `Popunite polje ${label}.`;
    if (issue.origin === 'number') {
      return issue.inclusive
        ? `Polje ${label} mora biti najmanje ${issue.minimum}.`
        : `Polje ${label} mora biti veće od ${issue.minimum}.`;
    }
  }
  if (issue.code === 'too_big') {
    if (issue.origin === 'string') {
      return `Polje ${label} može imati najviše ${issue.maximum} znakova.`;
    }
    if (issue.origin === 'number') return `Polje ${label} može biti najviše ${issue.maximum}.`;
  }
  return `Polje ${label} nije ispravno popunjeno.`;
};

/** The first problem a schema found, in words a person can act on. */
export const readableValidationMessage = (error: z.ZodError): string =>
  error.issues[0]
    ? describeIssue(error.issues[0])
    : 'Uneti podaci nisu ispravni. Proverite polja i pokušajte ponovo.';

/** Parse at a user-facing boundary; the technical error stays available as the cause. */
export function parseReadable<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new Error(readableValidationMessage(result.error), { cause: result.error });
}
