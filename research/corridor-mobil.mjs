import { isRecord, requireValid } from "./road-map.mjs";

export function compileMobil(settings, id) {
  if (settings === undefined) return null;
  const { politeness, threshold_mps2: threshold, safe_deceleration_mps2: safety } = settings ?? {};
  requireValid(isRecord(settings) && Object.keys(settings).length === 3 &&
    Number.isFinite(politeness) && politeness >= 0 && politeness <= 1 &&
    Number.isFinite(threshold) && threshold >= 0 && Number.isFinite(safety) && safety > 0,
  `Invalid MOBIL policy: ${id}`);
  return { politeness, threshold, safety };
}

// IDM predicts the acceleration change at the current snapshot. The corridor's
// geometric sweep and longitudinal safety solver still control actual movement.
function acceleration(driver, lead) {
  const speed = driver.speed_mps;
  const free = 1 - (speed / driver.cruise_mps) ** 4;
  if (!lead) return driver.acceleration_mps2 * free;
  const closing = speed - (lead.speed_mps ?? 0);
  const comfortableBraking = driver.comfort_braking_mps2;
  const desired = driver.gap_m + Math.max(0, speed + speed * closing / (2 * Math.sqrt(driver.acceleration_mps2 * comfortableBraking)));
  return driver.acceleration_mps2 * (free - (desired / Math.max(0.05, lead.from - driver.until)) ** 2);
}

function canPredict(row) {
  return row && !row.roadside_stop && !row.road_incident && !row.disabled_vehicle &&
    row.cruise_mps > 0 && row.acceleration_mps2 > 0 && row.comfort_braking_mps2 > 0;
}

export function mobilPermits({ ego, shifted, sourceLead, sourceBehind, targetLead, targetBehind }, policy) {
  const targetAfter = canPredict(targetBehind) ? acceleration(targetBehind, shifted) : 0;
  if (targetAfter < -policy.safety) return false;
  const targetChange = canPredict(targetBehind) ? targetAfter - acceleration(targetBehind, targetLead) : 0;
  const sourceChange = canPredict(sourceBehind) ? acceleration(sourceBehind, sourceLead) - acceleration(sourceBehind, ego) : 0;
  const gain = acceleration(shifted, targetLead) - acceleration(ego, sourceLead);
  return gain + policy.politeness * (sourceChange + targetChange) > policy.threshold;
}
