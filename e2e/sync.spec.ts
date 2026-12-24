import {
  devices,
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
  type Response,
} from '@playwright/test';
import {
  createSyntheticFinanceFixtureData,
  defaultSyntheticFinanceFixtureInput,
} from '../src/tests/fixtures/syntheticFinanceFixture';
import { SYNC_CRYPTO_SUITE, SYNC_PROTOCOL_VERSION } from '../src/domain/sync/constants';
import { assertSyncWorkerAvailable, attachSyncWorkerDiagnostics } from './sync-worker-diagnostics';

const ENABLED_APP_ORIGIN = 'http://localhost:4173';
const DISABLED_APP_ORIGIN = 'http://localhost:4174';
const SYNC_API_ORIGIN = 'http://localhost:8787';
const DATABASE_NAME = 'mirna-finance';
const SYNC_VAULT_RECORD_ID = 'active-sync-vault';
const PLAINTEXT_SENTINEL = 'MIRNA_E2E_PLAINTEXT_SENTINEL_7F4B6A';
const PHONE_DEVICE_NAME = 'Sintetički telefon';
const DESKTOP_DEVICE_NAME = 'Sintetički računar';
const RECOVERED_DEVICE_NAME = 'Sintetički oporavljeni uređaj';
const LOCAL_DEVICE_ALIAS_SENTINEL = 'LOKALNI-ALIAS-NE-SALJI';

interface LocalSyncSecurityView {
  readonly vaultId: string;
  readonly deviceId: string;
  readonly displayName: string;
  readonly manifestVersion: number;
  readonly manifestDeviceCount: number;
  readonly keyEpoch: number;
  readonly signingPrivateKeyExtractable: boolean;
  readonly agreementPrivateKeyExtractable: boolean;
  readonly localWrappingKeyExtractable: boolean;
  readonly encryptedVaultKey: string;
  readonly lastSnapshotRevision: number;
  readonly lastSnapshotId: string | null;
  readonly firstUploadConsent: string;
  readonly syncBlockReason?: string;
  readonly pendingLocalOperationCount: number;
  readonly pendingConflictCount: number;
}

type D1Row = Readonly<Record<string, unknown>>;

const sqlLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`;

const localD1 = async (request: APIRequestContext, command: string): Promise<readonly D1Row[]> => {
  if (!/^\s*SELECT\b/iu.test(command) || command.includes(';')) {
    throw new Error('Local D1 inspection must be read-only.');
  }
  const response = await request.post(`${SYNC_API_ORIGIN}/__e2e/query`, {
    data: { sql: command },
  });
  if (!response.ok()) throw new Error(`Lokalna D1 provera nije uspela: HTTP ${response.status()}.`);
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new Error('Local D1 result is invalid.');
  return rows.filter(
    (row): row is D1Row => typeof row === 'object' && row !== null && !Array.isArray(row),
  );
};

const requestBodies: string[] = [];
const unexpectedSyncResponses: string[] = [];

const captureSyncRequestBodies = (context: BrowserContext): void => {
  context.on('request', (request) => {
    if (!request.url().startsWith(`${SYNC_API_ORIGIN}/`)) return;
    const body = request.postData();
    if (body !== null) requestBodies.push(body);
  });
  context.on('response', (response) => {
    if (!response.url().startsWith(`${SYNC_API_ORIGIN}/`) || response.status() < 400) return;
    const request = response.request();
    unexpectedSyncResponses.push(
      `${request.method()} ${new URL(response.url()).pathname} ${response.status()}`,
    );
  });
};

const restoreNetwork = async (context: BrowserContext, page: Page): Promise<void> => {
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => navigator.onLine), { timeout: 10_000 }).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
};

const dismissOfflineReady = async (page: Page): Promise<void> => {
  const button = page.getByRole('button', { name: 'U redu' });
  if (await button.isVisible().catch(() => false)) await button.click();
};

const expectSyncActive = async (page: Page): Promise<void> => {
  await expect(
    page.getByRole('heading', {
      name: /^(?:Sinhronizacija je uključena|Nema promena na čekanju)$/u,
    }),
  ).toBeVisible();
};

const expectPairedBootstrap = async (page: Page): Promise<void> => {
  await expect(
    page.getByRole('heading', {
      name: /^(?:Povezano — preuzimanje počinje automatski|Preuzimam vaše podatke…|Nema promena na čekanju)$/u,
    }),
  ).toBeVisible();
};

const seedSyntheticPlan = async (page: Page): Promise<void> => {
  await page.goto(`${ENABLED_APP_ORIGIN}/`);
  await expect(
    page.getByRole('heading', { name: /Koliko vam ostaje do kraja meseca/ }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Nastavi' }).click();
  await page.getByRole('button', { name: /Razumem/ }).click();
  await page.getByRole('button', { name: /Vrati iz rezervne kopije/ }).click();

  const data = createSyntheticFinanceFixtureData(defaultSyntheticFinanceFixtureInput(new Date()));
  data.accounts[0] = { ...data.accounts[0], name: PLAINTEXT_SENTINEL };
  const backup = JSON.stringify({
    schemaVersion: 3,
    exportedAt: new Date().toISOString(),
    application: { name: 'Mirna', version: '2.4.1', currency: 'RSD' },
    data,
  });
  await page.locator('input[type="file"]').setInputFiles({
    name: 'synthetic-sync-e2e.json',
    mimeType: 'application/json',
    buffer: Buffer.from(backup),
  });
  await expect(page.getByRole('heading', { name: 'Kopija je ispravna' })).toBeVisible();
  await page.getByRole('button', { name: 'Vrati podatke' }).click();
  await expect(page.getByLabel('Glavna navigacija')).toBeVisible();
  await dismissOfflineReady(page);
};

const readRecoveryCode = async (page: Page): Promise<string> => {
  const code = (await page.getByTestId('sync-recovery-code').textContent())?.trim() ?? '';
  expect(code.startsWith('MR1-'), 'Recovery prezentacija mora imati v1 prefiks.').toBe(true);
  return code;
};

const acknowledgeRecoverySaved = async (page: Page): Promise<void> => {
  await expect(page.locator('[data-testid^="sync-recovery-confirmation-"]')).toHaveCount(0);
  const acknowledgement = page.getByTestId('sync-recovery-saved');
  await expect(acknowledgement).toBeVisible();
  await acknowledgement.check();
};

const assertNoPageOverflow = async (page: Page, label: string): Promise<void> => {
  const layout = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }));
  expect(
    layout.documentWidth <= layout.viewportWidth + 1,
    `${label} ne sme da pravi horizontalni overflow na ${layout.viewportWidth}px.`,
  ).toBe(true);
};

const assertSyncWidths = async (
  page: Page,
  label: string,
  visibleTestId?: string,
): Promise<void> => {
  for (const width of [320, 360, 390, 412, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await assertNoPageOverflow(page, `${label} (${width}px)`);
    if (visibleTestId) {
      const element = page.getByTestId(visibleTestId);
      await expect(element).toBeVisible();
      const dimensions = await element.evaluate((node) => ({
        clientWidth: node.clientWidth,
        scrollWidth: node.scrollWidth,
      }));
      expect(
        dimensions.scrollWidth <= dimensions.clientWidth + 1,
        `${label} mora bezbedno da prelomi sadržaj na ${width}px.`,
      ).toBe(true);
    }
  }
};

const readLocalSyncSecurityView = async (page: Page): Promise<LocalSyncSecurityView> =>
  page.evaluate(
    ({ databaseName, vaultRecordId }) =>
      new Promise<LocalSyncSecurityView>((resolvePromise, reject) => {
        const open = indexedDB.open(databaseName);
        open.onerror = () => reject(new Error('Lokalna baza nije otvorena.'));
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction([
            'syncVault',
            'syncDevice',
            'syncKeys',
            'syncMetadata',
            'syncOutbox',
            'syncConflicts',
          ]);
          const vaultRequest = transaction.objectStore('syncVault').get(vaultRecordId);
          const deviceRequest = transaction.objectStore('syncDevice').get('local-sync-device');
          const keysRequest = transaction.objectStore('syncKeys').getAll();
          const metadataRequest = transaction.objectStore('syncMetadata').get('sync-metadata');
          const outboxRequest = transaction.objectStore('syncOutbox').count();
          const conflictsRequest = transaction.objectStore('syncConflicts').getAll();
          transaction.onerror = () => reject(new Error('Lokalni sync zapisi nisu pročitani.'));
          transaction.oncomplete = () => {
            database.close();
            const vault = vaultRequest.result as {
              vaultId: string;
              keyEpoch: number;
              manifest: { manifestVersion: number; devices: unknown[] };
            };
            const device = deviceRequest.result as {
              deviceId: string;
              displayName: string;
              signingPrivateKey: CryptoKey;
              agreementPrivateKey: CryptoKey;
              localWrappingKey: CryptoKey;
            };
            const key = (
              keysRequest.result as Array<{ encryptedKey: unknown; vaultId: string }>
            ).find((candidate) => candidate.vaultId === vault.vaultId);
            const metadata = metadataRequest.result as {
              lastSnapshotRevision: number;
              lastSnapshotId: string | null;
              firstUploadConsent: string;
              syncBlockReason?: string;
            };
            if (!vault || !device || !key || !metadata) {
              reject(new Error('Lokalni sync setup nije potpun.'));
              return;
            }
            resolvePromise({
              vaultId: vault.vaultId,
              deviceId: device.deviceId,
              displayName: device.displayName,
              manifestVersion: vault.manifest.manifestVersion,
              manifestDeviceCount: vault.manifest.devices.length,
              keyEpoch: vault.keyEpoch,
              signingPrivateKeyExtractable: device.signingPrivateKey.extractable,
              agreementPrivateKeyExtractable: device.agreementPrivateKey.extractable,
              localWrappingKeyExtractable: device.localWrappingKey.extractable,
              encryptedVaultKey: JSON.stringify(key.encryptedKey),
              lastSnapshotRevision: metadata.lastSnapshotRevision,
              lastSnapshotId: metadata.lastSnapshotId,
              firstUploadConsent: metadata.firstUploadConsent,
              syncBlockReason: metadata.syncBlockReason,
              pendingLocalOperationCount: outboxRequest.result,
              pendingConflictCount: (
                conflictsRequest.result as Array<{ resolutionState?: string }>
              ).filter((conflict) => conflict.resolutionState === 'pending').length,
            });
          };
        };
      }),
    { databaseName: DATABASE_NAME, vaultRecordId: SYNC_VAULT_RECORD_ID },
  );

const hasAccountName = async (page: Page, name: string): Promise<boolean> =>
  page.evaluate(
    ({ databaseName, expectedName }) =>
      new Promise<boolean>((resolvePromise, reject) => {
        const open = indexedDB.open(databaseName);
        open.onerror = () => reject(new Error('Lokalna baza nije otvorena.'));
        open.onsuccess = () => {
          const database = open.result;
          const request = database.transaction('accounts').objectStore('accounts').getAll();
          request.onerror = () => reject(new Error('Računi nisu pročitani.'));
          request.onsuccess = () => {
            database.close();
            resolvePromise(
              (request.result as Array<{ name?: string }>).some(
                (account) => account.name === expectedName,
              ),
            );
          };
        };
      }),
    { databaseName: DATABASE_NAME, expectedName: name },
  );

interface LocalPairingFinalizationView {
  readonly pendingCount: number;
  readonly activeVaultCount: number;
  readonly requestId?: string;
  readonly vaultId?: string;
  readonly deviceId?: string;
}

const readLocalPairingFinalizationView = (page: Page): Promise<LocalPairingFinalizationView> =>
  page.evaluate(
    ({ databaseName, vaultRecordId }) =>
      new Promise<LocalPairingFinalizationView>((resolvePromise, reject) => {
        const open = indexedDB.open(databaseName);
        open.onerror = () => reject(new Error('Lokalna baza nije otvorena.'));
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction(['syncPairingFinalizations', 'syncVault']);
          const pendingRequest = transaction.objectStore('syncPairingFinalizations').getAll();
          const activeVaultRequest = transaction.objectStore('syncVault').count(vaultRecordId);
          transaction.onerror = () =>
            reject(new Error('Lokalni pairing checkpoint nije pročitan.'));
          transaction.oncomplete = () => {
            database.close();
            const pending = (
              pendingRequest.result as Array<{
                requestId: string;
                vaultId: string;
                deviceId: string;
              }>
            )[0];
            resolvePromise({
              pendingCount: pendingRequest.result.length,
              activeVaultCount: activeVaultRequest.result,
              requestId: pending?.requestId,
              vaultId: pending?.vaultId,
              deviceId: pending?.deviceId,
            });
          };
        };
      }),
    { databaseName: DATABASE_NAME, vaultRecordId: SYNC_VAULT_RECORD_ID },
  );

interface LocalFinanceMergeView {
  readonly transactions: readonly { readonly description: string; readonly notes?: string }[];
  readonly budgets: readonly { readonly name: string; readonly defaultAmount: number }[];
}

const readLocalFinanceMergeView = (page: Page): Promise<LocalFinanceMergeView> =>
  page.evaluate(
    (databaseName) =>
      new Promise<LocalFinanceMergeView>((resolvePromise, reject) => {
        const open = indexedDB.open(databaseName);
        open.onerror = () => reject(new Error('Lokalna baza nije otvorena.'));
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction(['transactions', 'variableBudgets']);
          const transactions = transaction.objectStore('transactions').getAll();
          const budgets = transaction.objectStore('variableBudgets').getAll();
          transaction.onerror = () => reject(new Error('Finansijski zapisi nisu pročitani.'));
          transaction.oncomplete = () => {
            database.close();
            resolvePromise({
              transactions: transactions.result as LocalFinanceMergeView['transactions'],
              budgets: budgets.result as LocalFinanceMergeView['budgets'],
            });
          };
        };
      }),
    DATABASE_NAME,
  );

const addPresetExpense = async (
  page: Page,
  presetName: string,
  formattedAmount: string,
): Promise<void> => {
  if (new URL(page.url()).pathname !== '/') await page.goto(`${ENABLED_APP_ORIGIN}/`);
  await dismissOfflineReady(page);
  await page.getByRole('button', { name: 'Dodaj transakciju' }).click();
  await page
    .getByRole('button', { name: new RegExp(`${presetName}.*${formattedAmount}`, 'i') })
    .click();
  await page.getByRole('button', { name: new RegExp(`Sačuvaj ${formattedAmount}`, 'i') }).click();
  const confirmation = page.getByRole('button', { name: 'Potvrdi i sačuvaj' });
  if (await confirmation.isVisible().catch(() => false)) await confirmation.click();
  await expect(page.getByText('Transakcija je sačuvana.')).toBeVisible();
};

const addCustomExpense = async (page: Page, description: string, amount: number): Promise<void> => {
  if (new URL(page.url()).pathname !== '/') await page.goto(`${ENABLED_APP_ORIGIN}/`);
  await dismissOfflineReady(page);
  await page.getByRole('button', { name: 'Dodaj transakciju' }).click();
  await page.getByRole('button', { name: /Drugo.*Unesite iznos/i }).click();
  await page.getByLabel('Iznos (ceo broj RSD)').fill(String(amount));
  await page.getByLabel('Kategorija').selectOption({ index: 1 });
  await page.getByLabel('Opis').fill(description);
  await page.getByRole('button', { name: `Sačuvaj ${amount} RSD` }).click();
  await page.getByRole('button', { name: 'Potvrdi i sačuvaj' }).click();
  await expect(page.getByText('Transakcija je sačuvana.')).toBeVisible();
};

const transactionCount = async (page: Page, description: string): Promise<number> => {
  const finance = await readLocalFinanceMergeView(page);
  return finance.transactions.filter((transaction) => transaction.description === description)
    .length;
};

const editTransactionNote = async (
  page: Page,
  description: string,
  note: string,
): Promise<void> => {
  if (new URL(page.url()).pathname !== '/more/transactions') {
    await page.goto(`${ENABLED_APP_ORIGIN}/more/transactions`);
  }
  await page.getByRole('button', { name: `Detalji ${description}` }).click();
  await page.getByLabel('Beleška').fill(note);
  await page.getByRole('button', { name: 'Sačuvaj izmene' }).click();
  await expect(page.getByText('Transakcija je izmenjena.')).toBeVisible();
};

const editBudgetAmount = async (page: Page, name: string, amount: string): Promise<void> => {
  if (new URL(page.url()).pathname !== '/more/budgets') {
    await page.goto(`${ENABLED_APP_ORIGIN}/more/budgets`);
  }
  await page.getByRole('button', { name: `Detalji budžeta ${name}` }).click();
  await page.getByRole('button', { name: 'Izmeni', exact: true }).click();
  await page.getByLabel('Podrazumevani mesečni iznos').fill(amount);
  await page.getByRole('button', { name: 'Sačuvaj budžet' }).click();
  await expect(page.getByText('Budžet je sačuvan.')).toBeVisible();
};

const synchronizeSuccessfully = async (page: Page): Promise<void> => {
  await page.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  const button = page.getByRole('button', { name: 'Sinhronizuj sada' });
  await expect(button).toBeVisible();
  const localState = await readLocalSyncSecurityView(page);
  await expect(
    button,
    `Ručni sync mora biti dozvoljen; lokalni blok: ${localState.syncBlockReason ?? 'nema'}.`,
  ).toBeEnabled();
  const syncResponses: Response[] = [];
  const captureResponse = (response: Response): void => {
    if (response.url().startsWith(`${SYNC_API_ORIGIN}/`)) syncResponses.push(response);
  };
  page.on('response', captureResponse);
  await button.click();
  await expect(button).toBeDisabled();
  await expect(button).toBeEnabled();
  page.off('response', captureResponse);
  const failures = await Promise.all(
    syncResponses
      .filter((response) => response.status() >= 400)
      .map(async (response) => {
        const body = (await response.json().catch((): undefined => undefined)) as
          { error?: { code?: string } } | undefined;
        return {
          method: response.request().method(),
          path: new URL(response.url()).pathname,
          status: response.status(),
          code: body?.error?.code,
        };
      }),
  );
  expect(
    failures.filter(
      (failure) =>
        !(
          failure.method === 'PUT' &&
          failure.path.startsWith('/v1/snapshots/') &&
          failure.status === 409 &&
          failure.code === 'SNAPSHOT_ACK_PENDING'
        ),
    ),
  ).toEqual([]);
  expect(await readLocalSyncSecurityView(page)).toMatchObject({
    pendingLocalOperationCount: 0,
    pendingConflictCount: 0,
    syncBlockReason: undefined,
  });
};

const synchronizeUntilConflict = async (page: Page): Promise<void> => {
  await page.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  const button = page.getByRole('button', { name: 'Sinhronizuj sada' });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByRole('button', { name: 'Zadrži sa ovog uređaja' }).first()).toBeVisible();
  await expect(button).toBeEnabled();
  expect((await readLocalSyncSecurityView(page)).syncBlockReason).toBeUndefined();
};

const expectSyncRejected = async (page: Page): Promise<void> => {
  await page.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  const rejected = page.waitForResponse(
    (response) => response.url().startsWith(`${SYNC_API_ORIGIN}/`) && response.status() >= 400,
  );
  const button = page.getByRole('button', { name: 'Sinhronizuj sada' });
  await button.click();
  expect((await rejected).status()).toBeGreaterThanOrEqual(400);
  await expect(page.getByRole('alert').last()).toContainText(
    'Ovlašćenje ovog uređaja je isteklo ili je opozvano.',
  );
  await expect(button).toBeEnabled();
};

const alterChecksum = (code: string): string =>
  `${code.slice(0, -1)}${code.endsWith('0') ? '1' : '0'}`;

const startPairingRequest = async (page: Page, deviceName: string): Promise<string> => {
  await page.goto(`${ENABLED_APP_ORIGIN}/`);
  await page.getByRole('link', { name: 'Poveži uređaj ili obnovi podatke' }).click();
  await expect(page.getByRole('heading', { name: 'Sinhronizacija' })).toBeVisible();
  await page.getByRole('button', { name: 'Poveži ovaj uređaj' }).click();
  await page.getByLabel('Naziv ovog uređaja').fill(deviceName);
  await page.getByRole('button', { name: 'Napravi zahtev za povezivanje' }).click();
  const pairingCode = (await page.getByTestId('sync-pairing-code').textContent())?.trim() ?? '';
  expect(pairingCode.startsWith('MIRNA-P1-'), 'Ručni pairing kod mora biti protokol v1.').toBe(
    true,
  );
  await expect(page.getByTestId('sync-pairing-qr')).toBeVisible();
  const qrSource = await page.getByTestId('sync-pairing-qr').getAttribute('src');
  expect(qrSource?.startsWith('data:image/png'), 'QR mora nastati lokalno kao data URL.').toBe(
    true,
  );
  return pairingCode;
};

const fillPairingCode = async (page: Page, pairingCode: string): Promise<void> => {
  const codeInput = page.getByLabel('QR sadržaj ili ručni kod');
  if (!(await codeInput.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'Dodaj uređaj' }).click();
  }
  await codeInput.fill(pairingCode);
};

const inspectPairingOnExistingDevice = async (page: Page, pairingCode: string): Promise<string> => {
  await fillPairingCode(page, pairingCode);
  await page.getByRole('button', { name: 'Proveri zahtev lokalno i na serveru' }).click();
  await expect(page.getByTestId('sync-existing-device-sas')).toBeVisible();
  await page.getByLabel('Naziv na ovom uređaju').fill(LOCAL_DEVICE_ALIAS_SENTINEL);
  return (await page.getByTestId('sync-existing-device-sas').textContent())?.trim() ?? '';
};

const openPairingDeepLinkOnExistingDevice = async (
  page: Page,
  pairingCode: string,
): Promise<string> => {
  const fragment = new URLSearchParams({
    protocol: String(SYNC_PROTOCOL_VERSION),
    suite: SYNC_CRYPTO_SUITE,
    pair: pairingCode,
  });
  await page.goto(`${ENABLED_APP_ORIGIN}/more/sync#${fragment}`);
  await expect(page.getByTestId('sync-add-device-panel')).toBeVisible();
  await expect(page.getByLabel('QR sadržaj ili ručni kod')).toHaveValue(pairingCode);
  await expect.poll(() => new URL(page.url()).hash).toBe('');
  await assertNoPageOverflow(page, 'QR deep-link Add Device panel');
  await page.getByRole('button', { name: 'Proveri zahtev lokalno i na serveru' }).click();
  await expect(page.getByTestId('sync-existing-device-sas')).toBeVisible();
  await page.getByLabel('Naziv na ovom uređaju').fill(LOCAL_DEVICE_ALIAS_SENTINEL);
  return (await page.getByTestId('sync-existing-device-sas').textContent())?.trim() ?? '';
};

