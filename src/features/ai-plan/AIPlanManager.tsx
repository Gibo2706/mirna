import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { FinanceSnapshot } from '@/domain/types';
import { SettingsLayout } from '@/components/SettingsLayout';
import { Button } from '@/components/ui/Button';
import { PatchWorkflow } from './PatchWorkflow';

type Mode = 'overview' | 'patch' | 'blueprint';

export const AIPlanManager = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const [mode, setMode] = useState<Mode>('overview');

  if (mode === 'patch') {
    return (
      <SettingsLayout title="Izmena plana">
        <PatchWorkflow snapshot={snapshot} onBack={() => setMode('overview')} />
      </SettingsLayout>
    );
  }

  if (mode === 'blueprint') {
    return (
      <SettingsLayout title="Uvoz novog plana">
        <div className="max-w-2xl">
          <h2 className="text-lg font-bold">Novi plan može samo u praznu Mirnu</h2>
          <p className="mt-1 text-sm leading-6 text-muted">
            Na ovom uređaju već imate podatke, pa bi se stavke udvostručile. Umesto toga izmenite
            postojeći plan. Vaše transakcije se pri tome ne menjaju.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Button onClick={() => setMode('patch')}>Izmeni postojeći plan</Button>
            <Button variant="ghost" onClick={() => setMode('overview')}>
              Nazad
            </Button>
          </div>
        </div>
      </SettingsLayout>
    );
  }

  return (
    <SettingsLayout
      title="AI pomoć za plan"
      description="Dogovorite plan u razgovoru sa AI (na primer ChatGPT), pa ga prenesite u Mirnu."
    >
      <div className="max-w-2xl">
        <div className="divide-y border-y">
          <button className="finance-row" onClick={() => setMode('patch')}>
            <span className="min-w-0 flex-1">
              <span className="block font-bold">Izmeni postojeći plan</span>
              <span className="mt-1 block text-sm leading-6 text-muted">
                Pregledate svaku izmenu pre nego što je sačuvate.
              </span>
            </span>
            <ChevronRight size={18} className="shrink-0 text-muted" />
          </button>
          <button className="finance-row" onClick={() => setMode('blueprint')}>
            <span className="min-w-0 flex-1">
              <span className="block font-bold">Uvezi novi plan</span>
              <span className="mt-1 block text-sm leading-6 text-muted">
                Samo ako u Mirnu još ništa niste uneli.
              </span>
            </span>
            <ChevronRight size={18} className="shrink-0 text-muted" />
          </button>
        </div>
        <p className="mt-5 text-sm leading-6 text-muted">
          Mirna ništa ne šalje AI servisima. Vi birate šta ćete kopirati ili podeliti.
        </p>
        <p className="mt-2 text-sm leading-6 text-muted">
          AI može da pogreši. Proverite iznose i da li vam savet zaista odgovara.
        </p>
      </div>
    </SettingsLayout>
  );
};
