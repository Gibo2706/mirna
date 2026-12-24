/**
 * Captures Mirna's screens with synthetic data and lists layout problems.
 *
 * node scripts/ui-review.mjs --port 4310 --routes /,/month --widths 320,390 \
 *   --themes light,dark --out screenshots/review
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '4310' },
    routes: { type: 'string', default: '/,/month,/goals,/forecast,/more,/more/transactions' },
    widths: { type: 'string', default: '320,390,430,1280' },
    themes: { type: 'string', default: 'light,dark' },
    out: { type: 'string', default: 'screenshots/review' },
  },
});

const PARALLEL_CONTEXTS = 4;

const list = (value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
const routes = list(values.routes);
const widths = list(values.widths).map(Number);
const themes = list(values.themes);
const outputDirectory = resolve(root, values.out);
const baseUrl = `http://127.0.0.1:${values.port}`;
const fixture = JSON.parse(
  readFileSync(join(root, 'src/tests/fixtures/readmeDemoFixture.json'), 'utf8'),
);
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const waitForServer = async () => {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server.exitCode !== null) {
      throw new Error(`The app did not start on port ${values.port}. Is the port in use?`);
    }
    try {
      if ((await fetch(baseUrl)).ok) return;
    } catch {
      // Still starting.
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`The app did not answer at ${baseUrl}.`);
};

const importFixture = async (page) => {
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Nastavi' }).click();
  await page.getByRole('button', { name: /Razumem/ }).click();
  await page.getByRole('button', { name: /Vrati iz rezervne kopije/ }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'synthetic-review.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 3,
        exportedAt: fixture.frozenAt,
        application: { name: 'Mirna', version, currency: 'RSD' },
        data: fixture.data,
      }),
    ),
  });
  await page.getByRole('button', { name: 'Vrati podatke' }).click();
  await page.getByRole('navigation', { name: 'Glavna navigacija' }).waitFor();
};

const setAppearance = (page, appearance) =>
  page.evaluate(
    (next) =>
      new Promise((done, fail) => {
        const request = indexedDB.open('mirna-finance');
        request.onerror = () => fail(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction('settings', 'readwrite');
          const store = transaction.objectStore('settings');
          const current = store.get('settings');
          current.onsuccess = () => store.put({ ...current.result, appearance: next });
          transaction.onerror = () => fail(transaction.error);
          transaction.oncomplete = () => {
            database.close();
            done();
          };
        };
      }),
    appearance,
  );

const inspect = (page) =>
  page.evaluate(() => {
    const problems = [];
    const { scrollWidth, clientWidth } = document.documentElement;
    if (scrollWidth > clientWidth) {
      problems.push(`page scrolls sideways by ${scrollWidth - clientWidth}px`);
    }
    for (const element of document.querySelectorAll('button, a[href], input, select, textarea')) {
      const box = element.getBoundingClientRect();
      // A 1px box is visually hidden on purpose; its visible label is checked instead.
      if (box.width <= 1 || box.height <= 1 || element.closest('[aria-hidden="true"]')) continue;
      const name = (
        element.getAttribute('aria-label') ||
        element.textContent ||
        element.getAttribute('type') ||
        ''
      )
        .trim()
        .slice(0, 50);
      if (box.height < 43.5 || box.width < 43.5) {
        problems.push(
          `small target ${Math.round(box.width)}x${Math.round(box.height)}: ${element.tagName.toLowerCase()} "${name}"`,
        );
      }
      const isTextInput = element.matches(
        'input:not([type="checkbox"], [type="radio"], [type="file"]), select, textarea',
      );
      if (isTextInput && parseFloat(getComputedStyle(element).fontSize) < 16) {
        problems.push(`input text under 16px: "${name}"`);
      }
    }
    return problems;
  });

const server = spawn(
  process.execPath,
  [
    join(root, 'node_modules/vite/bin/vite.js'),
    '--host',
    '127.0.0.1',
    '--port',
    values.port,
    '--strictPort',
  ],
  {
    cwd: root,
    stdio: 'ignore',
    env: { ...process.env, VITE_MIRNA_SYNC_ENABLED: 'false', VITE_MIRNA_APP_ENV: 'local' },
  },
);
let browser;

try {
  await waitForServer();
  mkdirSync(outputDirectory, { recursive: true });
  browser = await chromium.launch();
  const found = new Map();
  const pageErrors = new Set();

  const captureAll = async ({ theme, width }) => {
    const context = await browser.newContext({
      locale: 'sr-Latn-RS',
      timezoneId: 'Europe/Belgrade',
      reducedMotion: 'reduce',
      viewport: { width, height: width < 768 ? 844 : 900 },
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.add(error.message));
    await page.clock.setFixedTime(new Date(fixture.frozenAt));
    await importFixture(page);
    await setAppearance(page, theme);
    for (const route of routes) {
      await page.goto(`${baseUrl}${route}`);
      await page.locator('main').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const name = route === '/' ? 'home' : route.slice(1).replaceAll('/', '-');
      await page.screenshot({
        path: join(outputDirectory, `${name}-${width}-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      for (const problem of await inspect(page)) {
        const key = `${route}  ${problem}`;
        found.set(key, [...(found.get(key) ?? []), `${width}/${theme}`]);
      }
    }
    await context.close();
  };

  const jobs = themes.flatMap((theme) => widths.map((width) => ({ theme, width })));
  const worker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await captureAll(job);
  };
  await Promise.all(Array.from({ length: PARALLEL_CONTEXTS }, worker));

  for (const [problem, where] of found) {
    process.stdout.write(`${problem}  [${where.join(', ')}]\n`);
  }
  for (const error of pageErrors) process.stdout.write(`page error: ${error}\n`);
  process.stdout.write(
    `${found.size} layout problem(s), ${pageErrors.size} page error(s). Images: ${values.out}\n`,
  );
} finally {
  await browser?.close();
  server.kill();
}
