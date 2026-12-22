import { getI18n } from 'react-i18next';
import { QcFailed } from '@/hooks/ideas/useIdeasQc';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { REDO_REASONS } from '@/lib/ideas/check-sheet';
import type { QcMark } from '@/lib/ideas/qc';
import { qcProblemCopy } from '@/lib/ideas/qc-problem';
import {
  besideIdeas,
  downloadSplit,
  KNOWN_CHECKS,
  problemLine,
  reviewMark,
  toMakeAgain,
  unsureLine,
  onlyCheckRunning,
  undoneByFacts,
  whyLeftOut,
  type ReviewAd,
  type ReviewFinding,
} from '@/lib/ideas/review';
import en from '../../../locales/en/ideas.json';
import zh from '../../../locales/zh-CN/ideas.json';
import { ad, check, ideasDetail, reviewAd } from './fixtures';

/**
 * How the QC card reads the review of an ad (#382): one line for what the
 * check found, in the interface's language and never by an internal name; and
 * one mark out of the review and the QC marks.
 */
const chinese = getI18n().cloneInstance({
  lng: 'zh-CN',
  fallbackLng: false,
  forkResourceStore: true,
});
chinese.addResourceBundle('zh-CN', 'ideas', zh);
const inEnglish = getI18n().getFixedT('en', 'ideas');
const inChinese = chinese.getFixedT('zh-CN', 'ideas');

function found(
  checkId: string,
  extra: Partial<ReviewFinding> = {}
): ReviewFinding {
  return {
    check_id: checkId,
    gate_reason: null,
    text: null,
    language: 'en-US',
    ...extra,
  };
}

const SAID = 'The plug has three pins; the photo shows two.';

describe('problemLine (D5)', () => {
  it("says a reason the page has its own words for, before the check's sentence", () => {
    const line = found('copy_consistent', {
      gate_reason: 'rendered_text_mismatch',
      text: SAID,
    });
    expect(problemLine(inEnglish, 'en', line)).toBe(
      en['finding-gate-rendered_text_mismatch']
    );
    expect(problemLine(inChinese, 'zh-CN', line)).toBe(
      zh['finding-gate-rendered_text_mismatch']
    );
  });

  it("says the check's own sentence when it is in the interface's language", () => {
    expect(
      problemLine(
        inEnglish,
        'en',
        found('product_fidelity', { gate_reason: 'low_confidence', text: SAID })
      )
    ).toBe(SAID);
    expect(
      problemLine(
        inChinese,
        'zh-CN',
        found('product_fidelity', { text: SAID, language: 'zh-CN' })
      )
    ).toBe(SAID);
  });

  it('falls back to what is wrong when the sentence is in another language', () => {
    expect(
      problemLine(
        inChinese,
        'zh-CN',
        found('product_fidelity', { text: SAID, language: 'en-US' })
      )
    ).toBe(zh['review-problem-product_fidelity']);
    expect(
      problemLine(
        inEnglish,
        'en',
        found('product_fidelity', { text: SAID, language: 'zh-CN' })
      )
    ).toBe(en['review-problem-product_fidelity']);
  });

  it('falls back to what is wrong when there is no sentence', () => {
    expect(problemLine(inEnglish, 'en', found('text_readable'))).toBe(
      en['review-problem-text_readable']
    );
  });

  it("says that an ad's own checklist item was not met (U47)", () => {
    // The item says what should be: on its own it would read as if it were.
    expect(
      problemLine(
        inEnglish,
        'en',
        found('intent_1'),
        ' The charger looks like the product photo. '
      )
    ).toBe('Not met: The charger looks like the product photo.');
    expect(
      problemLine(inChinese, 'zh-CN', found('intent_1'), '产品外观与资料一致')
    ).toBe('没做到：产品外观与资料一致');
  });

  it("leaves the check's own sentence about such an item as it is", () => {
    expect(
      problemLine(
        inEnglish,
        'en',
        found('intent_1', { text: SAID }),
        'The charger looks like the product photo.'
      )
    ).toBe(SAID);
  });

  it('never says an id: a finding nobody can name reads as one thing to look at', () => {
    for (const description of [undefined, '', '  '])
      expect(problemLine(inEnglish, 'en', found('intent_1'), description)).toBe(
        en['review-problem-fallback']
      );
  });

  it.each([
    ['en', en],
    ['zh-CN', zh],
  ])('has a line for every known check in %s', (_locale, ideas) => {
    expect(KNOWN_CHECKS.size).toBe(9);
    for (const id of Array.from(KNOWN_CHECKS)) {
      const line = (ideas as Record<string, string>)[`review-problem-${id}`];
      expect(line?.trim()).toBeTruthy();
      expect(line).not.toContain('_');
    }
  });
});

