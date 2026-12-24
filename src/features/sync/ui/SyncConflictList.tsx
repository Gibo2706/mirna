import { useEffect, useMemo, useState } from 'react';
import {
  ConflictChangedError,
  conflictFingerprint,
  SyncConflictRepository,
  type PendingConflictReview,
} from '@/db/sync/conflict-repository';
import type { ConflictResolutionSelection } from '@/db/sync/conflict-plan';
import type { SyncConflictRecord } from '@/db/sync/records';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { summarizeConflict, type ConflictSummary } from './conflict-summary';
import { InlineError } from './shared';

const Version = ({ label, lines }: { label: string; lines: readonly string[] }) => (
  <div className="min-w-0">
    <p className="text-xs font-bold text-muted">{label}</p>
    <ul className="mt-1 grid gap-1 text-sm leading-6">
      {lines.map((text, index) => (
        <li key={`${index}:${text}`} className="break-words">
          {text}
        </li>
      ))}
    </ul>
  </div>
);

const TechnicalDetails = ({ conflicts }: { conflicts: readonly SyncConflictRecord[] }) => (
  <details className="rounded-xl border bg-surface p-3 text-xs">
    <summary className="flex min-h-11 cursor-pointer items-center font-bold">
      Tehnički detalji
    </summary>
    <div className="mt-3 grid gap-3">
      {conflicts.map((conflict) => (
        <div key={conflict.id} className="min-w-0">
          <p className="font-bold">{conflict.entityType}</p>
          {[conflict.localCanonicalProposal, conflict.remoteCanonicalProposal].map(
            (proposal, index) => (
              <div key={index}>
                <p className="mt-2 text-muted">{index === 0 ? 'Ovaj uređaj' : 'Drugi uređaj'}</p>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-background p-2">
                  {proposal}
                </pre>
              </div>
            ),
          )}
        </div>
      ))}
    </div>
  </details>
);

export const SyncConflictList = ({
  conflicts,
  deviceLabel,
  onResolve,
}: {
  conflicts: readonly SyncConflictRecord[];
  deviceLabel: (deviceId: string) => string | undefined;
  /** `shown` identifies the exact records the person saw; see `conflictFingerprint`. */
  onResolve: (
    mutationGroupId: string,
    selection: ConflictResolutionSelection,
    shown: string,
  ) => Promise<void>;
}) => {
  const [review, setReview] = useState<PendingConflictReview>();
  const [failed, setFailed] = useState(false);
  const [choice, setChoice] = useState<{
    id: string;
    selection: ConflictResolutionSelection;
    summary: ConflictSummary;
    shown: string;
  }>();

  useEffect(() => {
    let current = true;
    new SyncConflictRepository().review(conflicts).then(
      (loaded) => {
        if (!current) return;
        setReview(loaded);
        setFailed(false);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [conflicts]);

  const items = useMemo(() => {
    try {
      return review?.groups.map((group) => ({
        group,
        summary: summarizeConflict(review, group),
        shown: conflictFingerprint(review, group),
      }));
    } catch {
      return null;
    }
  }, [review]);

  const confirm = async () => {
    if (!choice) return;
    // Background sync may have changed the records since they were shown. The same check
    // runs again with the write itself; this one also refreshes what the person sees.
    const repository = new SyncConflictRepository();
    const latest = await repository.review(await repository.pending(conflicts[0].vaultId));
    const group = latest.groups.find((item) => item.id === choice.id);
    if (!group || conflictFingerprint(latest, group) !== choice.shown) {
      setReview(latest);
      throw new ConflictChangedError();
    }
    await onResolve(choice.id, choice.selection, choice.shown);
  };

  if (failed || items === null) {
    return (
      <InlineError message="Razlike trenutno ne mogu da se prikažu. Podaci na ovom uređaju nisu menjani. Zatvorite ovaj ekran i pokušajte ponovo." />
    );
  }
  if (!items) return <p className="text-sm text-muted">Učitavam razlike…</p>;

  return (
    <>
      <ul className="divide-y">
        {items.map(({ group, summary, shown }) => {
          const device = group.deviceId ? deviceLabel(group.deviceId) : undefined;
          return (
            <li key={group.id} className="grid gap-3 py-4 first:pt-0 last:pb-0">
              <div>
                <h3 className="break-words text-sm font-bold">{summary.title}</h3>
                <p className="mt-1 text-sm leading-6 text-muted">{summary.cause}</p>
              </div>
              <Version label="Ovaj uređaj" lines={summary.local} />
              <Version label={device ?? 'Drugi uređaj'} lines={summary.remote} />
              {summary.remoteAvailable ? null : (
                <p className="text-sm leading-6 text-muted">
                  Izmena sa drugog uređaja ne može da se preuzme jer se ne slaže sa podacima na ovom
                  uređaju. Ako želite nju, otvorite Mirnu na drugom uređaju i tamo zadržite njegovu
                  verziju.
                </p>
              )}
              <div className="grid gap-2 sm:grid-cols-2">
                <Button
                  variant="secondary"
                  onClick={() => setChoice({ id: group.id, selection: 'local', summary, shown })}
                >
                  Zadrži sa ovog uređaja
                </Button>
                {summary.remoteAvailable ? (
                  <Button
                    variant="secondary"
                    onClick={() => setChoice({ id: group.id, selection: 'remote', summary, shown })}
                  >
                    Preuzmi sa drugog uređaja
                  </Button>
                ) : null}
              </div>
              <TechnicalDetails conflicts={group.conflicts} />
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={Boolean(choice)}
        onOpenChange={(open) => {
          if (!open) setChoice(undefined);
        }}
        title={
          choice?.selection === 'remote'
            ? `Preuzeti sa drugog uređaja: ${choice.summary.title}?`
            : `Zadržati sa ovog uređaja: ${choice?.summary.title ?? ''}?`
        }
        description={
          choice
            ? choice.selection === 'remote'
              ? `Ostaje: ${choice.summary.remote.join('; ')}. ${choice.summary.remoteEffect}`
              : `Ostaje: ${choice.summary.local.join('; ')}. ${choice.summary.localEffect}`
            : ''
        }
        confirmLabel={choice?.selection === 'remote' ? 'Preuzmi' : 'Zadrži'}
        danger={choice?.selection === 'remote'}
        onConfirm={confirm}
      />
    </>
  );
};
