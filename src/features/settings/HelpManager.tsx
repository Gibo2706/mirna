import { useState } from 'react';
import { PlayCircle } from 'lucide-react';
import { SettingsLayout } from '@/components/SettingsLayout';
import { Button } from '@/components/ui/Button';
import { Sheet } from '@/components/ui/Sheet';
import { ProductTour } from '@/features/onboarding/ProductTour';

const terms = [
  ['Planirano', 'Ono što očekujete da ćete dobiti ili potrošiti.'],
  ['Stvarno', 'Ono što ste zaista dobili ili potrošili.'],
  ['Prognoza', 'Kako će izgledati naredni meseci ako nastavite po planu.'],
];

export const HelpManager = () => {
  const [tourOpen, setTourOpen] = useState(false);
  return (
    <SettingsLayout title="Pomoć i vodič" description="Tri reči koje ćete često videti u Mirni.">
      <div className="max-w-2xl">
        <dl className="divide-y border-y">
          {terms.map(([term, meaning]) => (
            <div key={term} className="py-4">
              <dt className="font-bold">{term}</dt>
              <dd className="mt-1 text-sm leading-6 text-muted">{meaning}</dd>
            </div>
          ))}
        </dl>
        <Button className="mt-6 w-full sm:w-auto" onClick={() => setTourOpen(true)}>
          <PlayCircle size={18} /> Ponovi vodič
        </Button>
        <p className="mt-2 text-sm text-muted">Vodič ne menja vaše podatke.</p>
      </div>
      <Sheet open={tourOpen} onOpenChange={setTourOpen} title="Vodič kroz Mirnu">
        <ProductTour onComplete={() => setTourOpen(false)} />
      </Sheet>
    </SettingsLayout>
  );
};
