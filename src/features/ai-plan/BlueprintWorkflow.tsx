import { useRef, useState } from 'react';
import { ArrowLeft, ClipboardCopy, Share2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Field, Input, Textarea } from '@/components/ui/Field';
import { useToast } from '@/components/ToastProvider';
import { formatDate } from '@/lib/dates';
import { formatRsd, parseIntegerInput } from '@/lib/format';
import { useLatestFile } from '@/lib/useLatestFile';
import { copyText } from '@/features/export/backup';
import {
  createBlueprintPrompt,
  importPlanBlueprint,
  MAX_AI_PLAN_INPUT_BYTES,
  parsePlanBlueprint,
  setBlueprintStartingBalance,
  type PlanBlueprintPreview,
} from './blueprint';

type Step = 'instructions' | 'input' | 'preview';

const frequencyLabel = { monthly: 'mesečno', weekly: 'nedeljno', yearly: 'godišnje' } as const;

export const BlueprintWorkflow = ({
  onImported,
  onBack,
}: {
  onImported: () => void;
  onBack?: () => void;
}) => {
  const { success } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const latestFile = useLatestFile();
  const [step, setStep] = useState<Step>('instructions');
  const [raw, setRaw] = useState('');
  const [preview, setPreview] = useState<PlanBlueprintPreview | null>(null);
  const [balanceDrafts, setBalanceDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const prompt = createBlueprintPrompt();

  const sharePrompt = async () => {
    setError('');
    if (!navigator.share) {
      await copyText(prompt);
      success('Deljenje ovde nije moguće. Uputstvo je kopirano.');
      return;
    }
    try {
      await navigator.share({
        title: 'Mirna — uputstvo za plan',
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
      const nextPreview = parsePlanBlueprint(value);
      setPreview(nextPreview);
      setBalanceDrafts({});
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
    setPreview(null);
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
      <section className="mx-auto w-full max-w-2xl">
        {onBack ? (
          <button
            className="mb-5 flex min-h-11 items-center gap-2 text-sm font-semibold text-muted"
            onClick={onBack}
          >
            <ArrowLeft size={18} /> Nazad
          </button>
        ) : null}
        <h1 className="text-3xl font-extrabold tracking-tight">Prenesite već dogovoren plan</h1>
        <p className="mt-3 max-w-xl leading-7 text-muted">
          Ako ste plan već dogovorili sa AI (na primer ChatGPT), ne morate ponovo da ga unosite.
        </p>
        <ol className="mt-7 divide-y border-y">
          {[
            ['1', 'Kopirajte uputstvo'],
            ['2', 'Pošaljite ga u razgovor u kom ste pravili plan'],
            ['3', 'Vratite se ovde i nalepite odgovor'],
          ].map(([number, label]) => (
            <li key={number} className="flex min-h-14 items-center gap-3 py-3">
              <span className="w-6 shrink-0 font-bold text-muted">{number}.</span>
              <span className="font-semibold">{label}</span>
            </li>
          ))}
        </ol>
        <p className="mt-4 text-sm leading-6 text-muted">
          Mirna ništa ne šalje AI servisima. Uputstvo ne sadrži vaše finansijske podatke.
        </p>
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <Button
            size="lg"
            onClick={() => {
              void copyText(prompt)
                .then(() => success('Uputstvo je kopirano.'))
                .catch(() => setError('Uputstvo nije kopirano. Pokušajte sa „Podeli“.'));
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
      <section className="mx-auto w-full max-w-2xl">
        <button
          className="mb-5 flex min-h-11 items-center gap-2 text-sm font-semibold text-muted"
          onClick={() => setStep('instructions')}
        >
          <ArrowLeft size={18} /> Uputstvo
        </button>
        <h1 className="text-3xl font-extrabold tracking-tight">Nalepite odgovor</h1>
        <p className="mt-2 mb-5 leading-7 text-muted">
          Nalepite ceo odgovor, bez dodatnog teksta. Ništa se ne čuva dok ne potvrdite.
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
            Proveri plan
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

  if (!preview) return null;
  const blueprint = preview.blueprint;
  return (
    <section className="mx-auto w-full max-w-3xl">
      <button
        className="mb-5 flex min-h-11 items-center gap-2 text-sm font-semibold text-muted"
        onClick={() => setStep('input')}
      >
        <ArrowLeft size={18} /> Izmeni odgovor
      </button>
      <h1 className="text-3xl font-extrabold tracking-tight">Plan je spreman za proveru</h1>
      <p className="mt-2 leading-7 text-muted">
        Proverite da li su iznosi i datumi tačni. Plan još nije sačuvan.
      </p>

      {preview.warnings.map((warning) => (
        <p key={warning} className="mt-3 text-sm leading-6 text-warning">
          {warning}
        </p>
      ))}

      <div className="mt-6 grid gap-7 md:grid-cols-2">
        <PreviewGroup title="Računi" empty="Nema računa">
          {blueprint.accounts.map((value) => (
            <div key={value.key} className="py-3">
              <p className="break-words font-semibold">{value.name}</p>
              {value.startingBalance === null ? (
                <div className="mt-3">
                  <Field
                    label="Unesite trenutno stanje"
                    hint="Unesite 0 samo ako je račun zaista prazan."
                  >
                    <Input
                      aria-label={`Trenutno stanje — ${value.name}`}
                      inputMode="numeric"
                      value={balanceDrafts[value.key] ?? ''}
                      placeholder="RSD"
                      onChange={(event) =>
                        setBalanceDrafts((current) => ({
                          ...current,
                          [value.key]: event.target.value,
                        }))
                      }
                      onBlur={() => {
                        const nextValue = balanceDrafts[value.key]?.trim();
                        if (!nextValue) return;
                        setPreview(
                          setBlueprintStartingBalance(
                            preview,
                            value.key,
                            parseIntegerInput(nextValue),
                          ),
                        );
                      }}
                    />
                  </Field>
                </div>
              ) : (
                <p className="mt-1 break-words text-sm text-muted">
                  Početno stanje · {formatRsd(value.startingBalance)}
                </p>
              )}
            </div>
          ))}
        </PreviewGroup>
        <PreviewGroup title="Prihodi" empty="Nema planiranih prihoda">
          {blueprint.plannedIncomes.map((value) => (
            <PreviewRow
              key={value.key}
              title={value.name}
              detail={`${formatRsd(value.amount)} · ${frequencyLabel[value.frequency]}`}
            />
          ))}
        </PreviewGroup>
        <PreviewGroup title="Budžeti" empty="Nema budžeta">
          {blueprint.variableBudgets.map((value) => (
            <PreviewRow
              key={value.key}
              title={value.name}
              detail={formatRsd(value.defaultAmount)}
            />
          ))}
        </PreviewGroup>
        <PreviewGroup title="Ciljevi" empty="Nema ciljeva">
          {blueprint.goals.map((value) => (
            <PreviewRow
              key={value.key}
              title={`${value.emoji} ${value.name}`}
              detail={`${formatRsd(value.targetAmount)}${value.targetDate ? ` · do ${formatDate(value.targetDate)}` : ''}`}
            />
          ))}
        </PreviewGroup>
        <PreviewGroup title="Obaveze" empty="Nema obaveza">
          {blueprint.fixedCommitments.map((value) => (
            <PreviewRow
              key={value.key}
              title={value.name}
              detail={`${formatRsd(value.amount)} · ${frequencyLabel[value.frequency]}`}
            />
          ))}
        </PreviewGroup>
        <PreviewGroup title="Dugovi" empty="Nema dugova">
          {blueprint.debts.map((value) => (
            <PreviewRow
              key={value.key}
              title={value.creditor}
              detail={formatRsd(value.originalAmount)}
            />
          ))}
        </PreviewGroup>
        <PreviewGroup title="Događaji" empty="Nema događaja">
          {blueprint.plannedEvents.map((value) => (
            <PreviewRow
              key={value.key}
              title={value.title}
              detail={`${formatDate(value.date)} · ${formatRsd(value.plannedAmount)}`}
            />
          ))}
        </PreviewGroup>
        <PreviewGroup title="Ostalo" empty="Nema dodatnih stavki">
          {[
            ...blueprint.salaryScenarios.map((value) => ({
              key: `scenario-${value.key}`,
              title: value.name,
              detail: `Scenario plate · ${formatRsd(value.monthlyAmount)}`,
            })),
            ...blueprint.quickAddPresets.map((value) => ({
              key: `preset-${value.key}`,
              title: value.name,
              detail: 'Prečica za brzi unos',
            })),
          ].map((value) => (
            <PreviewRow key={value.key} title={value.title} detail={value.detail} />
          ))}
        </PreviewGroup>
      </div>

      <p className="mt-7 text-sm leading-6 text-muted">
        Uvoze se plan i početna stanja računa. Ne dodaju se transakcije ni uplate, i ništa neće biti
        označeno kao plaćeno.
      </p>
      {error ? (
        <p role="alert" className="mt-4 rounded-xl bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <Button
          size="lg"
          disabled={saving || preview.unresolvedAccountKeys.length > 0}
          onClick={() => {
            setSaving(true);
            setError('');
            void importPlanBlueprint(preview, false)
              .then(() => {
                success('Plan je uvezen.');
                onImported();
              })
              .catch((caught) => {
                setError(caught instanceof Error ? caught.message : 'Plan nije uvezen.');
                setSaving(false);
              });
          }}
        >
          {saving ? 'Uvozim…' : 'Uvezi plan'}
        </Button>
        <Button variant="ghost" disabled={saving} onClick={() => setStep('input')}>
          Odustani
        </Button>
      </div>
    </section>
  );
};

const PreviewGroup = ({
  title,
  empty,
  children,
}: {
  title: string;
  empty: string;
  children: React.ReactNode;
}) => {
  const count = Array.isArray(children) ? children.length : children ? 1 : 0;
  return (
    <section className="min-w-0">
      <h2 className="mb-2 text-lg font-bold">{title}</h2>
      <div className="divide-y border-y">
        {count ? children : <p className="py-3 text-sm text-muted">{empty}</p>}
      </div>
    </section>
  );
};

const PreviewRow = ({ title, detail }: { title: string; detail: string }) => (
  <div className="py-3">
    <p className="break-words font-semibold">{title}</p>
    <p className="mt-0.5 text-sm text-muted">{detail}</p>
  </div>
);