const waitForNewDeviceSas = async (page: Page): Promise<string> => {
  const poll = page.getByRole('button', { name: 'Proveri odgovor' });
  if (await poll.isVisible().catch(() => false)) await poll.click();
  await expect(page.getByTestId('sync-new-device-sas')).toBeVisible();
  return (await page.getByTestId('sync-new-device-sas').textContent())?.trim() ?? '';
};

const enableAndPairTwoDevices = async (
  phone: Page,
  desktop: Page,
): Promise<{
  readonly recoveryCode: string;
  readonly phone: LocalSyncSecurityView;
  readonly desktop: LocalSyncSecurityView;
}> => {
  const pairingCode = await startPairingRequest(desktop, DESKTOP_DEVICE_NAME);
  await assertSyncWidths(desktop, 'QR i ručni pairing kod', 'sync-pairing-code');
  await seedSyntheticPlan(phone);
  await phone.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  await phone.getByRole('button', { name: 'Uključi na prvom uređaju' }).click();
  await expect(phone.getByText('Pregledač je prošao lokalnu proveru.')).toBeVisible();
  await phone.getByLabel('Naziv ovog uređaja').fill(PHONE_DEVICE_NAME);
  await phone.getByRole('button', { name: 'Napravi recovery kod' }).click();
  const recoveryCode = await readRecoveryCode(phone);
  await assertSyncWidths(phone, 'Recovery kod i eksplicitne akcije', 'sync-recovery-code');
  await expect(phone.getByRole('button', { name: 'Kopiraj recovery kod' })).toBeVisible();
  await acknowledgeRecoverySaved(phone);
  await phone.getByRole('button', { name: 'Potvrdi da je kod sačuvan' }).click();
  await phone.getByRole('button', { name: 'Pripremi sinhronizaciju' }).click();
  await phone
    .getByRole('button', { name: /Saglasan sam — pošalji prve šifrovane podatke/i })
    .click();
  await expect
    .poll(async () => (await readLocalSyncSecurityView(phone)).lastSnapshotRevision)
    .toBe(1);

  const existingSas = await inspectPairingOnExistingDevice(phone, pairingCode);
  await phone.getByRole('button', { name: 'Nastavi povezivanje' }).click();
  expect(await waitForNewDeviceSas(desktop)).toBe(existingSas);
  await desktop.getByRole('button', { name: 'Poklapaju se — poveži' }).click();
  await expectPairedBootstrap(desktop);
  await expect
    .poll(async () => (await readLocalSyncSecurityView(desktop)).lastSnapshotRevision)
    .toBe(1);
  await expect.poll(() => hasAccountName(desktop, PLAINTEXT_SENTINEL)).toBe(true);

  return {
    recoveryCode,
    phone: await readLocalSyncSecurityView(phone),
    desktop: await readLocalSyncSecurityView(desktop),
  };
};

