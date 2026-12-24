import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, ClipboardCopy, Download, Share2, Unplug, Upload } from 'lucide-react';
import { Link } from 'react-router';
import { ZodError } from 'zod';
import type { FinanceSnapshot } from '@/domain/types';
import { useLiveQuery } from 'dexie-react-hooks';
import { useOptionalSyncRuntime } from '@/features/sync/runtime/SyncRuntimeProvider';
import { updateSettings } from '@/db/commands';
import { disableSyncOnThisDevice } from '@/db/sync/repository';
import {
  BackupLimitError,
  hasSyncVault,
  resetLocalFinanceData,
  copyText,
  createChatGptMarkdown,
  createTransactionsCsv,
  downloadText,
  exportFullBackup,
  parseBackup,
  replaceWithBackup,
  shareTextFile,
  type ImportPreview,
} from './backup';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { SettingsLayout } from '@/components/SettingsLayout';
import { useToast } from '@/components/ToastProvider';
import { useLatestFile } from '@/lib/useLatestFile';
import { formatByteSize } from '@/lib/format';
import { backupAge } from './backupAge';

const copyDate = ({ envelope }: ImportPreview): string =>
  new Date(envelope.exportedAt).toLocaleString('sr-Latn-RS');

export const DataManager = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const { success } = useToast();
  const sync = useOptionalSyncRuntime();
  const connected = useLiveQuery(hasSyncVault, []);
  // The sync screen cannot disconnect when sync is off in this build or its setup is unreadable.
  const disconnectHere = !sync || Boolean(sync.loadError);
  const [exporting, setExporting] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [canShareBackup] = useState(() => {
    try {
      return (
        typeof navigator.share === 'function' &&
        navigator.canShare?.({
          files: [new File(['{}'], 'backup.txt', { type: 'text/plain' })],
        })
      );
    } catch {
      return false;
    }
  });
  const inputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [importError, setImportError] = useState('');
  /** Exactly the copy the confirmation describes. */
  const [confirmedCopy, setConfirmedCopy] = useState<ImportPreview | null>(null);
  const latestFile = useLatestFile();
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  if (connected && confirmReset) setConfirmReset(false);
  if (connected === false && confirmDisconnect) setConfirmDisconnect(false);
  const [actionError, setActionError] = useState('');
  const [storage, setStorage] = useState<{
    status: 'loading' | 'persistent' | 'best-effort' | 'unsupported';
    usage?: number;
    quota?: number;
  }>({ status: 'loading' });

  const refreshStorage = useCallback(async () => {
    if (!navigator.storage?.persisted) {
      setStorage({ status: 'unsupported' });
      return;
    }
    try {
      const [persistent, estimate] = await Promise.all([
        navigator.storage.persisted(),
        navigator.storage.estimate?.(),
      ]);
      setStorage({
        status: persistent ? 'persistent' : 'best-effort',
        usage: estimate?.usage,
        quota: estimate?.quota,
      });
    } catch {
      setStorage({ status: 'unsupported' });
    }
  }, []);

  useEffect(() => {
    void refreshStorage();
  }, [refreshStorage]);

  const fullBackup = async (share = false) => {
    if (share ? sharing : exporting) return;
    // Separate flags: some browsers never report the end of a share.
    const setBusy = share ? setSharing : setExporting;
    setBusy(true);
    setActionError('');
    try {
      const backup = await exportFullBackup();
      const result = share
        ? await shareTextFile({
            // Chromium refuses to share .json files, so the same content travels as text.
            filename: backup.filename.replace(/\.json$/, '.txt'),
            content: backup.content,
            type: 'text/plain',
            title: 'Mirna — rezervna kopija',
          })
        : 'unsupported';
      if (result === 'cancelled') return;
      if (result === 'shared') {
        success('Rezervna kopija je prosleđena izabranoj aplikaciji.');
      } else {
        downloadText(backup.filename, backup.content, 'application/json;charset=utf-8');
        success(
          share
            ? 'Deljenje ovde nije moguće. Preuzimanje je pokrenuto.'
            : 'Preuzimanje rezervne kopije je pokrenuto.',
        );
      }
      try {
        await updateSettings({ lastBackupAt: new Date().toISOString() });
      } catch {
        setActionError('Rezervna kopija je napravljena, ali Mirna nije zapamtila datum.');
      }
    } catch {
      setActionError(
        share
          ? 'Deljenje rezervne kopije nije uspelo. Pokušajte da je preuzmete.'
          : 'Preuzimanje rezervne kopije nije uspelo. Pokušajte ponovo.',
      );
    } finally {
      setBusy(false);
    }
  };
  const markdownFilename = `mirna-chatgpt-${new Date().toISOString().slice(0, 10)}.md`;
  const markdown = () => createChatGptMarkdown(snapshot);
  const shareMarkdown = async () => {
    setActionError('');
    try {
      const content = markdown();
      const result = await shareTextFile({
        // Chromium refuses to share .md files.
        filename: markdownFilename.replace(/\.md$/, '.txt'),
        content,
        type: 'text/plain',
        title: 'Mirna — sažetak finansija',
        text: 'Sažetak finansija iz aplikacije Mirna.',
      });
      if (result === 'unsupported') {
        downloadText(markdownFilename, content, 'text/markdown;charset=utf-8');
        success('Deljenje ovde nije moguće. Preuzimanje je pokrenuto.');
      } else if (result === 'shared') {
        success('Sažetak je prosleđen izabranoj aplikaciji.');
      }
    } catch {
      setActionError('Sažetak nije podeljen. Pokušajte da ga preuzmete.');
    }
  };

  const copyMarkdown = async () => {
    setActionError('');
    try {
      await copyText(markdown());
      success('Sažetak je kopiran.');
    } catch {
      setActionError('Sažetak nije kopiran. Pokušajte da ga preuzmete.');
    }
  };

  const requestPersistentStorage = async () => {
    setActionError('');
    if (!navigator.storage?.persist) {
      setStorage({ status: 'unsupported' });
      return;
    }
    try {
      const granted = await navigator.storage.persist();
      await refreshStorage();
      success(
        granted
          ? 'Zaštita podataka je uključena.'
          : 'Pregledač nije uključio zaštitu. Redovno čuvajte rezervnu kopiju.',
      );
    } catch {
      setActionError('Zaštita podataka nije uključena. Pokušajte ponovo.');
    }
  };

  const lastBackup = backupAge(snapshot.settingsRecord.lastBackupAt);
  const storageTitle = {
    loading: 'Proveravam zaštitu…',
    persistent: 'Zaštita je uključena',
    'best-effort': 'Zaštita nije uključena',
    unsupported: 'Ne može da se proveri',
  }[storage.status];
  const storageExplanation = {
    loading: 'Ovo traje samo trenutak.',
    persistent:
      'Pregledač neće sam obrisati podatke kad ponestane mesta. Rezervna kopija vam i dalje treba ako izgubite uređaj.',
    'best-effort':
      'Ako na uređaju ponestane mesta, pregledač može sam da obriše podatke iz Mirne. Redovno čuvajte rezervnu kopiju.',
    unsupported:
      'Ovaj pregledač ne pokazuje da li su podaci zaštićeni. Redovno čuvajte rezervnu kopiju.',
  }[storage.status];
  const storageValue = (value?: number) => (value === undefined ? '—' : formatByteSize(value));

  const readImport = async (file?: File) => {
    if (!file) return;
    setImportError('');
    setPreview(null);
    setConfirmedCopy(null);
    try {
      const raw = await latestFile.read(file);
      if (raw !== undefined) setPreview(parseBackup(raw));
    } catch (caught) {
      setImportError(
        caught instanceof Error && !(caught instanceof ZodError)
          ? caught.message
          : 'Ovaj fajl nije ispravna rezervna kopija. Izaberite drugi fajl iz aplikacije Mirna.',
      );
    }
  };

  return (
    <SettingsLayout title="Rezervna kopija i podaci">
      <div className="grid max-w-2xl gap-8">
        {actionError ? (
          <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm text-danger">
            {actionError}
          </p>
        ) : null}

        <section>
          <h2 className="text-lg font-bold">Sačuvajte rezervnu kopiju</h2>
          <p className={`mt-1 text-sm font-semibold ${lastBackup ? '' : 'text-warning'}`}>
            {lastBackup
              ? `Poslednja kopija: ${lastBackup.label}.${lastBackup.days > 7 ? ' Vreme je za novu.' : ''}`
              : 'Još nemate rezervnu kopiju.'}
          </p>
          <p className="mt-1 text-sm leading-6 text-muted">
            To je jedan fajl sa svim podacima iz Mirne. Čuvajte ga i van ovog uređaja, da biste
            podatke mogli da vratite ako ga izgubite ili promenite.
          </p>
          <div className="mt-4 grid gap-2 sm:flex">
            <Button disabled={exporting} onClick={() => void fullBackup()}>
              <Download size={17} /> Preuzmi rezervnu kopiju
            </Button>
            {canShareBackup ? (
              <Button variant="outline" disabled={sharing} onClick={() => void fullBackup(true)}>
                <Share2 size={17} /> Podeli rezervnu kopiju
              </Button>
            ) : null}
          </div>
          <p className="mt-3 text-sm leading-6 text-muted">
            Fajl nije zaključan. Ko ga otvori, može da vidi vaše podatke.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-bold">Vratite rezervnu kopiju</h2>
          <p className="mt-1 text-sm leading-6 text-muted">
            Izaberite fajl koji ste ranije sačuvali. Ništa se ne menja dok ne potvrdite.
          </p>
          <input
            ref={inputRef}
            type="file"
            accept=".json,.txt,application/json,text/plain"
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              void readImport(file);
            }}
          />
          <Button
            className="mt-4 w-full sm:w-auto"
            variant="outline"
            onClick={() => inputRef.current?.click()}
          >
            <Upload size={17} /> Izaberi rezervnu kopiju
          </Button>
          {importError ? (
            <p role="alert" className="mt-3 rounded-xl bg-danger-soft p-3 text-sm text-danger">
              {importError}
            </p>
          ) : null}
          {preview ? (
            <div className="mt-5">
              <h3 className="font-bold">Kopija je ispravna</h3>
              <p className="mt-1 text-sm text-muted">Napravljena {copyDate(preview)}</p>
              <dl className="mt-3 divide-y border-y text-sm">
                {[
                  ['Računi', preview.counts.accounts],
                  ['Transakcije', preview.counts.transactions],
                  ['Obaveze', preview.counts.commitments],
                  ['Ciljevi', preview.counts.goals],
                  ['Dugovi', preview.counts.debts],
                  ['Događaji', preview.counts.plannedEvents],
                ].map(([label, count]) => (
                  <div key={label} className="flex justify-between gap-4 py-2.5">
                    <dt className="text-muted">{label}</dt>
                    <dd className="font-semibold">{count}</dd>
                  </div>
                ))}
              </dl>
              <Button
                className="mt-4 w-full sm:w-auto"
                variant="danger"
                onClick={() => setConfirmedCopy(preview)}
              >
                Zameni postojeće podatke
              </Button>
            </div>
          ) : null}
        </section>

        <section>
          <h2 className="mb-2 text-lg font-bold">Podaci za druge aplikacije</h2>
          <div className="divide-y border-y">
            <div className="flex items-center gap-3 py-4">
              <div className="min-w-0 flex-1">
                <h3 className="font-semibold">Transakcije u tabeli</h3>
                <p className="mt-0.5 text-sm leading-6 text-muted">
                  Fajl za Excel ili Google tabele (.csv).
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                aria-label="Preuzmi: Transakcije u tabeli"
                onClick={() => {
                  downloadText(
                    `finance-transactions-${new Date().toISOString().slice(0, 10)}.csv`,
                    createTransactionsCsv(snapshot),
                    'text/csv;charset=utf-8',
                  );
                  success('Preuzimanje transakcija je pokrenuto.');
                }}
              >
                <Download size={15} /> Preuzmi
              </Button>
            </div>
            <div className="py-4">
              <h3 className="font-semibold">Sažetak za ChatGPT</h3>
              <p className="mt-0.5 text-sm leading-6 text-muted">
                Tekst sa računima, planom, ciljevima, dugovima i prognozom. Ko ga dobije, može da ga
                pročita.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label="Podeli: Sažetak za ChatGPT"
                  onClick={() => void shareMarkdown()}
                >
                  <Share2 size={15} /> Podeli
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label="Kopiraj: Sažetak za ChatGPT"
                  onClick={() => void copyMarkdown()}
                >
                  <ClipboardCopy size={15} /> Kopiraj
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label="Preuzmi: Sažetak za ChatGPT"
                  onClick={() => {
                    downloadText(markdownFilename, markdown(), 'text/markdown;charset=utf-8');
                    success('Preuzimanje sažetka je pokrenuto.');
                  }}
                >
                  <Download size={15} /> Preuzmi
                </Button>
              </div>
            </div>
            <Link to="/more/ai-plan" className="finance-row">
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">AI pomoć za plan</span>
                <span className="mt-0.5 block text-sm leading-6 text-muted">
                  Prenesite u Mirnu plan koji ste dogovorili sa AI.
                </span>
              </span>
              <ChevronRight className="shrink-0 text-muted" size={18} />
            </Link>
          </div>
        </section>

        <section data-testid="storage-protection-card">
          <div data-testid="storage-protection-header">
            <h2 className="text-lg font-bold">Zaštita podataka na uređaju</h2>
            <div data-testid="storage-protection-copy">
              <p className="mt-1 text-sm font-semibold">{storageTitle}</p>
              <p className="mt-1 text-sm leading-6 text-muted">{storageExplanation}</p>
              {storage.usage === undefined ? null : (
                <p className="mt-1 text-sm text-muted">
                  Zauzeto{' '}
                  <strong className="font-semibold text-foreground">
                    {storageValue(storage.usage)}
                  </strong>{' '}
                  od dostupnih{' '}
                  <strong className="font-semibold text-foreground">
                    ~{storageValue(storage.quota)}
                  </strong>
                </p>
              )}
            </div>
          </div>
          {storage.status === 'best-effort' ? (
            <Button
              className="mt-4 w-full sm:w-auto"
              variant="outline"
              onClick={() => void requestPersistentStorage()}
              data-testid="storage-protection-action"
            >
              Uključi zaštitu
            </Button>
          ) : null}
        </section>

        <section>
          <h2 className="text-lg font-bold">Brisanje podataka</h2>
          {connected ? (
            <>
              <p className="mt-1 text-sm font-semibold">
                Brisanje nije dostupno dok je uređaj povezan
              </p>
              <p className="mt-1 text-sm leading-6 text-muted">
                I drugi uređaji bi dobili zahtev za brisanje. To može da zaustavi sinhronizaciju.
                {disconnectHere
                  ? ' Prvo isključite samo ovaj uređaj.'
                  : ' Da biste obrisali podatke samo ovde, izaberite „Isključi samo ovaj uređaj“ u odeljku „Sinhronizacija“, pa se vratite ovde.'}
              </p>
              {disconnectHere ? (
                <Button
                  className="mt-3 w-full sm:w-auto"
                  variant="outline"
                  onClick={() => setConfirmDisconnect(true)}
                >
                  <Unplug size={17} /> Isključi samo ovaj uređaj
                </Button>
              ) : (
                <Link
                  to="/more/sync"
                  className="mt-1 inline-flex min-h-11 items-center gap-1 text-sm font-bold text-accent"
                >
                  Sinhronizacija <ChevronRight size={16} />
                </Link>
              )}
            </>
          ) : connected === undefined ? (
            <p role="status" className="mt-1 text-sm text-muted">
              Proveravam sinhronizaciju…
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm leading-6 text-muted">
                Briše sve iz Mirne na ovom uređaju i počinjete ispočetka. Prvo sačuvajte rezervnu
                kopiju.
              </p>
              <Button
                className="mt-2 -ml-4 text-danger"
                variant="ghost"
                onClick={() => setConfirmReset(true)}
              >
                Obriši sve podatke
              </Button>
            </>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={Boolean(confirmedCopy)}
        onOpenChange={(open) => !open && setConfirmedCopy(null)}
        title="Zameniti sve postojeće podatke?"
        description={`${confirmedCopy ? `Kopija je napravljena ${copyDate(confirmedCopy)}. ` : ''}${
          connected
            ? 'Rezervna kopija će zameniti podatke na ovom uređaju. Izmene se prenose i na povezane uređaje.'
            : 'Rezervna kopija će zameniti sve podatke na ovom uređaju. Ako vraćanje ne uspe, ništa se ne menja.'
        }`}
        danger
        confirmLabel="Zameni podatke"
        onConfirm={async () => {
          if (!confirmedCopy) return;
          try {
            await replaceWithBackup(confirmedCopy);
            setPreview(null);
            setConfirmedCopy(null);
            success('Podaci su vraćeni iz rezervne kopije.');
          } catch (caught) {
            const where = disconnectHere ? 'na dnu ove strane' : 'u odeljku „Sinhronizacija“';
            setImportError(
              caught instanceof BackupLimitError
                ? `${caught.message} Isključivanje je ${where}.`
                : `Kopija nije vraćena. Postojeći podaci su ostali netaknuti.${
                    connected && disconnectHere
                      ? ' Prvo izaberite „Isključi samo ovaj uređaj“ na dnu ove strane, pa pokušajte ponovo.'
                      : ''
                  }`,
            );
            setConfirmedCopy(null);
          }
        }}
      />
      <ConfirmDialog
        open={confirmDisconnect && Boolean(connected)}
        onOpenChange={setConfirmDisconnect}
        title="Isključiti samo ovaj uređaj?"
        description="Finansijski podaci ostaju na ovom uređaju. Uklanja se samo podešavanje sinhronizacije. Izmene koje još nisu poslate ostaju samo ovde. Drugi uređaji se ne menjaju."
        danger
        confirmLabel="Isključi ovaj uređaj"
        onConfirm={async () => {
          try {
            sync?.services.clearSession();
            await (sync?.services.disableLocalDevice ?? disableSyncOnThisDevice)();
          } catch {
            throw new Error(
              'Uređaj nije isključen. Finansijski podaci nisu menjani. Pokušajte ponovo.',
            );
          }
          success('Sinhronizacija je isključena samo na ovom uređaju.');
          await sync?.refresh();
        }}
      />
      <ConfirmDialog
        open={confirmReset && connected === false}
        onOpenChange={setConfirmReset}
        title="Obrisati sve podatke sa ovog uređaja?"
        description="Obrisaće se računi, transakcije, planovi, ciljevi i podešavanja. Možete ih vratiti samo iz rezervne kopije."
        danger
        confirmLabel="Obriši sve"
        onConfirm={async () => {
          try {
            await resetLocalFinanceData();
            setConfirmReset(false);
          } catch {
            throw new Error('Podaci nisu obrisani. Proverite sinhronizaciju i pokušajte ponovo.');
          }
        }}
      />
    </SettingsLayout>
  );
};
