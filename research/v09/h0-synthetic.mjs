// v0.9 Task 22 (K-520, K-531, plan 5.4): H0 synthetic draws. If the two engines were truly equal, how likely is each label pattern?
// Synthetic only: no dataset, no simulation. Registered form: theta ~ N(0, s_m), s_m = sqrt(2) * delta_m / 1.96, U = theta + 1.645 * s_m,
// 10,000 draws, seed 42, the repo LCG (parity/stats.mjs createLcg), every measure of every suite drawn independently (K-531).
// A second, clearly marked sensitivity form uses the half-widths the confirmation round actually produced (U - theta of the A02 contrasts)
// instead of the delta-based s_m; it is context for the prediction, not the registered rule.
//   node research/v09/h0-synthetic.mjs [--out research/v09/results/h0-synthetic.json]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createLcg } from "../../parity/stats.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const DRAWS = 10000;
export const SEED = 42;
export const UPPER_MULTIPLIER = 1.645;
export const AMIT_MEASURES = ["headway_w1_s", "sub_half_second_share", "lead_mae_s", "exit_flow_wape_car", "exit_flow_wape_motorcycle", "travel_time_mae_s"];
export const ANKENG_MEASURES = ["flow_wape", "speed_mae_kph"];
export const LABELS = ["pass", "equivalent-within-δ", "worse", "insufficient_data"];

/** The K-520 label rule on (theta, U, delta). */
export function label(theta, upper, delta) {
  if (theta <= 0) return upper <= delta ? "pass" : "insufficient_data";
  return upper <= delta ? "equivalent-within-δ" : "worse";
}

/** Standard normal CDF (Numerical Recipes erfc, relative error < 1.2e-7). */
export function normalCdf(x) {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.5 * z);
  const poly = -z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))));
  const erfc = t * Math.exp(poly);
  return x >= 0 ? 1 - 0.5 * erfc : 0.5 * erfc;
}