const expectPrivateMaterialAbsent = (
  haystack: string,
  forbiddenValues: readonly string[],
): void => {
  for (const forbidden of forbiddenValues) {
    expect(
      haystack.includes(forbidden),
      'Server saobraćaj i D1 ne smeju sadržati recovery/VMK/finance plaintext.',
    ).toBe(false);
  }
};

test.beforeEach(async ({ request }, testInfo) => {
  requestBodies.length = 0;
  unexpectedSyncResponses.length = 0;
  if (!testInfo.title.startsWith('disabled build')) await assertSyncWorkerAvailable(request);
});

test.afterEach(async ({ request }, testInfo) => {
  if (!testInfo.title.startsWith('disabled build')) {
    // Capture after every test to expose shared-state contamination at its source,
    // including a server dying just after otherwise successful UI assertions.
    await attachSyncWorkerDiagnostics(testInfo);
    if (testInfo.status === testInfo.expectedStatus) {
      await assertSyncWorkerAvailable(request);
    }
  }
});

test('Turnstile activation UI fits 320-430 px and rerenders at the supported breakpoint', async ({
  browser,
}) => {
  const context = await browser.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 320, height: 800 },
    serviceWorkers: 'block',
    timezoneId: 'Europe/Belgrade',
  });
  await context.route('https://challenges.cloudflare.com/turnstile/v0/api.js**', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `(() => {
        const widgets = new Map();
        let sequence = 0;
        window.turnstile = {
          render(container, options) {
            const id = 'fake-turnstile-' + (++sequence);
            const widget = document.createElement('div');
            widget.dataset.fakeTurnstile = id;
            widget.style.width = options.size === 'flexible' ? '100%' : '150px';
            widget.style.height = options.size === 'flexible' ? '65px' : '140px';
            widget.textContent = 'Test Turnstile ' + options.size;
            container.append(widget);
            widgets.set(id, widget);
            window.__mirnaTestTurnstileSize = options.size;
            return id;
          },
          execute() {},
          remove(id) {
            widgets.get(id)?.remove();
            widgets.delete(id);
          }
        };
      })();`,
    }),
  );
  const page = await context.newPage();
  await seedSyntheticPlan(page);
  await page.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  await page.getByRole('button', { name: 'Uključi na prvom uređaju' }).click();
  await expect(page.getByText('Pregledač je prošao lokalnu proveru.')).toBeVisible();
  await page.getByRole('button', { name: 'Napravi recovery kod' }).click();
  const recoveryCode = await readRecoveryCode(page);
  await acknowledgeRecoverySaved(page);
  await page.getByRole('button', { name: 'Potvrdi da je kod sačuvan' }).click();
  await page.getByRole('button', { name: 'Pripremi sinhronizaciju' }).click();
  const mount = page.getByTestId('sync-turnstile-widget');
  await expect(mount.locator('[data-fake-turnstile]')).toBeVisible();

  for (const width of [320, 360, 390, 412, 430]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as Window & { __mirnaTestTurnstileSize?: string }).__mirnaTestTurnstileSize,
        ),
      )
      .toBe(width <= 360 ? 'compact' : 'flexible');
    await assertNoPageOverflow(page, `Turnstile aktivacija (${width}px)`);
    const bounds = await mount.evaluate((node) => ({
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
      childWidth: node.firstElementChild?.getBoundingClientRect().width ?? 0,
    }));
    expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth + 1);
    expect(bounds.childWidth).toBeLessThanOrEqual(bounds.clientWidth + 1);
  }

  expect(await readRecoveryCode(page)).toBe(recoveryCode);
  await context.close();
});

test('activation preserves the prepared setup and creates one vault after an accounting retry', async ({
  browser,
  request,
}) => {
  const context = await browser.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 360, height: 800 },
    serviceWorkers: 'block',
    timezoneId: 'Europe/Belgrade',
  });
  captureSyncRequestBodies(context);

  const failedRequestId = '386f51bc-bdc3-4da9-a952-5cc878f1a340';
  let vaultCreateAttempts = 0;
  await context.route(`${SYNC_API_ORIGIN}/v1/vaults`, async (route) => {
    vaultCreateAttempts += 1;
    if (vaultCreateAttempts > 1) {
      await route.continue();
      return;
    }

    await route.fulfill({
      status: 503,
      contentType: 'application/json; charset=utf-8',
      headers: {
        'Access-Control-Allow-Origin': ENABLED_APP_ORIGIN,
        'Access-Control-Expose-Headers': 'X-Mirna-Protocol-Version, X-Request-Id',
        'Cache-Control': 'no-store',
        'X-Mirna-Protocol-Version': '1',
        'X-Request-Id': failedRequestId,
      },
      body: JSON.stringify({
        protocolVersion: 1,
        error: {
          code: 'USAGE_ACCOUNTING_UNAVAILABLE',
          message: 'Accounting is unavailable.',
          requestId: failedRequestId,
          accounting: {
            category: 'USAGE_ACCOUNTING_UNAVAILABLE',
            reason: 'USAGE_RESERVATION_UNDERESTIMATED',
            phase: 'route-reservation',
            route: 'vault-create',
            businessCommitted: false,
            serviceFlagsChanged: false,
            workerBuild: 'abcdef1',
          },
        },
      }),
    });
  });

  const page = await context.newPage();
  await seedSyntheticPlan(page);
  await page.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  await page.getByRole('button', { name: 'Uključi na prvom uređaju' }).click();
  await expect(page.getByText('Pregledač je prošao lokalnu proveru.')).toBeVisible();
  await page.getByLabel('Naziv ovog uređaja').fill('Accounting retry telefon');
  await page.getByRole('button', { name: 'Napravi recovery kod' }).click();
  const recoveryCode = await readRecoveryCode(page);
  await acknowledgeRecoverySaved(page);
  await page.getByRole('button', { name: 'Potvrdi da je kod sačuvan' }).click();
  await page.getByRole('button', { name: 'Pripremi sinhronizaciju' }).click();

  const accountingError = page.getByTestId('sync-activation-accounting-error');
  await expect(accountingError).toContainText('USAGE_RESERVATION_UNDERESTIMATED');
  await expect(accountingError).toContainText('route-reservation');
  await expect(accountingError).toContainText('vault-create');
  await expect(accountingError).toContainText(failedRequestId);
  await expect(page.getByTestId('sync-recovery-code')).toHaveText(recoveryCode);
  expect(Number((await localD1(request, 'SELECT COUNT(*) AS count FROM vaults'))[0]?.count)).toBe(
    0,
  );

  await page.getByRole('button', { name: 'Pokušaj ponovo' }).click();
  await expectSyncActive(page);
  expect(vaultCreateAttempts).toBe(2);
  expect(Number((await localD1(request, 'SELECT COUNT(*) AS count FROM vaults'))[0]?.count)).toBe(
    1,
  );
  expect((await readLocalSyncSecurityView(page)).displayName).toBe('Accounting retry telefon');

  await context.close();
});

