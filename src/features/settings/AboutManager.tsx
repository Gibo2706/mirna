import { ExternalLink } from 'lucide-react';
import { SettingsLayout } from '@/components/SettingsLayout';
import { APPLICATION_VERSION } from '@/lib/version';

const externalLinkProps = {
  target: '_blank',
  rel: 'noreferrer noopener',
} as const;

const facts = [
  [
    'Podaci ostaju kod vas',
    'Mirna čuva podatke na ovom uređaju. Ne traži nalog, ne prati vas i nije povezana sa bankom.',
  ],
  ['Radi i bez interneta', 'Posle prvog otvaranja internet vam treba samo za sinhronizaciju.'],
  ['Može da stoji među aplikacijama', 'Dodajte je na početni ekran telefona iz menija pregledača.'],
  [
    'Sinhronizacija je po vašem izboru',
    'Ako je uključite, server čuva šifrovanu kopiju podataka. Ne može da je pročita jer nema vaše ključeve.',
  ],
  [
    'Čuvajte rezervnu kopiju',
    'Potrebna vam je ako promenite telefon ili obrišete podatke pregledača. Ako koristite sinhronizaciju, sačuvajte i recovery kod.',
  ],
];

export const AboutManager = () => (
  <SettingsLayout title="O aplikaciji" description="Mirna vam pomaže da planirate svoj novac.">
    <div className="grid max-w-2xl gap-8">
      <section>
        <h2 className="mb-2 text-lg font-bold">Vaš novac ostaje vaš</h2>
        <dl className="divide-y border-y">
          {facts.map(([title, detail]) => (
            <div key={title} className="py-4">
              <dt className="font-semibold">{title}</dt>
              <dd className="mt-1 text-sm leading-6 text-muted">{detail}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section>
        <h2 className="text-lg font-bold">Otvoren izvorni kod</h2>
        <p className="mt-1 text-sm leading-6 text-muted">
          Svako može da pogleda kako je Mirna napravljena. Koristi se i menja pod licencom GNU
          Affero General Public License, isključivo verzija 3 (AGPL-3.0-only). Program se pruža bez
          garancije.
        </p>
        <dl className="mt-3 divide-y border-y text-sm">
          <div className="flex min-h-14 items-center justify-between gap-4">
            <dt className="text-muted">Verzija</dt>
            <dd className="font-semibold">Mirna {APPLICATION_VERSION}</dd>
          </div>
          <div className="flex min-h-14 items-center justify-between gap-4">
            <dt className="text-muted">Izvorni kod</dt>
            <dd>
              <a
                href="https://github.com/Gibo2706/mirna"
                {...externalLinkProps}
                className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-accent"
              >
                GitHub <ExternalLink size={14} aria-hidden="true" />
              </a>
            </dd>
          </div>
          <div className="flex min-h-14 items-center justify-between gap-4">
            <dt className="text-muted">Autor</dt>
            <dd>
              <a
                href="https://github.com/Gibo2706"
                {...externalLinkProps}
                className="inline-flex min-h-11 items-center font-semibold text-accent"
              >
                Bogdan Marković
              </a>
            </dd>
          </div>
        </dl>
      </section>
    </div>
  </SettingsLayout>
);
