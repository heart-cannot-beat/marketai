/**
 * GENERATED FILE — do not edit by hand.
 * Generator: scripts/generate_allowlist.ts
 * Sources: contracts/openapi/marketai-domain-v1.json, contracts/openapi/marketai-domain-v1-policy.json
 * Regenerate with scripts/generate_all.sh — CI fails the build on drift.
 */
import type { AnyAllowlistEntry } from '../allowlist-types';
import { z } from 'zod';
import { REQUEST_VALIDATORS } from './validators';

export const DOMAIN_ALLOWLIST = [
  {
    operationId: 'activate_scale_enrollment',
    method: 'PUT',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/enrollments/:enrollment_id/activate',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/enrollments/{enrollment_id}/activate',
    pathParams: ['meta_mode', 'enrollment_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.activate_scale_enrollment,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'add_experiment_entry',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/experiments/:experiment_id/entries',
    fastapiPathTemplate: '/api/v1/experiments/{experiment_id}/entries',
    pathParams: ['experiment_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.add_experiment_entry,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'add_marketing_ideas_photo',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas/:project_id/photos',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/photos',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.add_marketing_ideas_photo,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 1024,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'add_product_reference',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/products/:product_id/references',
    fastapiPathTemplate: '/api/v1/products/{product_id}/references',
    pathParams: ['product_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.add_product_reference,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 1048576,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'adopt_localization_isolated_output',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/localization/batches/:batch_id/items/:item_id/attempts/:attempt_id/adopt',
    fastapiPathTemplate:
      '/api/v1/localization/batches/{batch_id}/items/{item_id}/attempts/{attempt_id}/adopt',
    pathParams: ['batch_id', 'item_id', 'attempt_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'analyze_experiment_duplicates',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/experiments/:experiment_id/duplicate-analysis',
    fastapiPathTemplate:
      '/api/v1/experiments/{experiment_id}/duplicate-analysis',
    pathParams: ['experiment_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'apply_library_template',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/versions/:template_version_id/apply',
    fastapiPathTemplate: '/api/v1/library/versions/{template_version_id}/apply',
    pathParams: ['template_version_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.apply_library_template,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'approve_localization_copy',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/localization/batches/:batch_id/approve-copy',
    fastapiPathTemplate: '/api/v1/localization/batches/{batch_id}/approve-copy',
    pathParams: ['batch_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.approve_localization_copy,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'archive_competitor',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/competitors/:competitor_id/archive',
    fastapiPathTemplate: '/api/v1/competitors/{competitor_id}/archive',
    pathParams: ['competitor_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'archive_library_entry',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/library/entries/:entry_id/archive',
    fastapiPathTemplate: '/api/v1/library/entries/{entry_id}/archive',
    pathParams: ['entry_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.archive_library_entry,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'authorize_localization_isolated_qc',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/localization/batches/:batch_id/items/:item_id/attempts/:attempt_id/authorize-isolated-qc',
    fastapiPathTemplate:
      '/api/v1/localization/batches/{batch_id}/items/{item_id}/attempts/{attempt_id}/authorize-isolated-qc',
    pathParams: ['batch_id', 'item_id', 'attempt_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'bind_credential',
    method: 'PUT',
    bffPattern:
      '/api/domain/v1/w/:slug/credentials/:credential_version_id/bindings/:scope',
    fastapiPathTemplate:
      '/api/v1/credentials/{credential_version_id}/bindings/{scope}',
    pathParams: ['credential_version_id', 'scope'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.bind_credential,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'bind_experiment_candidate',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/experiments/:experiment_id/candidates/:candidate_id/bind',
    fastapiPathTemplate:
      '/api/v1/experiments/{experiment_id}/candidates/{candidate_id}/bind',
    pathParams: ['experiment_id', 'candidate_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.bind_experiment_candidate,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'bind_library_data_source_credential',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/entries/:data_source_entry_id/credential-binding',
    fastapiPathTemplate:
      '/api/v1/library/entries/{data_source_entry_id}/credential-binding',
    pathParams: ['data_source_entry_id'],
    querySchema: null,
    requestBodyValidator:
      REQUEST_VALIDATORS.bind_library_data_source_credential,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'bind_library_reference',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/library/entries/:entry_id/bind',
    fastapiPathTemplate: '/api/v1/library/entries/{entry_id}/bind',
    pathParams: ['entry_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.bind_library_reference,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'bind_marketing_delivery',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/rounds/:round_id/bindings',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/bindings',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.bind_marketing_delivery,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'cancel_generation_run',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/generation/runs/:run_id/cancel',
    fastapiPathTemplate: '/api/v1/generation/runs/{run_id}/cancel',
    pathParams: ['run_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'cancel_localization_batch',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/localization/batches/:batch_id/cancel',
    fastapiPathTemplate: '/api/v1/localization/batches/{batch_id}/cancel',
    pathParams: ['batch_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'cancel_marketing_test',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/tests/:test_id/cancel',
    fastapiPathTemplate: '/api/v1/marketing/tests/{test_id}/cancel',
    pathParams: ['test_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.cancel_marketing_test,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 4096,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'change_marketing_test_start',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/tests/:test_id/rounds/:round_id/start-date',
    fastapiPathTemplate:
      '/api/v1/marketing/tests/{test_id}/rounds/{round_id}/start-date',
    pathParams: ['test_id', 'round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.change_marketing_test_start,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 2048,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'check_library_data_source_connection',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/entries/:data_source_entry_id/connection-checks',
    fastapiPathTemplate:
      '/api/v1/library/entries/{data_source_entry_id}/connection-checks',
    pathParams: ['data_source_entry_id'],
    querySchema: null,
    requestBodyValidator:
      REQUEST_VALIDATORS.check_library_data_source_connection,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'clone_library_product',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/versions/:version_id/clone-product',
    fastapiPathTemplate: '/api/v1/library/versions/{version_id}/clone-product',
    pathParams: ['version_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.clone_library_product,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'close_marketing_round',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/rounds/:round_id/close',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/close',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.close_marketing_round,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'close_scale_enrollment',
    method: 'PUT',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/enrollments/:enrollment_id/close',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/enrollments/{enrollment_id}/close',
    pathParams: ['meta_mode', 'enrollment_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.close_scale_enrollment,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'commit_results_import',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/results/imports/:import_id/commit',
    fastapiPathTemplate: '/api/v1/results/imports/{import_id}/commit',
    pathParams: ['import_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'complete_marketing_test_start',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/tests/:test_id/package',
    fastapiPathTemplate: '/api/v1/marketing/tests/{test_id}/package',
    pathParams: ['test_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.complete_marketing_test_start,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 131072,
    maxResponseBytes: 1048576,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'confirm_competitor',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/competitors/:competitor_id/confirm',
    fastapiPathTemplate: '/api/v1/competitors/{competitor_id}/confirm',
    pathParams: ['competitor_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_competitor,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'confirm_competitor_ad_tags',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/competitor-scans/:scan_id/ads/:ad_id/tags',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/ads/{ad_id}/tags',
    pathParams: ['scan_id', 'ad_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_competitor_ad_tags,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'confirm_experiment_proposal',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/experiments/:experiment_id/proposals/:proposal_id/confirm',
    fastapiPathTemplate:
      '/api/v1/experiments/{experiment_id}/proposals/{proposal_id}/confirm',
    pathParams: ['experiment_id', 'proposal_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_experiment_proposal,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'confirm_external_creative',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/external-creatives/:external_creative_id/confirm',
    fastapiPathTemplate:
      '/api/v1/external-creatives/{external_creative_id}/confirm',
    pathParams: ['external_creative_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_external_creative,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 32768,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'confirm_localization_batch',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/localization/batches/:batch_id/confirm',
    fastapiPathTemplate: '/api/v1/localization/batches/{batch_id}/confirm',
    pathParams: ['batch_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_localization_batch,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'confirm_marketing_ai_qc',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/rounds/:round_id/ai-qc/confirm',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/ai-qc/confirm',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_marketing_ai_qc,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'confirm_marketing_metrics',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/rounds/:round_id/metrics/confirm',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/metrics/confirm',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_marketing_metrics,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'confirm_marketing_test_bindings',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/tests/:test_id/rounds/:round_id/bindings',
    fastapiPathTemplate:
      '/api/v1/marketing/tests/{test_id}/rounds/{round_id}/bindings',
    pathParams: ['test_id', 'round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_marketing_test_bindings,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 2097152,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'confirm_marketing_test_report',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/tests/:test_id/rounds/:round_id/report/confirm',
    fastapiPathTemplate:
      '/api/v1/marketing/tests/{test_id}/rounds/{round_id}/report/confirm',
    pathParams: ['test_id', 'round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_marketing_test_report,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 2097152,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'confirm_meta_launch_preview',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/launch/previews/:preview_id/confirm',
    fastapiPathTemplate: '/api/v1/launch/previews/{preview_id}/confirm',
    pathParams: ['preview_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_meta_launch_preview,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'confirm_product_intake',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/products/intake/:intake_id/confirm',
    fastapiPathTemplate: '/api/v1/products/intake/{intake_id}/confirm',
    pathParams: ['intake_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_product_intake,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'confirm_spend_guardrail',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/spend-guardrail/confirm',
    fastapiPathTemplate: '/api/v1/spend-guardrail/confirm',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.confirm_spend_guardrail,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'convert_scale_advice_occurrence',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/advice-occurrences/:occurrence_id/convert',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/advice-occurrences/{occurrence_id}/convert',
    pathParams: ['meta_mode', 'occurrence_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.convert_scale_advice_occurrence,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_competitor',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/competitors',
    fastapiPathTemplate: '/api/v1/competitors',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_competitor,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_competitor_scan',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans',
    fastapiPathTemplate: '/api/v1/competitor-scans',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_competitor_scan,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_credential',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/credentials',
    fastapiPathTemplate: '/api/v1/credentials',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_credential,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_download_intent',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/download-intents',
    fastapiPathTemplate: '/api/v1/download-intents',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_download_intent,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_experiment',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/experiments',
    fastapiPathTemplate: '/api/v1/experiments',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_experiment,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_external_creatives',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/external-creatives',
    fastapiPathTemplate: '/api/v1/external-creatives',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_external_creatives,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 1048576,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_generation_asset_review',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/generation/asset-versions/:version_id/reviews',
    fastapiPathTemplate:
      '/api/v1/generation/asset-versions/{version_id}/reviews',
    pathParams: ['version_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_generation_asset_review,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_generation_asset_version_download_intent',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/generation/asset-versions/:version_id/download-intent',
    fastapiPathTemplate:
      '/api/v1/generation/asset-versions/{version_id}/download-intent',
    pathParams: ['version_id'],
    querySchema: z
      .object({
        purpose: z.enum(['download', 'display']).optional().default('download'),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_generation_draft',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/generation/drafts',
    fastapiPathTemplate: '/api/v1/generation/drafts',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_generation_draft,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_generation_export_download_intent',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/generation/exports/:export_package_id/download-intent',
    fastapiPathTemplate:
      '/api/v1/generation/exports/{export_package_id}/download-intent',
    pathParams: ['export_package_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_generation_export_package',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/generation/exports',
    fastapiPathTemplate: '/api/v1/generation/exports',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_generation_export_package,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_generation_preview',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/generation/drafts/:draft_id/previews',
    fastapiPathTemplate: '/api/v1/generation/drafts/{draft_id}/previews',
    pathParams: ['draft_id'],
    querySchema: z
      .object({
        experiment_context: z.string().optional(),
        skip_losers: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'create_generation_regeneration_draft',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/generation/asset-versions/:version_id/regeneration-drafts',
    fastapiPathTemplate:
      '/api/v1/generation/asset-versions/{version_id}/regeneration-drafts',
    pathParams: ['version_id'],
    querySchema: null,
    requestBodyValidator:
      REQUEST_VALIDATORS.create_generation_regeneration_draft,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_generation_review_summary_regeneration',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/generation/regeneration-draft-batches',
    fastapiPathTemplate: '/api/v1/generation/regeneration-draft-batches',
    pathParams: [],
    querySchema: null,
    requestBodyValidator:
      REQUEST_VALIDATORS.create_generation_review_summary_regeneration,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_generation_run_recovery_preview',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/generation/runs/:run_id/recovery-previews',
    fastapiPathTemplate: '/api/v1/generation/runs/{run_id}/recovery-previews',
    pathParams: ['run_id'],
    querySchema: null,
    requestBodyValidator:
      REQUEST_VALIDATORS.create_generation_run_recovery_preview,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'create_library_entry',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/library/entries',
    fastapiPathTemplate: '/api/v1/library/entries',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_library_entry,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_library_internal_entry',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/entries/:root_entry_id/internal',
    fastapiPathTemplate: '/api/v1/library/entries/{root_entry_id}/internal',
    pathParams: ['root_entry_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_library_internal_entry,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_library_reference_download_intent',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/versions/:version_id/download-intent',
    fastapiPathTemplate:
      '/api/v1/library/versions/{version_id}/download-intent',
    pathParams: ['version_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_library_reference_object',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/library/reference-objects',
    fastapiPathTemplate: '/api/v1/library/reference-objects',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_library_reference_object,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_localization_batch',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/localization/batches',
    fastapiPathTemplate: '/api/v1/localization/batches',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_localization_batch,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_marketing_evidence_handoff',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/rounds/:round_id/evidence-handoff',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/evidence-handoff',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_marketing_evidence_handoff,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'create_marketing_handoff',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/rounds/:round_id/handoff',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/handoff',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_marketing_handoff,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'create_marketing_ideas',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas',
    fastapiPathTemplate: '/api/v1/marketing/ideas',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_marketing_ideas,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_marketing_ideas_image_edit',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/image-edits',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/image-edits',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_marketing_ideas_image_edit,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_marketing_ideas_photo_download_intent',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/photos/:photo_id/download-intent',
    fastapiPathTemplate:
      '/api/v1/marketing/ideas/{project_id}/photos/{photo_id}/download-intent',
    pathParams: ['project_id', 'photo_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 16384,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_marketing_image_edit',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/rounds/:round_id/image-edits',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/image-edits',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_marketing_image_edit,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 2097152,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'create_marketing_project',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/projects',
    fastapiPathTemplate: '/api/v1/marketing/projects',
    pathParams: [],
    querySchema: z
      .object({
        include_languages: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_plan_review: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_brand_style: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_execution_plan: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_competitor_review: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
      })
      .strict(),
    requestBodyValidator: REQUEST_VALIDATORS.create_marketing_project,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_meta_binding',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/meta/connections/:connection_id/bindings',
    fastapiPathTemplate: '/api/v1/meta/connections/{connection_id}/bindings',
    pathParams: ['connection_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_meta_binding,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_meta_connection',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/meta/connections',
    fastapiPathTemplate: '/api/v1/meta/connections',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_meta_connection,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_meta_contract',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/meta/contracts',
    fastapiPathTemplate: '/api/v1/meta/contracts',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_meta_contract,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_meta_launch_preview',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/launch/previews',
    fastapiPathTemplate: '/api/v1/launch/previews',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_meta_launch_preview,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_product_intake',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/products/intake',
    fastapiPathTemplate: '/api/v1/products/intake',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_product_intake,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 131072,
    maxResponseBytes: 16384,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_product_intake_image_download_intent',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/products/intake/:intake_id/images/:image_id/download-intent',
    fastapiPathTemplate:
      '/api/v1/products/intake/{intake_id}/images/{image_id}/download-intent',
    pathParams: ['intake_id', 'image_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 16384,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_results_import',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/results/imports',
    fastapiPathTemplate: '/api/v1/results/imports',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_results_import,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 1048576,
    maxResponseBytes: 1048576,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_scale_activation_preview',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/enrollments/:enrollment_id/activation-previews',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/enrollments/{enrollment_id}/activation-previews',
    pathParams: ['meta_mode', 'enrollment_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_scale_activation_preview,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_scale_advice_disposition',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/advice-threads/:thread_id/disposition',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/advice-threads/{thread_id}/disposition',
    pathParams: ['meta_mode', 'thread_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_scale_advice_disposition,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_scale_advice_snooze',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/advice-threads/:thread_id/snooze',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/advice-threads/{thread_id}/snooze',
    pathParams: ['meta_mode', 'thread_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_scale_advice_snooze,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_scale_delivery_target',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/scale/:meta_mode/delivery-targets',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/delivery-targets',
    pathParams: ['meta_mode'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_scale_delivery_target,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_scale_enrollment',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/scale/:meta_mode/enrollments',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/enrollments',
    pathParams: ['meta_mode'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_scale_enrollment,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_scale_enrollment_candidate',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/scale/:meta_mode/enrollment-candidates',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/enrollment-candidates',
    pathParams: ['meta_mode'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_scale_enrollment_candidate,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_scale_export',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/scale/:meta_mode/exports',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/exports',
    pathParams: ['meta_mode'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_scale_export,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_scale_export_download_intent',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/exports/:export_id/download-intents',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/exports/{export_id}/download-intents',
    pathParams: ['meta_mode', 'export_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 1024,
    maxResponseBytes: 8192,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_scale_target',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/scale/:meta_mode/targets',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/targets',
    pathParams: ['meta_mode'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_scale_target,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_scale_target_publication_preview',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/target-publication-previews',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/target-publication-previews',
    pathParams: ['meta_mode'],
    querySchema: null,
    requestBodyValidator:
      REQUEST_VALIDATORS.create_scale_target_publication_preview,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_scale_target_withdrawal_preview',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/targets/:target_id/withdrawal-previews',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/targets/{target_id}/withdrawal-previews',
    pathParams: ['meta_mode', 'target_id'],
    querySchema: null,
    requestBodyValidator:
      REQUEST_VALIDATORS.create_scale_target_withdrawal_preview,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_test_plan',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/test-plans',
    fastapiPathTemplate: '/api/v1/test-plans',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_test_plan,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 16384,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_test_plan_run',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/test-plans/:plan_id/runs',
    fastapiPathTemplate: '/api/v1/test-plans/{plan_id}/runs',
    pathParams: ['plan_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_test_plan_run,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 1024,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'create_upload_intent',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/upload-intents',
    fastapiPathTemplate: '/api/v1/upload-intents',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.create_upload_intent,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'decide_competitor_discovery',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/competitor-scans/:scan_id/discoveries/:advertiser_page_id/decision',
    fastapiPathTemplate:
      '/api/v1/competitor-scans/{scan_id}/discoveries/{advertiser_page_id}/decision',
    pathParams: ['scan_id', 'advertiser_page_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.decide_competitor_discovery,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 4096,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'delete_marketing_ideas_claim',
    method: 'DELETE',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/claims/:angle_id',
    fastapiPathTemplate:
      '/api/v1/marketing/ideas/{project_id}/claims/{angle_id}',
    pathParams: ['project_id', 'angle_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 1024,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'delete_product_reference',
    method: 'DELETE',
    bffPattern:
      '/api/domain/v1/w/:slug/products/:product_id/references/:item_id',
    fastapiPathTemplate: '/api/v1/products/{product_id}/references/{item_id}',
    pathParams: ['product_id', 'item_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 8192,
    maxResponseBytes: 1048576,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'download_marketing_handoff',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/rounds/:round_id/download-intent',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/download-intent',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 2097152,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'download_marketing_ideas',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/download-intent',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/download-intent',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.download_marketing_ideas,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 262144,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'edit_marketing_ideas_claim',
    method: 'PATCH',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/claims/:angle_id',
    fastapiPathTemplate:
      '/api/v1/marketing/ideas/{project_id}/claims/{angle_id}',
    pathParams: ['project_id', 'angle_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.edit_marketing_ideas_claim,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'edit_marketing_ideas_copy',
    method: 'PATCH',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/combinations/:combination_id',
    fastapiPathTemplate:
      '/api/v1/marketing/ideas/{project_id}/combinations/{combination_id}',
    pathParams: ['project_id', 'combination_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.edit_marketing_ideas_copy,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'edit_marketing_ideas_understanding',
    method: 'PATCH',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/understanding',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/understanding',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.edit_marketing_ideas_understanding,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 131072,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'edit_marketing_project',
    method: 'PATCH',
    bffPattern: '/api/domain/v1/w/:slug/marketing/projects/:project_id',
    fastapiPathTemplate: '/api/v1/marketing/projects/{project_id}',
    pathParams: ['project_id'],
    querySchema: z
      .object({
        include_languages: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_plan_review: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_brand_style: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_execution_plan: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_competitor_review: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
      })
      .strict(),
    requestBodyValidator: REQUEST_VALIDATORS.edit_marketing_project,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 131072,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'end_marketing_ladder',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/tests/:test_id/ladder/end',
    fastapiPathTemplate: '/api/v1/marketing/tests/{test_id}/ladder/end',
    pathParams: ['test_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.end_marketing_ladder,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 262144,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'end_marketing_test_round_early',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/tests/:test_id/rounds/:round_id/end',
    fastapiPathTemplate:
      '/api/v1/marketing/tests/{test_id}/rounds/{round_id}/end',
    pathParams: ['test_id', 'round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.end_marketing_test_round_early,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 2048,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'evaluate_marketing_round',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/rounds/:round_id/evaluate',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/evaluate',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'execute_meta_launch_preview',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/launch/previews/:preview_id/execute',
    fastapiPathTemplate: '/api/v1/launch/previews/{preview_id}/execute',
    pathParams: ['preview_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.execute_meta_launch_preview,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'finalize_upload',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/upload-intents/:intent_id/finalize',
    fastapiPathTemplate: '/api/v1/upload-intents/{intent_id}/finalize',
    pathParams: ['intent_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'flip_competitor_ad_relevance',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/competitor-scans/:scan_id/ads/:ad_id/relevance',
    fastapiPathTemplate:
      '/api/v1/competitor-scans/{scan_id}/ads/{ad_id}/relevance',
    pathParams: ['scan_id', 'ad_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.flip_competitor_ad_relevance,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 4096,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'fork_library_version',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/library/versions/:version_id/fork',
    fastapiPathTemplate: '/api/v1/library/versions/{version_id}/fork',
    pathParams: ['version_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.fork_library_version,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'freeze_experiment',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/experiments/:experiment_id/freeze',
    fastapiPathTemplate: '/api/v1/experiments/{experiment_id}/freeze',
    pathParams: ['experiment_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.freeze_experiment,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 1048576,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'freeze_marketing_round',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/projects/:project_id/rounds',
    fastapiPathTemplate: '/api/v1/marketing/projects/{project_id}/rounds',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.freeze_marketing_round,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_competitor',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/competitors/:competitor_id',
    fastapiPathTemplate: '/api/v1/competitors/{competitor_id}',
    pathParams: ['competitor_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_competitor_resolution',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/competitors/:competitor_id/resolutions/:resolve_job_id',
    fastapiPathTemplate:
      '/api/v1/competitors/{competitor_id}/resolutions/{resolve_job_id}',
    pathParams: ['competitor_id', 'resolve_job_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 262144,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_competitor_scan',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans/:scan_id',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}',
    pathParams: ['scan_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_competitor_scan_snapshot',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/competitor-scans/:scan_id/snapshots/:snapshot_id',
    fastapiPathTemplate:
      '/api/v1/competitor-scans/{scan_id}/snapshots/{snapshot_id}',
    pathParams: ['scan_id', 'snapshot_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 2097152,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_competitor_scan_summary',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans/:scan_id/summary',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/summary',
    pathParams: ['scan_id'],
    querySchema: z
      .object({
        snapshot_id: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_cost_summary',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/cost-summary',
    fastapiPathTemplate: '/api/v1/cost-summary',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_experiment',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/experiments/:experiment_id',
    fastapiPathTemplate: '/api/v1/experiments/{experiment_id}',
    pathParams: ['experiment_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_experiment_timeline',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/experiments/:experiment_id/timeline',
    fastapiPathTemplate: '/api/v1/experiments/{experiment_id}/timeline',
    pathParams: ['experiment_id'],
    querySchema: z
      .object({
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_external_creative',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/external-creatives/:external_creative_id',
    fastapiPathTemplate: '/api/v1/external-creatives/{external_creative_id}',
    pathParams: ['external_creative_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_generation_asset_version',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/generation/asset-versions/:version_id',
    fastapiPathTemplate: '/api/v1/generation/asset-versions/{version_id}',
    pathParams: ['version_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_generation_capabilities',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/generation/capabilities',
    fastapiPathTemplate: '/api/v1/generation/capabilities',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_generation_defaults',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/generation/defaults',
    fastapiPathTemplate: '/api/v1/generation/defaults',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 16384,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_generation_draft',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/generation/drafts/:draft_id',
    fastapiPathTemplate: '/api/v1/generation/drafts/{draft_id}',
    pathParams: ['draft_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_generation_export_manifest',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/generation/exports/:export_package_id/manifest',
    fastapiPathTemplate:
      '/api/v1/generation/exports/{export_package_id}/manifest',
    pathParams: ['export_package_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_generation_export_package',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/generation/exports/:export_package_id',
    fastapiPathTemplate: '/api/v1/generation/exports/{export_package_id}',
    pathParams: ['export_package_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_generation_preview',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/generation/previews/:preview_id',
    fastapiPathTemplate: '/api/v1/generation/previews/{preview_id}',
    pathParams: ['preview_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_generation_run',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/generation/runs/:run_id',
    fastapiPathTemplate: '/api/v1/generation/runs/{run_id}',
    pathParams: ['run_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_generation_run_item',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/generation/runs/:run_id/items/:run_item_id',
    fastapiPathTemplate: '/api/v1/generation/runs/{run_id}/items/{run_item_id}',
    pathParams: ['run_id', 'run_item_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_identity_probe',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/identity',
    fastapiPathTemplate: '/api/v1/identity',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_library_command_outcome',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/library/command-outcomes/:command_identity',
    fastapiPathTemplate: '/api/v1/library/command-outcomes/{command_identity}',
    pathParams: ['command_identity'],
    querySchema: z
      .object({
        command_kind: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_library_data_source_connection_check',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/library/entries/:data_source_entry_id/connection-checks/:check_id',
    fastapiPathTemplate:
      '/api/v1/library/entries/{data_source_entry_id}/connection-checks/{check_id}',
    pathParams: ['data_source_entry_id', 'check_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_library_data_source_credential_binding',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/library/entries/:data_source_entry_id/credential-binding',
    fastapiPathTemplate:
      '/api/v1/library/entries/{data_source_entry_id}/credential-binding',
    pathParams: ['data_source_entry_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_library_entry',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/library/entries/:entry_id',
    fastapiPathTemplate: '/api/v1/library/entries/{entry_id}',
    pathParams: ['entry_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_library_internal_entry',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/library/internal/:entry_type/:entry_id',
    fastapiPathTemplate: '/api/v1/library/internal/{entry_type}/{entry_id}',
    pathParams: ['entry_type', 'entry_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_library_internal_entry_context',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/library/entries/:root_entry_id/internal/:entry_type/:entry_id',
    fastapiPathTemplate:
      '/api/v1/library/entries/{root_entry_id}/internal/{entry_type}/{entry_id}',
    pathParams: ['root_entry_id', 'entry_type', 'entry_id'],
    querySchema: z
      .object({
        parent_type: z.string().optional(),
        parent_id: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_library_reference_object',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/library/reference-objects/:object_id',
    fastapiPathTemplate: '/api/v1/library/reference-objects/{object_id}',
    pathParams: ['object_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_library_version',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/library/versions/:version_id',
    fastapiPathTemplate: '/api/v1/library/versions/{version_id}',
    pathParams: ['version_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_library_version_impact',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/library/versions/:version_id/impact',
    fastapiPathTemplate: '/api/v1/library/versions/{version_id}/impact',
    pathParams: ['version_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_localization_batch',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/localization/batches/:batch_id',
    fastapiPathTemplate: '/api/v1/localization/batches/{batch_id}',
    pathParams: ['batch_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_localization_batch_outcome',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/localization/batches/:batch_id/outcome',
    fastapiPathTemplate: '/api/v1/localization/batches/{batch_id}/outcome',
    pathParams: ['batch_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_localization_item',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/localization/batches/:batch_id/items/:item_id',
    fastapiPathTemplate:
      '/api/v1/localization/batches/{batch_id}/items/{item_id}',
    pathParams: ['batch_id', 'item_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_localization_workspace',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/localization/workspace',
    fastapiPathTemplate: '/api/v1/localization/workspace',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_ai_qc_quote',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/rounds/:round_id/ai-qc/quote',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/ai-qc/quote',
    pathParams: ['round_id'],
    querySchema: z
      .object({
        kind: z.string().optional(),
        strategy_language: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 2097152,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_capabilities',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/capabilities',
    fastapiPathTemplate: '/api/v1/marketing/capabilities',
    pathParams: [],
    querySchema: z
      .object({
        include_reporting: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_evidence_handoff',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/rounds/:round_id/evidence-handoff',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/evidence-handoff',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 8388608,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_marketing_first_batch',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/first-batch/:first_batch_id',
    fastapiPathTemplate: '/api/v1/marketing/first-batch/{first_batch_id}',
    pathParams: ['first_batch_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 16384,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_first_batch_quote',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/first-batch-quote',
    fastapiPathTemplate: '/api/v1/marketing/first-batch-quote',
    pathParams: [],
    querySchema: z
      .object({
        execution_mode: z.enum(['byok', 'mock']).optional().default('byok'),
        image_provider: z.string().optional(),
        image_model: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 16384,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_ideas',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas/:project_id',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_marketing_ideas_checks_quote',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/checks/quote',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/checks/quote',
    pathParams: ['project_id'],
    querySchema: z
      .object({
        execution_mode: z.enum(['byok', 'mock']).optional().default('byok'),
        asset_version_id: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_ideas_image_quote',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/image-quotes/:preview_id',
    fastapiPathTemplate:
      '/api/v1/marketing/ideas/{project_id}/image-quotes/{preview_id}',
    pathParams: ['project_id', 'preview_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_ideas_review',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas/:project_id/review',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/review',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_ladder',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/tests/:test_id/ladder',
    fastapiPathTemplate: '/api/v1/marketing/tests/{test_id}/ladder',
    pathParams: ['test_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 262144,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_marketing_ladder_generation_quote',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/tests/:test_id/ladder/generation-quote',
    fastapiPathTemplate:
      '/api/v1/marketing/tests/{test_id}/ladder/generation-quote',
    pathParams: ['test_id'],
    querySchema: z
      .object({
        kind: z.enum(['expressions', 'elements']),
        count: z.coerce.number().int().min(0).max(3).optional().default(2),
        element: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_ladder_quote',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/ladder-quote',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/ladder-quote',
    pathParams: ['project_id'],
    querySchema: z
      .object({
        target_cost: z.string(),
        round_budget: z.string(),
        duration_days: z.coerce.number().int().min(7).max(90),
        adds_to_cart_tracked: z.preprocess(
          (v) =>
            v === 'true' || v === '1'
              ? true
              : v === 'false' || v === '0'
                ? false
                : v,
          z.boolean()
        ),
        landing_page: z.string().optional(),
        audience: z.string().optional(),
        offer: z.string().optional(),
        placement: z.string().optional(),
        currency: z.string().optional(),
        account_timezone: z.string().optional(),
        start_date: z.string().optional(),
        max_small_rounds: z.string().optional(),
        media_budget: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_ladder_round_quote',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/tests/:test_id/ladder/round-quote',
    fastapiPathTemplate: '/api/v1/marketing/tests/{test_id}/ladder/round-quote',
    pathParams: ['test_id'],
    querySchema: z
      .object({
        kind: z.enum([
          'expressions',
          'elements',
          'rerun_top_two',
          'new_claims',
        ]),
        round_budget: z.string(),
        duration_days: z.coerce.number().int().min(7).max(90),
        start_date: z.string().optional(),
        element: z.string().optional(),
        claim_ids: z
          .preprocess(
            (v) => (v === undefined || Array.isArray(v) ? v : [v]),
            z.array(z.string()).max(12)
          )
          .optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_project',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/projects/:project_id',
    fastapiPathTemplate: '/api/v1/marketing/projects/{project_id}',
    pathParams: ['project_id'],
    querySchema: z
      .object({
        include_recovery: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_languages: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_plan_review: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_brand_style: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_execution_plan: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_competitor_review: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_marketing_round',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/rounds/:round_id',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}',
    pathParams: ['round_id'],
    querySchema: z
      .object({
        include_image_edits: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_version_history: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_languages: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_plan_review: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_board: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_brand_style: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_execution_plan: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_qc_kinds: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_board_thumbnails: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_text_language: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_qc_evidence: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_reuse_lineage: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 8388608,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_marketing_test',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/tests/:test_id',
    fastapiPathTemplate: '/api/v1/marketing/tests/{test_id}',
    pathParams: ['test_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_marketing_test_progress',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/tests/:test_id/rounds/:round_id/progress',
    fastapiPathTemplate:
      '/api/v1/marketing/tests/{test_id}/rounds/{round_id}/progress',
    pathParams: ['test_id', 'round_id'],
    querySchema: z
      .object({
        include_adds_to_cart: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_marketing_test_quote',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas/:project_id/test-quote',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/test-quote',
    pathParams: ['project_id'],
    querySchema: z
      .object({
        target_cost: z.string(),
        round_budget: z.string(),
        duration_days: z.coerce.number().int().min(7).max(90),
        landing_page: z.string().optional(),
        audience: z.string().optional(),
        offer: z.string().optional(),
        placement: z.string().optional(),
        currency: z.string().optional(),
        account_timezone: z.string().optional(),
        start_date: z.string().optional(),
        attribution_window: z.string().optional(),
        max_small_rounds: z.string().optional(),
        media_budget: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_marketing_test_result',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/tests/:test_id/rounds/:round_id/result',
    fastapiPathTemplate:
      '/api/v1/marketing/tests/{test_id}/rounds/{round_id}/result',
    pathParams: ['test_id', 'round_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_marketing_workflow',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/projects/:project_id/workflow',
    fastapiPathTemplate: '/api/v1/marketing/projects/{project_id}/workflow',
    pathParams: ['project_id'],
    querySchema: z
      .object({
        include_polling: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_image_edits: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_version_history: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_languages: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_plan_review: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_board: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_brand_style: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_execution_plan: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_qc_kinds: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_board_thumbnails: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_text_language: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_qc_evidence: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_reuse_lineage: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 8388608,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_meta_connection',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/meta/connections/:connection_id',
    fastapiPathTemplate: '/api/v1/meta/connections/{connection_id}',
    pathParams: ['connection_id'],
    querySchema: z
      .object({
        meta_mode: z.string(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_meta_launch_preview',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/launch/previews/:preview_id',
    fastapiPathTemplate: '/api/v1/launch/previews/{preview_id}',
    pathParams: ['preview_id'],
    querySchema: z
      .object({
        meta_mode: z.string(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_meta_launch_provisioning',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/launch/operations/:provisioning_id',
    fastapiPathTemplate: '/api/v1/launch/operations/{provisioning_id}',
    pathParams: ['provisioning_id'],
    querySchema: z
      .object({
        meta_mode: z.string(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_operation',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/operations/:operation_id',
    fastapiPathTemplate: '/api/v1/operations/{operation_id}',
    pathParams: ['operation_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_product_brand_kit',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/products/:product_id/brand-kit',
    fastapiPathTemplate: '/api/v1/marketing/products/{product_id}/brand-kit',
    pathParams: ['product_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_product_competitor_settings',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/products/:product_id/competitor-settings',
    fastapiPathTemplate: '/api/v1/products/{product_id}/competitor-settings',
    pathParams: ['product_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 8192,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_product_intake',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/products/intake/:intake_id',
    fastapiPathTemplate: '/api/v1/products/intake/{intake_id}',
    pathParams: ['intake_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_product_learnings',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/products/:product_id/learnings',
    fastapiPathTemplate: '/api/v1/products/{product_id}/learnings',
    pathParams: ['product_id'],
    querySchema: z
      .object({
        evidence_mode: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 2097152,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_product_references',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/products/:product_id/references',
    fastapiPathTemplate: '/api/v1/products/{product_id}/references',
    pathParams: ['product_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_results_import',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/results/imports/:import_id',
    fastapiPathTemplate: '/api/v1/results/imports/{import_id}',
    pathParams: ['import_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_results_template',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/products/:product_id/results/template',
    fastapiPathTemplate: '/api/v1/products/{product_id}/results/template',
    pathParams: ['product_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_scale_command_outcome',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/command-outcomes/:identity',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/command-outcomes/{identity}',
    pathParams: ['meta_mode', 'identity'],
    querySchema: z
      .object({
        command_kind: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_scale_enrollment',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/enrollments/:enrollment_id',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/enrollments/{enrollment_id}',
    pathParams: ['meta_mode', 'enrollment_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_scale_enrollment_breakdowns',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/enrollments/:enrollment_id/breakdowns',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/enrollments/{enrollment_id}/breakdowns',
    pathParams: ['meta_mode', 'enrollment_id'],
    querySchema: z
      .object({
        snapshot_id: z.string(),
        breakdown_type: z.string(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_scale_enrollment_evidence',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/enrollments/:enrollment_id/evidence',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/enrollments/{enrollment_id}/evidence',
    pathParams: ['meta_mode', 'enrollment_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_scale_episode',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/enrollments/:enrollment_id/episodes/:episode_id',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/enrollments/{enrollment_id}/episodes/{episode_id}',
    pathParams: ['meta_mode', 'enrollment_id', 'episode_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_scale_target',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/scale/:meta_mode/targets/:target_id',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/targets/{target_id}',
    pathParams: ['meta_mode', 'target_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_spend_guardrail',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/spend-guardrail',
    fastapiPathTemplate: '/api/v1/spend-guardrail',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_test_plan',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/test-plans/:plan_id',
    fastapiPathTemplate: '/api/v1/test-plans/{plan_id}',
    pathParams: ['plan_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'get_test_plan_results',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/test-plans/:plan_id/results',
    fastapiPathTemplate: '/api/v1/test-plans/{plan_id}/results',
    pathParams: ['plan_id'],
    querySchema: z
      .object({
        evidence_mode: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'get_usage',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/usage',
    fastapiPathTemplate: '/api/v1/usage',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'import_library_manual_facts',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/entries/:data_source_entry_id/manual-fact-imports',
    fastapiPathTemplate:
      '/api/v1/library/entries/{data_source_entry_id}/manual-fact-imports',
    pathParams: ['data_source_entry_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.import_library_manual_facts,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'judge_experiment',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/experiments/:experiment_id/judgements',
    fastapiPathTemplate: '/api/v1/experiments/{experiment_id}/judgements',
    pathParams: ['experiment_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.judge_experiment,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_audit_events',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/audit',
    fastapiPathTemplate: '/api/v1/audit',
    pathParams: [],
    querySchema: z
      .object({
        operation: z.string().optional(),
        resource: z.string().optional(),
        initiator: z.string().optional(),
        executor: z.string().optional(),
        event_type: z.string().optional(),
        meta_mode: z.string().optional(),
        since: z.string().optional(),
        until: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_competitor_ad_assessments',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/competitor-scans/:scan_id/ads/:ad_id/assessments',
    fastapiPathTemplate:
      '/api/v1/competitor-scans/{scan_id}/ads/{ad_id}/assessments',
    pathParams: ['scan_id', 'ad_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 262144,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_competitor_ad_tags',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/competitor-scans/:scan_id/ads/:ad_id/tags',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/ads/{ad_id}/tags',
    pathParams: ['scan_id', 'ad_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 262144,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_competitor_scan_ads',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans/:scan_id/ads',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/ads',
    pathParams: ['scan_id'],
    querySchema: z
      .object({
        competitor_id: z.string().optional(),
        role: z.string().optional(),
        origin_kind: z.string().optional(),
        min_days_running: z.string().optional(),
        display_format: z.string().optional(),
        relevance: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 2097152,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_competitor_scan_discoveries',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans/:scan_id/discoveries',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/discoveries',
    pathParams: ['scan_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 262144,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_competitor_scan_snapshots',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans/:scan_id/snapshots',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/snapshots',
    pathParams: ['scan_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 262144,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_competitor_scans',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans',
    fastapiPathTemplate: '/api/v1/competitor-scans',
    pathParams: [],
    querySchema: z
      .object({
        product_id: z.string().optional(),
        status: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 1048576,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_competitors',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/competitors',
    fastapiPathTemplate: '/api/v1/competitors',
    pathParams: [],
    querySchema: z
      .object({
        product_id: z.string().optional(),
        status: z
          .enum(['active', 'archived', 'all'])
          .optional()
          .default('active'),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 2097152,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_credentials',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/credentials',
    fastapiPathTemplate: '/api/v1/credentials',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_experiments',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/experiments',
    fastapiPathTemplate: '/api/v1/experiments',
    pathParams: [],
    querySchema: z
      .object({
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(20),
        state: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_external_creatives',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/external-creatives',
    fastapiPathTemplate: '/api/v1/external-creatives',
    pathParams: [],
    querySchema: z
      .object({
        product_id: z.string().optional(),
        status: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 4194304,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_generation_assets',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/generation/assets',
    fastapiPathTemplate: '/api/v1/generation/assets',
    pathParams: [],
    querySchema: z
      .object({
        product_id: z.string().optional(),
        run_id: z.string().optional(),
        provider: z.string().optional(),
        origin_kind: z.string().optional(),
        execution_mode: z.string().optional(),
        review_value: z.string().optional(),
        aspect_ratio: z.string().optional(),
        qc_state: z.string().optional(),
        tag: z.string().optional(),
        experiment_context: z.string().optional(),
        conclusion: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_generation_drafts',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/generation/drafts',
    fastapiPathTemplate: '/api/v1/generation/drafts',
    pathParams: [],
    querySchema: z
      .object({
        product_id: z.string().optional(),
        state: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_generation_run_items',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/generation/runs/:run_id/items',
    fastapiPathTemplate: '/api/v1/generation/runs/{run_id}/items',
    pathParams: ['run_id'],
    querySchema: z
      .object({
        state: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_generation_runs',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/generation/runs',
    fastapiPathTemplate: '/api/v1/generation/runs',
    pathParams: [],
    querySchema: z
      .object({
        product_id: z.string().optional(),
        status: z.string().optional(),
        execution_mode: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_library_entries',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/library/entries',
    fastapiPathTemplate: '/api/v1/library/entries',
    pathParams: [],
    querySchema: z
      .object({
        entry_type: z.string().optional(),
        include_archived: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_library_entry_events',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/library/entries/:entry_id/events',
    fastapiPathTemplate: '/api/v1/library/entries/{entry_id}/events',
    pathParams: ['entry_id'],
    querySchema: z
      .object({
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_library_entry_types',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/library/entry-types',
    fastapiPathTemplate: '/api/v1/library/entry-types',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_library_entry_versions',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/library/entries/:entry_id/versions',
    fastapiPathTemplate: '/api/v1/library/entries/{entry_id}/versions',
    pathParams: ['entry_id'],
    querySchema: z
      .object({
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_library_internal_entries',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/library/entries/:root_entry_id/internal',
    fastapiPathTemplate: '/api/v1/library/entries/{root_entry_id}/internal',
    pathParams: ['root_entry_id'],
    querySchema: z
      .object({
        entry_type: z.string(),
        parent_type: z.string().optional(),
        parent_id: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_library_version_bindings',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/library/versions/:version_id/bindings',
    fastapiPathTemplate: '/api/v1/library/versions/{version_id}/bindings',
    pathParams: ['version_id'],
    querySchema: z
      .object({
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_localization_batches',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/localization/batches',
    fastapiPathTemplate: '/api/v1/localization/batches',
    pathParams: [],
    querySchema: z
      .object({
        phase: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_marketing_brand_kits',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/brand-kits',
    fastapiPathTemplate: '/api/v1/marketing/brand-kits',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_marketing_claim_results',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/claim-results',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/claim-results',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_marketing_first_batches',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/first-batch',
    fastapiPathTemplate: '/api/v1/marketing/first-batch',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 32768,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_marketing_ideas',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas',
    fastapiPathTemplate: '/api/v1/marketing/ideas',
    pathParams: [],
    querySchema: z
      .object({
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
        cursor: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_marketing_ideas_qc',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas/:project_id/qc',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/qc',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_marketing_projects',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/projects',
    fastapiPathTemplate: '/api/v1/marketing/projects',
    pathParams: [],
    querySchema: z
      .object({
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
        cursor: z.string().optional(),
        q: z.string().optional().default(''),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_marketing_reuse_candidates',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/rounds/:round_id/reuse-candidates',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/reuse-candidates',
    pathParams: ['round_id'],
    querySchema: z
      .object({
        limit: z.coerce.number().int().min(1).max(50).optional().default(20),
        cursor: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_marketing_tests',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/marketing/tests',
    fastapiPathTemplate: '/api/v1/marketing/tests',
    pathParams: [],
    querySchema: z
      .object({
        product_id: z.string(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_meta_bindings',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/meta/connections/:connection_id/bindings',
    fastapiPathTemplate: '/api/v1/meta/connections/{connection_id}/bindings',
    pathParams: ['connection_id'],
    querySchema: z
      .object({
        meta_mode: z.string(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_meta_connections',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/meta/connections',
    fastapiPathTemplate: '/api/v1/meta/connections',
    pathParams: [],
    querySchema: z
      .object({
        meta_mode: z.string(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_meta_contracts',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/meta/contracts',
    fastapiPathTemplate: '/api/v1/meta/contracts',
    pathParams: [],
    querySchema: z
      .object({
        meta_mode: z.string(),
        connection_id: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_products',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/products',
    fastapiPathTemplate: '/api/v1/products',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_scale_advice_threads',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/scale/:meta_mode/advice-threads',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/advice-threads',
    pathParams: ['meta_mode'],
    querySchema: z
      .object({
        enrollment_id: z.string().optional(),
        lifecycle: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_scale_available_modes',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/scale/available-meta-modes',
    fastapiPathTemplate: '/api/v1/scale/available-meta-modes',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 8192,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_scale_enrollment_candidates',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/scale/:meta_mode/enrollment-candidates',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/enrollment-candidates',
    pathParams: ['meta_mode'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_scale_enrollments',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/scale/:meta_mode/enrollments',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/enrollments',
    pathParams: ['meta_mode'],
    querySchema: z
      .object({
        lifecycle: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_scale_observed_ads',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/scale/:meta_mode/observed-ads',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/observed-ads',
    pathParams: ['meta_mode'],
    querySchema: z
      .object({
        meta_connection_id: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_scale_target_contexts',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/target-contexts/current',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/target-contexts/current',
    pathParams: ['meta_mode'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_scale_targets',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/scale/:meta_mode/targets',
    fastapiPathTemplate: '/api/v1/scale/{meta_mode}/targets',
    pathParams: ['meta_mode'],
    querySchema: z
      .object({
        lifecycle_state: z.string().optional(),
        product_version_id: z.string().optional(),
        offer_version_id: z.string().optional(),
        market_code: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'list_test_plans',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/test-plans',
    fastapiPathTemplate: '/api/v1/test-plans',
    pathParams: [],
    querySchema: z
      .object({
        product_id: z.string().optional(),
        run_id: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional().default(50),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 262144,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'pass_marketing_ad',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/ads/:asset_version_id/pass',
    fastapiPathTemplate:
      '/api/v1/marketing/ideas/{project_id}/ads/{asset_version_id}/pass',
    pathParams: ['project_id', 'asset_version_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.pass_marketing_ad,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 1024,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'pause_scale_enrollment',
    method: 'PUT',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/enrollments/:enrollment_id/pause',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/enrollments/{enrollment_id}/pause',
    pathParams: ['meta_mode', 'enrollment_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.pause_scale_enrollment,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'place_marketing_ideas_upload',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas/:project_id/uploads',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/uploads',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.place_marketing_ideas_upload,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 1024,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'prepare_marketing_feedback',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/rounds/:round_id/feedback-drafts',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/feedback-drafts',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.prepare_marketing_feedback,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'prepare_marketing_generation',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/projects/:project_id/generation-drafts',
    fastapiPathTemplate:
      '/api/v1/marketing/projects/{project_id}/generation-drafts',
    pathParams: ['project_id'],
    querySchema: z
      .object({
        include_languages: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_plan_review: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_brand_style: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_execution_plan: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
        include_competitor_review: z
          .preprocess(
            (v) =>
              v === 'true' || v === '1'
                ? true
                : v === 'false' || v === '0'
                  ? false
                  : v,
            z.boolean()
          )
          .optional()
          .default(false),
      })
      .strict(),
    requestBodyValidator: REQUEST_VALIDATORS.prepare_marketing_generation,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'prepare_marketing_ideas_feedback',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/feedback-drafts',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/feedback-drafts',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.prepare_marketing_ideas_feedback,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 8192,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'prepare_marketing_ideas_generation',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/generation-drafts',
    fastapiPathTemplate:
      '/api/v1/marketing/ideas/{project_id}/generation-drafts',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.prepare_marketing_ideas_generation,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'preview_competitor_scan',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans/preview',
    fastapiPathTemplate: '/api/v1/competitor-scans/preview',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.preview_competitor_scan,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'preview_library_archive_impact',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/entries/:entry_id/archive-impact',
    fastapiPathTemplate: '/api/v1/library/entries/{entry_id}/archive-impact',
    pathParams: ['entry_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'preview_library_publish_impact',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/entries/:entry_id/publish-impact',
    fastapiPathTemplate: '/api/v1/library/entries/{entry_id}/publish-impact',
    pathParams: ['entry_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'preview_library_template_reapply',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/versions/:template_version_id/reapply-preview',
    fastapiPathTemplate:
      '/api/v1/library/versions/{template_version_id}/reapply-preview',
    pathParams: ['template_version_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.preview_library_template_reapply,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'preview_library_withdraw_impact',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/versions/:version_id/withdraw-impact',
    fastapiPathTemplate:
      '/api/v1/library/versions/{version_id}/withdraw-impact',
    pathParams: ['version_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'preview_marketing_metrics',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/rounds/:round_id/metrics/preview',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/metrics/preview',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.preview_marketing_metrics,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 1600000,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'preview_marketing_test_report',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/tests/:test_id/rounds/:round_id/report/preview',
    fastapiPathTemplate:
      '/api/v1/marketing/tests/{test_id}/rounds/{round_id}/report/preview',
    pathParams: ['test_id', 'round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.preview_marketing_test_report,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 1600000,
    maxResponseBytes: 2097152,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'preview_spend_guardrail',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/spend-guardrail/preview',
    fastapiPathTemplate: '/api/v1/spend-guardrail/preview',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.preview_spend_guardrail,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'promote_library_reference_object',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/reference-objects/:object_id/promote',
    fastapiPathTemplate:
      '/api/v1/library/reference-objects/{object_id}/promote',
    pathParams: ['object_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.promote_library_reference_object,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'publish_library_entry',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/library/entries/:entry_id/publish',
    fastapiPathTemplate: '/api/v1/library/entries/{entry_id}/publish',
    pathParams: ['entry_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.publish_library_entry,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'quote_competitor_resolve',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/competitors/:competitor_id/resolve-quote',
    fastapiPathTemplate: '/api/v1/competitors/{competitor_id}/resolve-quote',
    pathParams: ['competitor_id'],
    querySchema: z
      .object({
        execution_mode: z.string().optional(),
        country: z.string().optional().default('US'),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 16384,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'quote_competitor_scan_recluster',
    method: 'GET',
    bffPattern:
      '/api/domain/v1/w/:slug/competitor-scans/:scan_id/recluster-quote',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/recluster-quote',
    pathParams: ['scan_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'quote_competitor_scan_resume',
    method: 'GET',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans/:scan_id/resume-quote',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/resume-quote',
    pathParams: ['scan_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'raise_marketing_test_cap',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/tests/:test_id/cap',
    fastapiPathTemplate: '/api/v1/marketing/tests/{test_id}/cap',
    pathParams: ['test_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.raise_marketing_test_cap,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'recluster_competitor_scan',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans/:scan_id/recluster',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/recluster',
    pathParams: ['scan_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'reconcile_competitor_scan',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans/:scan_id/reconcile',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/reconcile',
    pathParams: ['scan_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.reconcile_competitor_scan,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 4096,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'reconcile_generation_run',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/generation/runs/:run_id/reconcile',
    fastapiPathTemplate: '/api/v1/generation/runs/{run_id}/reconcile',
    pathParams: ['run_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.reconcile_generation_run,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'reconcile_library_command_outcome',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/library/command-outcomes/:command_identity/reconcile',
    fastapiPathTemplate:
      '/api/v1/library/command-outcomes/{command_identity}/reconcile',
    pathParams: ['command_identity'],
    querySchema: z
      .object({
        command_kind: z.string().optional(),
      })
      .strict(),
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'record_marketing_ad_qc',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/ads/:asset_version_id/qc',
    fastapiPathTemplate:
      '/api/v1/marketing/ideas/{project_id}/ads/{asset_version_id}/qc',
    pathParams: ['project_id', 'asset_version_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.record_marketing_ad_qc,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 4096,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'record_marketing_test_deviation',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/tests/:test_id/rounds/:round_id/deviations',
    fastapiPathTemplate:
      '/api/v1/marketing/tests/{test_id}/rounds/{round_id}/deviations',
    pathParams: ['test_id', 'round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.record_marketing_test_deviation,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 1048576,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'recover_meta_launch_operation',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/launch/operations/:operation_id/recovery',
    fastapiPathTemplate: '/api/v1/launch/operations/{operation_id}/recovery',
    pathParams: ['operation_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.recover_meta_launch_operation,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'refreeze_competitor_scan',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans/:scan_id/snapshots',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/snapshots',
    pathParams: ['scan_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 2097152,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'resolve_competitor',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/competitors/:competitor_id/resolve',
    fastapiPathTemplate: '/api/v1/competitors/{competitor_id}/resolve',
    pathParams: ['competitor_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.resolve_competitor,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 4096,
    maxResponseBytes: 262144,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'resolve_marketing_call',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/calls/:call_id/resolve',
    fastapiPathTemplate: '/api/v1/marketing/calls/{call_id}/resolve',
    pathParams: ['call_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.resolve_marketing_call,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 2097152,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'resume_competitor_scan',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/competitor-scans/:scan_id/resume',
    fastapiPathTemplate: '/api/v1/competitor-scans/{scan_id}/resume',
    pathParams: ['scan_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'resume_generation_run_paused_items',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/generation/runs/:run_id/resume-paused-items',
    fastapiPathTemplate: '/api/v1/generation/runs/{run_id}/resume-paused-items',
    pathParams: ['run_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.resume_generation_run_paused_items,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'resume_localization_item',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/localization/batches/:batch_id/items/:item_id/resume',
    fastapiPathTemplate:
      '/api/v1/localization/batches/{batch_id}/items/{item_id}/resume',
    pathParams: ['batch_id', 'item_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'resume_marketing_first_batch',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/first-batch/:first_batch_id/resume',
    fastapiPathTemplate:
      '/api/v1/marketing/first-batch/{first_batch_id}/resume',
    pathParams: ['first_batch_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.resume_marketing_first_batch,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 16384,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'resume_scale_enrollment',
    method: 'PUT',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/enrollments/:enrollment_id/resume',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/enrollments/{enrollment_id}/resume',
    pathParams: ['meta_mode', 'enrollment_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.resume_scale_enrollment,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'retire_meta_connection',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/meta/connections/:connection_id/retire',
    fastapiPathTemplate: '/api/v1/meta/connections/{connection_id}/retire',
    pathParams: ['connection_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.retire_meta_connection,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'retry_generation_run_failed_items',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/generation/runs/:run_id/retry-failed-items',
    fastapiPathTemplate: '/api/v1/generation/runs/{run_id}/retry-failed-items',
    pathParams: ['run_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.retry_generation_run_failed_items,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'retry_localization_item',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/localization/batches/:batch_id/items/:item_id/retry',
    fastapiPathTemplate:
      '/api/v1/localization/batches/{batch_id}/items/{item_id}/retry',
    pathParams: ['batch_id', 'item_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'retry_marketing_handoff',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/rounds/:round_id/handoff/retry',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/handoff/retry',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'reuse_marketing_creative',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/rounds/:round_id/creatives/reuse',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/creatives/reuse',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.reuse_marketing_creative,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'review_marketing_creative',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/rounds/:round_id/reviews',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/reviews',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.review_marketing_creative,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'revise_test_plan',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/test-plans/:plan_id/revise',
    fastapiPathTemplate: '/api/v1/test-plans/{plan_id}/revise',
    pathParams: ['plan_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.revise_test_plan,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 1048576,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'revoke_credential',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/credentials/:credential_version_id/revoke',
    fastapiPathTemplate: '/api/v1/credentials/{credential_version_id}/revoke',
    pathParams: ['credential_version_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.revoke_credential,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'rotate_credential',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/credentials/:credential_key/rotate',
    fastapiPathTemplate: '/api/v1/credentials/{credential_key}/rotate',
    pathParams: ['credential_key'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.rotate_credential,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 65536,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'save_library_draft',
    method: 'PUT',
    bffPattern: '/api/domain/v1/w/:slug/library/entries/:entry_id/draft',
    fastapiPathTemplate: '/api/v1/library/entries/{entry_id}/draft',
    pathParams: ['entry_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.save_library_draft,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'save_product_brand_kit',
    method: 'PUT',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/products/:product_id/brand-kit',
    fastapiPathTemplate: '/api/v1/marketing/products/{product_id}/brand-kit',
    pathParams: ['product_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.save_product_brand_kit,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 16384,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'set_marketing_ad_kept',
    method: 'PUT',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/ads/:asset_version_id/kept',
    fastapiPathTemplate:
      '/api/v1/marketing/ideas/{project_id}/ads/{asset_version_id}/kept',
    pathParams: ['project_id', 'asset_version_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.set_marketing_ad_kept,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 1024,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'start_experiment',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/experiments/:experiment_id/start',
    fastapiPathTemplate: '/api/v1/experiments/{experiment_id}/start',
    pathParams: ['experiment_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_experiment,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 1048576,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'start_localization_preparation',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/localization/batches/:batch_id/start-preparation',
    fastapiPathTemplate:
      '/api/v1/localization/batches/{batch_id}/start-preparation',
    pathParams: ['batch_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_localization_preparation,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 131072,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'start_marketing_ai_qc',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/rounds/:round_id/ai-qc',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/ai-qc',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_marketing_ai_qc,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'start_marketing_explanation',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/rounds/:round_id/explanation',
    fastapiPathTemplate: '/api/v1/marketing/rounds/{round_id}/explanation',
    pathParams: ['round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_marketing_explanation,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 8388608,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'start_marketing_first_batch',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/first-batch',
    fastapiPathTemplate: '/api/v1/marketing/first-batch',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_marketing_first_batch,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 131072,
    maxResponseBytes: 16384,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'start_marketing_ideas_checks',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas/:project_id/checks',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/checks',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_marketing_ideas_checks,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 1024,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'start_marketing_ideas_image',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas/:project_id/image-runs',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/image-runs',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_marketing_ideas_image,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 1024,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'start_marketing_ideas_planning',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas/:project_id/planning',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/planning',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_marketing_ideas_planning,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'start_marketing_ladder',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas/:project_id/ladder',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/ladder',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_marketing_ladder,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'start_marketing_ladder_round',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/tests/:test_id/ladder/rounds',
    fastapiPathTemplate: '/api/v1/marketing/tests/{test_id}/ladder/rounds',
    pathParams: ['test_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_marketing_ladder_round,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 262144,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'start_marketing_planning',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/projects/:project_id/planning',
    fastapiPathTemplate: '/api/v1/marketing/projects/{project_id}/planning',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_marketing_planning,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'start_marketing_test',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/marketing/ideas/:project_id/tests',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/tests',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.start_marketing_test,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 65536,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'submit_generation_run',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/generation/runs',
    fastapiPathTemplate: '/api/v1/generation/runs',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.submit_generation_run,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'submit_localization_claim_decisions',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/localization/batches/:batch_id/claim-decisions',
    fastapiPathTemplate:
      '/api/v1/localization/batches/{batch_id}/claim-decisions',
    pathParams: ['batch_id'],
    querySchema: null,
    requestBodyValidator:
      REQUEST_VALIDATORS.submit_localization_claim_decisions,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 131072,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'suggest_marketing_test_bindings',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/tests/:test_id/rounds/:round_id/bindings/suggest',
    fastapiPathTemplate:
      '/api/v1/marketing/tests/{test_id}/rounds/{round_id}/bindings/suggest',
    pathParams: ['test_id', 'round_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.suggest_marketing_test_bindings,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 8388608,
    requiresIdempotency: false,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'supersede_meta_binding',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/meta/connections/:connection_id/bindings/:binding_id/supersede',
    fastapiPathTemplate:
      '/api/v1/meta/connections/{connection_id}/bindings/{binding_id}/supersede',
    pathParams: ['connection_id', 'binding_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.supersede_meta_binding,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: false,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'update_experiment_context',
    method: 'PUT',
    bffPattern: '/api/domain/v1/w/:slug/experiments/:experiment_id/context',
    fastapiPathTemplate: '/api/v1/experiments/{experiment_id}/context',
    pathParams: ['experiment_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.update_experiment_context,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'update_experiment_entry',
    method: 'PUT',
    bffPattern:
      '/api/domain/v1/w/:slug/experiments/:experiment_id/entries/:entry_id',
    fastapiPathTemplate:
      '/api/v1/experiments/{experiment_id}/entries/{entry_id}',
    pathParams: ['experiment_id', 'entry_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.update_experiment_entry,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'update_generation_defaults',
    method: 'PUT',
    bffPattern: '/api/domain/v1/w/:slug/generation/defaults',
    fastapiPathTemplate: '/api/v1/generation/defaults',
    pathParams: [],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.update_generation_defaults,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 4096,
    maxResponseBytes: 16384,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'update_generation_draft',
    method: 'PATCH',
    bffPattern: '/api/domain/v1/w/:slug/generation/drafts/:draft_id',
    fastapiPathTemplate: '/api/v1/generation/drafts/{draft_id}',
    pathParams: ['draft_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.update_generation_draft,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'update_product_competitor_settings',
    method: 'PUT',
    bffPattern:
      '/api/domain/v1/w/:slug/products/:product_id/competitor-settings',
    fastapiPathTemplate: '/api/v1/products/{product_id}/competitor-settings',
    pathParams: ['product_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.update_product_competitor_settings,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 1024,
    maxResponseBytes: 8192,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'update_product_reference',
    method: 'PATCH',
    bffPattern:
      '/api/domain/v1/w/:slug/products/:product_id/references/:item_id',
    fastapiPathTemplate: '/api/v1/products/{product_id}/references/{item_id}',
    pathParams: ['product_id', 'item_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.update_product_reference,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 1048576,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'validate_library_draft',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/library/entries/:entry_id/validate',
    fastapiPathTemplate: '/api/v1/library/entries/{entry_id}/validate',
    pathParams: ['entry_id'],
    querySchema: null,
    requestBodyValidator: null,
    requestMediaTypes: [],
    maxRequestBytes: 0,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'verify_marketing_ideas',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/marketing/ideas/:project_id/verification',
    fastapiPathTemplate: '/api/v1/marketing/ideas/{project_id}/verification',
    pathParams: ['project_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.verify_marketing_ideas,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 32768,
    maxResponseBytes: 524288,
    requiresIdempotency: true,
    forwardConditionalHeaders: true,
  },
  {
    operationId: 'withdraw_library_version',
    method: 'POST',
    bffPattern: '/api/domain/v1/w/:slug/library/versions/:version_id/withdraw',
    fastapiPathTemplate: '/api/v1/library/versions/{version_id}/withdraw',
    pathParams: ['version_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.withdraw_library_version,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 65536,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
  {
    operationId: 'withdraw_scale_target',
    method: 'POST',
    bffPattern:
      '/api/domain/v1/w/:slug/scale/:meta_mode/targets/:target_id/withdraw',
    fastapiPathTemplate:
      '/api/v1/scale/{meta_mode}/targets/{target_id}/withdraw',
    pathParams: ['meta_mode', 'target_id'],
    querySchema: null,
    requestBodyValidator: REQUEST_VALIDATORS.withdraw_scale_target,
    requestMediaTypes: ['application/json'],
    maxRequestBytes: 8192,
    maxResponseBytes: 131072,
    requiresIdempotency: true,
    forwardConditionalHeaders: false,
  },
] as const satisfies readonly AnyAllowlistEntry[];