test('pairing finalization survives response loss and reload without duplicate authorization', async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);

  const desktopContext = await browser.newContext({
    ...devices['Desktop Chrome'],
    serviceWorkers: 'allow',
    timezoneId: 'Europe/Belgrade',
  });
  const phoneContext = await browser.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'allow',
    timezoneId: 'Europe/Belgrade',
  });
  captureSyncRequestBodies(desktopContext);
  captureSyncRequestBodies(phoneContext);
  const desktop = await desktopContext.newPage();
  const phone = await phoneContext.newPage();

  try {
    const pairingCode = await startPairingRequest(desktop, 'Računar sa prekinutim odgovorom');
    await seedSyntheticPlan(phone);
    await phone.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
    await phone.getByRole('button', { name: 'Uključi na prvom uređaju' }).click();
    await expect(phone.getByText('Pregledač je prošao lokalnu proveru.')).toBeVisible();
    await phone.getByLabel('Naziv ovog uređaja').fill('Telefon za izgubljeni odgovor');
    await phone.getByRole('button', { name: 'Napravi recovery kod' }).click();
    await acknowledgeRecoverySaved(phone);
    await phone.getByRole('button', { name: 'Potvrdi da je kod sačuvan' }).click();
    await phone.getByRole('button', { name: 'Pripremi sinhronizaciju' }).click();
    await phone
      .getByRole('button', { name: /Saglasan sam — pošalji prve šifrovane podatke/i })
      .click();
    await expect
      .poll(async () => (await readLocalSyncSecurityView(phone)).lastSnapshotRevision)
      .toBe(1);
    const phoneLocal = await readLocalSyncSecurityView(phone);

    const existingSas = await inspectPairingOnExistingDevice(phone, pairingCode);
    await phone.getByRole('button', { name: 'Nastavi povezivanje' }).click();
    expect(await waitForNewDeviceSas(desktop)).toBe(existingSas);

    let finalizeAttempts = 0;
    await desktop.route(/\/v1\/pairings\/[A-Za-z0-9_-]{22}\/finalize$/u, async (route) => {
      finalizeAttempts += 1;
      if (finalizeAttempts > 1) {
        await route.continue();
        return;
      }
      const committedResponse = await route.fetch();
      expect([200, 201]).toContain(committedResponse.status());
      await route.abort('connectionreset');
    });

    await desktop.getByRole('button', { name: 'Poklapaju se — poveži' }).click();
    await expect(desktop.getByRole('alert').last()).toBeVisible();
    await expect
      .poll(() => readLocalPairingFinalizationView(desktop))
      .toMatchObject({ pendingCount: 1, activeVaultCount: 0 });
    const pending = await readLocalPairingFinalizationView(desktop);
    expect(pending.requestId).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(pending.vaultId).toBe(phoneLocal.vaultId);
    expect(pending.deviceId).toMatch(/^[A-Za-z0-9_-]{22}$/u);

    const committedServerState = (
      await localD1(
        request,
        `
      SELECT
        (SELECT COUNT(*) FROM pairing_requests
          WHERE pairing_request_id = ${sqlLiteral(pending.requestId ?? '')}
            AND status = 'finalized') AS finalized_pairings,
        (SELECT COUNT(*) FROM devices
          WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)}
            AND device_id = ${sqlLiteral(pending.deviceId ?? '')}
            AND status = 'active') AS active_devices,
        (SELECT COUNT(*) FROM device_grants
          WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)}
            AND device_id = ${sqlLiteral(pending.deviceId ?? '')}
            AND revoked_at IS NULL) AS active_grants
    `,
      )
    )[0];
    expect(committedServerState).toEqual({
      finalized_pairings: 1,
      active_devices: 1,
      active_grants: 1,
    });

    await desktop.reload();
    const resume = desktop.getByRole('button', { name: 'Dovrši započeto povezivanje' });
    await expect(resume).toBeVisible();
    await resume.click();
    await expectSyncActive(desktop);
    expect(finalizeAttempts).toBe(2);
    expect(await readLocalPairingFinalizationView(desktop)).toMatchObject({
      pendingCount: 0,
      activeVaultCount: 1,
    });
    const desktopLocal = await readLocalSyncSecurityView(desktop);
    expect(desktopLocal.vaultId).toBe(phoneLocal.vaultId);
    expect(desktopLocal.deviceId).toBe(pending.deviceId);
    expect(desktopLocal.signingPrivateKeyExtractable).toBe(false);
    expect(desktopLocal.agreementPrivateKeyExtractable).toBe(false);
    expect(desktopLocal.localWrappingKeyExtractable).toBe(false);

    const retriedServerState = (
      await localD1(
        request,
        `
      SELECT
        (SELECT COUNT(*) FROM pairing_requests
          WHERE pairing_request_id = ${sqlLiteral(pending.requestId ?? '')}
            AND status = 'finalized') AS finalized_pairings,
        (SELECT COUNT(*) FROM devices
          WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)}
            AND device_id = ${sqlLiteral(pending.deviceId ?? '')}
            AND status = 'active') AS active_devices,
        (SELECT COUNT(*) FROM device_grants
          WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)}
            AND device_id = ${sqlLiteral(pending.deviceId ?? '')}
            AND revoked_at IS NULL) AS active_grants
    `,
      )
    )[0];
    expect(retriedServerState).toEqual(committedServerState);
  } finally {
    await Promise.all([desktopContext.close(), phoneContext.close()]);
  }
});

