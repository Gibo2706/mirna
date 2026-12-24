import { useState } from 'react';
import { ChevronRight, Gauge, Plus, Trash2 } from 'lucide-react';
import type { FinanceSnapshot, VariableBudget } from '@/domain/types';
import { deleteVariableBudget, saveVariableBudget } from '@/db/commands';
import { createId } from '@/lib/id';
import { currentMonthKey } from '@/lib/dates';
import { formatRsd, parseIntegerInput } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Field, Input, Select } from '@/components/ui/Field';
import { Sheet } from '@/components/ui/Sheet';
import { SettingsLayout } from '@/components/SettingsLayout';
import { useToast } from '@/components/ToastProvider';

const newBudget = (categoryId = ''): VariableBudget => ({
  id: createId('budget'),
  name: '',
  defaultAmount: 0,
  categoryId,
  overrides: {},
  active: true,
  createdAt: new Date().toISOString(),
});

export const BudgetsManager = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const { success } = useToast();
  const [editing, setEditing] = useState<VariableBudget | null>(null);
  const [details, setDetails] = useState<VariableBudget | null>(null);
  const [deleting, setDeleting] = useState<VariableBudget | null>(null);
  const [overrideMonth, setOverrideMonth] = useState(currentMonthKey());
  const [error, setError] = useState('');
  const categories = snapshot.categories.filter(
    (category) => category.kind === 'expense' && !category.archived,
  );

  const open = (budget: VariableBudget) => {
    setEditing(budget);
    setOverrideMonth(currentMonthKey());
    setError('');
  };

  return (
    <SettingsLayout
      title="Promenljivi budžeti"
      description="Koliko planirate da potrošite svakog meseca, na primer na hranu ili gorivo."
      action={
        <Button onClick={() => open(newBudget(categories[0]?.id))}>
          <Plus size={18} /> Novi budžet
        </Button>
      }
    >
      {error && !editing ? (
        <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {snapshot.variableBudgets.length ? (
        <div className="divide-y border-y">
          {snapshot.variableBudgets.map((budget) => (
            <button
              key={budget.id}
              className="finance-row"
              onClick={() => setDetails(budget)}
              aria-label={`Detalji budžeta ${budget.name}`}
            >
              <span className="min-w-0 flex-1">
                <span className="block break-words font-bold">{budget.name}</span>
                <span className="mt-1 block text-sm text-muted">
                  Mesečno{!budget.active ? ' · pauzirano' : ''}
                </span>
              </span>
              <span className="money shrink-0 font-semibold">
                {formatRsd(budget.defaultAmount)}
              </span>
              <ChevronRight size={18} className="shrink-0 text-muted" />
            </button>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={Gauge}
          title="Nema promenljivih budžeta"
          description="Odredite koliko mesečno želite da potrošite na hranu, gorivo i slično."
        />
      )}
      <Sheet
        open={Boolean(details)}
        onOpenChange={(value) => !value && setDetails(null)}
        title={details?.name ?? 'Budžet'}
        description="Plan za ovaj mesec"
      >
        {details ? (
          <div className="grid gap-4">
            <p className="money text-3xl font-bold">
              {formatRsd(details.overrides[currentMonthKey()] ?? details.defaultAmount)}
            </p>
            <p className="text-sm text-muted">
              {Object.keys(details.overrides).length
                ? `Broj meseci sa drugačijim iznosom: ${Object.keys(details.overrides).length}`
                : 'Isti iznos svakog meseca'}
              {!details.active ? ' · pauzirano' : ''}
            </p>
            <Button
              variant="secondary"
              onClick={() => {
                open(details);
                setDetails(null);
              }}
            >
              Izmeni
            </Button>
            <Button
              variant="ghost"
              className="text-danger"
              onClick={() => {
                setDeleting(details);
                setDetails(null);
              }}
            >
              Obriši budžet
            </Button>
          </div>
        ) : null}
      </Sheet>
      <Sheet
        open={Boolean(editing)}
        onOpenChange={(openValue) => !openValue && setEditing(null)}
        title={editing?.name ? 'Izmeni budžet' : 'Novi budžet'}
      >
        {editing ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void (async () => {
                setError('');
                try {
                  await saveVariableBudget(editing);
                  setEditing(null);
                  success('Budžet je sačuvan.');
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : 'Budžet nije sačuvan.');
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
            <Field label="Kategorija">
              <Select
                value={editing.categoryId}
                onChange={(event) => setEditing({ ...editing, categoryId: event.target.value })}
              >
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.icon} {category.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Podrazumevani mesečni iznos">
              <Input
                inputMode="numeric"
                value={editing.defaultAmount || ''}
                onChange={(event) =>
                  setEditing({ ...editing, defaultAmount: parseIntegerInput(event.target.value) })
                }
              />
            </Field>
            <div className="border-y py-4">
              <h3 className="mb-3 font-bold">Drugačiji iznos za jedan mesec</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Mesec">
                  <Input
                    type="month"
                    value={overrideMonth}
                    onChange={(event) => {
                      setOverrideMonth(event.target.value);
                    }}
                  />
                </Field>
                <Field
                  label="Poseban iznos"
                  hint="Ako ostavite prazno, važi mesečni iznos. Unesite 0 da preskočite mesec."
                >
                  <Input
                    inputMode="numeric"
                    disabled={!overrideMonth}
                    value={editing.overrides[overrideMonth] ?? ''}
                    onChange={(event) => {
                      const overrides = { ...editing.overrides };
                      if (!event.target.value) delete overrides[overrideMonth];
                      else overrides[overrideMonth] = parseIntegerInput(event.target.value);
                      setEditing({ ...editing, overrides });
                    }}
                  />
                </Field>
              </div>
            </div>
            <label className="flex min-h-12 items-center gap-3 rounded-xl border px-3 py-2">
              <input
                type="checkbox"
                checked={editing.active}
                onChange={(event) => setEditing({ ...editing, active: event.target.checked })}
              />
              <span className="text-sm font-semibold">Uključi u plan</span>
            </label>
            <Button type="submit" size="lg" disabled={!editing.name || !editing.categoryId}>
              Sačuvaj budžet
            </Button>
            {error ? (
              <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
                {error}
              </p>
            ) : null}
            {snapshot.variableBudgets.some((value) => value.id === editing.id) ? (
              <Button
                type="button"
                variant="ghost"
                className="text-danger"
                onClick={() => {
                  setDeleting(editing);
                  setEditing(null);
                }}
              >
                <Trash2 size={17} /> Obriši budžet
              </Button>
            ) : null}
          </form>
        ) : null}
      </Sheet>
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Obrisati budžet „${deleting?.name ?? ''}“?`}
        description="Briše se samo mesečni plan. Transakcije i kategorija ostaju."
        danger
        confirmLabel="Obriši budžet"
        onConfirm={async () => {
          if (!deleting) return;
          await deleteVariableBudget(deleting.id);
          setDeleting(null);
          success('Budžet je obrisan.');
        }}
      />
    </SettingsLayout>
  );
};
