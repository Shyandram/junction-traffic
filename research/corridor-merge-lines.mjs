// C-MZ1 MZ-3: clearance lines, the safe line sigma, reachability (kappa), clearance and involvement (spec docs/superpowers/specs/2026-12-02-g27-1b-merge-zone-arbitration-design.md,
// sections 2.2, 3, 4.5, 4.6). Pure and engine-independent, not wired into the engine yet.
//
// Conventions: a route position is a body CENTRE on its compiled route (corridor-merge-geometry); a LINE is a FRONT position (centre + length / 2), as the engine's lines are.
// Every result is frozen; every iteration over a collection runs in a sorted order (targets, approaches, types, ids compared by code unit), never in input or Map-insertion
// order, so a shuffled input gives identical output. Arithmetic is IEEE basic operations, the solver's canStopBefore and the geometry module's poseAt / footprint, with a
// fixed 40-step bisection.
//
// Resolved ambiguities (reported to the controller; the spec is being revised to rev 3 in parallel):
//  - sigma's vehicle types (rev 3, spec 4.6: "the scene's fleet, not a global worst case"): sigma is compiled per (approach, own type) for the approach lane's admitted
//    types (`allowed_types`), against every partner type the partner lanes admit. The engine does not enforce per-lane admission today (corridor-world's allowedTypes is
//    the scene-wide union with car and motorcycle); spec 4.6 makes restoreFlow and spawning refuse a body whose type has no sigma row (`safeLineOf` throws), which is the
//    defence MZ-6 must wire before these rows are relied on. A `fleet` override applies one type set to every lane (the global worst case); `sceneFleet` is the
//    world's union.
//  - sigma's "every path-conflict region and every other merge region that overlaps i's route there": these sets come from other compiled structures (pathConflicts, other
//    zones), so compileSafeLines takes them as caller-supplied extra geometry (`extra(target, approach, type)`), added to the forbidden set. The search starts with the rear at
//    the approach lane's start (`from`): a body already touching a forbidden set there has sigma = -Infinity (every line unreachable). MZ-6 decides which extra sets to pass.
//  - the crossing paths' region extents (review of MZ-3): taken from the compiled merge guard's own region rows (mode-dependent), not from outlet_clearance_m; a region that
//    runs past the target lane's end continues onto every successor branch instead of being clipped at the lane end.
//  - "sigma equals the entry line for holds >= 5 m": sigma here is the geometric bound; a handed-out line is min(line, sigma) (`boundLine`), which equals the entry line for
//    holds >= 5 m and moves upstream to sigma for a 1 m hold.
//  - static-body lines (spec 5.5, tier 2 stopping short of a body at rest): bounded by sigma like every other line (review: "static-body lines must satisfy sigma"). In the
//    C-ON2 14 m fixture the raw stop short of the resting b-feeder is 30.01 m, past the seam and inside the crossing path; bounded it is 27.685 m, out of reach, so the
//    body gets Y_B / B (R4), never a line inside the crossing path.
//  - braking <= 0 (spec 3; review I2): a moving body reaches no line (committed, kappa = 1); a body at rest (speed within the tolerance) is static and reaches every line
//    not behind its front. stationarySafeSpeed is never evaluated with braking <= 0.
import { compileMergeGuard } from "./corridor-merge-guard.mjs";
import { canStopBefore } from "./corridor-longitudinal.mjs";
import { corridorVehicleSpacing } from "./corridor-world.mjs";
import { bodyAt, setsTouch, sweptBodies } from "./corridor-merge-geometry.mjs";

const BISECTIONS = 40; // spec 4.6 and 8: "the first touching increment is bisected 40 times"
const byCodeUnit = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const EMPTY = Object.freeze([]);

/**
 * The clearance line l_i(j) (spec 4.6): the farthest front position at which i's whole stopped body lies outside `against` (j's remaining path, a geometry set in the tier's
 * geometry), searched forward from i's centre `center` to the centre `limit`. The search steps forward in half-body increments using i's own swept box per increment (so no
 * overlap is skipped, corner protrusion included); the first touching increment is bisected 40 times on the swept set from the increment start. Returns { line, touches }:
 * line -Infinity when i's body at `center` already touches (a physical obstruction, spec 5.2); `limit` + half and touches false when nothing touches up to `limit`.
 */