/** Box-Muller on the repo LCG: one standard normal per call (the second variate is dropped, so the stream is easy to reproduce). */
export function createNormal(rng) {
  const uniform = () => (rng() + 0.5) / 2 ** 32;
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

/** Analytic label probabilities for theta ~ N(0, s) and U = theta + w (w is the interval half-width above theta). */
export function analyticLabels(s, w, delta) {
  const edge = delta - w; // U <= delta iff theta <= edge
  const below = c => normalCdf(c / s);
  const pPassOrInsufficient = below(0); // theta <= 0
  const pUpperOk = below(edge); // U <= delta
  const pass = Math.min(pPassOrInsufficient, pUpperOk);
  const equivalent = Math.max(0, pUpperOk - pPassOrInsufficient);
  const insufficient = pPassOrInsufficient - pass;
  const worse = 1 - pPassOrInsufficient - equivalent;
  return { pass, "equivalent-within-δ": equivalent, worse, insufficient_data: insufficient };
}

/** Measures of one suite: [{ id, delta, s, w }] under the registered form or, with `widths`, the realised-width form. */
export function measuresOf(deltas, ids, widths = null) {
  return ids.map(id => {
    const delta = deltas[id];
    if (!(delta > 0)) throw new Error(`no locked delta for ${id}`);
    if (!widths) { const s = Math.SQRT2 * delta / 1.96; return { id, delta, s, w: UPPER_MULTIPLIER * s }; }
    const w = widths[id];
    if (!(w > 0)) throw new Error(`no realised width for ${id}`);
    return { id, delta, s: w / 1.96, w };
  });
}

/**
 * Draw `draws` times. `suites` is { name: [measure...] }; `scenarios` is { name: [suite names] }. Every (suite, measure) is drawn
 * independently in a fixed order, so a scenario that contains a suite sees the same draws as the suite alone.
 */
export function simulate({ suites, scenarios, draws = DRAWS, seed = SEED }) {
  const normal = createNormal(createLcg(seed));
  const perMeasure = {};
  for (const [name, measures] of Object.entries(suites)) perMeasure[name] = measures.map(() => ({ pass: 0, "equivalent-within-δ": 0, worse: 0, insufficient_data: 0 }));
  const tally = Object.fromEntries(Object.keys(scenarios).map(name => [name, { all_pass: 0, all_pass_or_equivalent: 0, no_worse: 0, no_worse_and_no_insufficient: 0 }]));
  for (let draw = 0; draw < draws; draw += 1) {
    const labels = {};
    for (const [name, measures] of Object.entries(suites)) {
      labels[name] = measures.map((m, index) => {
        const theta = m.s * normal();
        const tag = label(theta, theta + m.w, m.delta);
        perMeasure[name][index][tag] += 1;
        return tag;
      });
    }
    for (const [name, members] of Object.entries(scenarios)) {
      const all = members.flatMap(member => labels[member]);
      if (all.every(tag => tag === "pass")) tally[name].all_pass += 1;
      if (all.every(tag => tag === "pass" || tag === "equivalent-within-δ")) tally[name].all_pass_or_equivalent += 1;
      if (all.every(tag => tag !== "worse")) tally[name].no_worse += 1;
      if (all.every(tag => tag !== "worse" && tag !== "insufficient_data")) tally[name].no_worse_and_no_insufficient += 1;
    }
  }
  const share = n => n / draws;
  return {
    per_measure: Object.fromEntries(Object.entries(suites).map(([name, measures]) => [name, measures.map((m, index) => ({
      measure: m.id, delta: m.delta, s: m.s, upper_minus_theta: m.w,
      empirical: Object.fromEntries(LABELS.map(tag => [tag, share(perMeasure[name][index][tag])])),
      analytic: analyticLabels(m.s, m.w, m.delta),
    }))])),
    scenarios: Object.fromEntries(Object.entries(tally).map(([name, t]) => [name, Object.fromEntries(Object.entries(t).map(([key, n]) => [key, share(n)]))])),
  };
}

/** Analytic scenario probabilities (product over independent measures), for the cross-check against the draws. */
export function analyticScenarios({ suites, scenarios }) {
  return Object.fromEntries(Object.entries(scenarios).map(([name, members]) => {
    const measures = members.flatMap(member => suites[member]);
    const probs = measures.map(m => analyticLabels(m.s, m.w, m.delta));
    const product = pick => probs.reduce((acc, p) => acc * pick(p), 1);
    return [name, {
      all_pass: product(p => p.pass),
      all_pass_or_equivalent: product(p => p.pass + p["equivalent-within-δ"]),
      no_worse: product(p => 1 - p.worse),
      no_worse_and_no_insufficient: product(p => p.pass + p["equivalent-within-δ"]),
    }];
  }));
}

export const SCENARIOS = {
  labelled_A06: ["amit-A06"],
  all_amit_holdouts: ["amit-A06", "amit-A04", "amit-A05"],
  all_amit_plus_ankeng: ["amit-A06", "amit-A04", "amit-A05", "ankeng-replacement"],
};

export async function build({ root = ROOT } = {}) {
  const { loadLockedProtocolV2, requireDeltaV2 } = await import("../../parity/protocol-v2.mjs");
  const protocol = loadLockedProtocolV2();
  const deltaOf = suite => metrics => Object.fromEntries(metrics.map(id => [id, requireDeltaV2(protocol, suite, id)]));
  const amit = deltaOf("amit")(AMIT_MEASURES);
  const ankeng = deltaOf("ankeng")(ANKENG_MEASURES);
  const confirmation = JSON.parse(readFileSync(join(root, "research/v09/results/confirmation-round-1.json"), "utf8"));
  const widths = Object.fromEntries(confirmation.amit.confirmation.contrast.map(row => [row.metric, row.upper - row.theta]));

  const registered = {
    "amit-A06": measuresOf(amit, AMIT_MEASURES),
    "amit-A04": measuresOf(amit, AMIT_MEASURES),
    "amit-A05": measuresOf(amit, AMIT_MEASURES),
    "ankeng-replacement": measuresOf(ankeng, ANKENG_MEASURES),
  };
  const realised = {
    "amit-A06": measuresOf(amit, AMIT_MEASURES, widths),
    "amit-A04": measuresOf(amit, AMIT_MEASURES, widths),
    "amit-A05": measuresOf(amit, AMIT_MEASURES, widths),
  };
  const realisedScenarios = { labelled_A06: SCENARIOS.labelled_A06, all_amit_holdouts: SCENARIOS.all_amit_holdouts };

  const registeredRun = simulate({ suites: registered, scenarios: SCENARIOS });
  const realisedRun = simulate({ suites: realised, scenarios: realisedScenarios });
  return {
    schema: "v09-h0-synthetic",
    register: ["K-520", "K-531", "T22-6"],
    note: "synthetic draws only; no dataset and no simulation was read or run; labelled_A06 is the registered claim scope (protocol-v2 holdout_plan); the other two scenarios say what the odds would be if the report-only suites were labelled too",
    protocol_sha256: JSON.parse(readFileSync(join(root, "research/fixtures/g15/protocol-v2.lock.json"), "utf8")).protocol_sha256,
    draws: DRAWS, seed: SEED, rng: "parity/stats.mjs createLcg + Box-Muller", upper_multiplier: UPPER_MULTIPLIER,
    suites: { amit: AMIT_MEASURES, ankeng_report_only_would_be: ANKENG_MEASURES },
    registered: { rule: "s_m = sqrt(2) * delta_m / 1.96; U = theta + 1.645 * s_m", ...registeredRun, analytic_scenarios: analyticScenarios({ suites: registered, scenarios: SCENARIOS }) },
    sensitivity_realised_width: {
      rule: "not registered; s_m = w_m / 1.96 and U = theta + w_m with w_m = U - theta of the A02 confirmation contrast of the same measure (development data already reported)",
      widths,
      ...realisedRun,
      analytic_scenarios: analyticScenarios({ suites: realised, scenarios: realisedScenarios }),
    },
  };
}

async function main(argv) {
  const index = argv.indexOf("--out");
  const result = await build();
  const text = `${JSON.stringify(result, null, 2)}\n`;
  if (index >= 0) writeFileSync(resolve(argv[index + 1]), text);
  else process.stdout.write(text);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
