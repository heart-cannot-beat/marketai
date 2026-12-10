/**
 * Verifies `generate_allowlist.ts` emits real Zod query schemas (instead of
 * the old hardcoded `querySchema: null`) — see `scripts/generate_allowlist.ts`
 * and `scripts/lib/spec.ts#extractQueryParams` (Issue #27 Task 6). Runs
 * against the GENERATED allowlist produced by `bash scripts/generate_all.sh`.
 *
 * `list_library_entries` (contracts/openapi/marketai-domain-v1.json) declares
 * four query params: `entry_type` (string, optional), `include_archived`
 * (boolean, optional, default `false`), `cursor` (string, optional), `limit`
 * (integer, optional, default `50`, min `1`, max `100`). `get_identity_probe`
 * declares none.
 */
import { DOMAIN_ALLOWLIST } from '@/lib/domain-client/generated/allowlist';

describe('generated query schemas', () => {
  const listEntries = DOMAIN_ALLOWLIST.find(
    (e) => e.operationId === 'list_library_entries'
  );

  test('list_library_entries has a query schema', () => {
    expect(listEntries).toBeDefined();
    expect(listEntries!.querySchema).not.toBeNull();
  });

  test('list_library_entries accepts valid params', () => {
    const schema = listEntries!.querySchema!;
    const result = schema.safeParse({ entry_type: 'product', limit: '50' });
    expect(result.success).toBe(true);
  });

  test('list_library_entries rejects invalid limit', () => {
    const schema = listEntries!.querySchema!;
    const result = schema.safeParse({ limit: '999' });
    // limit max is 100
    expect(result.success).toBe(false);
  });

  test('operations without query params have null schema', () => {
    const identityProbe = DOMAIN_ALLOWLIST.find(
      (e) => e.operationId === 'get_identity_probe'
    );
    expect(identityProbe!.querySchema).toBeNull();
  });

  test('list_library_entries rejects unknown query param', () => {
    const schema = listEntries!.querySchema!;
    const result = schema.safeParse({ unknown_param: 'foo' });
    // .strict() rejects unknown keys — parameter-injection defense.
    expect(result.success).toBe(false);
  });

  test('integer coercion handles non-numeric string', () => {
    const schema = listEntries!.querySchema!;
    const result = schema.safeParse({ limit: 'not-a-number' });
    expect(result.success).toBe(false);
  });

  test('boolean params parse "true"/"1" to true and "false"/"0" to false', () => {
    const schema = listEntries!.querySchema!;
    const parsed = (value: string) => {
      const result = schema.safeParse({ include_archived: value });
      return result.success
        ? (result.data as { include_archived: boolean }).include_archived
        : 'invalid';
    };
    expect(parsed('true')).toBe(true);
    expect(parsed('1')).toBe(true);
    expect(parsed('false')).toBe(false);
    expect(parsed('0')).toBe(false);
  });

  test('boolean params reject anything else instead of treating it as true', () => {
    // z.coerce.boolean() is JS `Boolean(value)`: "false" would arrive as true. The generator parses strictly.
    const schema = listEntries!.querySchema!;
    for (const value of ['yes', 'maybe', 'FALSE', '']) {
      expect(schema.safeParse({ include_archived: value }).success).toBe(false);
    }
  });

  test('a required boolean query param keeps "false" (get_marketing_ladder_quote)', () => {
    const quote = DOMAIN_ALLOWLIST.find(
      (e) => e.operationId === 'get_marketing_ladder_quote'
    );
    expect(quote).toBeDefined();
    const schema = quote!.querySchema!;
    const base = { target_cost: '40', round_budget: '400', duration_days: '7' };
    const parsed = (value: string) => {
      const result = schema.safeParse({ ...base, adds_to_cart_tracked: value });
      return result.success
        ? (result.data as { adds_to_cart_tracked: boolean })
            .adds_to_cart_tracked
        : 'invalid';
    };
    expect(parsed('false')).toBe(false);
    expect(parsed('true')).toBe(true);
    expect(parsed('yes')).toBe('invalid');
    // The fourth answer is required: leaving it out is not "false".
    expect(schema.safeParse(base).success).toBe(false);
  });

  test('a repeated query key is a list, one value or many (get_marketing_ladder_round_quote)', () => {
    const quote = DOMAIN_ALLOWLIST.find(
      (e) => e.operationId === 'get_marketing_ladder_round_quote'
    );
    expect(quote).toBeDefined();
    const schema = quote!.querySchema!;
    const base = {
      kind: 'new_claims',
      round_budget: '200',
      duration_days: '7',
    };
    const claims = (value?: string | string[]) => {
      const result = schema.safeParse(
        value === undefined ? base : { ...base, claim_ids: value }
      );
      return result.success
        ? (result.data as { claim_ids?: string[] }).claim_ids
        : 'invalid';
    };
    // The proxy hands over a single value as a plain string and repeated ones as an array.
    expect(claims('a3')).toEqual(['a3']);
    expect(claims(['a3', 'a1'])).toEqual(['a3', 'a1']);
    expect(claims()).toBeUndefined();
    expect(claims(Array.from({ length: 13 }, (_, n) => `a${n}`))).toBe(
      'invalid'
    );
  });

  test('limit defaults to 50 when omitted', () => {
    const schema = listEntries!.querySchema!;
    const result = schema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { limit: number }).limit).toBe(50);
    }
  });

  test('include_archived defaults to false when omitted', () => {
    const schema = listEntries!.querySchema!;
    const result = schema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(
        (result.data as { include_archived: boolean }).include_archived
      ).toBe(false);
    }
  });

  test('limit minimum is 1', () => {
    const schema = listEntries!.querySchema!;
    const result = schema.safeParse({ limit: '0' });
    expect(result.success).toBe(false);
  });

  test('entry_type and cursor accept plain strings', () => {
    const schema = listEntries!.querySchema!;
    const result = schema.safeParse({
      entry_type: 'ad_copy',
      cursor: 'opaque-cursor-value',
    });
    expect(result.success).toBe(true);
  });
});