export function clearanceLine({ route, shape, center, against, limit = route.length - shape.length_m / 2 }) {
  const half = shape.length_m / 2;
  if (!Number.isFinite(center) || Number.isNaN(limit)) throw new RangeError("Invalid clearance line search");
  if (setsTouch([bodyAt(route, shape, center)], against)) return Object.freeze({ line: -Infinity, touches: true });
  if (limit <= center) return Object.freeze({ line: limit + half, touches: false });
  for (let start = center; ;) {
    const next = Math.min(start + half, limit);
    if (setsTouch(sweptBodies(route, shape, start, next), against)) {
      let clear = start, hit = next;
      for (let iteration = 0; iteration < BISECTIONS; iteration++) {
        const middle = (clear + hit) / 2;
        if (setsTouch(sweptBodies(route, shape, start, middle), against)) hit = middle;
        else clear = middle;
      }
      return Object.freeze({ line: clear + half, touches: true });
    }
    if (next >= limit) return Object.freeze({ line: limit + half, touches: false });
    start = next;
  }
}

/** The centre at which body j is released (1b-AQ, C-AQ1): its rear past its seam by the yielding body's standstill gap, capped at its route's end. */
export function releaseCenter({ route, shape, seam, gap }) {
  return Math.min(route.length, seam + gap + shape.length_m / 2);
}

/**
 * Body j's remaining path from its centre `center` to the centre `until` (spec 4.3). Rev 3: swept boxes for both tiers ("robust" and "known"): per span the swept box and
 * the pose-sampled set cover the same planar set, up to the corner closure, at about 1/25 of the elements (poseSampledBodies stays in the geometry module for checks).
 * `until` = `center` is a body at rest (one pose); a body already past `until` has no remaining path.
 */
export function remainingPath(tier, { route, shape, center, until }) {
  if (tier !== "robust" && tier !== "known") throw new TypeError(`Unknown merge geometry tier: ${tier}`);
  if (until < center) return EMPTY;
  return sweptBodies(route, shape, center, until);
}

/** The scene fleet (corridor-world `allowedTypes`): car, motorcycle and every lane's allowed types, sorted. */
export function sceneFleet(map) {
  return [...new Set(["car", "motorcycle", ...map.lanes.flatMap(lane => lane.allowed_types ?? [])])].sort(byCodeUnit);
}

/** The types lane `laneId` admits (its `allowed_types`), sorted and unique; a fleet override replaces them for every lane. Throws for an unknown lane. */
export function admittedTypes(map, laneId, fleet) {
  if (fleet) return [...new Set(fleet)].sort(byCodeUnit);
  const lane = map.lanes.find(entry => entry.id === laneId);
  if (!lane) throw new RangeError(`C-MZ1: unknown lane ${laneId}`);
  return [...new Set(lane.allowed_types ?? [])].sort(byCodeUnit);
}

/**
 * The extent { start, end } (positions on `route`) of the merge regions of `target` that the compiled merge guard (corridor-merge-guard compileMergeGuard) gives a vehicle
 * of `type` on `route`, or null when the route has none. Read through the guard's public `visitRegions` with a probe at -Infinity and no step state (no entries, ranks or
 * owners: the visit is a pure read of the cached region rows), so the extent is the mode's own: an exclusive or zipper approach region ends at the seam and the target
 * region adds the outlet clearance; an approach_following approach region itself runs past the seam by the clearance; typed holds move the start.
 */
export function regionExtent(guard, route, type, target) {
  let start = Infinity, end = -Infinity;
  const probe = { id: "\u0000c-mz1-region-probe", position: -Infinity, speed: 0, route, type, profile: { length: 0, gap: 0 } };
  guard?.visitRegions(probe, null, Infinity, region => {
    if (region.target !== target) return;
    start = Math.min(start, region.start);
    end = Math.max(end, region.end);
  });
  return end === -Infinity ? null : Object.freeze({ start, end });
}

