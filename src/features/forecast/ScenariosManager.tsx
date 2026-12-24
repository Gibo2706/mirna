import { useState } from 'react';
import { Edit3, Plus, Trash2, UserRoundCheck } from 'lucide-react';
import type { FinanceSnapshot, SalaryScenario } from '@/domain/types';
import { deleteSalaryScenario, saveSalaryScenario } from '@/db/commands';
import { createId } from '@/lib/id';
import { currentMonthKey, formatMonth } from '@/lib/dates';
import { formatRsd, parseIntegerInput } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Field, Input } from '@/components/ui/Field';
import { Sheet } from '@/components/ui/Sheet';
import { SettingsLayout } from '@/components/SettingsLayout';
import { useToast } from '@/components/ToastProvider';

const newScenario = (): SalaryScenario => ({
  id: createId('scenario'),
  name: '',
  monthlyAmount: 0,
  startMonth: currentMonthKey(),
  createdAt: new Date().toISOString(),
});

export const ScenariosManager = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const { success } = useToast();
  const [editing, setEditing] = useState<SalaryScenario | null>(null);
  const [deleting, setDeleting] = useState<SalaryScenario | null>(null);
  const [error, setError] = useState('');

  return (
    <SettingsLayout
      title="Scenariji plate"
      description="Vidite kako bi izgledala prognoza sa drugačijom platom. Vaš plan se ne menja."
      action={
        <Button onClick={() => setEditing(newScenario())}>
          <Plus size={18} /> Novi scenario
        </Button>
      }
    >
      {error && !editing ? (
        <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {snapshot.salaryScenarios.length ? (
        <div className="divide-y border-y">
          {snapshot.salaryScenarios.map((scenario) => (
            <div key={scenario.id} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="break-words font-bold">{scenario.name}</p>
                <p className="mt-0.5 text-sm text-muted">
                  Važi od: {formatMonth(scenario.startMonth)}
                  {scenario.id === snapshot.settingsRecord.activeSalaryScenarioId
                    ? ' · koristi se u prognozi'
                    : ''}
                </p>
              </div>
              <p className="money shrink-0 whitespace-nowrap font-semibold">
                {formatRsd(scenario.monthlyAmount)}
              </p>
              <Button
                size="icon"
                variant="ghost"
                onClick={() => setEditing(scenario)}
                aria-label={`Izmeni ${scenario.name}`}
              >
                <Edit3 size={17} />
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={UserRoundCheck}
          title="Nema scenarija"
          description="Dodajte platu koju želite da isprobate i mesec od kog bi važila."
        />
      )}
      <Sheet
        open={Boolean(editing)}
        onOpenChange={(open) => !open && setEditing(null)}
        title={editing?.name ? 'Izmeni scenario' : 'Novi scenario'}
      >
        {editing ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void (async () => {
                setError('');
                try {
                  await saveSalaryScenario(editing);
                  setEditing(null);
                  success('Scenario je sačuvan.');
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : 'Scenario nije sačuvan.');
                }
              })();
            }}
          >
            <Field label="Naziv">
              <Input
                value={editing.name}
                onChange={(event) => setEditing({ ...editing, name: event.target.value })}
              />
            </Field>
            <Field label="Mesečna plata">
              <Input
                inputMode="numeric"
                value={editing.monthlyAmount || ''}
                onChange={(event) =>
                  setEditing({ ...editing, monthlyAmount: parseIntegerInput(event.target.value) })
                }
              />
            </Field>
            <Field label="Počinje od meseca">
              <Input
                type="month"
                value={editing.startMonth}
                onChange={(event) => setEditing({ ...editing, startMonth: event.target.value })}
              />
            </Field>
            <Button type="submit" size="lg" disabled={!editing.name || editing.monthlyAmount <= 0}>
              Sačuvaj scenario
            </Button>
            {error ? (
              <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
                {error}
              </p>
            ) : null}
            {snapshot.salaryScenarios.some((value) => value.id === editing.id) ? (
              <Button
                type="button"
                variant="ghost"
                className="text-danger"
                onClick={() => {
                  setDeleting(editing);
                  setEditing(null);
                }}
              >
                <Trash2 size={17} /> Obriši scenario
              </Button>
            ) : null}
          </form>
        ) : null}
      </Sheet>
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Obrisati scenario „${deleting?.name ?? ''}“?`}
        description="Vaši prihodi i troškovi ostaju isti. Ako se scenario koristi u prognozi, ona se vraća na osnovni plan."
        danger
        confirmLabel="Obriši scenario"
        onConfirm={async () => {
          if (!deleting) return;
          await deleteSalaryScenario(deleting.id);
          setDeleting(null);
          success('Scenario je obrisan.');
        }}
      />
    </SettingsLayout>
  );
};
