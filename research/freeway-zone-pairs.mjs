// G12 F1 Task 13 (F1-R7, C-183): engine station pairs for a lane-change zone on a curve. New-file module with no imports. F1-C21 (P3): no F0 module
// imports it. The F1 caller (freeway-interchange.mjs, or a test) passes it to `buildFreewayTemplate` as the `zoneStationPairs` option under
// lowering "f1"; the template calls it for every required or dashed zone piece that touches a curve. It changes no engine behaviour.
//
// An offset lane keeps the reference's point indices (F0-T3b, `offsetAlignment`), so the pair at a shared index i is (source lane's
// engine station at i, target lane's engine station at i). The engine reads a zone with `station_pairs_m` as a piecewise-linear map
// from source station to target station (research/corridor-lane-change-geometry.mjs:151-153) and requires:
//   - the first and last pair to equal the interval endpoints (:149-150), which the caller gets by writing the zone's
//     `source_s_m` / `target_s_m` from the first and last pair;
//   - strictly increasing pairs (:146-148);
//   - every span's scale (target length over source length) inside the engine's bounds (:155-156).
// This module checks the scale itself, so a span outside the bounds throws with the zone id before `CorridorWorld.reset`.

// The engine's bounds, research/corridor-lane-change-geometry.mjs:156 (`minRatio >= 0.85 && maxRatio <= 1.15`).
export const STATION_PAIR_SCALE_MIN = 0.85;
export const STATION_PAIR_SCALE_MAX = 1.15;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * @param {{ id: string, source_s_m: number[], target_s_m: number[], from_index: number, to_index: number }} zone
 *   source_s_m[i] and target_s_m[i] are the two lanes' engine stations at the shared reference point i.
 * @returns {[number, number][]} the pairs for indices from_index to to_index, inclusive.
 */
export function zoneStationPairs({ id, source_s_m, target_s_m, from_index, to_index }) {
  const where = `zone ${id}`;
  if (!Array.isArray(source_s_m) || !Array.isArray(target_s_m)) throw new Error(`${where} needs source and target station lists`);
  if (source_s_m.length !== target_s_m.length) throw new Error(`${where} source and target station lists differ in length`);
  if (!Number.isInteger(from_index) || !Number.isInteger(to_index)) throw new Error(`${where} from_index and to_index must be integers`);
  if (from_index < 0 || to_index >= source_s_m.length) throw new Error(`${where} index range ${from_index} to ${to_index} is outside the ${source_s_m.length} shared points`);
  if (to_index <= from_index) throw new Error(`${where} needs at least two shared points`);
  const pairs = [];
  for (let i = from_index; i <= to_index; i += 1) {
    if (!finite(source_s_m[i]) || !finite(target_s_m[i])) throw new Error(`${where} station at index ${i} is not finite`);
    if (pairs.length > 0 && !(source_s_m[i] > pairs.at(-1)[0] && target_s_m[i] > pairs.at(-1)[1])) throw new Error(`${where} stations must increase strictly (index ${i})`);
    pairs.push([source_s_m[i], target_s_m[i]]);
  }
  for (let i = 1; i < pairs.length; i += 1) {
    const scale = (pairs[i][1] - pairs[i - 1][1]) / (pairs[i][0] - pairs[i - 1][0]);
    if (!(scale >= STATION_PAIR_SCALE_MIN && scale <= STATION_PAIR_SCALE_MAX)) {
      throw new Error(`${where} station-pair scale ${scale.toFixed(4)} is outside ${STATION_PAIR_SCALE_MIN} to ${STATION_PAIR_SCALE_MAX} (corridor-lane-change-geometry.mjs:156)`);
    }
  }
  return pairs;
}
