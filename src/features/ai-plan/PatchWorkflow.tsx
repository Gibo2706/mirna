import { useRef, useState } from 'react';
import { ArrowLeft, ClipboardCopy, Share2, Upload } from 'lucide-react';
import type { FinanceSnapshot } from '@/domain/types';
import { Button } from '@/components/ui/Button';
import { Field, Textarea } from '@/components/ui/Field';
import { useToast } from '@/components/ToastProvider';
import { useLatestFile } from '@/lib/useLatestFile';
import { copyText } from '@/features/export/backup';
import { MAX_AI_PLAN_INPUT_BYTES } from './blueprint';
import {
  applyPlanPatch,
  createPatchPrompt,
  parsePlanPatch,
  preparePlanPatch,
  type PreparedPlanPatch,
} from './patch';
import { patchFieldLabel, patchValueText } from './patchPreviewText';

type Step = 'instructions' | 'input' | 'preview';

const operationLabel = {
  create: 'Novo',
  update: 'Izmena',
  archive: 'Arhiviranje',
  addGoalWithProtectedAccount: 'Novi cilj i račun',
} as const;

const entityLabel: Record<PreparedPlanPatch['operations'][number]['entity'], string> = {
  account: 'Račun',
  plannedIncome: 'Planirani prihod',
  fixedCommitment: 'Fiksna obaveza',
  variableBudget: 'Promenljivi budžet',
  goal: 'Cilj',
  debt: 'Dug',
  plannedEvent: 'Planirani događaj',
  salaryScenario: 'Scenario plate',
  quickAddPreset: 'Prečica za brzi unos',
};

