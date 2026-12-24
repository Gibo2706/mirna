import { describe, expect, it } from 'vitest';
import { emptyFinanceData, settings } from '@/tests/factories';
import { patchFieldLabel, patchValueText } from './patchPreviewText';

const snapshot = { ...emptyFinanceData(), settingsRecord: settings };
const text = (field: string, value: string) => patchValueText(field, value, snapshot);

describe('patch preview text', () => {
  it('names linked items, with or without the prefix used in the exchanged text', () => {
    expect(text('accountRef', 'account:checking')).toBe('Tekući');
    expect(text('accountRef', 'savings')).toBe('Štednja');
    expect(text('categoryRef', 'category:expense')).toBe('Trošak');
    expect(text('linkedGoalRef', 'Nije postavljeno')).toBe('Nije postavljeno');
  });

  it('writes monthly amounts as months and money', () => {
    expect(text('overrides', '{"2032-08":12000}')).toMatch(/avgust 2032.*: 12\.000 RSD/i);
    expect(text('overrides', '{}')).toBe('Nije postavljeno');
  });

  it('translates choices and leaves everything else as it was', () => {
    expect(text('goalType', 'sinking')).toBe('Namenski cilj');
    expect(text('name', 'monthly')).toBe('monthly');
    expect(patchFieldLabel('goalType', 'goalType')).toBe('Vrsta cilja');
    expect(patchFieldLabel('amount', 'Iznos')).toBe('Iznos');
  });
});
