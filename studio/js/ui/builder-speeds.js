// Colouring the drawing by how fast each lane ran (design 4.6 step 4). Same palette and thresholds as the sandbox congestion view
// (traffic-tools.js bands(), view "congestion"): ratio = mean speed / speed limit (the limit is at least 2 m/s), above 0.7 green,
// above 0.35 yellow, otherwise red, no vehicle grey. builder-speeds.test.mjs checks that these numbers still match that file.
// A lane with no speed limit in the file uses FALLBACK_LIMIT_MPS, the compiler's own default desired speed (demand.mjs; 假設).
import { laneId } from "./builder-lanes.js";

export const FALLBACK_LIMIT_MPS = Object.freeze({ value: 13.89, status: "假設", note: "道路沒有設速限時，用編譯器的預設期望速度（50 km/h）當速限，沒有出處" });
export const GRADES = Object.freeze({
  free: { rgba: [0.3, 0.85, 0.45, 0.75], label: "順暢（高於速限 70%）" },
  slow: { rgba: [1, 0.8, 0.25, 0.8], label: "緩慢（速限的 35%～70%）" },
  jam: { rgba: [1, 0.3, 0.25, 0.85], label: "停滯（低於速限 35%）" },
  none: { rgba: [0.6, 0.62, 0.6, 0.35], label: "沒有車" },
});

export function speedRatio(meanMps, limitMps) {
  return Math.min(1, meanMps / Math.max(2, limitMps ?? FALLBACK_LIMIT_MPS.value));
}
export function speedGrade(meanMps, limitMps) {
  if (!Number.isFinite(meanMps)) return "none";
  const ratio = speedRatio(meanMps, limitMps);
  return ratio > 0.7 ? "free" : ratio > 0.35 ? "slow" : "jam";
}
export const gradeCss = grade => { const [r, g, b, a] = GRADES[grade].rgba; return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`; };

// One entry per lane of the drawing: { id, road, direction, index, mean_mps | null, limit_mps | null, ratio | null, grade }.
// `speeds` is { laneId: mean m/s } from the server (builder/lane-speeds.mjs).
export function laneGrades(doc, speeds) {
  const out = [];
  for (const road of doc.roads) for (const direction of ["forward", "backward"]) for (let index = 0; index < road.lanes[direction]; index++) {
    const id = laneId(road.id, direction, index);
    const mean = speeds?.[id];
    const has = Number.isFinite(mean);
    out.push({ id, road: road.id, direction, index, mean_mps: has ? mean : null, limit_mps: road.speed_limit_mps ?? null, ratio: has ? speedRatio(mean, road.speed_limit_mps) : null, grade: speedGrade(mean, road.speed_limit_mps) });
  }
  return out;
}
