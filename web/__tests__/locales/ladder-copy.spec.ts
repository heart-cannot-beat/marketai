import enTests from '../../locales/en/tests.json';
import zhTests from '../../locales/zh-CN/tests.json';
import {
  LADDER_COMPARES,
  LADDER_METRICS,
  LADDER_WINDOWS,
} from '@/lib/tests/ladder-start';
import { LADDER_ELEMENTS } from '@/lib/tests/ladder-next';
import {
  LADDER_OUTCOMES,
  LADDER_REASONS,
  LADDER_RESULTS,
  LADDER_STEPS,
  LADDER_WHY,
} from '@/lib/tests/ladder-run';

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
  ...LADDER_OUTCOMES.map((code) => `ladder-outcome-${code}`),
  ...LADDER_RESULTS.map((code) => `ladder-sentence-${code}`),
  ...LADDER_WHY.map((code) => `ladder-why-${code}`),
  ...LADDER_STEPS.map((code) => `ladder-next-${code}`),
  ...LADDER_REASONS.map((code) => `ladder-reason-${code}`),
  'ladder-reason-other',
  'ladder-next-elements-again',
  // Every element a round can change has its own words, never the code.
  ...LADDER_ELEMENTS.flatMap((code) => [
    `ladder-element-${code}`,
    `ladder-element-in-sentence-${code}`,
  ]),
];

/** Keys an adds-to-cart or click-rate round's result can show: never "met the goal". */
const NO_GOAL_KEYS = [
  ...LADDER_OUTCOMES.map((code) => `ladder-outcome-${code}`),
  'ladder-sentence-winner',
  'ladder-sentence-no_conclusion',
  ...LADDER_WHY.map((code) => `ladder-why-${code}`),
  ...LADDER_REASONS.map((code) => `ladder-reason-${code}`),
  'ladder-reason-other',
  ...LADDER_STEPS.map((code) => `ladder-next-${code}`),
  'ladder-next-elements-again',
  'ladder-next-title',
  'ladder-next-no-conclusion',
  'ladder-next-suggested',
  'run-schedule-end-warning-adds',
  'run-schedule-end-warning-ctr',
  'ladder-run-attribution',
  'ladder-run-attribution-changed',
  'ladder-run-step-result-body',
  'ladder-numbers-adds',
  'ladder-numbers-cost-add',
  'ladder-numbers-no-adds',
  'ladder-numbers-short',
  'ladder-numbers-enough',
  'ladder-numbers-ctr',
  'ladder-standing-leading-adds',
  'ladder-standing-leading-ctr',
  // The next round (adds-to-cart and click-rate rounds use these) never
  // says "goal": every make and start-round key, listed from the files.
  ...Object.keys(enTests).filter(
    (key) =>
      key.startsWith('ladder-make-') || key.startsWith('ladder-round-start-')
  ),
  ...Object.keys(zhTests).filter(
    (key) =>
      key.startsWith('ladder-result-') && key !== 'ladder-result-separated'
  ),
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

  it.each(NO_GOAL_KEYS)('%s never says the goal was met', (key) => {
    const sentence = (tests as Record<string, string>)[key];
    expect(sentence).toBeTruthy();
    if (_locale === 'zh-CN') expect(sentence).not.toContain('达标');
    else expect(sentence).not.toMatch(/goal|meets/i);
  });

  it('has no ladder-make or start-round key in one language only', () => {
    const prefixed = (data: object) =>
      Object.keys(data)
        .filter(
          (key) =>
            key.startsWith('ladder-make-') ||
            key.startsWith('ladder-round-start-')
        )
        .sort();
    expect(prefixed(tests)).toEqual(prefixed(enTests));
    expect(prefixed(tests)).toEqual(prefixed(zhTests));
  });

  it('names the preparing step, never as "0 of 0" (M9), and has no unused days key', () => {
    const copy = tests as Record<string, string>;
    expect(copy['ladder-make-preparing']).toBeTruthy();
    expect(copy['ladder-make-preparing']).not.toMatch(/\{\{|0/);
    expect(copy['ladder-make-preparing']).not.toBe(copy['ladder-make-making']);
    expect('ladder-round-start-days' in copy).toBe(false);
  });

  it('has the plural form of every group count in English', () => {
    if (_locale !== 'en') return;
    for (const code of LADDER_COMPARES)
      expect(
        (tests as Record<string, string>)[`ladder-groups-${code}_one`]
      ).toBeTruthy();
  });
});
