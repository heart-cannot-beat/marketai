import {
  checkView,
  ideasView,
  stillWorking,
  withKept,
} from '@/lib/ideas/ideas-view';
import env from '@/lib/env';
import { ad, check, ideasDetail } from './fixtures';

/** How the ideas page reads `get_marketing_ideas` (#196). */
describe('ideasView', () => {
  it('places each ad, image being made, failure and missing image under its claim', () => {
    const view = ideasView(ideasDetail());
    expect(
      view.claims.map((claim) => [
        claim.number,
        claim.slots.map((slot) => slot.kind),
      ])
    ).toEqual([
      [1, ['ad', 'ad']],
      [2, ['ad', 'ad']],
      [3, ['making', 'failed']],
    ]);
    expect(view).toMatchObject({
      adCount: 4,
      keptCount: 1,
      makingCount: 1,
      withoutPhotoCount: 1,
      earlier: [],
    });
  });

  it('keeps an older image beside a newer attempt at the same ad', () => {
    const view = ideasView(
      ideasDetail({
        ads: [ad('av_1', 'c1')],
        pending: [{ combination_id: 'c1', state: 'running' }],
      })
    );
    expect(view.claims[0].slots.map((slot) => slot.kind)).toEqual([
      'ad',
      'making',
      'not_made',
    ]);
  });

  it('keeps ads whose ad or claim the ideas no longer list', () => {
    const redrafted = ad('av_old', 'c_gone', {
      angle_id: 'a1',
      expression_id: 'e2',
    });
    const orphan = ad('av_orphan', 'c_gone', {
      angle_id: 'a_gone',
      expression_id: 'e_gone',
    });
    const view = ideasView(
      ideasDetail({ ads: [redrafted, orphan], pending: [] })
    );
    const underClaim = view.claims[0].slots.find(
      (slot) => slot.kind === 'ad' && slot.ad.asset_version_id === 'av_old'
    );
    expect(underClaim).toMatchObject({
      headline: null,
      telling: { name: 'App demo' },
    });
    expect(view.earlier).toEqual([
      expect.objectContaining({ kind: 'ad', telling: null, headline: null }),
    ]);
    expect(view.adCount).toBe(2);
  });

  it('an image with an unknown outcome is its own slot: not being made, nothing to wait for (#377)', () => {
    const detail = ideasDetail({
      pending: [
        {
          combination_id: 'c5',
          state: 'uncertain',
          run_id: 'gr_9',
          provider: 'mage',
        },
        {
          combination_id: 'c6',
          state: 'failed',
          reason: 'mage_handle_in_prompt',
        },
      ],
    });
    const view = ideasView(detail);
    expect(view.claims[2].slots).toEqual([
      expect.objectContaining({
        kind: 'uncertain',
        runId: 'gr_9',
        provider: 'mage',
      }),
      expect.objectContaining({
        kind: 'failed',
        reason: 'mage_handle_in_prompt',
      }),
    ]);
    expect(view.makingCount).toBe(0);
    expect(stillWorking(detail)).toBe(false);
  });

  it('says whether anything is still on its way', () => {
    expect(stillWorking(ideasDetail())).toBe(true);
    expect(
      stillWorking(
        ideasDetail({ pending: [{ combination_id: 'c6', state: 'failed' }] })
      )
    ).toBe(false);
    const drafting = ideasDetail({ pending: [] });
    drafting.latest_call = { ...drafting.latest_call!, state: 'running' };
    expect(stillWorking(drafting)).toBe(true);
    expect(stillWorking(undefined)).toBe(false);
  });

  it('waits for an image its generation still looks at, while passing is checking (#383)', () => {
    // Its ordered check comes only after that; until then none is on its way.
    const looked = ad('av_1', 'c1', {
      reasons: [{ code: 'image_check_in_progress' }, { code: 'check_missing' }],
    });
    const detail = ideasDetail({ ads: [looked], pending: [] });
    expect(stillWorking(detail)).toBe(false);
    env.passIsCheckEnabled = true;
    try {
      expect(stillWorking(detail)).toBe(true);
      const missing = ad('av_1', 'c1', {
        reasons: [{ code: 'check_missing' }],
      });
      expect(stillWorking(ideasDetail({ ads: [missing], pending: [] }))).toBe(
        false
      );
    } finally {
      env.passIsCheckEnabled = false;
    }
  });

  it('waits for a check ordered with the image before the check itself is there (#382)', () => {
    const ordered = ad('av_1', 'c1', {
      reasons: [{ code: 'check_in_progress' }],
    });
    const detail = ideasDetail({ ads: [ordered], pending: [] });
    expect(stillWorking(detail)).toBe(true);
    expect(checkView(ordered, detail)).toBe('checking');

    // Without that reason nobody is on the way to it: the user starts one.
    const missing = ad('av_1', 'c1', { reasons: [{ code: 'check_missing' }] });
    const still = ideasDetail({ ads: [missing], pending: [] });
    expect(stillWorking(still)).toBe(false);
    expect(checkView(missing, still)).toBe('unchecked');

    const done = ad('av_1', 'c1', { check: check('maqc_1') });
    expect(checkView(done, ideasDetail({ ads: [done], pending: [] }))).toBe(
      'clear'
    );
  });

  it('sets one keep mark and leaves the others', () => {
    const detail = withKept(ideasDetail(), 'av_2', true);
    expect(detail.ads.map((item) => item.kept)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
