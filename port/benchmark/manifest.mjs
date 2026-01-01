// Benchmark manifest (v0.5 Task 4a): what a frozen benchmark run covers, as data with a content hash.
// There is no "suite hash" in the code base (splitsSha256 hashes splits.json only, port/suite/index.mjs), so the version axes are
// suite_version plus each template's template_provenance_sha256, the same expression port/bench-v1.mjs uses.
import { createHash } from "node:crypto";

import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { seedsFor } from "../bench.mjs";
import { splitsSha256 } from "../suite/index.mjs";

export const MANIFEST_SCHEMA = "junction-bench-manifest-v1";
export const sha256Hex = text => createHash("sha256").update(text).digest("hex");
export const provenanceSha256 = template => sha256Hex(canonicalJson(template.provenance));

// suites: [{ name, version, backend?, templates: Iterable<{ id, provenance, fixedSeed? }> }], in run order. A template with `fixedSeed` runs once at
// the first seed of the split (bench-v1, interaction off). The manifest covers the interaction-off group.
// `seeds_by_suite` ({ suiteName: count }, optional) gives a suite its own seed count; `dev_only` ({ ids, reason }, optional) keeps the named templates in the list but gives them no
// seeds and the fields `dev_only` and `dev_only_reason`: the split does not run them (they stay a dev template). A manifest that uses neither option is unchanged.
export function buildManifest({ suites, split, planners, seeds_per_template: seedsPerTemplate, seeds_by_suite: seedsBySuite = null, dev_only: devOnly = null, metric_version: metricVersion,
  protocol_version: protocolVersion, splits_sha256: splitsHash = splitsSha256() } = {}) {
  if (!Array.isArray(suites) || suites.length === 0) throw new TypeError("suites must be a non-empty array");
  if (!Array.isArray(planners) || planners.length === 0) throw new TypeError("planners must be a non-empty array");
  if (typeof metricVersion !== "string" || typeof protocolVersion !== "string") throw new TypeError("metric_version and protocol_version are required");
  const seeds = seedsFor(split, seedsPerTemplate);
  const templates = [];
  const devOnlyIds = new Set(devOnly?.ids ?? []);
  if (devOnly && (typeof devOnly.reason !== "string" || !devOnly.reason)) throw new TypeError("dev_only needs a reason");
  for (const suite of suites) {
    if (typeof suite.version !== "string") throw new TypeError(`suite ${suite.name} has no version`);
    const suiteSeeds = seedsBySuite && Object.hasOwn(seedsBySuite, suite.name) ? seedsFor(split, seedsBySuite[suite.name]) : seeds;
    for (const template of suite.templates) {
      const row = { id: template.id, suite: suite.name, suite_version: suite.version, template_provenance_sha256: provenanceSha256(template),
        seeds: template.fixedSeed ? suiteSeeds.slice(0, 1) : [...suiteSeeds], backend: suite.backend ?? "cpp" };
      if (devOnlyIds.delete(template.id)) Object.assign(row, { seeds: [], dev_only: true, dev_only_reason: devOnly.reason });
      templates.push(row);
    }
  }
  if (devOnlyIds.size) throw new TypeError(`dev_only names templates that are not in the suites: ${[...devOnlyIds].join(", ")}`);
  const body = {
    schema: MANIFEST_SCHEMA, split, templates, splits_sha256: splitsHash, metric_version: metricVersion, protocol_version: protocolVersion,
    planners: planners.map(({ name, version, sha256 }) => ({ name, version, sha256 })),
  };
  return { ...body, content_sha256: sha256Hex(canonicalJson(body)) };
}
