/**
 * The platform's own billing unit for a dollar ceiling (plan D8): a static
 * table here, because the API adds no field. A supplier that bills in US
 * dollars has no entry.
 */
export const PLATFORM_UNITS: Readonly<
  Record<string, { unit: string; perUsdDigits: number }>
> = {
  // 1 Gem = $0.001, so the amount is the dollars shifted three places.
  mage: { unit: 'gems', perUsdDigits: 3 },
};

/**
 * The ceiling in the platform's unit, rounded up so it is never below what
 * the dollar figure confirms. The arithmetic is on the decimal string: a
 * float product would turn `0.009 × 1000` into something above 9.
 */
export function platformUnits(
  provider: string,
  usd: string
): { unit: string; amount: number } | null {
  const entry = Object.hasOwn(PLATFORM_UNITS, provider)
    ? PLATFORM_UNITS[provider]
    : undefined;
  const match = /^(\d+)(?:\.(\d+))?$/.exec(usd.trim());
  if (!entry || !match) return null;
  const fraction = match[2] ?? '';
  const kept = fraction
    .slice(0, entry.perUsdDigits)
    .padEnd(entry.perUsdDigits, '0');
  const rest = fraction.slice(entry.perUsdDigits);
  let amount = Number(match[1] + kept);
  if (/[1-9]/.test(rest)) amount += 1;
  return Number.isSafeInteger(amount) ? { unit: entry.unit, amount } : null;
}
