import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

interface DemoFixture {
  syntheticDataNotice: string;
  frozenAt: string;
  data: {
    commitments: { id: string; name: string; dueDay: number }[];
    [table: string]: unknown;
  };
}

const fixture = JSON.parse(
  readFileSync(new URL('../src/tests/fixtures/readmeDemoFixture.json', import.meta.url), 'utf8'),
) as DemoFixture;

const start = async (page: Page) => {
  await page.clock.install({ time: new Date(fixture.frozenAt) });
  await page.goto('/');
  await page.getByRole('button', { name: 'Nastavi' }).click();
  await page.getByRole('button', { name: /Razumem/ }).click();
  await page.getByRole('button', { name: /Vrati iz rezervne kopije/ }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'synthetic.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 3,
        exportedAt: fixture.frozenAt,
        application: { name: 'Mirna', version: '2.5.0', currency: 'RSD' },
        data: fixture.data,
      }),
    ),
  });
  await page.getByRole('button', { name: 'Vrati podatke' }).click();
  await expect(page.getByRole('heading', { name: /april 2034/i })).toBeVisible();
  const dismiss = page.getByRole('button', { name: 'U redu', exact: true });
  if (await dismiss.isVisible()) await dismiss.click();
};

const safeToSpend = (page: Page) =>
  page.getByRole('button', { name: /Bezbedno za trošenje/ }).innerText();

test('moving the due day of a paid bill changes nothing that was already paid', async ({
  page,
}) => {
  await start(page);
  const before = await safeToSpend(page);

  await page.goto('/more/commitments');
  await page.getByRole('button', { name: 'Detalji obaveze Internet' }).click();
  await page.getByRole('button', { name: /^Izmeni/ }).click();
  await page.getByLabel('Dan dospeća').fill('25');
  await page.getByRole('button', { name: /Sačuvaj/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.goto('/');
  await expect(page.getByRole('button', { name: /Bezbedno za trošenje/ })).toBeVisible();
  expect(await safeToSpend(page)).toBe(before);
  await expect(page.getByRole('button', { name: /plaćeno: Internet/ })).toHaveCount(0);
});

test('an old expense is found without diacritics, filtered and repeated today', async ({
  page,
}) => {
  await start(page);
  await page.goto('/more/transactions');
  await page.getByRole('searchbox').fill('kucne potrepstine');
  await expect(page.getByText(/^1 transakcija$/)).toBeVisible();

  await page.getByRole('searchbox').fill('nesto cega nema');
  await expect(page.getByText('Nema takvih transakcija')).toBeVisible();
  await page.getByRole('button', { name: /Obriši pretragu/ }).click();

  await page.getByRole('searchbox').fill('kucne potrepstine');
  await page.getByRole('button', { name: /Kućne potrepštine/ }).click();
  await page.getByRole('button', { name: 'Ponovi', exact: true }).click();
  await expect(page.getByLabel('Datum')).toHaveValue(fixture.frozenAt.slice(0, 10));
  await page.getByRole('button', { name: /Sačuvaj/ }).click();
  await page.getByRole('button', { name: 'Potvrdi i sačuvaj' }).click();
  await expect(page.getByText(/^2 transakcije$/)).toBeVisible();
});

test('the month shows where the money went and returns focus after a category closes', async ({
  page,
}) => {
  await start(page);
  await page.goto('/month');
  await expect(page.getByRole('heading', { name: 'Gde je otišao novac' })).toBeVisible();
  const category = page.getByRole('button', { name: /Namirnice/ }).first();
  await category.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Namirnice' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(category).toBeFocused();
});