test('Phase 1-2: two isolated devices sync ciphertext, pair, reject unsafe paths, and recover', async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);

  const desktopContext = await browser.newContext({
    ...devices['Desktop Chrome'],
    serviceWorkers: 'allow',
    timezoneId: 'Europe/Belgrade',
  });
  const phoneContext = await browser.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'allow',
    timezoneId: 'Europe/Belgrade',
  });
  captureSyncRequestBodies(desktopContext);
  captureSyncRequestBodies(phoneContext);
  const desktop = await desktopContext.newPage();
  const phone = await phoneContext.newPage();

  const pairingCode = await startPairingRequest(desktop, DESKTOP_DEVICE_NAME);
  await expect(desktop.getByTestId('sync-pairing-code')).toBeVisible();

  await seedSyntheticPlan(phone);
  await phone.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  await phone.getByRole('button', { name: 'Uključi na prvom uređaju' }).click();
  await expect(phone.getByText('Pregledač je prošao lokalnu proveru.')).toBeVisible();
  await phone.getByLabel('Naziv ovog uređaja').fill(PHONE_DEVICE_NAME);
  await phone.getByRole('button', { name: 'Napravi recovery kod' }).click();
  const firstRecoveryCode = await readRecoveryCode(phone);
  await assertNoPageOverflow(phone, 'Prikaz recovery koda');
  const acknowledgeInitialCode = phone.getByRole('button', {
    name: 'Potvrdi da je kod sačuvan',
  });
  await expect(acknowledgeInitialCode).toBeDisabled();
  await acknowledgeRecoverySaved(phone);
  await expect(acknowledgeInitialCode).toBeEnabled();
  await acknowledgeInitialCode.click();
  const activateSync = phone.getByRole('button', {
    name: 'Pripremi sinhronizaciju',
  });
  await expect(activateSync).toBeVisible();
  await activateSync.click();
  await expectSyncActive(phone);
  await phone
    .getByRole('button', { name: /Saglasan sam — pošalji prve šifrovane podatke/i })
    .click();
  await expect
    .poll(async () => (await readLocalSyncSecurityView(phone)).lastSnapshotRevision)
    .toBe(1);
  expect(
    unexpectedSyncResponses.filter((entry) => entry !== 'GET /v1/snapshots/current 404'),
  ).toEqual([]);

  const phoneLocal = await readLocalSyncSecurityView(phone);
  expect(phoneLocal.displayName).toBe(PHONE_DEVICE_NAME);
  expect(phoneLocal.signingPrivateKeyExtractable).toBe(false);
  expect(phoneLocal.agreementPrivateKeyExtractable).toBe(false);
  expect(phoneLocal.localWrappingKeyExtractable).toBe(false);
  expect(phoneLocal.encryptedVaultKey.includes('vaultMasterKey')).toBe(false);
  expect(phoneLocal.lastSnapshotRevision).toBe(1);
  expect(phoneLocal.lastSnapshotId).toMatch(/^[A-Za-z0-9_-]{22}$/u);
  expect(phoneLocal.firstUploadConsent).toBe('accepted');

  await fillPairingCode(phone, alterChecksum(pairingCode));
  await phone.getByRole('button', { name: 'Proveri zahtev lokalno i na serveru' }).click();
  await expect(phone.getByRole('alert').last()).toBeVisible();

  const existingSas = await openPairingDeepLinkOnExistingDevice(phone, pairingCode);
  expect(existingSas).toMatch(/^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/u);
  await phone.getByRole('button', { name: 'Nastavi povezivanje' }).click();
  const newDeviceSas = await waitForNewDeviceSas(desktop);
  expect(newDeviceSas).toBe(existingSas);
  await desktop.getByRole('button', { name: 'Poklapaju se — poveži' }).click();
  await expectPairedBootstrap(desktop);
  await expect
    .poll(async () => (await readLocalSyncSecurityView(desktop)).lastSnapshotRevision)
    .toBe(1);
  await expect.poll(() => hasAccountName(desktop, PLAINTEXT_SENTINEL)).toBe(true);

  const desktopLocal = await readLocalSyncSecurityView(desktop);
  expect(desktopLocal.vaultId).toBe(phoneLocal.vaultId);
  expect(desktopLocal.displayName).toBe(DESKTOP_DEVICE_NAME);
  expect(desktopLocal.manifestVersion).toBe(2);
  expect(desktopLocal.manifestDeviceCount).toBe(2);
  expect(desktopLocal.signingPrivateKeyExtractable).toBe(false);
  expect(desktopLocal.agreementPrivateKeyExtractable).toBe(false);
  expect(desktopLocal.localWrappingKeyExtractable).toBe(false);
  const desktopAfterDownload = await readLocalSyncSecurityView(desktop);
  expect(desktopAfterDownload.lastSnapshotRevision).toBe(1);
  expect(desktopAfterDownload.lastSnapshotId).toBe(phoneLocal.lastSnapshotId);

  await fillPairingCode(phone, pairingCode);
  await phone.getByRole('button', { name: 'Proveri zahtev lokalno i na serveru' }).click();
  await expect(phone.getByRole('alert').last()).toBeVisible();

  const mismatchContext = await browser.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 360, height: 800 },
    serviceWorkers: 'allow',
    timezoneId: 'Europe/Belgrade',
  });
  captureSyncRequestBodies(mismatchContext);
  const mismatchDevice = await mismatchContext.newPage();
  const mismatchCode = await startPairingRequest(mismatchDevice, 'Sintetički SAS mismatch');
  await assertNoPageOverflow(mismatchDevice, 'Prikaz pairing koda');
  const mismatchExistingSas = await inspectPairingOnExistingDevice(desktop, mismatchCode);
  await desktop.getByRole('button', { name: 'Nastavi povezivanje' }).click();
  const mismatchNewSas = await waitForNewDeviceSas(mismatchDevice);
  expect(mismatchNewSas).toBe(mismatchExistingSas);
  await mismatchDevice.getByRole('button', { name: 'Ne poklapaju se — otkaži' }).click();
  await expect(
    mismatchDevice.getByRole('button', { name: 'Napravi zahtev za povezivanje' }),
  ).toBeVisible();
  const cancelledPairings = await localD1(
    request,
    `SELECT COUNT(*) AS count FROM pairing_requests WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)} AND status = 'cancelled'`,
  );
  expect(Number(cancelledPairings[0]?.count)).toBeGreaterThanOrEqual(1);

  const expiringContext = await browser.newContext({
    ...devices['Desktop Chrome'],
    serviceWorkers: 'allow',
    timezoneId: 'Europe/Belgrade',
  });
  captureSyncRequestBodies(expiringContext);
  const expiringDevice = await expiringContext.newPage();
  const expiringCode = await startPairingRequest(expiringDevice, 'Sintetički istekli uređaj');
  const newestPending = await localD1(
    request,
    "SELECT pairing_request_id FROM pairing_requests WHERE status = 'pending' ORDER BY rowid DESC LIMIT 1",
  );
  const expiringRequestIdValue = newestPending[0]?.pairing_request_id;
  if (typeof expiringRequestIdValue !== 'string') {
    throw new Error('Lokalni pairing red nema očekivani nečitljivi ID.');
  }
  const expiringRequestId = expiringRequestIdValue;
  expect(expiringRequestId).toMatch(/^[A-Za-z0-9_-]{22}$/u);
  expect(
    (
      await request.post(`${SYNC_API_ORIGIN}/__e2e/expire-pairing`, {
        data: { pairingRequestId: expiringRequestId },
      })
    ).status(),
  ).toBe(204);
  await expiringDevice.waitForTimeout(1_100);
  await fillPairingCode(desktop, expiringCode);
  await desktop.getByRole('button', { name: 'Proveri zahtev lokalno i na serveru' }).click();
  await expect(desktop.getByRole('alert').last()).toBeVisible();

  const pairedDeviceCounts = await localD1(
    request,
    `SELECT status, COUNT(*) AS count FROM devices WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)} GROUP BY status ORDER BY status`,
  );
  expect(
    Number(pairedDeviceCounts.find((row) => row.status === 'active')?.count),
    'Tačno dva uređaja moraju biti aktivna pre recovery-ja.',
  ).toBe(2);
  const committedSnapshots = await localD1(
    request,
    `SELECT COUNT(*) AS count FROM snapshots WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)} AND state = 'committed'`,
  );
  expect(Number(committedSnapshots[0]?.count)).toBe(1);

  await Promise.all([
    phoneContext.close(),
    desktopContext.close(),
    mismatchContext.close(),
    expiringContext.close(),
  ]);

  const recoveryContext = await browser.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'allow',
    timezoneId: 'Europe/Belgrade',
  });
  captureSyncRequestBodies(recoveryContext);
  const recoveryPage = await recoveryContext.newPage();
  await recoveryPage.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  await recoveryPage.getByRole('button', { name: 'Izgubljeni su svi uređaji' }).click();
  await recoveryPage.getByLabel('Naziv ovog uređaja').fill(RECOVERED_DEVICE_NAME);
  await recoveryPage.getByLabel('Postojeći recovery kod').fill(firstRecoveryCode);
  const prepareRecovery = recoveryPage.getByRole('button', {
    name: 'Proveri kod i pripremi oporavak',
  });
  await prepareRecovery.click();
  if (
    !(await recoveryPage
      .getByTestId('sync-recovery-code')
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true)
      .catch(() => false))
  ) {
    await expect(recoveryPage.getByRole('alert').last()).toContainText(
      /servis trenutno ne može pouzdano da izmeri potrošnju/iu,
    );
    await prepareRecovery.click();
  }
  const rotatedRecoveryCode = await readRecoveryCode(recoveryPage);
  expect(rotatedRecoveryCode).not.toBe(firstRecoveryCode);
  await assertNoPageOverflow(recoveryPage, 'Prikaz rotiranog recovery koda');
  const finishRecovery = recoveryPage.getByRole('button', {
    name: 'Potvrdi novi kod i završi oporavak',
  });
  await expect(finishRecovery).toBeDisabled();
  await acknowledgeRecoverySaved(recoveryPage);
  await expect(finishRecovery).toBeEnabled();
  await finishRecovery.click();
  await expectSyncActive(recoveryPage);

  const recoveredLocal = await readLocalSyncSecurityView(recoveryPage);
  expect(recoveredLocal.vaultId).toBe(phoneLocal.vaultId);
  expect(recoveredLocal.displayName).toBe(RECOVERED_DEVICE_NAME);
  expect(recoveredLocal.manifestVersion).toBe(3);
  expect(recoveredLocal.manifestDeviceCount).toBe(1);
  expect(recoveredLocal.signingPrivateKeyExtractable).toBe(false);
  expect(recoveredLocal.agreementPrivateKeyExtractable).toBe(false);
  expect(recoveredLocal.localWrappingKeyExtractable).toBe(false);

  const recoveredDeviceCounts = await localD1(
    request,
    `SELECT status, COUNT(*) AS count FROM devices WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)} GROUP BY status ORDER BY status`,
  );
  expect(Number(recoveredDeviceCounts.find((row) => row.status === 'active')?.count)).toBe(1);
  expect(Number(recoveredDeviceCounts.find((row) => row.status === 'revoked')?.count)).toBe(2);

  const recoverySnapshots = await localD1(
    request,
    `SELECT key_epoch, revision, state FROM snapshots WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)} ORDER BY key_epoch, revision`,
  );
  expect(recoverySnapshots).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key_epoch: 1, state: 'superseded' }),
      expect.objectContaining({ key_epoch: 2, revision: 1, state: 'committed' }),
    ]),
  );

  const storedCiphertextRows = await localD1(
    request,
    `
    SELECT 'manifest' AS source, canonical_manifest AS payload
      FROM vault_manifests WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)}
    UNION ALL
    SELECT 'recovery', canonical_recovery_envelope
      FROM recovery_records WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)}
    UNION ALL
    SELECT 'pairing-envelope', canonical_envelope
      FROM pairing_envelopes WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)}
    UNION ALL
    SELECT 'pairing-manifest', candidate_manifest
      FROM pairing_envelopes WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)}
    UNION ALL
    SELECT 'snapshot-envelope', canonical_envelope
      FROM snapshots WHERE vault_id = ${sqlLiteral(phoneLocal.vaultId)}
  `,
  );
  const serverText = `${requestBodies.join('\n')}\n${JSON.stringify(storedCiphertextRows)}`;
  expectPrivateMaterialAbsent(serverText, [
    PLAINTEXT_SENTINEL,
    PHONE_DEVICE_NAME,
    DESKTOP_DEVICE_NAME,
    RECOVERED_DEVICE_NAME,
    LOCAL_DEVICE_ALIAS_SENTINEL,
    firstRecoveryCode,
    firstRecoveryCode.replaceAll('-', ''),
    rotatedRecoveryCode,
    rotatedRecoveryCode.replaceAll('-', ''),
    '"vaultMasterKey"',
    '"recoveryRoot"',
    '"recoverySigningPrivateKeyPkcs8"',
  ]);

  const reusedContext = await browser.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 360, height: 800 },
    serviceWorkers: 'allow',
    timezoneId: 'Europe/Belgrade',
  });
  captureSyncRequestBodies(reusedContext);
  const reusedPage = await reusedContext.newPage();
  await reusedPage.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  await reusedPage.getByRole('button', { name: 'Izgubljeni su svi uređaji' }).click();
  await reusedPage.getByLabel('Naziv ovog uređaja').fill('Sintetički reused recovery');
  await reusedPage.getByLabel('Postojeći recovery kod').fill(firstRecoveryCode);
  await reusedPage.getByRole('button', { name: 'Proveri kod i pripremi oporavak' }).click();
  await expect(reusedPage.getByRole('alert').last()).toBeVisible();

  requestBodies.length = 0;
  await Promise.all([recoveryContext.close(), reusedContext.close()]);
});

