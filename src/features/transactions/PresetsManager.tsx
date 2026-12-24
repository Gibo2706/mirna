import { useState } from 'react';
import { Edit3, ListChecks, Plus, Trash2 } from 'lucide-react';
import type { FinanceSnapshot, QuickAddPreset } from '@/domain/types';
import { deletePreset, savePreset } from '@/db/commands';
import { createId } from '@/lib/id';
import { formatRsd, parseIntegerInput } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Field, Input, Select } from '@/components/ui/Field';
import { Sheet } from '@/components/ui/Sheet';
import { SettingsLayout } from '@/components/SettingsLayout';
import { useToast } from '@/components/ToastProvider';

const newPreset = (position: number, accountId?: string): QuickAddPreset => ({
  id: createId('preset'),
  name: '',
  emoji: '⚡',
  type: 'expense',
  defaultAccountId: accountId,
  position,
  active: true,
});

export const PresetsManager = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const { success } = useToast();
  const [editing, setEditing] = useState<QuickAddPreset | null>(null);
  const [deleting, setDeleting] = useState<QuickAddPreset | null>(null);
  const [error, setError] = useState('');
  const categories = snapshot.categories.filter(
    (category) => category.kind === editing?.type && !category.archived,
  );
  const presets = [...snapshot.presets].sort((left, right) => left.position - right.position);

  return (
    <SettingsLayout
      title="Prečice za brzi unos"
      description="Za ono što često upisujete. Sačuvajte račun, kategoriju i iznos, pa unos traje nekoliko dodira."
      action={
        <Button
          onClick={() =>
            setEditing(newPreset(presets.length, snapshot.settingsRecord.defaultAccountId))
          }
          aria-label="Nova prečica za brzi unos"
        >
          <Plus size={18} /> Nova prečica
        </Button>
      }
    >
      {error && !editing ? (
        <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {presets.length ? (
        <div className="divide-y border-y">
          {presets.map((preset) => (
            <div
              key={preset.id}
              className={`flex items-center gap-3 py-3 ${!preset.active ? 'opacity-55' : ''}`}
            >
              <span className="w-9 shrink-0 text-center text-xl">{preset.emoji}</span>
              <div className="min-w-0 flex-1">
                <p className="break-words font-bold">{preset.name}</p>
                <p className="mt-0.5 text-sm text-muted">
                  {preset.type === 'income' ? 'Prihod' : 'Trošak'} ·{' '}
                  {preset.amount ? formatRsd(preset.amount) : 'iznos se unosi'}
                </p>
              </div>
              <Button
                size="icon"
                variant="ghost"
                onClick={() => setEditing(preset)}
                aria-label={`Izmeni ${preset.name}`}
              >
                <Edit3 size={17} />
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={ListChecks}
          title="Još nemate prečice"
          description="Napravite prečicu za ono što najčešće plaćate."
        />
      )}
      <Sheet
        open={Boolean(editing)}
        onOpenChange={(open) => !open && setEditing(null)}
        title={editing?.name ? 'Izmeni prečicu' : 'Nova prečica'}
      >
        {editing ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void (async () => {
                setError('');
                try {
                  await savePreset(editing);
                  setEditing(null);
                  success('Prečica je sačuvana.');
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : 'Prečica nije sačuvana.');
                }
              })();
            }}
          >
            <div className="grid grid-cols-[5rem_1fr] gap-3">
              <Field label="Sličica">
                <Input
                  value={editing.emoji}
                  onChange={(event) => setEditing({ ...editing, emoji: event.target.value })}
                />
              </Field>
              <Field label="Naziv">
                <Input
                  value={editing.name}
                  onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                />
              </Field>
            </div>
            <Field label="Vrsta">
              <Select
                value={editing.type}
                onChange={(event) =>
                  setEditing({
                    ...editing,
                    type: event.target.value as QuickAddPreset['type'],
                    categoryId: undefined,
                  })
                }
              >
                <option value="expense">Trošak</option>
                <option value="income">Prihod</option>
              </Select>
            </Field>
            <Field label="Kategorija">
              <Select
                value={editing.categoryId ?? ''}
                onChange={(event) =>
                  setEditing({ ...editing, categoryId: event.target.value || undefined })
                }
              >
                <option value="">Biram pri unosu</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.icon} {category.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Iznos (opciono)">
              <Input
                inputMode="numeric"
                value={editing.amount ?? ''}
                onChange={(event) => {
                  const value = parseIntegerInput(event.target.value);
                  setEditing({ ...editing, amount: value > 0 ? value : undefined });
                }}
              />
            </Field>
            <Field label="Račun">
              <Select
                value={editing.defaultAccountId ?? ''}
                onChange={(event) =>
                  setEditing({ ...editing, defaultAccountId: event.target.value || undefined })
                }
              >
                <option value="">Biram pri unosu</option>
                {snapshot.accounts
                  .filter((account) => !account.archived)
                  .map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field label="Redni broj" hint="Manji broj je ispred.">
              <Input
                type="number"
                min={0}
                value={editing.position}
                onChange={(event) =>
                  setEditing({ ...editing, position: Number(event.target.value) })
                }
              />
            </Field>
            <label className="flex min-h-12 items-center gap-3 rounded-xl border px-3">
              <input
                type="checkbox"
                checked={editing.active}
                onChange={(event) => setEditing({ ...editing, active: event.target.checked })}
              />
              <span className="text-sm font-semibold">Prikazuj pri brzom unosu</span>
            </label>
            <Button type="submit" size="lg" disabled={!editing.name}>
              Sačuvaj prečicu
            </Button>
            {error ? (
              <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
                {error}
              </p>
            ) : null}
            {snapshot.presets.some((value) => value.id === editing.id) ? (
              <Button
                type="button"
                variant="ghost"
                className="text-danger"
                onClick={() => {
                  setDeleting(editing);
                  setEditing(null);
                }}
              >
                <Trash2 size={17} /> Obriši prečicu
              </Button>
            ) : null}
          </form>
        ) : null}
      </Sheet>
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Obrisati prečicu „${deleting?.name ?? ''}“?`}
        description="Postojeće transakcije ostaju sačuvane."
        danger
        confirmLabel="Obriši prečicu"
        onConfirm={async () => {
          if (!deleting) return;
          await deletePreset(deleting.id);
          setDeleting(null);
          success('Prečica je obrisana.');
        }}
      />
    </SettingsLayout>
  );
};
