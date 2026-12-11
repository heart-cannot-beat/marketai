import enTests from '../../locales/en/tests.json';
import zhTests from '../../locales/zh-CN/tests.json';
import {
  LADDER_COMPARES,
  LADDER_METRICS,
  LADDER_WINDOWS,
} from '@/lib/tests/ladder-start';

/**
 * The ladder's start page names a round by what it compares, how it is
 * judged and which attribution it counts: each code has its own words in both
 * languages, never the code itself.
 */
const KEYS = [
  ...LADDER_COMPARES.flatMap((code) => [
    `ladder-round-${code}`,
    `ladder-groups-${code}`,
  ]),
  ...LADDER_METRICS.map((code) => `ladder-metric-${code}`),
  ...LADDER_WINDOWS.map((code) => `ladder-window-${code}`),
];

describe.each([
  ['en', enTests],
  ['zh-CN', zhTests],
])('the ladder start page copy, in %s', (_locale, tests) => {
  it.each(KEYS)('%s has its own sentence', (key) => {
    const sentence = (tests as Record<string, string>)[key];
    expect(typeof sentence).toBe('string');
    expect(sentence.trim()).not.toBe('');
    expect(sentence).not.toMatch(/^[a-z0-9]+(_[a-z0-9]+)+$/);
  });

  it('has the plural form of every group count in English', () => {
    if (_locale !== 'en') return;
    for (const code of LADDER_COMPARES)
      expect(
        (tests as Record<string, string>)[`ladder-groups-${code}_one`]
      ).toBeTruthy();
  });
});
