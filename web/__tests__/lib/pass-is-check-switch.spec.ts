import fs from 'node:fs';
import path from 'node:path';
import type env from '@/lib/env';

/**
 * The switch of "passing is checking" (#382). It only means something on top
 * of the ads-first opening and the test ladder, so `env` answers for all three
 * and nothing else reads them; and `next build` inlines it, so every way the
 * web is built has to hand it over, or it silently stays off.
 */
const SWITCHES = [
  'NEXT_PUBLIC_MARKETAI_ADS_FIRST',
  'NEXT_PUBLIC_MARKETAI_TEST_LADDER',
  'NEXT_PUBLIC_MARKETAI_PASS_IS_CHECK',
] as const;
const [, LADDER, OWN] = SWITCHES;

const before = SWITCHES.map((name) => [name, process.env[name]] as const);

async function enabledWith(on: Partial<Record<string, string>>) {
  for (const name of SWITCHES) {
    if (on[name] === undefined) delete process.env[name];
    else process.env[name] = on[name];
  }
  let loaded: typeof env | undefined;
  await jest.isolateModulesAsync(async () => {
    loaded = (await import('../../lib/env')).default;
  });
  return loaded!.passIsCheckEnabled;
}

afterEach(() => {
  for (const [name, value] of before) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('passIsCheckEnabled', () => {
  const all = Object.fromEntries(SWITCHES.map((name) => [name, 'true']));

  it('is on only when all three switches are "true"', async () => {
    expect(await enabledWith(all)).toBe(true);
    expect(await enabledWith({})).toBe(false);
  });

  it.each(SWITCHES)('is off without %s', async (name) => {
    expect(await enabledWith({ ...all, [name]: undefined })).toBe(false);
    expect(await enabledWith({ ...all, [name]: '1' })).toBe(false);
  });
});

describe('the switch reaches every web build', () => {
  const read = (file: string) =>
    fs.readFileSync(path.resolve(__dirname, '../../..', file), 'utf8');

  it.each(['deploy/docker/Dockerfile.web', 'deploy/railway/Dockerfile.web'])(
    '%s declares it before next build, off by default',
    (file) => {
      const source = read(file);
      const declared = source.indexOf(`ARG ${OWN}=""\nENV ${OWN}=\${${OWN}}\n`);
      expect(declared).toBeGreaterThan(-1);
      expect(declared).toBeLessThan(source.indexOf('npm run build'));
    }
  );

  it.each(['deploy/vps/compose.yml', 'docker-compose.ads-first.yml'])(
    '%s passes it on as a build argument',
    (file) => {
      // Beside the ladder's, among the web's build arguments: the API's copy
      // of the switch has another name (`MARKETAI_PASS_IS_CHECK`).
      const args = read(file).match(/args:\n((?: {8}.*\n)+)/)![1];
      expect(args).toContain(`        ${LADDER}: \${${LADDER}:-}\n`);
      expect(args).toContain(`        ${OWN}: \${${OWN}:-}\n`);
    }
  );

  it('is in the web service contract, optional', () => {
    expect(read('deploy/railway/env/web.env.contract')).toMatch(
      new RegExp(`^OPTIONAL\\s+${OWN}\\s+#`, 'm')
    );
  });
});
