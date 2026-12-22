import { factIdsOf, readableIdeas, withoutFactIds } from '@/lib/ideas/fact-ids';
import { claimChanged, claimFormStart } from '@/lib/ideas/claim-edit';
import { ad, ANGLES, check, finding, ideasDetail } from './fixtures';

/**
 * The AI cites the product's facts by their ids (`f5`), which mean nothing on
 * the page (#403). What it wrote for the user to read is shown without them.
 */
const IDS = { facts: ['f1', 'f2', 'f5', 'f6', 'f12'], guesses: ['i1', 'i3'] };
const shown = (text: string) => withoutFactIds(text, IDS);

describe('withoutFactIds (#403)', () => {
  it.each([
    [
      'Validate weatherproof rating and safety features from f5 and f6',
      'Validate weatherproof rating and safety features from the product facts',
    ],
    ['Verify range against f1.', 'Verify range against the product facts.'],
    ['f1, f2, and f5 say so.', 'The product facts say so.'],
    ['It holds. f1-f2 say so.', 'It holds. The product facts say so.'],
    ['Only f1 and i3 say so.', 'Only the product facts say so.'],
    [
      'Stated by f1/f2, not (f5 or the label).',
      'Stated by the product facts, not (the product facts or the label).',
    ],
  ])('names the product facts instead: %s', (text, words) => {
    expect(shown(text)).toBe(words);
  });

  it.each([
    [
      'Up to 30 miles per hour (Fact f1) meets the need.',
      'Up to 30 miles per hour meets the need.',
    ],
    ['It is weatherproof (f5, f6).', 'It is weatherproof.'],
    ['It charges overnight [i1].', 'It charges overnight.'],
    ['体积小、重量轻(f1)，方便携带。', '体积小、重量轻，方便携带。'],
    ['符合标准（事实 f1、f2）。', '符合标准。'],
  ])('leaves out brackets that hold nothing else: %s', (text, words) => {
    expect(shown(text)).toBe(words);
  });

  it.each([
    [
      'Matches confirmed facts f1 and f2 on speed.',
      'Matches confirmed facts on speed.',
    ],
    ['Fact f1 and f2 are cited.', 'Facts are cited.'],
    ['Inference i3 is a guess.', 'Inference is a guess.'],
    ['文案与事实f1内容一致。', '文案与事实内容一致。'],
    ['与已确认事实 f2 完全吻合。', '与已确认事实完全吻合。'],
  ])('keeps the word that is already there: %s', (text, words) => {
    expect(shown(text)).toBe(words);
  });

  it.each([
    ['20 英尺信息来自 f5，但未核实。', '20 英尺信息来自产品事实，但未核实。'],
    ['核对 f1 和 f2 的说法', '核对产品事实的说法'],
  ])('says it in Chinese in a Chinese text: %s', (text, words) => {
    expect(shown(text)).toBe(words);
  });

  it.each([
    'Fits the Kestrel i3 and other cars.',
    'Shown in pdf1 format.',
    'The f3 key is lit.',
    'The F1 circuit.',
    'Fact F1 is a race.',
    'An artifact f3 made.',
    'Rated f12b.',
    '兼容 Kestrel i3。',
    'Buying proposition is clear',
    '',
  ])('leaves everything else exactly as it is: %s', (text) => {
    expect(shown(text)).toBe(text);
  });

  it('takes only an id with a number for one: a fact may be called by a word', () => {
    expect(
      withoutFactIds('The warranty is stated.', {
        facts: ['warranty', 'two-pin'],
        guesses: [],
      })
    ).toBe('The warranty is stated.');
    expect(
      withoutFactIds('Stated in fact_2 and fact3.', {
        facts: ['fact_2', 'fact3'],
        guesses: [],
      })
    ).toBe('Stated in the product facts.');
  });
});

describe('readableIdeas (#403)', () => {
  const [angle, ...rest] = ANGLES;
  const detail = ideasDetail({
    ideas: {
      ...ideasDetail().ideas!,
      angles: [
        {
          ...angle,
          rationale: 'Charging overnight (Fact f1) saves money.',
        },
        ...rest,
      ],
    },
    ads: [
      ad('av_1', 'c1', {
        check: {
          ...check('qc_1', [
            finding('intent_1', {
              description: 'Validate the enclosure from f2',
              rationale: 'f9 is not shown.',
              suggested_fix: 'Show what f2 says.',
            }),
          ]),
          // A fact deleted since: only the check still knows its id.
          fact_ids: ['f9'],
        },
      }),
    ],
  });

  it('knows the ids of the product, and those only a check still knows', () => {
    const ids = factIdsOf(detail);
    expect(ids.facts).toEqual(expect.arrayContaining(['f1', 'f2', 'f9']));
    expect(ids.guesses).toEqual(
      detail.understanding!.inferences.map((item) => item.id)
    );
  });

  it("cleans the claims' reasons and every line of a check", () => {
    const read = readableIdeas(detail);
    expect(read.ideas!.angles[0].rationale).toBe(
      'Charging overnight saves money.'
    );
    expect(read.ads[0].check!.findings[0]).toMatchObject({
      description: 'Validate the enclosure from the product facts',
      rationale: 'The product facts is not shown.',
      suggested_fix: 'Show what the product facts says.',
    });
  });

  it('changes nothing the page sends back or compares', () => {
    const read = readableIdeas(detail);
    expect(read.revision).toBe(detail.revision);
    expect(read.understanding).toBe(detail.understanding);
    expect(read.ideas!.combinations).toBe(detail.ideas!.combinations);
    expect(read.ideas!.angles[0].proposition).toBe(angle.proposition);
    expect(read.ideas!.angles[0].fact_ids).toBe(angle.fact_ids);
    expect(read.ads[0].check!.fact_ids).toEqual(['f9']);
    // Opening the claim form and saving it as it is changes nothing.
    const claim = read.ideas!.angles[0];
    expect(claimChanged(read, claim, claimFormStart(read, claim))).toBe(false);
  });

  it('gives back the same ideas when there is nothing to clean', () => {
    const plain = ideasDetail();
    expect(readableIdeas(plain)).toBe(plain);
  });

  it('reads ideas that are not drafted yet', () => {
    const early = ideasDetail({ ideas: null, understanding: null, ads: [] });
    expect(readableIdeas(early)).toBe(early);
  });
});
