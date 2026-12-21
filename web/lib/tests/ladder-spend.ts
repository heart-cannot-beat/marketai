import type { components } from '@/lib/domain-client/generated/domain-v1';
import type { GenerationQuote } from './ladder-next';

type ImageQuote = components['schemas']['IdeasImageQuote'];
type ChecksQuote = components['schemas']['IdeasChecksQuote'];

/** What one kind of paid call may cost, as the clicked quote says it. */
function maximaOf(quote: GenerationQuote, name: 'images' | 'checks') {
  const step = quote.steps.find((one) => one.step === name);
  return {
    each: Number(step?.unit_maximum ?? 0),
    all: Number(step?.maximum_cost ?? 0),
  };
}

/** Amounts of one currency; adding them up may be off in the last places. */
const above = (amount: number, maximum: number) => amount > maximum + 1e-9;

/**
 * What one click on the ladder may still spend on pictures and their checks
 * while passing is checking (design 2026-12-18 §5.8, #383): never more than
 * its button said. The sums only hold a start back; the page shows none.
 */
export class LadderSpend {
  private readonly said: Record<
    'images' | 'checks',
    ReturnType<typeof maximaOf>
  >;
  /** What the click has started of either, at most. */
  private readonly taken = { images: 0, checks: 0 };

  constructor(clicked: GenerationQuote) {
    this.said = {
      images: maximaOf(clicked, 'images'),
      checks: maximaOf(clicked, 'checks'),
    };
  }

  /** Whether one more picture fits, with its check. */
  allowsPicture(quote: ImageQuote): boolean {
    const { said, taken } = this;
    const image = Number(quote.image_maximum_cost);
    const check = Number(quote.check_maximum_cost);
    return !(
      above(image, said.images.each) ||
      above(check, said.checks.each) ||
      // More may be missing by now than the button counted.
      above(taken.images + image, said.images.all)
    );
  }

  tookPicture(quote: ImageQuote) {
    this.taken.images += Number(quote.image_maximum_cost);
    this.taken.checks += Number(quote.check_maximum_cost);
  }

  /** The check ordered with a picture could not start: nothing was paid. */
  giveBack(quote: ImageQuote) {
    this.taken.checks -= Number(quote.check_maximum_cost);
  }

  /** Whether these checks fit beside the ordered ones. */
  allowsChecks(quote: ChecksQuote): boolean {
    const more = Number(quote.maximum_cost);
    return !above(this.taken.checks + more, this.said.checks.all);
  }

  tookChecks(quote: ChecksQuote) {
    this.taken.checks += Number(quote.maximum_cost);
  }
}
