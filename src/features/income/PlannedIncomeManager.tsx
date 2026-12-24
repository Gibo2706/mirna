import { useState } from 'react';
import { BanknoteArrowDown, Edit3, Plus, Trash2 } from 'lucide-react';
import type { FinanceSnapshot, PlannedIncome } from '@/domain/types';
import { deletePlannedIncome, savePlannedIncome } from '@/db/commands';
import { createId } from '@/lib/id';
import { todayIso } from '@/lib/dates';
import { formatRsd, parseIntegerInput } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Field, Input, Select, Textarea } from '@/components/ui/Field';
import { Sheet } from '@/components/ui/Sheet';
import { SettingsLayout } from '@/components/SettingsLayout';
import { useToast } from '@/components/ToastProvider';

const newPlannedIncome = (
  accountId: string,
  categoryId: string,
  hasPrimarySalary: boolean,
): PlannedIncome => ({
  id: createId('income'),
  name: hasPrimarySalary ? '' : 'Plata',
  amount: 0,
  categoryId,
  accountId,
  frequency: 'monthly',
  startDate: `${todayIso().slice(0, 7)}-01`,
  expectedDay: 5,
  active: true,
  isPrimarySalary: !hasPrimarySalary,
  createdAt: new Date().toISOString(),
});

export const PlannedIncomeManager = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const { success } = useToast();
  const [editing, setEditing] = useState<PlannedIncome | null>(null);
  const [deleting, setDeleting] = useState<PlannedIncome | null>(null);
  const [error, setError] = useState('');
  const incomeCategories = snapshot.categories.filter(
    (category) => category.kind === 'income' && !category.archived,
  );
  const accounts = snapshot.accounts.filter((account) => !account.archived);
  const values = [...snapshot.plannedIncomes].sort(
    (left, right) => Number(right.isPrimarySalary) - Number(left.isPrimarySalary),
  );

  const openNew = () => {
    setError('');
    setEditing(
      newPlannedIncome(
        snapshot.settingsRecord.defaultAccountId ?? accounts[0]?.id ?? '',
        incomeCategories[0]?.id ?? '',
        values.some((value) => value.isPrimarySalary),
      ),
    );
  };

  return (
    <SettingsLayout
      title="Planirani prihodi"
      description="Plata i drugi prihodi koje redovno očekujete."
      action={
        <Button onClick={openNew}>
          <Plus size={18} /> Novi planirani prihod
        </Button>
      }
    >
      {values.length ? (
        <div className="divide-y border-y">
          {values.map((plannedIncome) => (
            <div key={plannedIncome.id} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="break-words font-bold">{plannedIncome.name}</p>
                <p className="mt-0.5 text-sm text-muted">
                  {plannedIncome.frequency === 'monthly'
                    ? plannedIncome.expectedDay
                      ? `Svakog ${plannedIncome.expectedDay}. u mesecu`
                      : 'Mesečno'
                    : plannedIncome.frequency === 'weekly'
                      ? 'Nedeljno'
                      : 'Godišnje'}
                  {plannedIncome.isPrimarySalary ? ' · glavna plata' : ''}
                  {!plannedIncome.active ? ' · pauzirano' : ''}
                </p>
              </div>
              <p className="money shrink-0 font-semibold">{formatRsd(plannedIncome.amount)}</p>
              <Button
                size="icon"
                variant="ghost"
                onClick={() => {
                  setError('');
                  setEditing(plannedIncome);
                }}
                aria-label={`Izmeni ${plannedIncome.name}`}
              >
                <Edit3 size={17} />
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={BanknoteArrowDown}
          title="Nema planiranih prihoda"
          description="Dodajte platu ili drugi redovan prihod, da biste videli tačan plan i prognozu."
          action={<Button onClick={openNew}>Dodaj prihod</Button>}
        />
      )}

      <Sheet
        open={Boolean(editing)}
        onOpenChange={(open) => !open && setEditing(null)}
        title={editing?.name ? 'Izmeni planirani prihod' : 'Novi planirani prihod'}
        description="Ovo je samo plan. Novac se dodaje na račun tek kad ga označite kao primljen."
      >
        {editing ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void (async () => {
                setError('');
                try {
                  await savePlannedIncome(editing);
                  setEditing(null);
                  success('Planirani prihod je sačuvan.');
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : 'Prihod nije sačuvan.');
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
            <Field label="Planirani iznos (RSD)">
              <Input
                inputMode="numeric"
                value={editing.amount || ''}
                onChange={(event) =>
                  setEditing({ ...editing, amount: parseIntegerInput(event.target.value) })
                }
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Račun">
                <Select
                  value={editing.accountId}
                  onChange={(event) => setEditing({ ...editing, accountId: event.target.value })}
                >
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Kategorija">
                <Select
                  value={editing.categoryId}
                  onChange={(event) => setEditing({ ...editing, categoryId: event.target.value })}
                >
                  {incomeCategories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Učestalost">
                <Select
                  value={editing.frequency}
                  onChange={(event) =>
                    setEditing({
                      ...editing,
                      frequency: event.target.value as PlannedIncome['frequency'],
                    })
                  }
                >
                  <option value="monthly">Mesečno</option>
                  <option value="weekly">Nedeljno</option>
                  <option value="yearly">Godišnje</option>
                </Select>
              </Field>
              <Field label="Dan u mesecu">
                <Input
                  type="number"
                  min={1}
                  max={31}
                  value={editing.expectedDay ?? ''}
                  onChange={(event) =>
                    setEditing({
                      ...editing,
                      expectedDay: event.target.value ? Number(event.target.value) : undefined,
                    })
                  }
                />
              </Field>
              <Field label="Početak">
                <Input
                  type="date"
                  value={editing.startDate}
                  onChange={(event) => setEditing({ ...editing, startDate: event.target.value })}
                />
              </Field>
              <Field label="Kraj (opciono)">
                <Input
                  type="date"
                  value={editing.endDate ?? ''}
                  onChange={(event) =>
                    setEditing({ ...editing, endDate: event.target.value || undefined })
                  }
                />
              </Field>
            </div>
            <label className="flex min-h-12 items-center gap-3 rounded-xl border px-3 py-2">
              <input
                type="checkbox"
                checked={editing.isPrimarySalary}
                onChange={(event) =>
                  setEditing({ ...editing, isPrimarySalary: event.target.checked })
                }
              />
              <span>
                <span className="block text-sm font-semibold">Ovo je moja glavna plata</span>
                <span className="block text-xs text-muted">
                  Scenariji plate u prognozi menjaju samo nju.
                </span>
              </span>
            </label>
            <label className="flex min-h-12 items-center gap-3 rounded-xl border px-3 py-2">
              <input
                type="checkbox"
                checked={editing.active}
                onChange={(event) => setEditing({ ...editing, active: event.target.checked })}
              />
              <span className="text-sm font-semibold">Uključi u plan</span>
            </label>
            <Field label="Beleška">
              <Textarea
                value={editing.notes ?? ''}
                onChange={(event) => setEditing({ ...editing, notes: event.target.value })}
              />
            </Field>
            {error ? (
              <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
                {error}
              </p>
            ) : null}
            <Button
              type="submit"
              size="lg"
              disabled={
                !editing.name || editing.amount <= 0 || !editing.accountId || !editing.categoryId
              }
            >
              Sačuvaj prihod
            </Button>
            {snapshot.plannedIncomes.some((value) => value.id === editing.id) ? (
              <Button
                type="button"
                variant="ghost"
                className="text-danger"
                onClick={() => {
                  setDeleting(editing);
                  setEditing(null);
                }}
              >
                <Trash2 size={17} /> Obriši prihod
              </Button>
            ) : null}
          </form>
        ) : null}
      </Sheet>

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Obrisati planirani prihod „${deleting?.name ?? ''}“?`}
        description="Više se neće pojavljivati u planu. Ako ste ga već primali, te transakcije ostaju, a prihod se samo pauzira."
        confirmLabel="Obriši prihod"
        danger
        onConfirm={async () => {
          if (!deleting) return;
          await deletePlannedIncome(deleting.id);
          setDeleting(null);
          success('Prihod je uklonjen iz plana.');
        }}
      />
    </SettingsLayout>
  );
};