// The routes [approach, target, ...] that reach `needed` (a route position), continuing along every successor of the last lane (sorted, no lane twice) while the route is
// shorter; a dead end keeps the shorter route.
function routesReaching(lanes, buildRoute, laneIds, needed) {
  const route = buildRoute(laneIds);
  if (route.length >= needed) return [route];
  const successors = [...(lanes.get(laneIds.at(-1))?.successors ?? [])].filter(id => !laneIds.includes(id)).sort(byCodeUnit);
  if (!successors.length) return [route];
  return successors.flatMap(next => routesReaching(lanes, buildRoute, [...laneIds, next], needed));
}

/**
 * The crossing path of `approach` into `target` for a body of `type` / `shape` (spec 4.6), in robust (swept) geometry: its centre from the approach lane's start to the
 * release point (rev 4, 4.6, review I4): max(region end (regionExtent, from the guard's rows), seam + `yielderGap`) + half its length, i.e. every pose with the body still
 * touching the region or not yet cleared for a yielder whose standstill gap is `yielderGap` (cleared: rear past the seam by the yielder's gap, 1b-AQ). A region that runs
 * past the target lane's end continues onto every successor branch (the union), it is not clipped.
 */
export function crossingPath({ guard, map, buildRoute, target, approach, type, shape, yielderGap = 0, from = 0 }) {
  if (!(yielderGap >= 0) || !Number.isFinite(yielderGap)) throw new RangeError(`C-MZ1: invalid yielderGap ${yielderGap}`);
  if (!(from >= 0) || !Number.isFinite(from)) throw new RangeError(`C-MZ1: invalid crossing path start ${from}`);
  const base = buildRoute([approach, target]);
  const extent = regionExtent(guard, base, type, target);
  if (!extent) throw new RangeError(`C-MZ1: ${approach} has no merge region of ${target}`);
  const until = Math.max(extent.end, base.transitions[0].entry + yielderGap) + shape.length_m / 2;
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  return Object.freeze(routesReaching(lanes, buildRoute, [approach, target], until).flatMap(route => {
    const end = Math.min(route.length, until);
    return sweptBodies(route, shape, Math.min(from, end), end);
  }));
}

/**
 * Split-rejoin shared prefix (spec 4.6 amendment, controller ruling 2026-12-05): two approaches of a zone that are successors of one lane (a split that rejoins at the
 * target) share their start. Approach j's prefix against the other approach's `envelope` (its approach lane swept with its own type's shape) runs from the common start
 * to the separation point, where j's swept body stops touching the envelope. The centre steps forward from 0 in half-body increments (the clearance-line grid, 4.6);
 * the result is the start of the first increment whose swept set is clear of the envelope. The exact separation lies in the increment before it, and j's poses
 * between the two touch no pose inside the envelope, so the forbidden set the reader's approach-lane poses see is the same. Unlike the bisected tangency point, this start
 * is never a tangency, so the start of j's remaining path does not touch the reader by rounding. Returns null when j's body at centre 0 does not touch the envelope (no
 * shared start) or when no increment before `limit` (j's seam) is clear (no separation before the merge: no prefix is left out). Geometry only; nothing tuned.
 */
export function splitSeparation({ route, shape, envelope, limit }) {
  if (!setsTouch([bodyAt(route, shape, 0)], envelope)) return null;
  const half = shape.length_m / 2;
  for (let start = half; start < limit; start += half) {
    if (!setsTouch(sweptBodies(route, shape, start, Math.min(start + half, limit)), envelope)) return start;
  }
  return null;
}

/**
 * The safe line sigma per (target, approach, vehicle type), at compile time (spec 4.6): the farthest front position on the approach (route [approach, target], so it is
 * lane-local on the approach) at which a stopped body of that type lies outside, in robust (swept) geometry, for every other approach of the zone and every type that approach admits,
 * that approach's crossing path (`crossingPath`: the approach lane from its start and the target-lane segment it sweeps up to the region end, from the compiled guard's
 * region rows, swept to the release point of the largest yielder gap, `gapOf(type)`, default the vehicle profile's standstill gap), plus `extra(target, approach, type)`
 * (other forbidden sets, see the header). `guard` is the world's compiled merge guard (compiled here with `tolerance`
 * when omitted). Returns a frozen array of frozen rows { target, approach, type, sigma, seam }, sorted by target, approach, type.
 */