export const PatchWorkflow = ({
  snapshot,
  onBack,
}: {
  snapshot: FinanceSnapshot;
  onBack: () => void;
}) => {
  const { success } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const latestFile = useLatestFile();
  const [step, setStep] = useState<Step>('instructions');
  const [raw, setRaw] = useState('');
  const [prepared, setPrepared] = useState<PreparedPlanPatch | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const prompt = createPatchPrompt(snapshot);

  const sharePrompt = async () => {
    setError('');
    if (!navigator.share) {
      await copyText(prompt);
      success('Deljenje ovde nije moguće. Uputstvo je kopirano.');
      return;
    }
    try {
      await navigator.share({
        title: 'Mirna — uputstvo za izmenu plana',
        text: prompt,
      });
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      setError('Uputstvo nije podeljeno. Možete da ga kopirate.');
    }
  };

  const validate = (value = raw) => {
    latestFile.cancel();
    setError('');
    setRaw(value);
    try {
      const patch = parsePlanPatch(value);
      const nextPrepared = preparePlanPatch(patch, snapshot);
      setPrepared(nextPrepared);
      setStep('preview');
    } catch (caught) {
      setError(
        caught instanceof Error
          ? `Odgovor nije prihvaćen. Pošaljite ovu poruku u istom razgovoru i zatražite ispravku: „${caught.message}“`
          : 'Odgovor nije prihvaćen. Zatražite ispravljen odgovor u istom razgovoru.',
      );
    }
  };

  // A chosen file replaces the previous answer even if it turns out to be unusable.
  const chooseFile = async (file: File) => {
    latestFile.cancel();
    setError('');
    setRaw('');
    setPrepared(null);
    if (file.size > MAX_AI_PLAN_INPUT_BYTES) {
      setError('Fajl je prevelik. Može imati najviše 512 KB.');
      return;
    }
    try {
      const content = await latestFile.read(file);
      if (content !== undefined) validate(content);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Fajl nije pročitan.');
    }
  };

  if (step === 'instructions') {
    return (
      <section className="max-w-2xl">
        <button
          className="mb-5 flex min-h-11 items-center gap-2 text-sm font-semibold text-muted"
          onClick={onBack}
        >
          <ArrowLeft size={18} /> AI pomoć za plan
        </button>
        <p className="leading-7">
          Kopirajte uputstvo i pošaljite ga u razgovor sa AI. Zatim se vratite ovde i nalepite
          odgovor.
        </p>
        <p className="mt-4 text-sm leading-6 text-warning">
          Uputstvo sadrži vaš plan, stanja računa, dugove i beleške iz plana, ali ne i transakcije.
          Mirna ga nigde ne šalje. Ko dobije tekst, može da ga pročita.
        </p>
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <Button
            size="lg"
            onClick={() => {
              void copyText(prompt)
                .then(() => success('Uputstvo je kopirano.'))
                .catch(() => setError('Uputstvo nije kopirano. Pokušajte ponovo.'));
            }}
          >
            <ClipboardCopy size={18} /> Kopiraj uputstvo
          </Button>
          <Button size="lg" variant="secondary" onClick={() => void sharePrompt()}>
            <Share2 size={18} /> Podeli
          </Button>
        </div>
        <Button className="mt-3 w-full" variant="outline" onClick={() => setStep('input')}>
          Imam odgovor
        </Button>
        {error ? (
          <p role="alert" className="mt-3 rounded-xl bg-danger-soft p-3 text-sm text-danger">
            {error}
          </p>
        ) : null}
      </section>
    );
  }

  if (step === 'input') {
    return (
      <section className="max-w-2xl">
        <button
          className="mb-5 flex min-h-11 items-center gap-2 text-sm font-semibold text-muted"
          onClick={() => setStep('instructions')}
        >
          <ArrowLeft size={18} /> Uputstvo
        </button>
        <h2 className="text-lg font-bold">Nalepite odgovor</h2>
        <p className="mt-1 mb-5 text-sm leading-6 text-muted">
          Nalepite ceo odgovor, bez dodatnog teksta. Ništa se ne menja dok ne potvrdite.
        </p>
        <Field label="Odgovor koji ste dobili">
          <Textarea
            className="min-h-72"
            value={raw}
            onChange={(event) => {
              latestFile.cancel();
              setRaw(event.target.value);
            }}
            placeholder="Nalepite odgovor ovde"
          />
        </Field>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void chooseFile(file);
          }}
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Button variant="secondary" onClick={() => fileRef.current?.click()}>
            <Upload size={17} /> Izaberi fajl sa odgovorom
          </Button>
          <Button disabled={!raw.trim()} onClick={() => validate()}>
            Prikaži izmene
          </Button>
        </div>
        {error ? (
          <p role="alert" className="mt-3 rounded-xl bg-danger-soft p-3 text-sm text-danger">
            {error}
          </p>
        ) : null}
      </section>
    );
  }

  if (!prepared) return null;
  return (
    <section className="max-w-2xl">
      <button
        className="mb-5 flex min-h-11 items-center gap-2 text-sm font-semibold text-muted"
        onClick={() => setStep('input')}
      >
        <ArrowLeft size={18} /> Izmeni odgovor
      </button>
      <h2 className="text-lg font-bold">Proverite svaku izmenu</h2>
      <p className="mt-1 text-sm leading-6 text-muted">
        Proverite da li su iznosi i datumi tačni. Izmene još nisu sačuvane.
      </p>

      <div className="mt-6 grid gap-7">
        {prepared.operations.length ? (
          prepared.operations.map((operation) => (
            <section key={operation.index} className="min-w-0">
              <h3 className="break-words font-bold">{operation.label}</h3>
              <p
                className={`mt-0.5 mb-2 text-sm ${
                  operation.op === 'archive' ? 'text-warning' : 'text-muted'
                }`}
              >
                {operation.op === 'addGoalWithProtectedAccount'
                  ? operationLabel[operation.op]
                  : `${operationLabel[operation.op]} · ${entityLabel[operation.entity]}`}
              </p>
              <div className="divide-y border-y">
                {operation.changes.map((change) => (
                  <div
                    key={change.field}
                    className="grid gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:items-center"
                  >
                    <p className="text-sm font-semibold">
                      {patchFieldLabel(change.field, change.label)}
                    </p>
                    <div className="min-w-0 text-sm">
                      {change.before !== undefined ? (
                        <>
                          <span className="break-words text-muted line-through">
                            {patchValueText(change.field, change.before, snapshot)}
                          </span>
                          <span className="mx-2 text-muted" aria-hidden="true">
                            →
                          </span>
                        </>
                      ) : null}
                      <strong className="break-words">
                        {patchValueText(change.field, change.after, snapshot)}
                      </strong>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))
        ) : (
          <p className="text-sm text-muted">U odgovoru nema izmena.</p>
        )}
      </div>
      <p className="mt-5 text-sm leading-6 text-muted">
        Transakcije, stanja računa, uplate dugova i ono što je već plaćeno ostaju isti. Novi račun
        za cilj počinje od 0 RSD.
      </p>
      {error ? (
        <p role="alert" className="mt-4 rounded-xl bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <Button
          size="lg"
          disabled={saving || prepared.operations.length === 0}
          onClick={() => {
            setSaving(true);
            setError('');
            void applyPlanPatch(prepared)
              .then(() => {
                success('Izmene plana su sačuvane.');
                onBack();
              })
              .catch((caught) => {
                setError(caught instanceof Error ? caught.message : 'Izmene nisu sačuvane.');
                setSaving(false);
              });
          }}
        >
          {saving ? 'Čuvam…' : 'Sačuvaj izmene'}
        </Button>
        <Button variant="ghost" disabled={saving} onClick={onBack}>
          Odustani
        </Button>
      </div>
    </section>
  );
};
