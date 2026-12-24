"""Ad results -> dimension-value learnings (Issue #166), as far as it is still used.

The learning unit is the dimension value, not the image (blueprint §1).
Importing results, the results template and the learnings pages went with
the legacy test flow (#410); the imported observations stay in the database.

* :mod:`.codes`       -- the printable asset code (``MK-XXXXXX``) a seller
  copies into an ad name instead of an internal id. Exports, the ad package
  and test reports use it.
* :mod:`.attribution` -- AssetVersion -> RunItem -> test-plan combination
  (direction + factor values); evidence partitions.
* :mod:`.stats`       -- deterministic main effects per factor value and
  direction: Wilson / Katz / Poisson intervals hulled with a seeded asset
  bootstrap, minimum samples, balance (confounding) check, verdicts and
  one-line Chinese sentences.
* :mod:`.service`     -- the immutable snapshot over the observations a
  product already has, recomputed when an external creative's confirmed tags
  place it in a plan.
"""