export function compileSafeLines({ map, buildRoute, shapeOf, gapOf = type => corridorVehicleSpacing(type).gap_m, fleet, extra, tolerance = 1e-8,
  guard = compileMergeGuard(map, buildRoute, tolerance) }) {
  const rows = [];
  for (const zone of [...(map.merge_zones ?? [])].sort((a, b) => byCodeUnit(a.target_lane_id, b.target_lane_id))) {
    const target = zone.target_lane_id;
    const approaches = [...zone.approach_lane_ids].sort(byCodeUnit);
    // rev 4 (4.6): each crossing path runs to the release point of its largest yielder: the largest standstill gap of the types the OTHER approaches admit
    const yielderGap = approach => Math.max(0, ...approaches.filter(other => other !== approach).flatMap(other => admittedTypes(map, other, fleet)).map(gapOf));
    const crossing = new Map(approaches.map(approach => [approach,
      admittedTypes(map, approach, fleet).flatMap(type => crossingPath({ guard, map, buildRoute, target, approach, type, shape: shapeOf(type),
        yielderGap: yielderGap(approach) }))]));
    // spec 4.6 amendment (controller ruling 2026-12-05): approaches that are successors of one lane (a split that rejoins) share a prefix; each one's crossing path,
    // as the other's forbidden set, starts at its separation point against the other's swept approach lane (per type pair). Conflicts inside the prefix stay with
    // car-following on the shared lane and the diverge rules
    const lanesById = new Map(map.lanes.map(lane => [lane.id, lane]));
    const split = (a, b) => [...lanesById.values()].some(lane => lane.successors.includes(a) && lane.successors.includes(b));
    for (const approach of approaches) {
      const route = buildRoute([approach, target]), seam = route.transitions[0].entry;
      for (const type of admittedTypes(map, approach, fleet)) {
        const shape = shapeOf(type);
        const others = approaches.filter(other => other !== approach).flatMap(other => {
          if (!split(approach, other)) return crossing.get(other);
          const envelope = sweptBodies(route, shape, 0, seam), otherRoute = buildRoute([other, target]);
          return admittedTypes(map, other, fleet).flatMap(otherType => {
            const from = splitSeparation({ route: otherRoute, shape: shapeOf(otherType), envelope, limit: otherRoute.transitions[0].entry }) ?? 0;
            return crossingPath({ guard, map, buildRoute, target, approach: other, type: otherType, shape: shapeOf(otherType), yielderGap: yielderGap(other), from });
          });
        });
        const forbidden = extra ? [...others, ...extra(target, approach, type)] : others;
        const { line } = clearanceLine({ route, shape, center: shape.length_m / 2, against: forbidden });
        rows.push(Object.freeze({ target, approach, type, sigma: line, seam }));
      }
    }
  }
  // the compile report (controller ruling 2026-12-05): every (target, approach, type) with no safe line (sigma -Infinity: the body touches a forbidden set from the
  // approach lane's start), listed so that callers can refuse to rely on the table; non-enumerable, so the rows compare as before
  const noSafeLine = Object.freeze(rows.filter(row => row.sigma === -Infinity).map(({ target, approach, type }) => Object.freeze({ target, approach, type })));
  return Object.freeze(Object.defineProperty(rows, "report", { value: Object.freeze({ noSafeLine }) }));
}

/** sigma of (target, approach, type) from a compileSafeLines table; throws when the table has none (a type outside the fleet it was compiled for). */
export function safeLineOf(table, target, approach, type) {
  const row = table.find(entry => entry.target === target && entry.approach === approach && entry.type === type);
  if (!row) throw new RangeError(`C-MZ1: no safe line for ${type} on ${approach} -> ${target}`);
  return row.sigma;
}

