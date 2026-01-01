import { parseArgs } from "node:util";

import { isRecord, requireValid } from "./road-map.mjs";
import { readJson } from "./scene-input.mjs";

export function fitAmitRedEntryRate(report, recordings, { seed = 42, type = "motorcycle" } = {}) {
  requireValid(Number.isSafeInteger(seed) && ["car", "motorcycle"].includes(type), "Expected an integer seed and AMIT vehicle type");
  requireValid(Array.isArray(recordings) && recordings.length > 0 && new Set(recordings).size === recordings.length,
    "Expected explicit, distinct calibration recording IDs");
  const clips = report.clips ?? [report.calibration, ...(report.holdouts ?? [])].filter(Boolean);
  const byId = new Map(clips.map(clip => [clip.recording_id, clip.red_exposure_pairs]));
  const selected = recordings.map(id => {
    const sample = byId.get(id);
    requireValid(isRecord(sample?.eligibility) && Array.isArray(sample.compliant?.pairs), `Missing red eligibility for ${id}`);
    return sample;
  });
  const { step_ns, eligibility: { min_red_s, clear_s, approach_m } } = selected[0];
  requireValid(Number.isSafeInteger(step_ns) && step_ns > 0 && Number.isFinite(min_red_s) && min_red_s >= 0 &&
    Number.isFinite(clear_s) && clear_s > 0 && Number.isFinite(approach_m) && approach_m > 0,
  "Invalid calibration step size or eligibility thresholds");
  let decision_steps = 0, eligible_crossings = 0;
  for (const clip of selected) {
    const limits = clip.eligibility;
    requireValid(clip.step_ns === step_ns && limits.min_red_s === min_red_s && limits.clear_s === clear_s && limits.approach_m === approach_m,
      "Calibration recordings must share a step size and eligibility thresholds");
    for (const { type: rowType, field } of clip.compliant.pairs) {
      if (rowType !== type || field === null) continue;
      const { decision_steps: steps, crossed } = field?.eligibility ?? {};
      requireValid(Number.isSafeInteger(steps) && steps >= 0 && typeof crossed === "boolean" && (!crossed || steps > 0),
        "Invalid field decision interval sample");
      decision_steps += steps;
      eligible_crossings += Number(crossed);
    }
  }
  requireValid(Number.isSafeInteger(decision_steps) && decision_steps > eligible_crossings,
    "Red-entry rate has no finite estimate with these decision intervals");
  const stepSeconds = step_ns / 1e9;
  const rate = -Math.log1p(-eligible_crossings / decision_steps) / stepSeconds;
  return { seed, min_red_s, clear_s, approach_m, attempt_rate_per_s_by_type: { [type]: rate },
    calibration: { method: "observed-eligible-intervals-v1", recordings: [...recordings], type, step_ns, decision_steps,
      eligible_crossings, eligible_seconds: decision_steps * stepSeconds } };
}

if (import.meta.main) {
  const usage = "Usage: node research/amit-red-entry-fit.mjs RED_PAIRS_REPORT.json TRAINING_RECORDING_ID [ADDITIONAL_ID...] [--seed INTEGER] [--type car|motorcycle]";
  try {
    const { positionals: [path, ...recordings], values } = parseArgs({ allowPositionals: true,
      options: { help: { type: "boolean" }, seed: { type: "string", default: "42" }, type: { type: "string", default: "motorcycle" } } });
    if (values.help) console.log(usage);
    else {
      requireValid(path && recordings.length && /^-?\d+$/.test(values.seed), usage);
      const settings = fitAmitRedEntryRate(await readJson(path), recordings, { seed: Number(values.seed), type: values.type });
      console.log(JSON.stringify(settings, null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
