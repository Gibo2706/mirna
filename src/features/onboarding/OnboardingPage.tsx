import { useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Database,
  LockKeyhole,
  Plus,
  ShieldCheck,
  FileInput,
  WalletCards,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import type { FinanceSnapshot } from '@/domain/types';
import { updateSettings } from '@/db/commands';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Field, Input, Select } from '@/components/ui/Field';
import { parseIntegerInput } from '@/lib/format';
import { useLatestFile } from '@/lib/useLatestFile';
import { parseBackup, replaceWithBackup, type ImportPreview } from '@/features/export/backup';
import { BlueprintWorkflow } from '@/features/ai-plan/BlueprintWorkflow';
import { genericCategories, initializeGenericSetup, type GenericSetupInput } from './genericSetup';
import { ProductTour } from './ProductTour';

type Step =
  | 'welcome'
  | 'privacy'
  | 'choice'
  | 'basic'
  | 'budget'
  | 'goal'
  | 'backup'
  | 'blueprint'
  | 'tour'
  | 'finish';

interface BudgetDraft {
  id: string;
  categoryKey: GenericSetupInput['budgets'][number]['categoryKey'];
  amount: number;
}

// These steps use navigation buttons instead of native form submission.
const validInputs = (button: HTMLButtonElement) => {
  const firstInvalid = button.closest('main')?.querySelector<HTMLInputElement>('input:invalid');
  return firstInvalid?.reportValidity() ?? true;
};

// Rules inside a copy are already in Serbian; the two general messages only repeat our first line.
const describeCopyError = (caught: unknown) => {
  const message = caught instanceof Error ? caught.message : '';
  const detail = /^(Backup nije validan ili|Ovaj fajl)/.test(message)
    ? ''
    : message.replace(/^Backup nije validan: /, '');
  return `Ovaj fajl nije rezervna kopija iz Mirne ili je oštećen. Izaberite drugi fajl. ${detail}`.trim();
};

const optionalInteger = (value: string): number | undefined =>
  value.trim() ? parseIntegerInput(value) : undefined;