/** Spec 4.6: no line beyond sigma is ever handed out (entry lines, C-AF2/AF3 holds, yieldCaps holds, every candidate line). */
export function boundLine(line, sigma) {
  if (Number.isNaN(line) || Number.isNaN(sigma)) throw new RangeError("Invalid line or safe line");
  return Math.min(line, sigma);
}

/** Whether a body (front, speed) can stop before `line` at this tick's capability: the solver's canStopBefore (tau = 0); never with braking <= 0 (spec 3). */
export function lineReachable({ front, speed, capability, line, dt, tolerance }) {
  if (!Number.isFinite(tolerance)) throw new TypeError("lineReachable requires a finite tolerance");
  if (line === -Infinity) return false;
  // spec 3, review I2: with braking <= 0 a moving body coasts (every line is unreachable, it is committed, kappa = 1); a body at rest is static (it cannot accelerate on
  // zero grip, and a cap of 0 holds it at 0), so it keeps every line that is not behind its front. stationarySafeSpeed is never evaluated with braking <= 0.
  if (!(capability > 0)) return speed <= tolerance && line >= front - tolerance;
  if (line === Infinity) return true;
  // a line behind the front is never reachable (canStopBefore alone answers true for a body at rest or creeping under capability * dt there: max(0, v - b dt) = 0;
  // found by the MZ-4 brute-force cross-check), matching the braking <= 0 branch above
  if (line < front - tolerance) return false;
  return canStopBefore(line - front, speed, capability, dt, 0, tolerance);
}

/** A candidate yield line bounded by sigma and its reachability: { line, reachable, kappa } (kappa 1: no line outside the partner's path is reachable, spec 4.6 R4). */
export function yieldLine({ raw, sigma, front, speed, capability, dt, tolerance }) {
  const line = boundLine(raw, sigma);
  const reachable = lineReachable({ front, speed, capability, line, dt, tolerance });
  return Object.freeze({ line, reachable, kappa: reachable ? 0 : 1 });
}

/** Cleared (1b-AQ, C-AQ1): j's rear is past j's seam by the yielding body's standstill gap, or j has left the route. */
export function hasCleared({ rear, seam, gap, onRoute, tolerance }) {
  return !onRoute || rear - seam >= gap - tolerance;
}

/**
 * The involved set I_R of one region (spec 2.2), from step-start rows the caller derives from the frozen snapshot, one per candidate vehicle:
 * { id, approach, requestTick, reachesTarget, excluded (lane changer, physics takeover, waiting-area transfer), regionOverlap, cleared, owner, member, contender,
 *   front, speed, capability, sigma } (front and sigma on the vehicle's own route). Criteria: (a) body overlaps a region of the target and has not cleared; (b) step-start
 * reservation owner or a member of the owner record; (c) cannot stop before sigma at this tick's capability; (d) ranked contender this step. Returns frozen rows
 * { id, approach, requestTick, reasons } sorted by the 1b-AG comparator (request tick, then id).
 */
export function involvement(rows, { dt, tolerance }) {
  const ids = new Set();
  const result = [];
  for (const row of rows) {
    if (ids.has(row.id)) throw new RangeError(`C-MZ1 involvement: duplicate vehicle ${row.id}`);
    ids.add(row.id);
    if (!row.reachesTarget || row.excluded) continue;
    const reasons = [];
    if (row.regionOverlap && !row.cleared) reasons.push("a");
    if (row.owner || row.member) reasons.push("b");
    if (!lineReachable({ front: row.front, speed: row.speed, capability: row.capability, line: row.sigma, dt, tolerance })) reasons.push("c");
    if (row.contender) reasons.push("d");
    if (reasons.length) result.push(Object.freeze({ id: row.id, approach: row.approach, requestTick: row.requestTick, reasons: Object.freeze(reasons) }));
  }
  result.sort((a, b) => a.requestTick - b.requestTick || byCodeUnit(a.id, b.id));
  return Object.freeze(result);
}

/** The arbitration runs only when the involved set holds bodies of two or more approaches (spec 2.2; otherwise frames stay bit-identical, A8). */
export function needsArbitration(involved) {
  return new Set(involved.map(row => row.approach)).size >= 2;
}
