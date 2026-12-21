import type { GenerationQuote } from '@/lib/tests/ladder-next';
import { LadderSpend } from '@/lib/tests/ladder-spend';
import { checksQuote, imageQuote } from '../../components/ideas/fixtures';

/** What the clicked button said: so many of each, at most so much for one. */
function spend(images: [number, string], checks: [number, string]) {
  const step = (name: string, [quantity, unit]: [number, string]) => ({
    step: name,
    quantity,
    unit_maximum: unit,
    maximum_cost: String(quantity * Number(unit)),
  });
  return new LadderSpend({
    steps: [step('images', images), step('checks', checks)],
  } as unknown as GenerationQuote);
}
const picture = (image: string, check: string) =>
  imageQuote({ image_maximum_cost: image, check_maximum_cost: check });
const checks = (cost: string) => checksQuote({ maximum_cost: cost });

describe('LadderSpend (#383)', () => {
  it('compares amounts as numbers, not as text', () => {
    const left = spend([1, '9.50'], [1, '9.50']);
    expect(left.allowsPicture(picture('9.500000', '9.5'))).toBe(true);
    expect(left.allowsPicture(picture('10.00', '0'))).toBe(false);
    expect(left.allowsPicture(picture('0', '10.00'))).toBe(false);
  });

  it('allows as many pictures as the button said, to the last one', () => {
    // 0.1 + 0.1 + 0.1 is more than 0.3 in floating point.
    const left = spend([3, '0.1'], [3, '0.1']);
    for (let n = 0; n < 3; n += 1) {
      expect(left.allowsPicture(picture('0.1', '0.1'))).toBe(true);
      left.tookPicture(picture('0.1', '0.1'));
    }
    expect(left.allowsPicture(picture('0.1', '0'))).toBe(false);
  });

  it('allows the checks the ordered ones leave room for', () => {
    const left = spend([1, '0.25'], [2, '0.1']);
    expect(left.allowsChecks(checks('0.2'))).toBe(true);
    left.tookPicture(picture('0.25', '0.1'));
    expect(left.allowsChecks(checks('0.2'))).toBe(false);
    expect(left.allowsChecks(checks('0.1'))).toBe(true);
    left.tookChecks(checks('0.1'));
    expect(left.allowsChecks(checks('0.01'))).toBe(false);
  });

  it('has the money of an ordered check that could not start again', () => {
    const left = spend([1, '0.25'], [1, '0.1']);
    left.tookPicture(picture('0.25', '0.1'));
    expect(left.allowsChecks(checks('0.1'))).toBe(false);
    left.giveBack(picture('0.25', '0.1'));
    expect(left.allowsChecks(checks('0.1'))).toBe(true);
  });

  it('allows nothing the button did not speak of', () => {
    const left = new LadderSpend({ steps: [] } as unknown as GenerationQuote);
    expect(left.allowsPicture(picture('0.01', '0'))).toBe(false);
    expect(left.allowsChecks(checks('0.01'))).toBe(false);
    expect(left.allowsPicture(picture('0', '0'))).toBe(true);
  });
});