test('Phase 3: two devices merge operations, resolve conflicts, renew, rotate, revoke and delete cloud state', async ({
  browser,
  request,
}, testInfo) => {
  test.setTimeout(420_000);
  const performanceTimingsMs: Record<string, number> = {};
  const phoneContext = await browser.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'allow',
    timezoneId: 'Europe/Belgrade',
  });
  const desktopContext = await browser.newContext({
    ...devices['Desktop Chrome'],
    serviceWorkers: 'allow',
    timezoneId: 'Europe/Belgrade',
  });
  captureSyncRequestBodies(phoneContext);
  captureSyncRequestBodies(desktopContext);
  const phone = await phoneContext.newPage();
  const desktop = await desktopContext.newPage();
  let performanceStartedAt = performance.now();
  const initial = await enableAndPairTwoDevices(phone, desktop);
  performanceTimingsMs.initialUploadAndPairing = Math.round(
    performance.now() - performanceStartedAt,
  );
  expect(initial.phone.keyEpoch).toBe(1);
  expect(initial.desktop.keyEpoch).toBe(1);

  // The runtime must move ordinary finance mutations in both directions without opening
  // sync settings or using its manual action. A reload represents an installed PWA cold start.
  await Promise.all([phone.goto(`${ENABLED_APP_ORIGIN}/`), desktop.goto(`${ENABLED_APP_ORIGIN}/`)]);
  await addCustomExpense(phone, 'AUTO-SYNC-FROM-A', 111);
  await expect
    .poll(async () => (await readLocalSyncSecurityView(phone)).pendingLocalOperationCount, {
      timeout: 45_000,
    })
    .toBe(0);
  await desktop.reload();
  await expect.poll(() => transactionCount(desktop, 'AUTO-SYNC-FROM-A')).toBe(1);

  await addCustomExpense(desktop, 'AUTO-SYNC-FROM-B', 222);
  await expect
    .poll(async () => (await readLocalSyncSecurityView(desktop)).pendingLocalOperationCount, {
      timeout: 45_000,
    })
    .toBe(0);
  await phone.reload();
  await expect.poll(() => transactionCount(phone, 'AUTO-SYNC-FROM-B')).toBe(1);
  expect(await transactionCount(phone, 'AUTO-SYNC-FROM-A')).toBe(1);
  expect(await transactionCount(desktop, 'AUTO-SYNC-FROM-B')).toBe(1);

  await phone.goto(`${ENABLED_APP_ORIGIN}/`);
  // Automatic sync intentionally sleeps in hidden tabs. The other device may
  // own focus after its reload, so foreground the device under test.
  await phone.bringToFront();
  await expect.poll(() => phone.evaluate(() => document.visibilityState)).toBe('visible');
  await phoneContext.setOffline(true);
  await addPresetExpense(phone, 'Kafa', '360 RSD');
  await expect
    .poll(async () => (await readLocalSyncSecurityView(phone)).pendingLocalOperationCount)
    .toBe(1);
  await restoreNetwork(phoneContext, phone);
  performanceStartedAt = performance.now();
  await expect
    .poll(async () => (await readLocalSyncSecurityView(phone)).pendingLocalOperationCount, {
      timeout: 45_000,
    })
    .toBe(0);
  performanceTimingsMs.incrementalOperationUpload = Math.round(
    performance.now() - performanceStartedAt,
  );
  await desktop.reload();
  await expect
    .poll(async () =>
      (await readLocalFinanceMergeView(desktop)).transactions.some(
        (transaction) => transaction.description === 'Kafa',
      ),
    )
    .toBe(true);

  await desktop.goto(`${ENABLED_APP_ORIGIN}/more/budgets`);
  await phone.goto(`${ENABLED_APP_ORIGIN}/`);
  await Promise.all([desktopContext.setOffline(true), phoneContext.setOffline(true)]);
  await editBudgetAmount(desktop, 'Hrana', '32123');
  await addPresetExpense(phone, 'Apoteka', '1.350 RSD');
  await expect
    .poll(async () => ({
      desktop: (await readLocalSyncSecurityView(desktop)).pendingLocalOperationCount,
      phone: (await readLocalSyncSecurityView(phone)).pendingLocalOperationCount,
    }))
    .toEqual({ desktop: 1, phone: 1 });
  performanceStartedAt = performance.now();
  await phoneContext.setOffline(false);
  await synchronizeSuccessfully(phone);
  await desktopContext.setOffline(false);
  await synchronizeSuccessfully(desktop);
  await synchronizeSuccessfully(phone);
  performanceTimingsMs.independentMerge = Math.round(performance.now() - performanceStartedAt);

  for (const page of [phone, desktop]) {
    const merged = await readLocalFinanceMergeView(page);
    expect(merged.transactions.some((transaction) => transaction.description === 'Apoteka')).toBe(
      true,
    );
    expect(merged.budgets.find((budget) => budget.name === 'Hrana')?.defaultAmount).toBe(32_123);
  }

  await Promise.all([
    phone.goto(`${ENABLED_APP_ORIGIN}/more/transactions`),
    desktop.goto(`${ENABLED_APP_ORIGIN}/more/transactions`),
  ]);
  await Promise.all([phoneContext.setOffline(true), desktopContext.setOffline(true)]);
  await editTransactionNote(phone, 'Kafa', 'Telefon bira ovu vrednost');
  await editTransactionNote(desktop, 'Kafa', 'Računar bira drugu vrednost');
  await expect
    .poll(async () => ({
      desktop: (await readLocalSyncSecurityView(desktop)).pendingLocalOperationCount,
      phone: (await readLocalSyncSecurityView(phone)).pendingLocalOperationCount,
    }))
    .toEqual({ desktop: 1, phone: 1 });
  performanceStartedAt = performance.now();
  await phoneContext.setOffline(false);
  const deferredCompactions = unexpectedSyncResponses.filter(
    (entry) => entry.startsWith('PUT /v1/snapshots/') && entry.endsWith(' 409'),
  ).length;
  await synchronizeSuccessfully(phone);
  expect(
    unexpectedSyncResponses.filter(
      (entry) => entry.startsWith('PUT /v1/snapshots/') && entry.endsWith(' 409'),
    ),
  ).toHaveLength(deferredCompactions);
  await desktopContext.setOffline(false);
  await synchronizeUntilConflict(desktop);
  await assertSyncWidths(desktop, 'Ekran za eksplicitnu rezoluciju konflikta');
  await desktop.getByRole('button', { name: 'Preuzmi sa drugog uređaja' }).click();
  await desktop.getByRole('button', { name: 'Preuzmi', exact: true }).click();
  // The open dialog hides the list behind it, so wait until the decision is saved.
  await expect(desktop.getByRole('alertdialog')).toHaveCount(0);
  await expect(desktop.getByRole('button', { name: 'Zadrži sa ovog uređaja' })).toHaveCount(0);
  await synchronizeSuccessfully(desktop);
  await synchronizeSuccessfully(phone);
  performanceTimingsMs.conflictDetectionResolutionAndMerge = Math.round(
    performance.now() - performanceStartedAt,
  );

  for (const page of [phone, desktop]) {
    const resolved = await readLocalFinanceMergeView(page);
    expect(
      resolved.transactions.find((transaction) => transaction.description === 'Kafa')?.notes,
    ).toBe('Telefon bira ovu vrednost');
  }

  expect(
    (
      await request.post(`${SYNC_API_ORIGIN}/__e2e/expire-grant`, {
        data: { vaultId: initial.phone.vaultId, deviceId: initial.desktop.deviceId },
      })
    ).status(),
  ).toBe(204);
  const expiredGrant = await localD1(
    request,
    `SELECT expires_at FROM device_grants WHERE vault_id = ${sqlLiteral(initial.phone.vaultId)} AND device_id = ${sqlLiteral(initial.desktop.deviceId)} AND revoked_at IS NULL`,
  );
  expect(expiredGrant).toEqual([{ expires_at: 1 }]);
  await expectSyncRejected(desktop);

  await phone.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  const desktopDeviceRow = phone.locator('li').filter({ hasText: LOCAL_DEVICE_ALIAS_SENTINEL });
  await desktopDeviceRow.getByRole('button', { name: 'Obnovi 30 dana' }).click();
  const renewed = phone.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/renew') && response.request().method() === 'POST',
  );
  await phone.getByRole('button', { name: 'Obnovi ovlašćenje' }).click();
  expect((await renewed).status()).toBe(201);
  await expect.poll(async () => (await readLocalSyncSecurityView(phone)).manifestVersion).toBe(3);
  await synchronizeSuccessfully(desktop);
  expect((await readLocalSyncSecurityView(desktop)).manifestVersion).toBe(3);

  await phone.goto(`${ENABLED_APP_ORIGIN}/`);
  await addCustomExpense(phone, 'AFTER-RENEWAL-FROM-PHONE', 333);
  await synchronizeSuccessfully(phone);
  await synchronizeSuccessfully(desktop);
  expect(await transactionCount(desktop, 'AFTER-RENEWAL-FROM-PHONE')).toBe(1);

  await phone.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  const revisionBeforeRevocation = (await readLocalSyncSecurityView(phone)).lastSnapshotRevision;
  performanceStartedAt = performance.now();
  await phone
    .locator('li')
    .filter({ hasText: LOCAL_DEVICE_ALIAS_SENTINEL })
    .getByRole('button', { name: 'Bezbedno opozovi' })
    .click();
  await assertSyncWidths(phone, 'Potvrda bezbednog opoziva uređaja');
  await phone.getByLabel('Recovery kod').fill(initial.recoveryCode);
  await phone.getByLabel('Za potvrdu unesite: OPOZOVI UREĐAJ').fill('OPOZOVI UREĐAJ');
  const revoked = phone.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/revoke') &&
      response.request().method() === 'POST',
  );
  await phone.getByRole('button', { name: 'Opozovi i rotiraj ključ' }).click();
  expect((await revoked).status()).toBe(201);
  await expect
    .poll(async () => {
      const view = await readLocalSyncSecurityView(phone);
      return {
        keyEpoch: view.keyEpoch,
        revisionAdvanced: view.lastSnapshotRevision > revisionBeforeRevocation,
      };
    })
    .toEqual({ keyEpoch: 2, revisionAdvanced: true });
  performanceTimingsMs.revokeRotateAndSnapshot = Math.round(
    performance.now() - performanceStartedAt,
  );

  const epochEnvelopes = await localD1(
    request,
    `SELECT recipient_device_id FROM device_key_envelopes WHERE vault_id = ${sqlLiteral(initial.phone.vaultId)} AND key_epoch = 2 ORDER BY recipient_device_id`,
  );
  expect(epochEnvelopes).toEqual([{ recipient_device_id: initial.phone.deviceId }]);
  await expectSyncRejected(desktop);
  expect((await readLocalSyncSecurityView(desktop)).keyEpoch).toBe(1);

  await phone.goto(`${ENABLED_APP_ORIGIN}/more/sync`);
  performanceStartedAt = performance.now();
  await phone.getByRole('button', { name: 'Pripremi cloud brisanje' }).click();
  await assertSyncWidths(phone, 'Potvrda trajnog cloud brisanja');
  await phone.getByLabel('Recovery kod za cloud brisanje').fill(initial.recoveryCode);
  await phone
    .getByLabel('Za potvrdu unesite: OBRIŠI ŠIFROVANI CLOUD TREZOR')
    .fill('OBRIŠI ŠIFROVANI CLOUD TREZOR');
  const deleted = phone.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/v1/vault' && response.request().method() === 'DELETE',
  );
  await phone.getByRole('button', { name: 'Trajno obriši cloud trezor' }).click();
  expect((await deleted).status()).toBe(202);
  await expect(phone.getByRole('button', { name: 'Uključi na prvom uređaju' })).toBeVisible();
  expect(await hasAccountName(phone, PLAINTEXT_SENTINEL)).toBe(true);
  expect(
    (await readLocalFinanceMergeView(phone)).transactions.some(
      (transaction) => transaction.description === 'Kafa',
    ),
  ).toBe(true);
  expect(
    await localD1(
      request,
      `SELECT status FROM vaults WHERE vault_id = ${sqlLiteral(initial.phone.vaultId)}`,
    ),
  ).toEqual([{ status: 'deleting' }]);
  expect(
    await localD1(
      request,
      `SELECT state FROM deletion_requests WHERE vault_id = ${sqlLiteral(initial.phone.vaultId)}`,
    ),
  ).toEqual([{ state: 'pending' }]);

  const scheduled = await phone.request.get(`${SYNC_API_ORIGIN}/__scheduled?cron=7+*+*+*+*`);
  expect(scheduled.ok()).toBe(true);
  await expect
    .poll(
      async () =>
        await localD1(
          request,
          `SELECT state FROM deletion_requests WHERE vault_id = ${sqlLiteral(initial.phone.vaultId)}`,
        ),
    )
    .toEqual([{ state: 'completed' }]);
  expect(
    await localD1(
      request,
      `SELECT COUNT(*) AS count FROM vaults WHERE vault_id = ${sqlLiteral(initial.phone.vaultId)}`,
    ),
  ).toEqual([{ count: 0 }]);
  expect(
    await localD1(
      request,
      `SELECT state FROM deletion_requests WHERE vault_id = ${sqlLiteral(initial.phone.vaultId)}`,
    ),
  ).toEqual([{ state: 'completed' }]);
  performanceTimingsMs.cloudDeletion = Math.round(performance.now() - performanceStartedAt);
  console.info(JSON.stringify({ syncBrowserPerformance: performanceTimingsMs }));
  await testInfo.attach('sync-performance-timings.json', {
    body: JSON.stringify(performanceTimingsMs, null, 2),
    contentType: 'application/json',
  });

  await Promise.all([phoneContext.close(), desktopContext.close()]);
});

test('disabled build exposes no sync entry point and makes no sync request', async ({
  browser,
}) => {
  const context = await browser.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 360, height: 800 },
    serviceWorkers: 'allow',
    timezoneId: 'Europe/Belgrade',
  });
  const syncRequests: string[] = [];
  context.on('request', (request) => {
    if (request.url().startsWith(`${SYNC_API_ORIGIN}/`)) syncRequests.push(request.method());
  });
  const page = await context.newPage();
  await page.goto(`${DISABLED_APP_ORIGIN}/more/sync`);
  await expect(
    page.getByRole('heading', { name: /Koliko vam ostaje do kraja meseca/ }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: /Poveži uređaj/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Poveži ovaj uređaj' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Izgubljeni su svi uređaji' })).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(syncRequests).toEqual([]);
  await assertNoPageOverflow(page, 'Feature-disabled onboarding');
  await context.close();
});
