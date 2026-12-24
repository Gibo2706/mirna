import type { FinanceSnapshot } from '@/domain/types';
import { formatMonth } from '@/lib/dates';
import { formatRsd } from '@/lib/format';

const labels: Record<string, string> = {
  accountRef: 'Račun',
  defaultAccountRef: 'Račun',
  linkedAccountRef: 'Račun za štednju',
  linkedGoalRef: 'Povezani cilj',
  categoryRef: 'Kategorija',
  frequency: 'Učestalost',
  priority: 'Prioritet',
  goalType: 'Vrsta cilja',
  kind: 'Vrsta',
  type: 'Vrsta',
  protected: 'Ne računa se u „Bezbedno za trošenje“',
  isPrimarySalary: 'Glavna plata',
  expectedDay: 'Dan u mesecu',
  dueDay: 'Dan u mesecu',
  paymentDay: 'Dan otplate',
  contributionStartMonth: 'Početak štednje',
  contributionEndMonth: 'Kraj štednje',
  emoji: 'Sličica',
  color: 'Boja',
  position: 'Redosled',
};

const choices: Record<string, Record<string, string>> = {
  frequency: { monthly: 'Mesečno', weekly: 'Nedeljno', yearly: 'Godišnje' },
  priority: { low: 'Nizak', medium: 'Srednji', high: 'Visok' },
  goalType: { sinking: 'Namenski cilj', reserve: 'Rezervni fond' },
  kind: { checking: 'Tekući račun', cash: 'Keš', savings: 'Štednja' },
  type: { income: 'Prihod', expense: 'Trošak' },
};

export const patchFieldLabel = (field: string, label: string): string => labels[field] ?? label;

export const patchValueText = (field: string, value: string, snapshot: FinanceSnapshot): string => {
  const choice = choices[field]?.[value];
  if (choice) return choice;
  if (field.endsWith('Ref')) {
    const id = value.slice(value.indexOf(':') + 1);
    const named =
      field === 'categoryRef'
        ? snapshot.categories
        : field === 'linkedGoalRef'
          ? snapshot.goals
          : snapshot.accounts;
    return named.find((item) => item.id === id)?.name ?? value;
  }
  if (/overrides$/i.test(field) && value.startsWith('{')) {
    const months = Object.entries(JSON.parse(value) as Record<string, number>);
    return months.length
      ? months.map(([month, amount]) => `${formatMonth(month)}: ${formatRsd(amount)}`).join(', ')
      : 'Nije postavljeno';
  }
  return value;
};
