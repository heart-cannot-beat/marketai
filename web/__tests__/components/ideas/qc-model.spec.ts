import {
  passedIds,
  qcCounts,
  qcStates,
  redoNote,
  type PendingQc,
} from '@/lib/ideas/qc';
import type { components } from '@/lib/domain-client/generated/domain-v1';
import { ad, ideasDetail } from './fixtures';

type IdeasQc = components['schemas']['IdeasQc'];

/** Three ads over two claims: av_1 and av_2 under a_1, av_3 under a_2. */
function detail() {
  return ideasDetail({
    ads: [ad('av_1', 'c_1'), ad('av_2', 'c_1'), ad('av_3', 'c_2')].map(
      (item, index) => ({
        ...item,
        angle_id: index < 2 ? 'a_1' : 'a_2',
      })
    ),
  });
}

function qcOf(...marks: Array<[string, 'passed' | 'rejected', string[]?]>) {
  return {
    project_id: 'mp_secret',
    ads: marks.map(([id, state, reasons]) => ({
      asset_version_id: id,
      state,
      reasons: reasons ?? [],
      note: '',
    })),
    passed_count: 0,
    rejected_count: 0,
    unchecked_count: 0,
    passed_claim_count: 0,
  } satisfies IdeasQc;
}

describe('qcStates', () => {
  it('takes the state the server holds, and unchecked for an id it lacks', () => {
    const states = qcStates(
      detail(),
      qcOf(['av_1', 'passed'], ['av_2', 'rejected', ['text_wrong']]),
      []
    );
    expect(states.get('av_1')?.state).toBe('passed');
    expect(states.get('av_2')).toEqual({
      state: 'rejected',
      reasons: ['text_wrong'],
      note: '',
    });
    expect(states.get('av_3')).toEqual({
      state: 'unchecked',
      reasons: [],
      note: '',
    });
  });

  it('treats every ad as unchecked before the first answer', () => {
    const states = qcStates(detail(), undefined, []);
    expect(Array.from(states.values()).map((mark) => mark.state)).toEqual([
      'unchecked',
      'unchecked',
      'unchecked',
    ]);
  });

  it('lays the marks not answered yet over the answer, in order', () => {
    const pending: PendingQc[] = [
      {
        assetVersionId: 'av_1',
        decision: 'rejected',
        reasons: ['other'],
        note: 'x',
      },
      { assetVersionId: 'av_1', decision: 'passed', reasons: [], note: '' },
      {
        assetVersionId: 'av_3',
        decision: 'rejected',
        reasons: ['unusable'],
        note: '',
      },
    ];
    const states = qcStates(
      detail(),
      qcOf(['av_1', 'rejected', ['other']]),
      pending
    );
    expect(states.get('av_1')?.state).toBe('passed');
    expect(states.get('av_3')).toEqual({
      state: 'rejected',
      reasons: ['unusable'],
      note: '',
    });
  });
});

describe('qcCounts and passedIds', () => {
  it('counts passed, unchecked and the claims the passed ads stand for', () => {
    const states = qcStates(
      detail(),
      qcOf(['av_1', 'passed'], ['av_2', 'rejected', ['unusable']]),
      []
    );
    expect(qcCounts(detail(), states)).toEqual({
      passed: 1,
      unchecked: 1,
      claims: 1,
    });
    expect(Array.from(passedIds(detail(), states))).toEqual(['av_1']);
  });

  it('counts one claim once however many of its ads passed', () => {
    const states = qcStates(
      detail(),
      qcOf(['av_1', 'passed'], ['av_2', 'passed']),
      []
    );
    expect(qcCounts(detail(), states)).toEqual({
      passed: 2,
      unchecked: 1,
      claims: 1,
    });
    expect(passedIds(detail(), states)).toEqual(new Set(['av_1', 'av_2']));
  });

  it('does not count an ad without a claim as a claim', () => {
    const base = detail();
    const blank = {
      ...base,
      ads: base.ads.map((item) =>
        item.asset_version_id === 'av_3' ? { ...item, angle_id: '' } : item
      ),
    };
    const states = qcStates(
      blank,
      qcOf(['av_1', 'passed'], ['av_3', 'passed']),
      []
    );
    expect(qcCounts(blank, states)).toEqual({
      passed: 2,
      unchecked: 1,
      claims: 1,
    });
  });

  it('counts two claims when ads of both passed', () => {
    const states = qcStates(
      detail(),
      qcOf(['av_1', 'passed'], ['av_3', 'passed']),
      []
    );
    expect(qcCounts(detail(), states).claims).toBe(2);
  });
});

describe('redoNote', () => {
  it('writes the fixed sentences in the reasons order, then the trimmed sentence', () => {
    const note = redoNote(['text_wrong', 'product_wrong'], '  Bigger logo. ');
    expect(note).toBe(
      'The product is drawn wrong: make its shape, ports and colours match the product photos exactly. ' +
        'Fix the text on the image: it must be spelled correctly and match the ad copy. ' +
        'Bigger logo.'
    );
  });

  it('is only the sentence for Other', () => {
    expect(redoNote(['other'], 'Use a night scene.')).toBe(
      'Use a night scene.'
    );
  });

  it('has no trailing space without a sentence, and never passes 1200 characters', () => {
    expect(redoNote(['unusable'], '   ')).toBe(
      'This image is unusable (ugly, broken or unclear): make a clean, clear, finished image.'
    );
    const all = redoNote(
      ['product_wrong', 'unsupported_claim', 'text_wrong', 'unusable', 'other'],
      'x'.repeat(500)
    );
    expect(all.length).toBeLessThanOrEqual(1200);
    expect(redoNote(['other'], 'y'.repeat(2000)).length).toBe(1200);
  });
});