export const OnboardingPage = ({
  snapshot,
  syncEnabled = false,
}: {
  snapshot?: FinanceSnapshot | null;
  syncEnabled?: boolean;
}) => {
  const navigate = useNavigate();
  const backupInputRef = useRef<HTMLInputElement>(null);
  const latestFile = useLatestFile();
  const hasPendingSetup = Boolean(
    snapshot &&
    (snapshot.accounts.length ||
      snapshot.categories.length ||
      snapshot.plannedIncomes.length ||
      snapshot.goals.length),
  );
  const [step, setStep] = useState<Step>(hasPendingSetup ? 'tour' : 'welcome');
  const [accountName, setAccountName] = useState('Tekući račun');
  const [currentBalance, setCurrentBalance] = useState(0);
  const [cashBalance, setCashBalance] = useState<number | undefined>();
  const [monthlyIncome, setMonthlyIncome] = useState<number | undefined>();
  const [incomeDay, setIncomeDay] = useState<number | undefined>();
  const [incomeTiming, setIncomeTiming] =
    useState<NonNullable<GenericSetupInput['incomeTiming']>>('currentMonth');
  const [budgets, setBudgets] = useState<BudgetDraft[]>([]);
  const [goalEnabled, setGoalEnabled] = useState(false);
  const [goalName, setGoalName] = useState('');
  const [goalAmount, setGoalAmount] = useState(0);
  const [goalDate, setGoalDate] = useState('');
  const [goalType, setGoalType] =
    useState<NonNullable<NonNullable<GenericSetupInput['goal']>['goalType']>>('sinking');
  const [backupPreview, setBackupPreview] = useState<ImportPreview | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const back = (target: Step) => (
    <button
      className="mb-5 flex min-h-11 items-center gap-2 text-sm font-semibold text-muted"
      onClick={() => {
        setError('');
        setStep(target);
      }}
    >
      <ArrowLeft size={18} /> Nazad
    </button>
  );

  const commitSetup = async (includeGoal = goalEnabled) => {
    if (includeGoal && (!goalName.trim() || goalAmount <= 0)) {
      setError('Unesite naziv cilja i koliko novca želite da skupite, ili isključite prvi cilj.');
      return;
    }
    const categoryKeys = budgets
      .filter((value) => value.amount > 0)
      .map((value) => value.categoryKey);
    if (new Set(categoryKeys).size !== categoryKeys.length) {
      setError('Istu kategoriju ste izabrali dva puta. Ostavite po jedan budžet za svaku.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await initializeGenericSetup({
        accountName: accountName.trim(),
        currentBalance,
        cashBalance,
        monthlyIncome,
        incomeDay: monthlyIncome ? incomeDay : undefined,
        incomeTiming,
        budgets: budgets
          .filter((value) => value.amount > 0)
          .map(({ categoryKey, amount }) => ({ categoryKey, amount })),
        goal: includeGoal
          ? {
              name: goalName.trim(),
              targetAmount: goalAmount,
              targetDate: goalDate || undefined,
              goalType,
            }
          : undefined,
      });
      setStep('tour');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Početni plan nije sačuvan.');
    } finally {
      setSaving(false);
    }
  };

  const finish = async (destination: '/' | '/more') => {
    setSaving(true);
    setError('');
    try {
      await updateSettings({ onboardingCompleted: true });
      void navigate(destination, { replace: true });
    } catch {
      setError('Podešavanje nije završeno. Pokušajte ponovo.');
      setSaving(false);
    }
  };

  const chooseCopy = async (file: File) => {
    setError('');
    setBackupPreview(null);
    let content: string | undefined;
    try {
      content = await latestFile.read(file);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Fajl nije pročitan.');
    }
    if (content === undefined) return;
    try {
      setBackupPreview(parseBackup(content));
    } catch (caught) {
      setError(describeCopyError(caught));
    }
  };

  if (step === 'welcome') {
    return (
      <OnboardingShell>
        <div className="mx-auto flex min-h-[calc(100dvh-4rem)] max-w-md flex-col justify-center">
          <div className="flex items-center gap-3 text-xl font-extrabold tracking-tight">
            <img src="/app-icon.svg" width="40" height="40" alt="" />
            Mirna
          </div>
          <h1 className="mt-10 text-3xl leading-tight font-extrabold tracking-tight sm:text-4xl">
            Koliko vam ostaje do kraja meseca?
          </h1>
          <p className="mt-4 leading-7 text-muted">
            Unesite stanje na računu i šta još treba da platite. Mirna će uračunati i novac koji
            planirate da uštedite.
          </p>
          <section className="my-8 text-sm">
            <h2 className="mb-2 font-bold">Primer obračuna</h2>
            <dl className="divide-y border-t">
              <div className="flex justify-between gap-2 py-3">
                <dt>Raspoloživo</dt>
                <dd className="money font-semibold">80.000 RSD</dd>
              </div>
              <div className="flex justify-between gap-2 py-3">
                <dt>Troškovi i štednja</dt>
                <dd className="money font-semibold">−55.000 RSD</dd>
              </div>
              <div className="flex flex-wrap justify-between gap-2 py-3 font-extrabold text-accent">
                <dt>Ostaje za trošenje</dt>
                <dd className="money">25.000 RSD</dd>
              </div>
            </dl>
          </section>
          <Button size="lg" onClick={() => setStep('privacy')}>
            Nastavi <ArrowRight size={19} />
          </Button>
          {syncEnabled && (
            <Link
              to="/more/sync"
              className="mt-3 flex min-h-11 items-center justify-center text-sm font-bold text-accent hover:underline"
            >
              Poveži uređaj ili obnovi podatke
            </Link>
          )}
        </div>
      </OnboardingShell>
    );
  }

  if (step === 'privacy') {
    return (
      <OnboardingShell>
        {back('welcome')}
        <div className="mx-auto max-w-md py-10">
          <LockKeyhole className="text-accent" size={28} />
          <h1 className="mt-6 text-3xl leading-tight font-extrabold tracking-tight">
            {syncEnabled
              ? 'Vi birate gde se čuvaju podaci.'
              : 'Vaši finansijski podaci ostaju na ovom uređaju.'}
          </h1>
          <p className="mt-5 leading-7">
            Mirna čuva podatke u internet pregledaču na ovom uređaju. Ne traži nalog ni pristup
            banci.
          </p>
          {syncEnabled && (
            <p className="mt-4 leading-7">
              Ako uključite sinhronizaciju (isti podaci na više uređaja), Mirna ih pre slanja
              zaključava tako da server ne može da ih pročita.
            </p>
          )}
          <p className="mt-4 leading-7 text-muted">
            Ako obrišete podatke pregledača ili promenite telefon, možete ih izgubiti. Zato prvo
            sačuvajte rezervnu kopiju na sigurnom mestu.
          </p>
          <Button className="mt-8 w-full" size="lg" onClick={() => setStep('choice')}>
            Razumem, nastavi
          </Button>
        </div>
      </OnboardingShell>
    );
  }

  if (step === 'choice') {
    return (
      <OnboardingShell>
        {back('privacy')}
        <h1 className="mt-5 text-3xl font-extrabold tracking-tight">Kako želite da počnete?</h1>
        <div className="mt-7 divide-y border-y">
          <Choice
            icon={WalletCards}
            title="Kreni od osnova"
            description="Unesite stanje računa i mesečni prihod."
            onClick={() => setStep('basic')}
          />
          <Choice
            icon={Database}
            title="Vrati iz rezervne kopije"
            description="Ako ste ranije sačuvali kopiju iz Mirne."
            onClick={() => setStep('backup')}
          />
          <Choice
            icon={FileInput}
            title="Već imam finansijski plan"
            description="Prenesite plan koji ste dogovorili sa AI (na primer ChatGPT)."
            onClick={() => setStep('blueprint')}
          />
        </div>
      </OnboardingShell>
    );
  }

  if (step === 'basic') {
    return (
      <OnboardingShell>
        {back('choice')}
        <StepHeader
          current={1}
          title="Koliko sada imate?"
          description="Dovoljan je jedan račun. Sve ostalo možete dodati kasnije."
        />
        <div className="mt-7 grid gap-5">
          <Field label="Naziv glavnog računa">
            <Input value={accountName} onChange={(event) => setAccountName(event.target.value)} />
          </Field>
          <Field label="Trenutno stanje (RSD)" hint="Ovo se ne računa kao prihod.">
            <Input
              inputMode="numeric"
              value={currentBalance}
              onChange={(event) => setCurrentBalance(parseIntegerInput(event.target.value))}
            />
          </Field>
          <Field label="Keš stanje (opciono)">
            <Input
              inputMode="numeric"
              value={cashBalance ?? ''}
              placeholder="Preskoči"
              onChange={(event) => setCashBalance(optionalInteger(event.target.value))}
            />
          </Field>
          <div className="grid gap-4 border-t pt-5 sm:grid-cols-2">
            <Field label="Mesečna plata / prihod (opciono)">
              <Input
                inputMode="numeric"
                value={monthlyIncome ?? ''}
                placeholder="Preskoči"
                onChange={(event) => setMonthlyIncome(optionalInteger(event.target.value))}
              />
            </Field>
            <Field label="Očekivani dan (opciono)" hint="Dan u mesecu kada stiže.">
              <Input
                type="number"
                min={1}
                max={31}
                value={incomeDay ?? ''}
                disabled={!monthlyIncome}
                onChange={(event) =>
                  setIncomeDay(event.target.value ? Number(event.target.value) : undefined)
                }
              />
            </Field>
          </div>
          {monthlyIncome ? (
            <fieldset className="grid gap-3">
              <legend className="text-sm font-semibold">
                Kada ova plata prvi put ulazi u plan?
              </legend>
              <label className="flex min-h-14 items-start gap-3 rounded-xl border bg-surface px-4 py-3">
                <input
                  className="mt-1"
                  type="radio"
                  name="income-timing"
                  value="currentMonth"
                  checked={incomeTiming === 'currentMonth'}
                  onChange={() => setIncomeTiming('currentMonth')}
                />
                <span>
                  <strong className="block">Tek treba da stigne ovog meseca</strong>
                  <span className="mt-1 block text-sm text-muted">
                    Plata se računa već od ovog meseca.
                  </span>
                </span>
              </label>
              <label className="flex min-h-14 items-start gap-3 rounded-xl border bg-surface px-4 py-3">
                <input
                  className="mt-1"
                  type="radio"
                  name="income-timing"
                  value="nextMonth"
                  checked={incomeTiming === 'nextMonth'}
                  onChange={() => setIncomeTiming('nextMonth')}
                />
                <span>
                  <strong className="block">Već je uključena u trenutno stanje</strong>
                  <span className="mt-1 block text-sm text-muted">
                    Nećemo je dodati još jednom. Računa se od sledećeg meseca.
                  </span>
                </span>
              </label>
            </fieldset>
          ) : null}
        </div>
        {error ? <ErrorMessage>{error}</ErrorMessage> : null}
        <Button
          className="mt-7 w-full"
          size="lg"
          disabled={!accountName.trim() || currentBalance < 0}
          onClick={(event) => {
            if (!validInputs(event.currentTarget)) return;
            setError('');
            setStep('budget');
          }}
        >
          Nastavi
        </Button>
      </OnboardingShell>
    );
  }

  if (step === 'budget') {
    return (
      <OnboardingShell>
        {back('basic')}
        <StepHeader
          current={2}
          title="Prvi mesečni budžet"
          description="Opciono. Budžet je iznos koji planirate da potrošite za mesec dana, na primer na hranu."
        />
        <div className="mt-7 grid gap-3">
          {budgets.map((budget) => (
            <div key={budget.id} className="grid grid-cols-[minmax(0,1fr)_8.5rem] gap-3">
              <Select
                aria-label="Kategorija budžeta"
                value={budget.categoryKey}
                onChange={(event) =>
                  setBudgets((current) =>
                    current.map((value) =>
                      value.id === budget.id
                        ? {
                            ...value,
                            categoryKey: event.target.value as BudgetDraft['categoryKey'],
                          }
                        : value,
                    ),
                  )
                }
              >
                {genericCategories
                  .filter((category) => category.kind === 'expense')
                  .map((category) => (
                    <option key={category.key} value={category.key}>
                      {category.icon} {category.name}
                    </option>
                  ))}
              </Select>
              <Input
                aria-label="Iznos budžeta"
                inputMode="numeric"
                value={budget.amount || ''}
                placeholder="RSD"
                onChange={(event) =>
                  setBudgets((current) =>
                    current.map((value) =>
                      value.id === budget.id
                        ? { ...value, amount: parseIntegerInput(event.target.value) }
                        : value,
                    ),
                  )
                }
              />
            </div>
          ))}
          {budgets.length < 5 ? (
            <Button
              variant="ghost"
              className="justify-start"
              onClick={() =>
                setBudgets((current) => [
                  ...current,
                  { id: crypto.randomUUID(), categoryKey: 'food', amount: 0 },
                ])
              }
            >
              <Plus size={17} /> Dodaj budžet
            </Button>
          ) : null}
        </div>
        {budgets.length === 0 ? (
          <p className="mt-6 rounded-xl bg-surface-2 p-4 text-sm text-muted">
            Budžete možete kasnije dodati kroz Više → Promenljivi budžeti.
          </p>
        ) : null}
        <div className="mt-7 grid gap-3 sm:grid-cols-2">
          <Button
            size="lg"
            onClick={(event) => {
              if (validInputs(event.currentTarget)) setStep('goal');
            }}
          >
            Nastavi
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setBudgets([]);
              setStep('goal');
            }}
          >
            Preskoči
          </Button>
        </div>
      </OnboardingShell>
    );
  }

  if (step === 'goal') {
    return (
      <OnboardingShell>
        {back('budget')}
        <StepHeader
          current={3}
          title="Želite li da dodate prvi cilj?"
          description="Opciono. Mirna će za cilj otvoriti poseban štedni račun u aplikaciji. To nije račun u banci."
        />
        <label className="mt-7 flex min-h-14 items-center gap-3 rounded-xl border bg-surface px-4">
          <input
            type="checkbox"
            checked={goalEnabled}
            onChange={(event) => setGoalEnabled(event.target.checked)}
          />
          <span className="font-semibold">Dodaj prvi cilj</span>
        </label>
        {goalEnabled ? (
          <div className="mt-5 grid gap-4">
            <fieldset className="grid gap-3">
              <legend className="text-sm font-semibold">Kakav je ovo cilj?</legend>
              <label className="flex min-h-14 items-start gap-3 rounded-xl border bg-surface px-4 py-3">
                <input
                  className="mt-1"
                  type="radio"
                  name="goal-type"
                  value="sinking"
                  checked={goalType === 'sinking'}
                  onChange={() => setGoalType('sinking')}
                />
                <span>
                  <strong className="block">Štedim za konkretnu stvar</strong>
                  <span className="mt-1 block text-sm text-muted">
                    Na primer putovanje, uređaj ili veća kupovina.
                  </span>
                </span>
              </label>
              <label className="flex min-h-14 items-start gap-3 rounded-xl border bg-surface px-4 py-3">
                <input
                  className="mt-1"
                  type="radio"
                  name="goal-type"
                  value="reserve"
                  checked={goalType === 'reserve'}
                  onChange={() => setGoalType('reserve')}
                />
                <span>
                  <strong className="block">Pravim rezervu za nepredviđeno</strong>
                  <span className="mt-1 block text-sm text-muted">
                    Cilj ostaje i kada skupite ceo iznos, pa ga možete ponovo dopuniti.
                  </span>
                </span>
              </label>
            </fieldset>
            <Field label="Naziv cilja">
              <Input value={goalName} onChange={(event) => setGoalName(event.target.value)} />
            </Field>
            <Field label="Ciljni iznos (RSD)" hint="Koliko želite da skupite.">
              <Input
                inputMode="numeric"
                value={goalAmount || ''}
                onChange={(event) => setGoalAmount(parseIntegerInput(event.target.value))}
              />
            </Field>
            <Field label="Ciljni datum (opciono)" hint="Do kada želite da skupite novac.">
              <Input
                type="date"
                value={goalDate}
                onChange={(event) => setGoalDate(event.target.value)}
              />
            </Field>
          </div>
        ) : null}
        {error ? <ErrorMessage>{error}</ErrorMessage> : null}
        <div className="mt-7 grid gap-3 sm:grid-cols-2">
          <Button
            size="lg"
            disabled={saving}
            onClick={(event) => {
              if (validInputs(event.currentTarget)) void commitSetup();
            }}
          >
            {saving ? 'Čuvam…' : 'Nastavi na vodič'}
          </Button>
          <Button
            variant="ghost"
            disabled={saving}
            onClick={() => {
              setGoalEnabled(false);
              void commitSetup(false);
            }}
          >
            Preskoči
          </Button>
        </div>
      </OnboardingShell>
    );
  }

  if (step === 'backup') {
    return (
      <OnboardingShell>
        {back('choice')}
        <h1 className="mt-1 text-3xl font-extrabold tracking-tight">Vratite rezervnu kopiju</h1>
        <p className="mt-2 leading-7 text-muted">
          Kopija vraća sve što ste imali, i ranije transakcije. Plan dogovoren sa AI prenosi se
          preko „Već imam finansijski plan“.
        </p>
        <input
          ref={backupInputRef}
          type="file"
          accept=".json,.txt,application/json,text/plain"
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void chooseCopy(file);
          }}
        />
        <Button
          className="mt-7 w-full"
          size="lg"
          variant="outline"
          disabled={saving}
          onClick={() => backupInputRef.current?.click()}
        >
          <FileInput size={18} /> Izaberi rezervnu kopiju
        </Button>
        {backupPreview ? (
          <Card className="mt-5">
            <h2 className="font-bold">Kopija je ispravna</h2>
            <p className="mt-2 text-sm text-muted">
              Računa: {backupPreview.counts.accounts} · Transakcija:{' '}
              {backupPreview.counts.transactions} · Ciljeva: {backupPreview.counts.goals}
            </p>
            <Button
              className="mt-5 w-full"
              disabled={saving}
              onClick={() => {
                setSaving(true);
                void replaceWithBackup(backupPreview).catch(() => {
                  setError('Podaci nisu vraćeni. Ono što je već na uređaju nije promenjeno.');
                  setSaving(false);
                });
              }}
            >
              {saving ? 'Vraćam…' : 'Vrati podatke'}
            </Button>
          </Card>
        ) : null}
        {error ? <ErrorMessage>{error}</ErrorMessage> : null}
      </OnboardingShell>
    );
  }

  if (step === 'blueprint') {
    return (
      <OnboardingShell wide>
        <BlueprintWorkflow onBack={() => setStep('choice')} onImported={() => setStep('tour')} />
      </OnboardingShell>
    );
  }

  if (step === 'tour') {
    return (
      <OnboardingShell>
        <p className="text-center text-sm font-semibold text-accent">Kratak vodič</p>
        <h1 className="mt-1 text-center text-3xl font-extrabold tracking-tight">Upoznajte Mirnu</h1>
        <div className="mt-7">
          <ProductTour onComplete={() => setStep('finish')} completeLabel="Završi" />
        </div>
      </OnboardingShell>
    );
  }

  return (
    <OnboardingShell>
      <div className="mx-auto max-w-xl py-12 text-center">
        <span className="mx-auto grid size-16 place-items-center rounded-2xl bg-accent-soft text-accent">
          <ShieldCheck size={30} />
        </span>
        <h1 className="mt-7 text-4xl font-extrabold tracking-tight">Mirna je spremna.</h1>
        <p className="mt-3 leading-7 text-muted">
          Otvorite početnu stranu ili odmah dodajte još stavki u plan. To možete i kasnije.
        </p>
        {error ? <ErrorMessage>{error}</ErrorMessage> : null}
        <div className="mt-8 grid gap-3">
          <Button size="lg" disabled={saving} onClick={() => void finish('/')}>
            Idi na početnu
          </Button>
          <Button variant="secondary" disabled={saving} onClick={() => void finish('/more')}>
            Dodaj još stavki u plan
          </Button>
        </div>
      </div>
    </OnboardingShell>
  );
};

