# Changelog

All notable changes to Mirna are documented here.

## [2.5.0] - 2026-12-24

### Added

- "Gde je otišao novac" on the month page: expenses by category, compared with
  the same days of the previous month.
- Transaction search by description, note, account, category and amount,
  without needing diacritics, with filters for type, account, category and
  month, totals for the result and entries grouped by day.
- "Ponovi" to record a saved manual entry again, and "Vrati" to undo a deletion
  together with everything it changed.
- Withdrawing money from savings, paying a bill directly from savings and
  linking an already recorded expense to a bill.
- A reminder when a backup is missing or old, and backup sharing as a text file
  where the browser cannot share JSON.

### Changed

- Redesigned the phone layout of the home screen, lists and payment forms.
- Everyday words on the data, AI plan, event, account, settings and first-run
  screens: a backup is "rezervna kopija", a Blueprint "novi plan" and a Patch
  "izmena plana". File formats are unchanged.
- Sync questions say in plain words what each device recorded and what each
  answer does.
- Unpaid bills and events from earlier months now stay reserved, so the
  safe-to-spend amount and the forecast can be lower than before.
- A salary scenario amount is now the monthly total, split over the payouts that
  are still open.
- An event payment accepts the amount that was really paid.
- Used categories, linked goals and accounts with active plans are protected
  from changes that would break them.

### Fixed

- Moving a bill's due day no longer reopens months that were already paid.
- Received income no longer stays counted as expected.
- A weekly salary no longer multiplies a scenario amount.
- The event payment form keeps the chosen account and date.
- Quick Add no longer records to an archived account.
- Archived goals no longer report a shortfall.
- Resetting a synced device can no longer delete data on other devices, and a
  restore too large to sync is stopped before anything is written.
- Two devices that paid the same bill offline no longer stop syncing or record
  the bill twice; the app asks which payment to keep. Devices that are already
  stuck recover after the update.
- Changes made offline are sent soon after the network returns, and encrypted
  sync recovers more reliably when another device joins.
- A confirmation applies only to what it shows; if the record or the chosen
  backup file changes meanwhile, it closes with an explanation.
- Validation errors are readable sentences.

### Security

- Updated dependencies with known advisories.

## [2.4.1] - 2026-08-20

### Changed

- Polished the production E2EE sync experience and removed beta-only product presentation.
- Added validated pairing deep-link/QR autofill with immediate fragment cleanup and a visible
  mobile Add Device panel that still requires explicit approval.
- Replaced recovery-group transcription with an explicit saved-code acknowledgement while
  preserving the recovery format and cryptography.
- Added main-only automated deployment of the existing sync Worker after green quality and E2E
  jobs, including pending D1 migrations and exact-build post-deploy verification.
- Separated sync enablement, app environment and crawler protection so production sync remains
  indexable while beta deployments remain noindex.

## [2.4.0-beta.1] - Unreleased

### Added

- Added optional, accountless end-to-end encrypted sync behind an explicit
  feature flag, with local-first behavior preserved when disabled.
- Added recovery-code setup, authenticated two-device pairing with SAS,
  encrypted snapshot bootstrap, continuous encrypted operations and explicit
  conflict resolution.
- Added expiring device authorization, signed renewal, recovery-backed device
  revocation with a fresh vault-key epoch, and resumable encrypted cloud-vault
  deletion that retains local finance data.
- Added a Cloudflare Worker with strict protocol-v1 routes, D1 migrations,
  private R2 snapshot storage, bounded cleanup and local Worker/browser gates.
- Added D1-backed rolling/daily hard budgets, per-vault quotas, R2 object
  inventory, source-controlled caps and operator kill switches.
- Added dedicated beta Turnstile validation for anonymous vault, pairing and
  recovery initiation plus beta-only marking and crawler exclusion.
- Added a visible React-owned Managed Turnstile widget, explicit verification
  states and fresh-token retry.
- Added beta-only privacy-safe Support ID/Request ID diagnostics with a local
  200-event IndexedDB ring, strict 14-day D1 retention and bounded operator
  lookup.
- Added one app-level sync runtime so cold start, ordinary finance mutations,
  reconnect and stale foreground resume synchronize without visiting settings.
- Added coalesced/deferred scheduler wake-ups, hidden-page polling suspension,
  persistent service-limit pause handling and automatic paired-device download.
- Added local-only friendly device aliases and a consumer-oriented sync screen;
  protocol IDs and support diagnostics now stay behind technical details.

### Security

- Device private keys and local wrapping keys are non-extractable Web Crypto
  keys; access sessions remain memory-only and D1 stores token hashes.
- Snapshot and operation ciphertext is signed and bound to strict AAD, manifest
  and causal chains; unknown fields, versions and crypto suites fail closed.
- Ordinary JSON backups explicitly exclude sync state and secret material.
- Stable feature-off Vercel CSP no longer authorizes the staging Worker or
  challenge origin; beta retains an exact environment-gated allowlist.
- Fixed staging Siteverify failures caused by an undersized Worker timeout and
  a strict parser that did not accept Cloudflare's observed bounded `messages`
  response field.
- Stable production remains disabled. The dedicated beta target is isolated at
  `mirna-finansije-beta.vercel.app`; independent security review is pending.

## [2.3.2] - 2026-07-30

### Changed

- Completed the final public-source privacy cleanup with fully synthetic
  regression scenarios.
- Replaced private-era legacy goal IDs with generic goal-event-account
  migration inference.
- Polished public documentation in English with a Serbian Latin README.
- Adopted the canonical GNU AGPL version 3 text under `AGPL-3.0-only`.
- Added a proportional brand policy and third-party dependency notices.
- Added individual copyright attribution and canonical public-repository
  metadata.
- Rebuilt both READMEs as concise product pages with reproducible, synthetic
  real-UI screenshots and a GitHub social preview.
- Hardened repository, reachable-history, CI, and source-package checks.

### Security

- The production dependency audit reported no vulnerabilities at release time.
- Remaining audit findings were limited to development tooling; no breaking
  forced upgrade was applied.

## [2.3.1] - 2026-07-29

### Added

- Onboarding choice for income timing and first-goal purpose.
- Explicit unresolved Blueprint account balances using `null`.
- Safe Patch operation for a new goal with a linked zero-balance protected account.
- Public repository safety and source packaging scripts.
- CI, Dependabot, community templates and public architecture/security docs.

### Changed

- Regression fixtures and browser scenarios now use clearly synthetic data.
- README and public documentation are concise and public-safe.
- Repository, deployment and editor ignore policies are hardened.

### Security

- Upgraded to patched React Router 8.3.0 and brace-expansion 5.0.8.
- Blueprint import is blocked until every unknown account balance is resolved.
- General Patch account creation and all external balance injection remain forbidden.
- CI uses a read-only repository token and contains no deployment step.

## [2.3.0] - 2026-07-28

- Added generic onboarding, product tour, Blueprint v1 and Patch v1.
- Improved mobile financial-management layouts and PWA lifecycle UX.