describe('unsureLine', () => {
  it("takes the same words first: the page's reason, then the check's sentence", () => {
    expect(
      unsureLine(
        inEnglish,
        'en',
        found('facts_supported', { gate_reason: 'extra_text', text: SAID })
      )
    ).toBe(en['finding-gate-extra_text']);
    expect(
      unsureLine(
        inEnglish,
        'en',
        found('product_fidelity', { gate_reason: 'low_confidence', text: SAID })
      )
    ).toBe(SAID);
  });

  it('names what was checked, never that something is wrong', () => {
    expect(
      unsureLine(
        inChinese,
        'zh-CN',
        found('product_fidelity', { text: SAID, language: 'en-US' })
      )
    ).toBe(zh['finding-check-product_fidelity']);
  });

  it("says an ad's own item as written, else that the check was not sure", () => {
    expect(
      unsureLine(inEnglish, 'en', found('intent_1'), 'It is raining.')
    ).toBe('It is raining.');
    expect(unsureLine(inEnglish, 'en', found('intent_1'))).toBe(
      en['review-unsure-fallback']
    );
  });
});

describe('reviewMark (U3, U4)', () => {
  const unchecked: QcMark = { state: 'unchecked', reasons: [], note: '' };
  const passed: QcMark = { state: 'passed', reasons: [], note: '' };
  const rejected: QcMark = {
    state: 'rejected',
    reasons: ['text_wrong', 'other'],
    note: 'The headline is cut off.',
  };
  /** The review of an ad the server holds a reject for. */
  const heldRejected = reviewAd('av_1', {
    pass_state: 'rejected',
    reasons: [{ code: 'rejected' }],
  });

  it('goes by what the pass is worth now', () => {
    expect(
      reviewMark(reviewAd('av_1', { pass_state: 'counts' }), passed)
    ).toEqual({
      state: 'passed',
      reasons: [],
      note: '',
      confirmAgain: false,
      blockedBy: null,
    });
    expect(reviewMark(reviewAd('av_1'), unchecked)).toMatchObject({
      state: 'unchecked',
      confirmAgain: false,
    });
  });

  it('asks for an old pass to be confirmed, and does not call it passed', () => {
    expect(
      reviewMark(reviewAd('av_1', { pass_state: 'confirm_again' }), passed)
    ).toMatchObject({ state: 'unchecked', confirmAgain: true });
  });

  it('takes the reasons of a reject from the QC mark', () => {
    expect(reviewMark(heldRejected, rejected)).toMatchObject({
      state: 'rejected',
      reasons: ['text_wrong', 'other'],
      note: 'The headline is cut off.',
    });
    // The marks are not read yet: rejected all the same, for no reason known.
    expect(reviewMark(heldRejected, undefined)).toMatchObject({
      state: 'rejected',
      reasons: [],
    });
  });

  it.each(['none', 'counts', 'confirm_again'] as const)(
    'shows a reject the review does not know of yet, over "%s"',
    (pass_state) => {
      expect(
        reviewMark(reviewAd('av_1', { pass_state }), rejected)
      ).toMatchObject({
        state: 'rejected',
        reasons: ['text_wrong', 'other'],
        confirmAgain: false,
      });
    }
  );

  it('shows a pass on its way over the reject it takes back', () => {
    // What `useIdeasReview` shows until the pass is answered.
    expect(
      reviewMark({ ...heldRejected, pass_state: 'counts' }, rejected)
    ).toMatchObject({ state: 'passed', reasons: [], confirmAgain: false });
  });

  it('while passing is blocked, no earlier pass shows, and a reject still does', () => {
    for (const pass_state of ['counts', 'confirm_again'] as const)
      expect(
        reviewMark(
          reviewAd('av_1', { pass_state, blocked_by: 'needs_redo' }),
          passed
        )
      ).toMatchObject({
        state: 'unchecked',
        confirmAgain: false,
        blockedBy: 'needs_redo',
      });
    expect(
      reviewMark({ ...heldRejected, blocked_by: 'check_missing' }, rejected)
    ).toMatchObject({ state: 'rejected', blockedBy: 'check_missing' });
  });

  it('before the review is read, knows a reject but claims no pass', () => {
    expect(reviewMark(undefined, undefined)).toEqual({
      ...unchecked,
      confirmAgain: false,
      blockedBy: null,
    });
    expect(reviewMark(undefined, passed).state).toBe('unchecked');
    expect(reviewMark(undefined, rejected)).toMatchObject({
      state: 'rejected',
      reasons: ['text_wrong', 'other'],
    });
  });
});

