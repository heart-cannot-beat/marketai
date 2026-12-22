import type { components } from '@/lib/domain-client/generated/domain-v1';
import type { GenerationQuote } from './ladder-next';

type ImageQuote = components['schemas']['IdeasImageQuote'];
type ChecksQuote = components['schemas']['IdeasChecksQuote'];

/** What one kind of paid call may cost, as the clicked quote says it. */
function maximaOf(
  quote: GenerationQuote,
  ...names: GenerationQuote['steps'][number]['step'][]
) {
  const step = quote.steps.find((one) => names.includes(one.step));
  return {
    each: Number(step?.unit_maximum ?? 0),
    all: Number(step?.maximum_cost ?? 0),
  };
}

/** Amounts of one currency; adding them up may be off in the last places. */
const above = (amount: number, maximum: number) => amount > maximum + 1e-9;

/**
 * What one click on the ladder may still spend while passing is checking
 * (design 2026-12-18 §5.8, #383): never more than its button said, on each
 * kind of call. The sums only hold a start back; the page shows none.
 */
export class LadderSpend {
  private readonly said: Record<
    'drafting' | 'images' | 'checks',
    ReturnType<typeof maximaOf>
  >;
  /** What the click has started of these, at most. */
  private readonly taken = { images: 0, checks: 0 };

  constructor(clicked: GenerationQuote) {
    this.said = {
      drafting: maximaOf(clicked, 'ways_of_telling', 'element_versions'),
      images: maximaOf(clicked, 'images'),
      checks: maximaOf(clicked, 'checks'),
    };
  }

  /** Whether drafting, once a click, may cost this much now. */
  allowsDrafting(maximum: string): boolean {
    return !above(Number(maximum), this.said.drafting.all);
  }

  /** Whether one more picture fits, with its check. */
  allowsPicture(quote: ImageQuote): boolean {
    const { said, taken } = this;
    const image = Number(quote.image_maximum_cost);
    const check = Number(quote.check_maximum_cost);
    return !(
      above(image, said.images.each) ||
      above(check, said.checks.each) ||
      // More may be missing by now than the button counted, and cheaper
      // pictures leave room for more checks than it said.
      above(taken.images + image, said.images.all) ||
      above(taken.checks + check, said.checks.all)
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
