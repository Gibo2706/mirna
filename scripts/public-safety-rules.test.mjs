import { describe, expect, it } from 'vitest';
import {
  findContentViolations,
  findPathViolation,
  isPersonalEmail,
} from './public-safety-rules.mjs';

// Fake values are assembled at run time so this file never contains a match itself.
const fake = (prefix, length = 40) => prefix + 'aB3'.repeat(length).slice(0, length);

describe('credential patterns', () => {
  it.each([
    ['GitHub fine-grained token', fake('github' + '_pat_', 60)],
    ['GitHub classic token', fake('gh' + 'p_', 36)],
    ['AWS access key', 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP'],
    ['Google API key', fake('AI' + 'za', 35)],
    ['Slack token', fake('xox' + 'b-', 30)],
    ['JSON web token', [fake('ey' + 'J', 30), fake('ey' + 'J', 40), fake('', 43)].join('.')],
    ['Cloudflare token assignment', `CLOUDFLARE_API_TOKEN=${fake('', 40)}`],
    ['Turnstile secret assignment', `TURNSTILE_SECRET_KEY: "${fake('0x4', 32)}"`],
  ])('reports a %s', (_, value) => {
    expect(findContentViolations('notes.txt', `before ${value} after`)).not.toEqual([]);
  });

  it.each([
    'CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}',
    'TURNSTILE_SECRET_KEY=',
    "TURNSTILE_SECRET_KEY: 'test-only-value-that-is-long-enough'",
    'VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA',
    'a sha512-Zm9vYmFyYmF6cXV4 integrity value',
  ])('accepts %s', (line) => {
    expect(findContentViolations('.env.example', line)).toEqual([]);
  });
});

describe('data files', () => {
  it.each([
    'izvod.csv',
    'docs/troskovi.xlsx',
    'data/mirna.sqlite',
    'local.db',
    'racun.pdf',
    'trace.har',
    'worker.log',
  ])('refuses %s', (file) => {
    expect(findPathViolation(file)).toBeDefined();
  });

  it('accepts ordinary project files', () => {
    for (const file of ['src/db/database.ts', 'docs/ARCHITECTURE.md', 'public/icon.png']) {
      expect(findPathViolation(file)).toBeUndefined();
    }
  });
});

describe('personal commit email', () => {
  it('flags consumer mailboxes and accepts no-reply addresses', () => {
    expect(isPersonalEmail('someone@' + 'gmail.com')).toBe(true);
    expect(isPersonalEmail('someone@' + 'Outlook.com')).toBe(true);
    expect(isPersonalEmail('1234+someone@users.noreply.github.com')).toBe(false);
    expect(isPersonalEmail('noreply@github.com')).toBe(false);
  });
});
