// junction-bench suite v2 (v0.5 Task 9): one list of the templates of three suites, none of them edited. The v1 suite (port/suite/v1, 1.0.0, 35 templates),
// the freeway suite (port/suite/freeway, 1.1.0, 3 templates) and the long-freeway suite (port/suite/long-freeway, 10 km and 100 km; the 500 km template is a
// demonstration without a bound and not in the frozen list). 40 templates in all. Each template is copied with a `suiteVersion` (its own suite's version) and
// keeps its `provenance` as the suite wrote it, so template_provenance_sha256 does not change (port/benchmark/suite-constants.mjs pins it).
// The long-freeway templates are read through their module, so a change there flows through here without an edit.
import { LongEpisode } from "../long/long-episode.mjs";
import { METRIC_VERSION } from "../metrics/v1.mjs";
import { PROTOCOL_VERSION } from "../protocol.mjs";
import { DEFAULT_STEPS } from "../bench-v1.mjs";
import * as freeway from "../suite/freeway/index.mjs";
import * as longFreeway from "../suite/long-freeway/index.mjs";
import * as v1 from "../suite/v1/index.mjs";
import { splitsSha256 } from "../suite/index.mjs";
import { buildManifest } from "./manifest.mjs";

export const SUITE_V2_NAME = "junction-bench-suite-v2";
export const LONG_FROZEN_IDS = Object.freeze(["long-freeway/10km", "long-freeway/100km"]);

const withVersion = (template, suiteVersion) => {
  if (!template.provenance || typeof template.provenance !== "object") throw new Error(`template ${template.id} has no provenance`);
  return Object.freeze({ ...template, suiteVersion });
};

let cached = null;
// suiteV2() -> { name, suites: [{ name, version, backend, templates: [template] }], templates: Map(id -> template) } (the manifest's `suites` are the same objects).
export function suiteV2() {
  if (cached) return cached;
  const suites = [
    { name: "v1", version: v1.SUITE_VERSION, backend: "cpp", templates: [...v1.TEMPLATES.values()] },
    { name: "freeway", version: freeway.SUITE_VERSION, backend: "cpp", templates: [...freeway.TEMPLATES.values()] },
    { name: "long-freeway", version: longFreeway.SUITE_VERSION, backend: "cpp", templates: LONG_FROZEN_IDS.map(id => longFreeway.TEMPLATES.get(id)) },
  ].map(suite => ({ ...suite, templates: suite.templates.map(template => withVersion(template, suite.version)) }));
  const templates = new Map(suites.flatMap(suite => suite.templates.map(template => [template.id, template])));
  cached = Object.freeze({ name: SUITE_V2_NAME, suites, templates });
  return cached;
}

// buildScenario(id, seed, options) dispatches by id to the three suites. The long-freeway dispatch takes any of its three ids (the 500 km one is not listed).
export function buildScenario(id, seed, options = {}) {
  if (v1.TEMPLATES.has(id)) return v1.buildScenario(id, seed, options);
  if (freeway.TEMPLATES.has(id)) return freeway.buildScenario(id, seed, options);
  if (longFreeway.isLongFreeway(id)) return longFreeway.buildScenario(id, seed, options);
  throw new Error(`Unknown suite-v2 scenario: ${id}`);
}

// The bench-v1 steps for this list: a long-freeway build runs in a LongEpisode and is scored by its streamed metrics; every other build is the v1 path unchanged.
export const v2Steps = Object.freeze({
  ...DEFAULT_STEPS,
  buildScenario,
  createEpisode: build => (build.long ? new LongEpisode({ build }) : DEFAULT_STEPS.createEpisode(build)),
  metricsOf: (episode, build, run, steps) => (build.long ? episode.record().benchmark.metrics : DEFAULT_STEPS.metricsOf(episode, build, run, steps)),
});

// The manifest of a benchmark over this list (port/benchmark/manifest.mjs), for the freeze.
export const suiteV2Manifest = ({ split, planners, seeds_per_template: seedsPerTemplate, seeds_by_suite: seedsBySuite = null, dev_only: devOnly = null }) => buildManifest({ suites: suiteV2().suites, split, planners,
  seeds_per_template: seedsPerTemplate, seeds_by_suite: seedsBySuite, dev_only: devOnly, metric_version: METRIC_VERSION, protocol_version: PROTOCOL_VERSION });

// A freeze record must describe the list as it is now: the same templates, each at its suite version and provenance hash, and the same splits file.
// Returns the first difference as a string, or null when the freeze matches.
export function freezeMismatch(freeze) {
  const { manifest } = freeze;
  if (manifest.splits_sha256 !== splitsSha256()) return "splits_sha256 differs from port/suite/splits.json";
  const expected = new Map(suiteV2Manifest({ split: manifest.split, planners: manifest.planners, seeds_per_template: 1 }).templates.map(template => [template.id, template]));
  if (expected.size !== manifest.templates.length || manifest.templates.some(template => !expected.has(template.id))) return "the template list differs from suite-v2";
  for (const template of manifest.templates) {
    const now = expected.get(template.id);
    if (template.suite_version !== now.suite_version || template.template_provenance_sha256 !== now.template_provenance_sha256) return `template ${template.id} changed since the freeze`;
  }
  return null;
}