const OnboardingShell = ({
  children,
  wide = false,
}: {
  children: React.ReactNode;
  wide?: boolean;
}) => (
  <main
    className={`mx-auto min-h-dvh w-full px-5 py-8 pb-[max(2rem,env(safe-area-inset-bottom))] ${
      wide ? 'max-w-4xl' : 'max-w-2xl'
    }`}
  >
    {children}
  </main>
);

const StepHeader = ({
  current,
  title,
  description,
}: {
  current: number;
  title: string;
  description: string;
}) => (
  <header>
    <p className="text-sm font-semibold text-accent">Osnovno podešavanje · {current}/3</p>
    <h1 className="mt-1 text-3xl font-extrabold tracking-tight">{title}</h1>
    <p className="mt-2 max-w-xl leading-7 text-muted">{description}</p>
  </header>
);

const Choice = ({
  icon: Icon,
  title,
  description,
  onClick,
}: {
  icon: typeof WalletCards;
  title: string;
  description: string;
  onClick: () => void;
}) => (
  <button
    className="flex min-h-20 w-full items-center gap-4 py-5 text-left transition-colors hover:bg-surface-2"
    onClick={onClick}
  >
    <Icon size={21} className="shrink-0 text-accent" />
    <span className="min-w-0 flex-1">
      <span className="block font-bold">{title}</span>
      <span className="mt-1 block text-sm leading-5 text-muted">{description}</span>
    </span>
    <ArrowRight className="shrink-0 text-muted" size={19} />
  </button>
);

const ErrorMessage = ({ children }: { children: React.ReactNode }) => (
  <p role="alert" className="mt-4 rounded-xl bg-danger-soft p-3 text-sm text-danger">
    {children}
  </p>
);
