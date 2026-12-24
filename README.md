# Mirna

English | [Srpski](README.sr-Latn.md)

Mirna is a personal finance web app (PWA) that shows how much you can still spend this month,
for people who plan and record their own money, mostly on a phone.

**[Try it: mirna-finansije.vercel.app](https://mirna-finansije.vercel.app)** (interface in Serbian
Latin; the demo may trail the repository while a release is being prepared)

[![CI](https://github.com/Gibo2706/mirna/actions/workflows/ci.yml/badge.svg)](https://github.com/Gibo2706/mirna/actions)
![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-2f7d64?style=flat-square)

![The Mirna home screen with the safe-to-spend amount next to the month-by-month forecast, using synthetic data.](docs/assets/readme/mirna-hero.png)

All screenshots use synthetic data.

## What it does

- **Safe to spend.** Starts from the money in your spendable accounts and subtracts what is still
  to be paid or set aside: earlier unpaid items, this month's bills, budgets, events, savings
  contributions and debt installments. Protected savings are not counted as spendable.
- **Plan versus actual.** Recurring income, fixed commitments, variable budgets, debts, savings and
  one-off events form the plan. Only a recorded entry changes an account, and a transfer between
  your accounts is never income or expense.
- **Where the money went.** Expenses by category for the month, compared with the same days of the
  previous month.
- **Search and repeat.** Find entries by description, note, account, category or amount, with or
  without diacritics; filter by type, account, category and month; repeat a manual entry.
- **Goals.** Reserve and sinking-fund goals, each backed by its own protected account.
- **Forecast.** A twelve-month projection from current balances and the saved plan, with salary
  scenarios. It does not change recorded history and is not financial advice.
- **Offline.** Installable, and local features keep working after the first successful load.
- **Backups and export.** JSON backup with a validated, all-or-nothing restore, a reminder when the
  backup is missing or old, CSV export of transactions and a readable Markdown summary.

<p>
  <img src="docs/assets/readme/where-money-went-light.png" width="270" alt="Expenses by category for the month, compared with the same days of the previous month." />
  <img src="docs/assets/readme/history-light.png" width="270" alt="Transaction history filtered to this month's expenses, with a total." />
  <img src="docs/assets/readme/goals-light.png" width="270" alt="Two savings goals with their progress and this month's contributions." />
</p>

### Bringing in a plan

**Blueprint** describes a complete plan for a new or empty installation, and **Patch** proposes a
restricted set of changes to an existing one. You can prepare either with an AI assistant of your
choice: Mirna has no AI API or provider SDK, and you control every copy, paste, review and import.
Neither format can change existing balances or add transactions. See
[AI Plan Bridge](docs/AI-PLAN-BRIDGE.md).

## Limits

- The interface is in Serbian Latin only.
- Amounts are whole Serbian dinars (RSD) only.
- There is no bank connection; you record entries yourself.
- Encrypted sync has not had an independent security audit.

## Privacy

Records are stored in IndexedDB in your browser. There is no application account, analytics or bank
integration. Mirna does not add its own encryption to local data, so anyone with access to the
unlocked browser profile or device may be able to read it.

Sync between devices is optional, accountless and end-to-end encrypted, and exists only where a
deployment enables it. The browser encrypts finance snapshots and operations before sending them.
The service stores ciphertext and operational metadata; it does not receive the vault master key,
recovery root, device private keys or readable finance content. Setting up, pairing and recovering
use a Cloudflare Turnstile bot check. Sync runs while the app is open (on start, after local
changes, on reconnect and on return to the foreground), not after the operating system closes it.
It has not completed an independent security review, so keep a separate JSON backup and your
recovery code. Details: [architecture](docs/SYNC-ARCHITECTURE.md),
[protocol](docs/SYNC-PROTOCOL.md), [recovery](docs/SYNC-RECOVERY.md) and
[sync security model](docs/SYNC-SECURITY-MODEL.md).

> **Keep a separate backup.** Browser data can be cleared by profile changes, storage cleanup,
> operating-system actions or PWA removal. JSON, CSV and Markdown exports are plaintext and should
> be stored accordingly.

Read [PRIVACY.md](PRIVACY.md) and the [security model](docs/SECURITY-MODEL.md) before using Mirna
with sensitive information.

## Development

Node 22 and the committed npm lockfile. React 19, strict TypeScript, Vite, Tailwind CSS 4,
Dexie/IndexedDB, Zod, Recharts, Workbox, Vitest and Playwright.

```bash
nvm use
npm ci
npm run dev
```

Checks:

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

Screenshots are reproducible from a frozen synthetic fixture with `npm run docs:assets`.

## Project documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Financial invariants](docs/FINANCIAL-INVARIANTS.md), the authoritative money rules
- [Security model](docs/SECURITY-MODEL.md)
- [AI Plan Bridge](docs/AI-PLAN-BRIDGE.md)
- [Encrypted sync architecture](docs/SYNC-ARCHITECTURE.md)
- [Encrypted sync protocol](docs/SYNC-PROTOCOL.md)
- [Encrypted sync performance](docs/SYNC-PERFORMANCE.md)
- [Privacy](PRIVACY.md)
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)

## Contributing

Issues, feature ideas, design discussion and synthetic reproductions are welcome. No contributor
agreement is active yet, so external code and documentation changes are not merged until
contributor terms are finalized. Read [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Do not publish vulnerability details or real financial records. Follow [SECURITY.md](SECURITY.md)
and use [GitHub Security](https://github.com/Gibo2706/mirna/security) once private vulnerability
reporting is enabled.

## License

Mirna is licensed under the [GNU Affero General Public License version 3 only](LICENSE)
(`AGPL-3.0-only`). Commercial use is permitted subject to the license. Third-party components remain
under their own terms; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Copyright attribution is in [COPYRIGHT](COPYRIGHT). The source license does not grant permission to
present a modified build as an official Mirna release; see [TRADEMARKS.md](TRADEMARKS.md).

## Author

Mirna is an independent open-source project created and maintained by
[Bogdan Marković](https://github.com/Gibo2706) ([Gibo2706](https://github.com/Gibo2706)).