describe('besideIdeas (U21, U39)', () => {
  const missing = reviewAd('av_1', {
    blocked_by: 'check_missing',
    check_id: null,
  });
  const read = (
    review = missing,
    extra: Parameters<typeof ad>[2] = {},
    state?: 'checking' | 'done'
  ) => {
    const item = ad('av_1', 'c1', extra);
    return besideIdeas(
      review,
      item,
      ideasDetail({
        ads: [item],
        ...(state && {
          first_batch: {
            id: 'mfb_1',
            state,
            needs_attention: false,
            reason: null,
          },
        }),
      })
    ).blocked_by;
  };

  it('follows the ideas, which hear of a check first', () => {
    const at = (state: 'queued' | 'running' | 'failed') => ({
      check: { ...check('maqc_1'), state },
    });
    expect(read()).toBe('check_missing');
    expect(read(missing, at('queued'))).toBe('check_in_progress');
    expect(read(missing, at('running'))).toBe('check_in_progress');
    // It ended without a result: the next one is another try.
    expect(read(missing, at('failed'))).toBe('check_failed');
  });

  it('waits for the first batch only where it still has to check', () => {
    expect(read(missing, {}, 'checking')).toBe('check_in_progress');
    expect(read(missing, {}, 'done')).toBe('check_missing');
    expect(read(missing, { origin: 'uploaded' }, 'checking')).toBe(
      'check_missing'
    );
    expect(
      read({ ...missing, blocked_by: 'check_failed' }, {}, 'checking')
    ).toBe('check_failed');
  });

  it('leaves every other review as it is', () => {
    const redo = reviewAd('av_1', { blocked_by: 'needs_redo' });
    expect(read(redo, { check: { ...check('q'), state: 'running' } })).toBe(
      'needs_redo'
    );
    expect(read(reviewAd('av_1'), {}, 'checking')).toBeNull();
  });
});

type Code = ReviewAd['reasons'][number]['code'];
const because = (...codes: Code[]) => codes.map((code) => ({ code }));

describe('whyLeftOut (U65, U66)', () => {
  it.each<[ReturnType<typeof whyLeftOut>, Code[]]>([
    [
      'needs_redo',
      [
        'ideas_changed',
        'facts_changed',
        'facts_removed',
        'photo_unavailable',
        'image_blocked',
        'check_outdated',
      ],
    ],
    [
      'check',
      [
        'check_missing',
        'check_in_progress',
        'image_check_in_progress',
        'check_failed',
        'check_uncertain',
      ],
    ],
    [
      'confirm_again',
      [
        'pass_outdated',
        'facts_unverified',
        'findings_open',
        'appearance_unconfirmed',
        // A pass of before passing was checking, on facts checked since.
        'not_passed',
      ],
    ],
    ['photo', ['photo_unverified']],
  ])('says "%s" for %j, each on its own', (why, codes) => {
    for (const code of codes) expect(whyLeftOut(because(code))).toBe(why);
  });

  it('says first what has to come first', () => {
    // As its card does: nothing can be confirmed before there is a check.
    expect(
      whyLeftOut(because('photo_unverified', 'pass_outdated', 'check_missing'))
    ).toBe('check');
    expect(whyLeftOut(because('photo_unverified', 'findings_open'))).toBe(
      'confirm_again'
    );
    expect(whyLeftOut(because('check_missing', 'facts_changed'))).toBe(
      'needs_redo'
    );
  });

  it('agrees with the card on which ads only making again helps', () => {
    for (const code of Array.from(REDO_REASONS) as Code[]) {
      const review = reviewAd('av_1', {
        blocked_by: 'needs_redo',
        reasons: because(code),
      });
      expect(toMakeAgain(review)).toBe(true);
      expect(whyLeftOut(review.reasons)).toBe('needs_redo');
    }
    const outdated = reviewAd('av_1', {
      blocked_by: 'check_in_progress',
      reasons: because('check_in_progress', 'check_outdated'),
    });
    expect(toMakeAgain(outdated)).toBe(true);
    expect(whyLeftOut(outdated.reasons)).toBe('needs_redo');
  });

  it('leads to the photo where renewing it is enough, and only there', () => {
    expect(whyLeftOut(because('photo_unavailable'), true)).toBe('photo');
    // The rest is for after that, as on the card.
    expect(
      whyLeftOut(because('photo_unavailable', 'check_missing'), true)
    ).toBe('photo');
    expect(
      whyLeftOut(because('photo_unavailable', 'facts_changed'), true)
    ).toBe('needs_redo');
    expect(whyLeftOut(because('photo_unavailable'), false)).toBe('needs_redo');
    expect(whyLeftOut(because('check_missing'), true)).toBe('check');
  });
});

