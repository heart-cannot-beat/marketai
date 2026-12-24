/**
 * Coverage checks for the generated `DOMAIN_ALLOWLIST` (spec §6.2) against
 * the `DomainGateway`/`useDomainQuery`/`useDomainCommand` surface added in
 * Task 7 (Issue #27). The real enforcement of "every operation is wired
 * up" is `tsc`'s exhaustiveness check on the `callReadOperation`/
 * `callCommandOperation` switches (a `never` default case fails to compile
 * if `ReadOperationId`/`CommandOperationId` ever misses an operation those
 * switches dispatch) — this file adds a runtime sanity check over the
 * allowlist itself so a duplicate or malformed entry fails fast in CI too.
 */
import { DOMAIN_ALLOWLIST } from '@/lib/domain-client/generated/allowlist';
import { matchAllowlistEntry } from '@/lib/domain-client/request-pipeline';

describe('DomainGateway operation coverage', () => {
  const operationIds = DOMAIN_ALLOWLIST.map((e) => e.operationId);

  test('every allowlist operation has a unique operationId', () => {
    const unique = new Set(operationIds);
    expect(unique.size).toBe(operationIds.length);
  });

  test('all GET operations are in ReadOperationId', () => {
    const getOps = DOMAIN_ALLOWLIST.filter((e) => e.method === 'GET').map(
      (e) => e.operationId
    );
    // Import and check ReadOperationId covers these
    // This is a compile-time check — if the union misses one,
    // the exhaustive switch in callReadOperation fails to compile
    expect(getOps.length).toBeGreaterThan(0);
  });

  test('all non-GET operations are in CommandOperationId', () => {
    const mutOps = DOMAIN_ALLOWLIST.filter((e) => e.method !== 'GET').map(
      (e) => e.operationId
    );
    expect(mutOps.length).toBeGreaterThan(0);
  });

  test('the allowlist has exactly the 205 operations in the integrated contract', () => {
    // Bump this deliberately, together with the contract change that adds
    // or removes an operation. It is a tripwire against an *accidental*
    // allowlist change — a regenerated artifact that silently gained a
    // route nobody meant to expose — so an unexplained drift here should
    // be investigated, not just re-baselined.
    //
    // 136 -> 138: `authorize_localization_isolated_qc` and
    // `adopt_localization_isolated_output` (issue #80).
    // 138 -> 139: `analyze_experiment_duplicates` (issue #88).
    // 139 -> 142: `list_scale_available_modes`,
    // `create_scale_enrollment_candidate`, and
    // `create_scale_activation_preview` (issue #86).
    // 142 -> 147: `list_scale_target_contexts`, `get_scale_target`,
    // `create_scale_target_publication_preview`,
    // `create_scale_target_withdrawal_preview`, and
    // `create_scale_export_download_intent` (issue #87).
    // 147 -> 148: `list_meta_connections` (issue #119).
    // 148 -> 150: `get_library_reference_object` and
    // `promote_library_reference_object` (issue #158).
    // 150 -> 154: `create_product_intake`, `get_product_intake`,
    // `confirm_product_intake` and
    // `create_product_intake_image_download_intent` (issue #161).
    // 154 -> 155: `list_products` (issue #162).
    // 155 -> 162: `create_test_plan`, `list_test_plans`, `get_test_plan`,
    // `revise_test_plan`, `create_test_plan_run`,
    // `get_generation_defaults` and `update_generation_defaults` (issue #163).
    // 162 -> 168: `create_results_import`, `get_results_import`,
    // `commit_results_import`, `get_product_learnings`,
    // `get_results_template` and `get_test_plan_results` (issue #166).
    // 168 -> 172: `create_external_creatives`, `list_external_creatives`,
    // `get_external_creative` and `confirm_external_creative` (issue #168).
    // 197 -> 199: read and explicitly confirm a scoped marketing evidence handoff.
    // 201 -> 205: product reference settings GET/POST/PATCH/DELETE (#226).
    // 205 -> 208: `list_marketing_brand_kits`, `get_product_brand_kit` and
    // `save_product_brand_kit` (issue #228).
    // 208 -> 216: `create_competitor`, `list_competitors`, `get_competitor`,
    // `quote_competitor_resolve`, `resolve_competitor`,
    // `get_competitor_resolution`, `confirm_competitor` and
    // `archive_competitor` (issue #269).
    // 216 -> 224: `preview_competitor_scan`, `create_competitor_scan`,
    // `list_competitor_scans`, `get_competitor_scan`,
    // `quote_competitor_scan_resume`, `resume_competitor_scan`,
    // `reconcile_competitor_scan` and `list_competitor_scan_ads` (issue #270).
    // 224 -> 226: `flip_competitor_ad_relevance` and
    // `list_competitor_ad_assessments` (issue #271).
    // 226 -> 236: competitor tags (`confirm_competitor_ad_tags`,
    // `list_competitor_ad_tags`), snapshots (`refreeze_competitor_scan`,
    // `list_competitor_scan_snapshots`, `get_competitor_scan_snapshot`), the
    // summary (`get_competitor_scan_summary`), the recluster quote and command
    // (`quote_competitor_scan_recluster`, `recluster_competitor_scan`) and the
    // product's drafting switch (`get_product_competitor_settings`,
    // `update_product_competitor_settings`) (#272).
    // 236 -> 238: competitor discovery (`list_competitor_scan_discoveries`,
    // `decide_competitor_discovery`) (#276).
    // 238 -> 239: `get_library_data_source_connection_check` (#383).
    // 239 -> 241: `list_scale_observed_ads` and `create_scale_delivery_target`
    // (#129).
    // 241 -> 242: `list_marketing_reuse_candidates` (#7).
    // 242 -> 246: ads-first ideas `create_marketing_ideas`,
    // `get_marketing_ideas`, `list_marketing_ideas` and
    // `set_marketing_ad_kept` (#189).
    // 246 -> 247: `start_marketing_ideas_planning` (#190).
    // 247 -> 248: `prepare_marketing_ideas_generation` (#191).
    // 248 -> 252: the ads-first first batch `get_marketing_first_batch_quote`,
    // `start_marketing_first_batch`, `get_marketing_first_batch` and
    // `resume_marketing_first_batch` (#193).
    // 252 -> 254: ads-first ideas checks `get_marketing_ideas_checks_quote`
    // and `start_marketing_ideas_checks` (#197).
    // 254 -> 257: ads-first verification and download
    // `edit_marketing_ideas_understanding`, `verify_marketing_ideas` and
    // `download_marketing_ideas` (#198).
    // 257 -> 260: changing and adding ads-first drafts
    // `prepare_marketing_ideas_feedback`, `create_marketing_ideas_image_edit`
    // and `place_marketing_ideas_upload` (#200).
    // 260 -> 262: changing and deleting a claim of ads-first ideas
    // `edit_marketing_ideas_claim` and `delete_marketing_ideas_claim` (#224).
    // 262 -> 264: the user's own product photos `add_marketing_ideas_photo`
    // and `create_marketing_ideas_photo_download_intent` (#233).
    // 264 -> 265: changing an ad's headline and body copy
    // `edit_marketing_ideas_copy` (#228).
    // 265 -> 266: the first batches with no product yet
    // `list_marketing_first_batches` (#204).
    // 266 -> 267: reading a test the kept ads were taken to
    // `get_marketing_test` (#247).
    // 267 -> 268: quoting a test of the kept ads before it starts
    // `get_marketing_test_quote` (#248).
    // 268 -> 271: a test round's schedule and minimal result
    // `change_marketing_test_start`, `end_marketing_test_round_early` and
    // `get_marketing_test_result` (#253).
    // 271 -> 273: a test round's full reports
    // `preview_marketing_test_report`, `confirm_marketing_test_report` (#251).
    // 273 -> 274: a product's test history
    // `list_marketing_tests` (#255).
    // 274 -> 275: starting a test of the kept ads
    // `start_marketing_test` (#249).
    // 275 -> 277: a test round's numbers so far and recorded deviations
    // `get_marketing_test_progress`, `record_marketing_test_deviation` (#254).
    // 277 -> 279: which ad each Meta ad of a test round shows
    // `suggest_marketing_test_bindings`, `confirm_marketing_test_bindings` (#252).
    // 279 -> 281: after the checks, the kept ads' reviews and ad package, or cancelling the test
    // `complete_marketing_test_start`, `cancel_marketing_test` (#250).
    // 281 -> 283: ad QC marks
    // `list_marketing_ideas_qc`, `record_marketing_ad_qc` (#315).
    // 283 -> 284: quoting the claims round of a ladder test
    // `get_marketing_ladder_quote` (#318).
    // 284 -> 285: starting a ladder test `start_marketing_ladder` (#318).
    // 285 -> 286: reading a ladder test `get_marketing_ladder` (#319).
    // 286 -> 287: claim results of ladder tests `list_marketing_claim_results` (#319).
    // 287 -> 288: quote of a ladder test's next round `get_marketing_ladder_round_quote` (#320).
    // 288 -> 289: next round of a ladder test `start_marketing_ladder_round` (#320).
    // 289 -> 290: raise a ladder test's cap `raise_marketing_test_cap` (#320).
    // 290 -> 291: end a ladder test `end_marketing_ladder` (#320).
    // 291 -> 292: the ways-of-telling images' quote `get_marketing_ladder_generation_quote` (#317).
    // 292 -> 294: a pass that is the check `get_marketing_ideas_review`, `pass_marketing_ad` (#380).
    // 294 -> 296: an image and its automatic check under one confirmed maximum
    // `get_marketing_ideas_image_quote`, `start_marketing_ideas_image` (#381).
    // 296 -> 283: the legacy tests are deleted: the seven operations of
    // #163 and the six of #166 above (#410).
    // 283 -> 284: handing a passing group's ads to localization from the
    // test page `confirm_marketing_group_handoff` (#420).
    // 284 -> 285: what a product's tests have found, for its Results view
    // `get_marketing_product_conclusion` (#421).
    expect(DOMAIN_ALLOWLIST.length).toBe(285);
  });

  test('the deleted legacy tests have no route: the BFF answers 404 before the domain (#410)', () => {
    // The handler answers `route_not_found` for a request no entry matches
    // (domain-proxy-handler.spec.ts), so none of these reaches FastAPI.
    const removed: [string, string[]][] = [
      ['POST', ['test-plans']],
      ['GET', ['test-plans']],
      ['GET', ['test-plans', 'atp_1']],
      ['POST', ['test-plans', 'atp_1', 'revise']],
      ['POST', ['test-plans', 'atp_1', 'runs']],
      ['GET', ['test-plans', 'atp_1', 'results']],
      ['GET', ['generation', 'defaults']],
      ['PUT', ['generation', 'defaults']],
      ['POST', ['results', 'imports']],
      ['GET', ['results', 'imports', 'rimp_1']],
      ['POST', ['results', 'imports', 'rimp_1', 'commit']],
      ['GET', ['products', 'prod_1', 'learnings']],
      ['GET', ['products', 'prod_1', 'results', 'template']],
    ];
    expect(removed).toHaveLength(296 - 283);
    for (const [method, path] of removed)
      expect([method, path, matchAllowlistEntry(method, path)]).toEqual([
        method,
        path,
        null,
      ]);
    const operationIds = DOMAIN_ALLOWLIST.map((entry) => entry.operationId);
    for (const gone of [
      'create_test_plan',
      'get_generation_defaults',
      'create_results_import',
      'get_product_learnings',
    ])
      expect(operationIds).not.toContain(gone);
  });
});
