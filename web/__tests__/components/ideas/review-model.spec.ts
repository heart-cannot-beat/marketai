import { getI18n } from 'react-i18next';
import { QcFailed } from '@/hooks/ideas/useIdeasQc';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import type { QcMark } from '@/lib/ideas/qc';
import { qcProblemCopy } from '@/lib/ideas/qc-problem';
import {
  besideIdeas,
  KNOWN_CHECKS,
  problemLine,
  reviewMark,
  unsureLine,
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
