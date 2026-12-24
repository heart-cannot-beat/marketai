import fs from 'node:fs';
import path from 'node:path';
import en from '../../locales/en/common.json';
import zhCN from '../../locales/zh-CN/common.json';
import { CJK } from './locale-files';

/**
 * Every code the sign-in page can be handed has copy in both languages
 * (#425). The page shows `t(code)`, so a code without copy is shown as the
 * code itself.
 *
 * Codes are read from source, not listed by hand: what sign-in refuses with
 * (`throw new Error('<code>')` in `lib/nextAuth.ts`), and what a page or the
 * sign-in callbacks send the reader back with (`/auth/login?error=<code>`).
 * The two shown in English only by the sign-in form are checked as well.
 */
const WEB = path.join(__dirname, '..', '..');

const filesUnder = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });

const codesIn = (source: string, shape: RegExp): string[] =>
  Array.from(source.matchAll(shape), (match) => match[1]);

const refusals = codesIn(
  fs.readFileSync(path.join(WEB, 'lib', 'nextAuth.ts'), 'utf8'),
  /throw new Error\('([a-z0-9-]+)'\)/g
);
const sentBack = ['pages', 'lib', 'components']
  .flatMap((dir) => filesUnder(path.join(WEB, dir)))
  .flatMap((file) =>
    codesIn(fs.readFileSync(file, 'utf8'), /\/auth\/login\?error=([a-z0-9-]+)/g)
  );
const CODES = Array.from(new Set(refusals.concat(sentBack))).sort();

describe('copy for what the sign-in page is told (#425)', () => {
  it('reads the codes from source', () => {
    // Guards the reading itself: an empty list would pass everything below.
    expect(CODES).toEqual(
      expect.arrayContaining([
        'invalid-credentials',
        'invitation-required',
        'mfa-invalid',
        'mfa-required',
      ])
    );
  });

  it.each(CODES)('%s has English copy', (code) => {
    const text = (en as Record<string, unknown>)[code];
    expect(typeof text).toBe('string');
    expect((text as string).trim()).not.toBe('');
    expect(text).not.toBe(code);
  });

  it.each(CODES)('%s has Chinese copy', (code) => {
    const text = (zhCN as Record<string, unknown>)[code];
    expect(typeof text).toBe('string');
    expect(text as string).toMatch(CJK);
  });

  it.each(['login-mfa-code', 'login-mfa-code-placeholder'])(
    'the form label %s has copy in both languages',
    (key) => {
      expect((en as Record<string, unknown>)[key]).toEqual(expect.any(String));
      expect((zhCN as Record<string, unknown>)[key]).toEqual(
        expect.stringMatching(CJK)
      );
    }
  );
});
