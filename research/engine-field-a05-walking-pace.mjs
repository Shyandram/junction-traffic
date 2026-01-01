import { join } from "node:path";

import { loadA05Crosswalk } from "./amit-a05-crosswalk.mjs";
import { buildPedestrianDemand, comparePedestrianPassages, observeRecordedPedestrians } from "./amit-pedestrian-study.mjs";
import { requireValid } from "./road-map.mjs";

const [directory] = process.argv.slice(2);
requireValid(directory, "Usage: node research/engine-field-a05-walking-pace.mjs A05_DIRECTORY");
const training = ["A05-01", "A05-02"];
const holdout = ["A05-03", "A05-04"];
const clips = await Promise.all([...training, ...holdout].map(async id => {
  const { recording, geometry, labels } = await loadA05Crosswalk(join(directory, id));
  return { id, recording, geometry, measured: await observeRecordedPedestrians(recording, geometry, labels) };
}));
const samples = clips.filter(({ id }) => training.includes(id)).flatMap(({ measured, recording, geometry }) => {
  const selection = buildPedestrianDemand(recording, geometry, measured).case.field_pairs;
  const selected = new Set(selection.map(({ entry_time_ns, direction }) => `${entry_time_ns}:${direction}`));
  return measured.pairs.filter(row => selected.has(`${row.entry_time_ns}:${row.direction}`) &&
    Number.isFinite(row.entry_speed_mps) && row.entry_speed_mps > 0);
});
const mean = (rows, key) => rows.reduce((sum, row) => sum + row[key], 0) / rows.length;
requireValid(samples.length >= 2, "Expected paired A05 entrance and traverse speeds");
const x = mean(samples, "entry_speed_mps"), y = mean(samples, "mean_speed_mps");
const variance = samples.reduce((sum, row) => sum + (row.entry_speed_mps - x) ** 2, 0);
requireValid(variance > 0, "A05 entrance speeds do not have enough variation");
const covariance = samples.reduce((sum, row) => sum + (row.entry_speed_mps - x) * (row.mean_speed_mps - y), 0);
const slope = Math.max(0, covariance / variance);
const model = { intercept_mps: y - slope * x, slope };
const result = clips.map(({ id, recording, geometry, measured }) => {
  const fixed = comparePedestrianPassages(recording, geometry, measured);
  const fitted = comparePedestrianPassages(recording, geometry, measured, { entry_speed_model: model });
  requireValid(JSON.stringify(fixed.case.field_pairs) === JSON.stringify(fitted.case.field_pairs),
    `Walking pace variants have different field references for ${id}`);
  return { id, partition: training.includes(id) ? "development" : "holdout",
    field: fixed.field, fixed: fixed.striped, entry_speed: fitted.striped };
});
console.log(JSON.stringify({ study: "amit-a05-walking-pace-v1", training, holdout, training_samples: samples.length, model, clips: result }, null, 2));
