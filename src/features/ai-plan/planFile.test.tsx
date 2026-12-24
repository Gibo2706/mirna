import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from '@/components/ToastProvider';
import { checking, emptyFinanceData, settings } from '@/tests/factories';
import { BlueprintWorkflow } from './BlueprintWorkflow';
import { PatchWorkflow } from './PatchWorkflow';

const blueprint = (name: string) =>
  JSON.stringify({
    planBlueprintVersion: 1,
    currency: 'RSD',
    accounts: [{ key: 'main', name, kind: 'checking', startingBalance: 1, protected: false }],
    categories: [
      { key: 'salary', name: 'Plata', kind: 'income', icon: '•' },
      { key: 'food', name: 'Hrana', kind: 'expense', icon: '•' },
    ],
    plannedIncomes: [],
    fixedCommitments: [],
    variableBudgets: [],
    goals: [],
    debts: [],
    plannedEvents: [],
    salaryScenarios: [],
    quickAddPresets: [],
  });
const patch = (name: string) =>
  JSON.stringify({
    planPatchVersion: 1,
    operations: [
      { op: 'update', entity: 'account', ref: `account:${checking.id}`, changes: { name } },
    ],
  });

describe.each([
  {
    workflow: 'BlueprintWorkflow',
    answer: blueprint,
    element: <BlueprintWorkflow onImported={() => undefined} />,
    check: 'Proveri plan',
  },
  {
    workflow: 'PatchWorkflow',
    answer: patch,
    element: (
      <PatchWorkflow
        snapshot={{ ...emptyFinanceData(), settingsRecord: settings }}
        onBack={() => undefined}
      />
    ),
    check: 'Prikaži izmene',
  },
])('choosing files in $workflow', ({ answer, element, check }) => {
  const start = () => {
    const { container } = render(<ToastProvider>{element}</ToastProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Imam odgovor' }));
    return (text: () => Promise<string>, size = 1) =>
      fireEvent.change(container.querySelector('input[type=file]')!, {
        target: { files: [{ text, size }] },
      });
  };
  const slowFile = () => {
    let finish!: (text: string) => void;
    const text = new Promise<string>((resolve) => (finish = resolve));
    return {
      text: () => text,
      finish: (value: string) =>
        act(() => {
          finish(value);
          return Promise.resolve();
        }),
    };
  };
  const answerField = () => screen.getByLabelText('Odgovor koji ste dobili');

  it('ignores a slower file chosen earlier', async () => {
    const pick = start();
    const slow = slowFile();
    pick(slow.text);
    pick(() => Promise.resolve(answer('Drugi')));
    expect(await screen.findAllByText('Drugi')).not.toHaveLength(0);
    await slow.finish(answer('Prvi'));
    expect(screen.getAllByText('Drugi')).not.toHaveLength(0);
    expect(screen.queryByText('Prvi')).toBeNull();
  });

  it('does not let a slow file replace a pasted answer', async () => {
    const pick = start();
    const slow = slowFile();
    pick(slow.text);
    fireEvent.change(answerField(), { target: { value: answer('Nalepljen') } });
    await slow.finish(answer('Prvi'));
    expect(answerField()).toHaveValue(answer('Nalepljen'));
    fireEvent.click(screen.getByRole('button', { name: check }));
    expect(screen.getAllByText('Nalepljen')).not.toHaveLength(0);
  });

  it.each([
    ['unreadable', () => Promise.reject(new Error('private')), 1, /Fajl nije pročitan/],
    ['too large', () => Promise.resolve(''), 1e9, /Fajl je prevelik/],
    ['not a plan', () => Promise.resolve('nije plan'), 1, /Odgovor nije prihvaćen/],
  ])('forgets the first file when the second is %s', async (_name, text, size, message) => {
    const pick = start();
    pick(() => Promise.resolve(answer('Prvi')));
    fireEvent.click(await screen.findByRole('button', { name: 'Izmeni odgovor' }));
    expect(answerField()).toHaveValue(answer('Prvi'));

    pick(text, size);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('alert')).not.toHaveTextContent('private');
    expect(answerField()).not.toHaveValue(answer('Prvi'));
  });
});