describe('what a passed ad that stays behind can still wait for', () => {
  it.each<[boolean, Code[]]>([
    [true, ['check_in_progress']],
    [true, ['image_check_in_progress', 'pass_outdated']],
    [false, ['image_check_in_progress', 'check_missing']],
    [false, ['check_in_progress', 'check_failed']],
    [false, ['image_check_in_progress', 'check_uncertain']],
    [false, ['check_missing']],
    [false, ['pass_outdated']],
  ])('is only a check that is running: %s for %j', (waits, codes) => {
    expect(onlyCheckRunning(because(...codes))).toBe(waits);
  });

  it.each<[boolean, Code[]]>([
    [true, ['facts_changed', 'check_outdated', 'photo_unverified']],
    // No page offers the copy of an earlier image to be changed back (U123).
    [false, ['ideas_changed']],
    [false, ['ideas_changed', 'facts_changed']],
    [false, ['facts_changed', 'facts_removed']],
    [false, ['facts_changed', 'photo_unavailable']],
    [false, ['image_blocked']],
    [false, ['check_missing']],
  ])('is facts put back as they were: %s for %j', (undone, codes) => {
    expect(undoneByFacts(because(...codes))).toBe(undone);
  });
});

describe('downloadSplit (U67)', () => {
  const leaving = (id: string) =>
    reviewAd(id, { pass_state: 'counts', exportable: true, reasons: [] });

  it('looks at the passed ads only, each where it is settled', () => {
    const ads = [
      leaving('av_1'),
      reviewAd('av_2'),
      reviewAd('av_3', {
        pass_state: 'rejected',
        reasons: because('rejected'),
      }),
      reviewAd('av_4', {
        pass_state: 'counts',
        blocked_by: 'needs_redo',
        reasons: because('facts_changed'),
      }),
      reviewAd('av_5', {
        pass_state: 'confirm_again',
        reasons: because('pass_outdated'),
      }),
      reviewAd('av_6', {
        pass_state: 'confirm_again',
        blocked_by: 'check_missing',
        reasons: because('facts_unverified', 'check_missing'),
      }),
      reviewAd('av_7', {
        pass_state: 'counts',
        reasons: because('photo_unverified'),
      }),
      leaving('av_8'),
    ];
    expect(downloadSplit(ads)).toEqual({
      ready: ['av_1', 'av_8'],
      left: [
        { id: 'av_4', why: 'needs_redo', goTo: 'edit' },
        { id: 'av_5', why: 'confirm_again', goTo: 'card' },
        { id: 'av_6', why: 'check', goTo: 'card' },
        { id: 'av_7', why: 'photo', goTo: 'photos' },
      ],
    });
  });

  it('sends an ad whose photo only has to be renewed to its photo (U66)', () => {
    const expired = (id: string) =>
      reviewAd(id, {
        pass_state: 'counts',
        blocked_by: 'needs_redo',
        reasons: because('photo_unavailable'),
      });
    expect(
      downloadSplit([expired('av_1'), expired('av_2')], new Set(['av_1'])).left
    ).toEqual([
      { id: 'av_1', why: 'photo', goTo: 'photos' },
      { id: 'av_2', why: 'needs_redo', goTo: 'edit' },
    ]);
  });
});

describe('qcProblemCopy', () => {
  it("says an ad that just changed in the page's own words", () => {
    const refused = new QcFailed({
      status: 409,
      title: 'x',
      code: 'ad_changed',
    } as ProblemDetails);
    expect(qcProblemCopy(inEnglish, refused)).toBe(en['review-changed']);
    expect(qcProblemCopy(inChinese, refused)).toBe(zh['review-changed']);
  });
});
