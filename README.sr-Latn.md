# Mirna

[English](README.md) | Srpski

Mirna je veb aplikacija (PWA) za lične finansije koja pokazuje koliko još smete da potrošite ovog
meseca. Namenjena je ljudima koji sami planiraju i beleže svoj novac, najčešće na telefonu.

**[Isprobajte: mirna-finansije.vercel.app](https://mirna-finansije.vercel.app)** (interfejs je na
srpskom, latinicom; demo može da kasni za repozitorijumom dok se izdanje priprema)

[![CI](https://github.com/Gibo2706/mirna/actions/workflows/ci.yml/badge.svg)](https://github.com/Gibo2706/mirna/actions)
![Licenca: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-2f7d64?style=flat-square)

![Početni ekran Mirne sa iznosom bezbednim za trošenje pored prognoze po mesecima, sa izmišljenim podacima.](docs/assets/readme/mirna-hero.png)

Svi snimci ekrana prikazuju izmišljene podatke.

## Šta radi

- **Bezbedno za trošenje.** Polazi od novca na računima sa kojih se troši i oduzima ono što tek
  treba platiti ili izdvojiti: neplaćene stavke iz ranijih meseci, obaveze i budžete za ovaj mesec,
  događaje, uplate u štednju i rate dugova. Zaštićena štednja se ne računa kao raspoloživ novac.
- **Plan i ostvarenje.** Plan čine redovni prihodi, fiksne obaveze, promenljivi budžeti, dugovi,
  štednja i jednokratni događaji. Stanje računa menja samo zabeležena transakcija, a prenos između
  vaših računa nikada nije ni prihod ni trošak.
- **Gde je otišao novac.** Troškovi po kategorijama za mesec, u poređenju sa istim danima
  prethodnog meseca.
- **Pretraga i ponavljanje.** Unose nalazite po opisu, belešci, računu, kategoriji ili iznosu, sa
  kvačicama ili bez njih, uz filtere po tipu, računu, kategoriji i mesecu. Ručni unos možete
  ponoviti.
- **Ciljevi.** Rezervni fondovi i namenska štednja, svaki cilj na svom zaštićenom računu.
- **Prognoza.** Projekcija za dvanaest meseci na osnovu trenutnog stanja i sačuvanog plana, uz
  scenarije plate. Ne menja zabeleženu istoriju i nije finansijski savet.
- **Rad bez interneta.** Aplikacija se može instalirati, a lokalne funkcije rade i bez mreže posle
  prvog uspešnog učitavanja.
- **Rezervne kopije i izvoz.** JSON backup sa proverom i vraćanjem po principu sve ili ništa,
  podsetnik kada kopije nema ili je stara, CSV izvoz transakcija i čitljiv Markdown sažetak.

<p>
  <img src="docs/assets/readme/where-money-went-light.png" width="270" alt="Troškovi po kategorijama za mesec, u poređenju sa istim danima prethodnog meseca." />
  <img src="docs/assets/readme/history-light.png" width="270" alt="Istorija transakcija filtrirana na troškove ovog meseca, sa zbirom." />
  <img src="docs/assets/readme/goals-light.png" width="270" alt="Dva cilja štednje sa napretkom i uplatama za ovaj mesec." />
</p>

### Unos gotovog plana

**Blueprint** opisuje ceo plan za novu ili praznu instalaciju, a **Patch** predlaže ograničen skup
izmena postojećeg plana. Oba možete pripremiti uz AI asistenta po izboru: Mirna nema AI API niti
SDK nekog provajdera, a vi kontrolišete svako kopiranje, lepljenje, pregled i uvoz. Nijedan format
ne može da promeni postojeće stanje niti da doda transakcije. Detalji su u dokumentu
[AI Plan Bridge](docs/AI-PLAN-BRIDGE.md).

## Ograničenja

- Interfejs postoji samo na srpskom, latinicom.
- Iznosi su isključivo celi dinari (RSD).
- Nema povezivanja sa bankom; transakcije unosite sami.
- Šifrovana sinhronizacija nije prošla nezavisnu bezbednosnu proveru.

## Privatnost

Podaci se čuvaju u IndexedDB bazi vašeg pregledača. Nema korisničkog naloga, analitike ni veze sa
bankom. Mirna ne šifruje dodatno lokalne podatke, pa ko god ima pristup otključanom profilu
pregledača ili uređaju može moći da ih pročita.

Sinhronizacija između uređaja je opciona, bez naloga i šifrovana od kraja do kraja, a postoji samo
tamo gde je uključena pri postavljanju aplikacije. Pregledač šifruje snimke stanja i operacije pre
slanja. Servis čuva šifrat i operativne metapodatke; ne dobija glavni ključ trezora, koren za
oporavak, privatne ključeve uređaja niti čitljive finansijske podatke. Pri uključivanju, uparivanju
i oporavku koristi se Cloudflare Turnstile provera protiv botova. Sinhronizacija radi dok je
aplikacija otvorena (pri pokretanju, posle lokalnih izmena, po povratku mreže i po povratku u prvi
plan), a ne i kada je operativni sistem ugasi. Nije prošla nezavisnu bezbednosnu proveru, zato
čuvajte odvojen JSON backup i kod za oporavak. Detalji:
[arhitektura](docs/SYNC-ARCHITECTURE.md), [protokol](docs/SYNC-PROTOCOL.md),
[oporavak](docs/SYNC-RECOVERY.md) i [bezbednosni model sinhronizacije](docs/SYNC-SECURITY-MODEL.md).

> **Čuvajte odvojenu rezervnu kopiju.** Podatke iz pregledača mogu obrisati promena profila,
> čišćenje skladišta, postupci operativnog sistema ili uklanjanje PWA. JSON, CSV i Markdown izvozi
> nisu šifrovani i tako ih treba čuvati.

Pre unosa osetljivih podataka pročitajte [PRIVACY.md](PRIVACY.md) i
[bezbednosni model](docs/SECURITY-MODEL.md).

## Razvoj

Potrebni su Node 22 i npm lockfile iz repozitorijuma. Koriste se React 19, strogi TypeScript, Vite,
Tailwind CSS 4, Dexie/IndexedDB, Zod, Recharts, Workbox, Vitest i Playwright.

```bash
nvm use
npm ci
npm run dev
```

Provere:

```bash
npm run public:check
npm run public:history
npm run check
npm run test:coverage
npm run test:e2e
npm run sync:test:e2e
npm audit --audit-level=high
npm audit --omit=dev --audit-level=high
```

Snimci ekrana se ponovljivo prave iz zamrznutog skupa izmišljenih podataka komandom
`npm run docs:assets`.

## Projektna dokumentacija

- [Arhitektura](docs/ARCHITECTURE.md)
- [Finansijska pravila](docs/FINANCIAL-INVARIANTS.md), merodavna pravila o novcu
- [Bezbednosni model](docs/SECURITY-MODEL.md)
- [AI Plan Bridge](docs/AI-PLAN-BRIDGE.md)
- [Arhitektura šifrovane sinhronizacije](docs/SYNC-ARCHITECTURE.md)
- [Protokol šifrovane sinhronizacije](docs/SYNC-PROTOCOL.md)
- [Performanse šifrovane sinhronizacije](docs/SYNC-PERFORMANCE.md)
- [Privatnost](PRIVACY.md)
- [Spisak izmena](CHANGELOG.md)
- [Doprinosi](CONTRIBUTING.md)

## Doprinosi

Prijave problema, predlozi funkcija, rasprave o dizajnu i primeri za reprodukciju sa izmišljenim
podacima su dobrodošli. Sporazum sa saradnicima još nije na snazi, pa se spoljne izmene koda i
dokumentacije ne spajaju dok se uslovi doprinosa ne utvrde. Pročitajte
[CONTRIBUTING.md](CONTRIBUTING.md).

## Bezbednost

Ne objavljujte detalje o ranjivostima niti stvarne finansijske podatke. Pratite
[SECURITY.md](SECURITY.md) i koristite
[GitHub Security](https://github.com/Gibo2706/mirna/security) kada privatno prijavljivanje
ranjivosti bude omogućeno.

## Licenca

Mirna je licencirana isključivo pod
[GNU Affero General Public License verzijom 3](LICENSE) (`AGPL-3.0-only`). Komercijalna upotreba je
dozvoljena uz poštovanje licence. Komponente trećih strana ostaju pod sopstvenim uslovima;
pogledajte [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Autorska atribucija je u [COPYRIGHT](COPYRIGHT). Licenca izvornog koda ne daje dozvolu da se
izmenjena verzija predstavlja kao zvanično Mirna izdanje; pogledajte
[TRADEMARKS.md](TRADEMARKS.md).

## Autor

Mirna je nezavisan projekat otvorenog koda koji je napravio i održava
[Bogdan Marković](https://github.com/Gibo2706) ([Gibo2706](https://github.com/Gibo2706)).
