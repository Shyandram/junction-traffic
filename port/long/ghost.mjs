// v0.5 Task 6, W-02: the ghost stream ghost-v1. An interface-layer demand policy (like port/demand.mjs), not vehicle behaviour: it decides which
// car is handed to the C++ core and when, and the core runs the car. Open loop and one way: a ghost follows its free-flow trajectory and never
// brakes for any real car; nothing in the window reaches back to a ghost outside it.
//
// W-11 (rules register K-68): with `min_headway` set the arrival gaps of one lane and class are a shifted negative exponential (Cowan 1975, "Useful headway
// models", Transportation Research 9(6), model M2): a minimum headway plus an exponential, the mean kept at 1 / rate. Off (default) is the Poisson stream above.
//
// One Poisson entrance per lane at the road origin. Ghost k of a lane arrives at time T_k and is at s_k(t) = origin_s_m + desired_mps * (t - T_k).
// The arrival times are one sequential stream per lane (exponential gaps, as port/demand.mjs createDemand); the class and variant of ghost k
// come from their own stream labelled by the lane and k, so a ghost's body does not depend on when anyone looks at it (R7: the order of the draws
// does not depend on position). Time is in ticks at the interface (t = tick * dt_s); `tStartS` is the earliest arrival (negative: the road is
// already full at tick 0 and the ghost ahead of the window is there for the ego to meet).
import { COMPOSITION } from "../../library/data/composition.js";
import { corridorVehicleProfile } from "../../research/corridor-world.mjs";
import { checkEntrance, drawWeighted, footprint, variantEntries } from "../demand.mjs";
import { createRng, deriveSeed } from "../seeds.mjs";

export const DEMANDS = Object.freeze({ light: 600, heavy: 1200, congested: 2400 }); // veh/h/lane, rules register K-07, K-08, K-09
const HEADROOM = 1e-9;

// One lane's arrival times (Float64Array, ascending) and a done flag per ghost (taken into the window, or skipped).
// With one class the stream keeps the T6 label `ghost:<lane>`; with several, each class is its own Poisson stream (the sum of independent Poisson
// streams is Poisson, and a class that has its own speed needs its own window arithmetic) labelled `ghost:<lane>:<type>`.
class LaneStream {
  constructor({ seed, laneId, type, label, speedMps, ratePerS, tStartS, minHeadway = null, lengthOf = null }) {
    this.laneId = laneId;
    this.type = type;
    this.speedMps = speedMps;
    this.ratePerS = ratePerS;
    this.rng = createRng(deriveSeed(seed, label));
    this.times = new Float64Array(1024);
    this.done = new Uint8Array(1024);
    this.length = 0;
    this.last = tStartS;
    // W-11: `minHeadway` is { headway_s, gap_m, dt_s }; `lengthOf(k)` is the length of ghost k (the body does not depend on when it arrives).
    this.minHeadway = minHeadway;
    this.lengthOf = lengthOf;
    this.lengths = minHeadway ? new Float64Array(1024) : null;
    this.pairs = 0;
    this.saturatedPairs = 0;
  }

  // The least time between ghost k - 1 and ghost k of one lane and class that the admission rule (window.mjs `admit`) accepts when both travel at this stream's speed v:
  // spacing = v * headway; the gap between the bodies is spacing - (L_leader + L_own) / 2 - v * dt (the leader is read at t0, the candidate at t1) and it must be at
  // least gap_m + v * headway_s. So headway >= headway_s + dt + (gap_m + (L_leader + L_own) / 2) / v.
  minHeadwayS(leaderLength, length) {
    const { headway_s, gap_m, dt_s } = this.minHeadway;
    return headway_s + dt_s + (gap_m + (leaderLength + length) / 2) / this.speedMps;
  }

  // The gap to the next arrival. Poisson: an exponential of mean 1 / rate. W-11: the minimum of the pair plus an exponential of mean 1 / rate - minimum, so the mean
  // is still 1 / rate; a pair whose minimum is not below 1 / rate (the demand is above what the rule can carry) gets the minimum alone (saturation, counted).
  nextGap(k) {
    const u = this.rng();
    if (!this.minHeadway) return -Math.log(1 - u) / this.ratePerS;
    const length = this.lengthOf(k);
    if (this.length === this.lengths.length) { const grown = new Float64Array(this.length * 2); grown.set(this.lengths); this.lengths = grown; }
    this.lengths[this.length] = length;
    if (k === 0) return -Math.log(1 - u) / this.ratePerS; // the first ghost of the stream has no leader
    const minimum = this.minHeadwayS(this.lengths[k - 1], length), mean = 1 / this.ratePerS - minimum;
    this.pairs += 1;
    if (!(mean > 0)) { this.saturatedPairs += 1; return minimum; }
    return minimum - Math.log(1 - u) * mean;
  }

  // Generates arrivals until one is later than tS (that one is a ghost of the future: it is never offered before its time).
  extendTo(tS) {
    while (this.last <= tS) {
      if (this.length === this.times.length) {
        const times = new Float64Array(this.length * 2), done = new Uint8Array(this.length * 2);
        times.set(this.times); done.set(this.done);
        this.times = times; this.done = done;
      }
      this.last += this.nextGap(this.length);
      this.times[this.length++] = this.last;
    }
  }

  // First index whose arrival time is at least tS.
  lowerBound(tS) {
    let lo = 0, hi = this.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.times[mid] < tS) lo = mid + 1; else hi = mid;
    }
    return lo;
  }
}

// W-11 part B (rules register K-69): one lane's ghosts of every class in arrival order, kept from passing through each other. A car ghost is faster than a large ghost, so
// open loop it would drive through the large ghost ahead of it (the streams are independent), and two bodies would arrive at the window edge on top of each other. The
// rule is Newell's simplified car-following (Newell 2002, Transportation Research Part B 36(3), 195-205): ghost m is on its free line f_m(t) = v_m (t - T_m) unless that would put
// it closer than d_m to the ghost ahead of it, then it is d_m behind that ghost: x_m(t) = min(f_m(t), x_(m-1)(t) - d_m). d_m is the spacing the admission rule asks (the
// same quantity as LaneStream.minHeadwayS, in metres, at the slower of the two free speeds, which is the speed a follower runs at). Unrolled, x_m(t) = -C_m + min over i <= m of
// (f_i(t) + C_i) with C_m = d_1 + ... + d_m; for one speed class the minimum over i is a prefix minimum of (C_i - v_c T_i), so a ghost costs O(classes) numbers and a position O(classes).
// A ghost is put on the road no sooner than the ghost ahead is d_m from the origin (`arrival_s` of a row is that time), so none runs faster than its free speed. A follower of a large ghost is held at that ghost's speed (the row says so); a ghost whose free position is not behind a leader is exactly the Poisson/M2 ghost.
class LaneMerge {
  constructor({ laneId, streams, minHeadway }) {
    this.laneId = laneId;
    this.streams = streams;
    this.minHeadway = minHeadway;
    this.speeds = streams.map(stream => stream.speedMps);
    this.pointer = streams.map(() => 0);
    this.length = 0;
    this.cap = 1024;
    this.cls = new Uint8Array(this.cap); this.index = new Int32Array(this.cap); this.arrival = new Float64Array(this.cap); this.cum = new Float64Array(this.cap);
    this.size = new Float64Array(this.cap); this.done = new Uint8Array(this.cap);
    this.best = streams.map(() => new Float64Array(this.cap)); // per class: prefix minimum of (C_i - v_c T_i)
  }

  grow() {
    this.cap *= 2;
    const widen = (array, Kind) => { const next = new Kind(this.cap); next.set(array); return next; };
    this.cls = widen(this.cls, Uint8Array); this.index = widen(this.index, Int32Array); this.arrival = widen(this.arrival, Float64Array); this.cum = widen(this.cum, Float64Array);
    this.size = widen(this.size, Float64Array); this.done = widen(this.done, Uint8Array); this.best = this.best.map(array => widen(array, Float64Array));
  }

  // Takes the arrivals of every class stream up to tS (all of them are known: each stream is generated past tS) in time order, ties to the earlier class.
  extendTo(tS) {
    for (const stream of this.streams) stream.extendTo(tS);
    for (;;) {
      let pick = -1, at = Infinity;
      this.streams.forEach((stream, c) => {
        const k = this.pointer[c];
        if (k < stream.length && stream.times[k] <= tS && stream.times[k] < at) { pick = c; at = stream.times[k]; }
      });
      if (pick < 0) return;
      this.append(pick, this.pointer[pick]++, at);
    }
  }

  append(c, k, T) {
    if (this.length === this.cap) this.grow();
    const m = this.length, stream = this.streams[c], size = stream.lengths[k];
    let cum = 0;
    if (m > 0) {
      const { headway_s, gap_m, dt_s } = this.minHeadway;
      cum = this.cum[m - 1] + (this.size[m - 1] + size) / 2 + gap_m + Math.min(this.speeds[this.cls[m - 1]], this.speeds[c]) * (headway_s + dt_s);
      // A ghost enters the road when the ghost ahead is d_m from the origin (x_(m-1)(t) >= d_m, a ghost never drives faster than its own free speed), not before its own arrival time:
      // x_(m-1)(t) >= d_m <=> for every class line, v_c t + P_c >= C_m, which is t >= (C_m - P_c) / v_c.
      this.speeds.forEach((v, other) => { T = Math.max(T, (cum - this.best[other][m - 1]) / v); });
    }
    this.cls[m] = c; this.index[m] = k; this.arrival[m] = T; this.cum[m] = cum; this.size[m] = size;
    this.speeds.forEach((v, other) => {
      const prefix = m > 0 ? this.best[other][m - 1] : Infinity;
      this.best[other][m] = other === c ? Math.min(prefix, cum - v * T) : prefix;
    });
    this.length += 1;
  }

  // Distance from the origin of ghost m at time tS, and the speed it runs at (the speed of the class whose line is the lowest).
  positionAt(m, tS) {
    let low = Infinity, speed = 0;
    for (let c = 0; c < this.speeds.length; c++) {
      const value = this.speeds[c] * tS + this.best[c][m];
      if (value < low || (value === low && this.speeds[c] < speed)) { low = value; speed = this.speeds[c]; }
    }
    return { x: low - this.cum[m], speed };
  }

  // First ghost (in arrival order) at or behind `x` from the origin at time tS: the positions fall with m.
  firstAtOrBehind(x, tS) {
    let lo = 0, hi = this.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.positionAt(mid, tS).x > x) lo = mid + 1; else hi = mid;
    }
    return lo;
  }
}

// ghostField({ seed, lanes, rate_veh_per_h, desired_mps, class_shares, class_speeds_mps, min_headway, origin_s_m, dt_s, road_end_m, t_start_s, exclude_variants, composition })
//   -> { crossings(bounds, t0, t1), peek(bounds, tick), lanes, ... }
// `lanes` are lane ids. `t0`, `t1` are ticks. `road_end_m` (default none) drops ghosts whose body would pass the end of the road.
// `class_speeds_mps` (W-10, default none): the speed of a class that is not at `desired_mps` (a large vehicle at its posted class limit); a class without an entry runs at `desired_mps`.
// `min_headway` (W-11, default none = Poisson): { headway_s, gap_m, dt_s } of the admission rule; the arrival gaps of a lane and class are then Cowan's M2 (see LaneStream).
export function ghostField({ seed, lanes, rate_veh_per_h, desired_mps, class_shares = { car: 1 }, class_speeds_mps = {}, min_headway = null, origin_s_m = 0, dt_s = 0.1, road_end_m = Infinity,
  t_start_s = 0, exclude_variants = [], composition = COMPOSITION } = {}) {
  if (!Array.isArray(lanes) || lanes.length === 0) throw new Error("ghostField needs lanes");
  const entrance = { id: "ghost", start_lane_id: lanes[0], end_lane_ids: [lanes[0]], rate_veh_per_h, desired_mps, class_shares,
    ...(exclude_variants.length && { exclude_variants }) };
  checkEntrance(entrance, new Set());
  const classes = Object.entries(class_shares).filter(([, share]) => share > 0);
  for (const [type, speed] of Object.entries(class_speeds_mps)) {
    if (!(Number.isFinite(speed) && speed > 0)) throw new Error(`class_speeds_mps.${type} must be positive`);
  }
  const variants = variantEntries(entrance, composition);
  const total = classes.reduce((sum, [, share]) => sum + share, 0);
  const single = classes.length === 1;
  const speedOf = type => class_speeds_mps[type] ?? desired_mps;
  if (min_headway) for (const key of ["headway_s", "gap_m", "dt_s"]) {
    if (!(Number.isFinite(min_headway[key]) && min_headway[key] >= 0)) throw new Error(`min_headway.${key} must be a finite number >= 0`);
  }
  const streams = lanes.flatMap(laneId => classes.map(([type, share]) => {
    const stream = new LaneStream({ seed, laneId, type, speedMps: speedOf(type), label: single ? `ghost:${laneId}` : `ghost:${laneId}:${type}`,
      ratePerS: rate_veh_per_h / 3600 * share / total, tStartS: t_start_s, minHeadway: min_headway ? { ...min_headway } : null, lengthOf: min_headway ? k => bodyOf(stream, k).length_m : null });
    return stream;
  }));
  const merges = min_headway && min_headway.merge !== false
    ? lanes.map(laneId => new LaneMerge({ laneId, streams: streams.filter(stream => stream.laneId === laneId), minHeadway: min_headway })) : null;
  const idOf = (stream, index) => single ? `ghost-${stream.laneId}-${index}` : `ghost-${stream.laneId}-${stream.type}-${index}`;

  const bodyOf = (stream, index) => {
    const rng = createRng(deriveSeed(seed, single ? `ghost-body:${stream.laneId}:${index}` : `ghost-body:${stream.laneId}:${stream.type}:${index}`));
    const type = drawWeighted([[stream.type, 1]], rng());
    const entries = variants.get(type);
    const variant = entries ? drawWeighted(entries, rng()) : null;
    const dims = footprint(type, variant);
    return { type, variant, dims, length_m: dims.length_m ?? corridorVehicleProfile(type).length };
  };

  let lastBounds = null;
  const rows = (bounds, t0, t1, claim) => {
    const tS = t1 * dt_s;
    const out = [];
    const byLane = new Map(lanes.map(laneId => [laneId, []]));
    for (const merge of merges ?? []) {
      merge.extendTo(tS);
      const lane = byLane.get(merge.laneId), span = (t1 - t0) * dt_s;
      for (let m = merge.firstAtOrBehind(bounds.front - origin_s_m, tS); m < merge.length; m++) {
        const here = merge.positionAt(m, tS), s = origin_s_m + here.x;
        if (s < bounds.rear || here.x < 0) break; // the positions fall with m: nothing further back is inside the window or on the road
        if (merge.done[m] || s > bounds.front) continue;
        const stream = merge.streams[merge.cls[m]], k = merge.index[m], body = bodyOf(stream, k);
        if (s + body.length_m / 2 > road_end_m) { if (claim) merge.done[m] = 1; continue; }
        const before = origin_s_m + merge.positionAt(m, tS - span).x, was = lastBounds ?? bounds;
        // v0.8 rule round 2 (K-494): `merge_index` is the ghost's place in its lane's arrival order (the ghost directly ahead of it is merge_index - 1). Read only by ghostFix g3; nothing
        // else looks at it, so it changes no output of any other run.
        lane.push({ id: idOf(stream, k), lane_id: merge.laneId, index: k, tick: t1, s_m: s, speed_mps: here.speed, free_mps: stream.speedMps, arrival_s: merge.arrival[m], ...body,
          entered_from: before < was.rear ? "rear" : before > was.front ? "front" : "inside", merge_index: m });
        if (claim) merge.done[m] = 1;
      }
    }
    if (!merges) streams.forEach(stream => {
      stream.extendTo(tS);
      const v = stream.speedMps;
      // s in [rear, front] <=> T in [tS - (front - origin)/v, tS - (rear - origin)/v], and a ghost exists only from its own arrival time.
      const lowT = tS - (bounds.front - origin_s_m) / v - HEADROOM;
      const highT = Math.min(tS, tS - (bounds.rear - origin_s_m) / v + HEADROOM);
      const lane = byLane.get(stream.laneId);
      for (let k = stream.lowerBound(lowT); k < stream.length && stream.times[k] <= highT; k++) {
        if (stream.done[k]) continue;
        const s = origin_s_m + v * (tS - stream.times[k]);
        if (s < bounds.rear || s > bounds.front) continue;
        const body = bodyOf(stream, k);
        if (s + body.length_m / 2 > road_end_m) { if (claim) stream.done[k] = 1; continue; }
        // Where it came from: outside the window of the previous step on the rear or the front side (the first call has only its own window).
        const before = s - v * (t1 - t0) * dt_s, was = lastBounds ?? bounds;
        lane.push({ id: idOf(stream, k), lane_id: stream.laneId, index: k, tick: t1, s_m: s, speed_mps: v, ...body,
          entered_from: before < was.rear ? "rear" : before > was.front ? "front" : "inside" });
        if (claim) stream.done[k] = 1;
      }
    });
    for (const lane of byLane.values()) {
      lane.sort((a, b) => b.s_m - a.s_m || (a.id < b.id ? -1 : 1));
      out.push(...lane);
    }
    if (claim) lastBounds = bounds;
    return out;
  };

  return {
    lanes: [...lanes], desired_mps, class_speeds_mps: { ...class_speeds_mps }, dt_s, origin_s_m, road_end_m, rate_veh_per_h,
    // The ghosts that are inside [rear, front] at t1 and were not taken before (each one is returned once, then it is the caller's:
    // sent, deferred or never sent). `bounds` is fixed for the whole step (the caller reads it at t0). Per lane, the front-most first.
    crossings: (bounds, t0, t1) => rows(bounds, t0, t1, true),
    // The same list without taking the ghosts (used to size the pre-run).
    peek: (bounds, tick) => rows(bounds, tick - 1, tick, false),
    // v0.8 rule round 2 (K-494), read only: where the ghost `merge_index` of lane `lane_id` is at tick `tick` ({ s_m, speed_mps }), and the merged speed of the ghost directly ahead of it
    // (null when it is the first of its lane). Only in the merged mode (W-11 part B) and only for a ghost that has been generated (a row of `crossings` or `peek` names one); otherwise both return null. No ghost is taken, generated or changed.
    positionOf: (lane_id, merge_index, tick) => {
      const merge = merges?.find(item => item.laneId === lane_id);
      if (!merge || !(merge_index >= 0 && merge_index < merge.length)) return null;
      const here = merge.positionAt(merge_index, tick * dt_s);
      return { s_m: origin_s_m + here.x, speed_mps: here.speed };
    },
    aheadSpeedOf: (lane_id, merge_index, tick) => {
      const merge = merges?.find(item => item.laneId === lane_id);
      if (!merge || !(merge_index > 0 && merge_index < merge.length)) return null;
      return merge.positionAt(merge_index - 1, tick * dt_s).speed;
    },
    // The ghost clock: where the ghost with this arrival time is at tick `tick` (test and probe aid).
    positionAt: (time_s, tick, speed_mps = desired_mps) => origin_s_m + speed_mps * (tick * dt_s - time_s),
    // W-11 bookkeeping: the pairs of successive ghosts whose minimum headway was applied, and those among them the demand could not carry (saturated: headway = minimum, flow below demand).
    stats: () => ({ w11: Boolean(min_headway), pairs: streams.reduce((sum, stream) => sum + stream.pairs, 0), saturated_pairs: streams.reduce((sum, stream) => sum + stream.saturatedPairs, 0) }),
    // Number of ghosts generated so far (a memory check).
    generated: () => streams.reduce((sum, stream) => sum + stream.length, 0),
  };
}

// The cars that are on the road when the ego enters (tick E). The core takes one arrival per lane and tick, front-most first, so the car of
// rank r in its lane enters at tick 1 + r on its own trajectory and travels to its place at tick E. Two ghosts closer than the admission gap
// (a ghost of the Poisson stream can be as close as it likes) are not allowed to overlap: the follower is placed `headway_s` of travel plus the
// standstill gap (the room the core asks for, see window.mjs STANDSTILL_GAP_M) and one tick of travel (the core sees the leader where it was
// at the start of the tick) behind its leader, as the admission rule would have deferred it (counted in `shifted`). A ghost on the ego's footprint at tick E, or pushed back past the start of the road, is cleared (counted).
// Returns { arrivals: Map<tick, row[]>, fillTicks, entryTick (E), count, shifted, cleared }.
export function prefill(field, { bounds, ego = null, headway_s = 1.0, gap_m = 1.7, maxTicks = 600 } = {}) {
  const { dt_s: dt } = field;
  const perLane = tick => {
    const byLane = new Map();
    for (const row of field.peek(bounds, tick)) {
      if (!byLane.has(row.lane_id)) byLane.set(row.lane_id, []);
      byLane.get(row.lane_id).push(row);
    }
    return byLane;
  };
  // E is the first tick that is later than the number of cars in its busiest lane (the arrivals take ticks 1..E-1, the ego enters at E).
  let entryTick = null;
  for (let tick = 2; tick <= maxTicks; tick++) {
    const most = Math.max(0, ...[...perLane(tick).values()].map(list => list.length));
    if (most <= tick - 1) { entryTick = tick; break; }
  }
  if (entryTick === null) throw new Error(`the window holds more cars than ${maxTicks} ticks can admit`);
  const population = field.crossings(bounds, entryTick - 1, entryTick);
  const arrivals = new Map();
  let shifted = 0, cleared = 0, count = 0;
  const lanes = new Map();
  for (const row of population) {
    if (!lanes.has(row.lane_id)) lanes.set(row.lane_id, []);
    lanes.get(row.lane_id).push(row);
  }
  for (const list of lanes.values()) {
    // The ego is a fixed car of its lane at tick E: a ghost ahead of it must keep the admission gap to it (a ghost that would not is cleared), and the
    // ghosts behind it are placed behind it the way they are placed behind any leader.
    const egoHere = ego && list[0].lane_id === ego.lane_id;
    let leader = null, rank = 0, egoPlaced = !egoHere;
    const placeEgo = () => { leader = { row: { length_m: ego.length_m }, place: ego.s_m }; egoPlaced = true; };
    for (const row of list) { // front-most first
      const v = row.speed_mps; // the ghost's own class speed (W-10)
      if (!egoPlaced && row.s_m < ego.s_m) placeEgo();
      let place = row.s_m;
      if (leader) {
        const limit = leader.place - (leader.row.length_m + row.length_m) / 2 - gap_m - v * (headway_s + dt);
        if (place > limit) { place = limit; shifted += 1; }
      }
      if (egoHere && !egoPlaced && place - ego.s_m < (row.length_m + ego.length_m) / 2 + gap_m + v * (headway_s + dt)) { cleared += 1; continue; }
      const tick = 1 + rank;
      const centre = place - v * (entryTick - tick) * dt;
      // A car pushed back past the start of the road (its front would be less than its own length: native/core/world/world.cpp entry front check) has no place to enter: it is cleared (dense demand pushes the tail of the window back).
      if (centre + row.length_m / 2 < row.length_m) { cleared += 1; continue; }
      leader = { row, place };
      rank += 1;
      const { dims } = row;
      if (!arrivals.has(tick)) arrivals.set(tick, []);
      arrivals.get(tick).push({ id: row.id, type: row.type, start_lane_id: row.lane_id, end_lane_id: row.lane_id, ...dims,
        entry_front_s_m: centre + row.length_m / 2, desired_mps: row.free_mps ?? v, entry_speed_mps: v });
      count += 1;
    }
  }
  return { arrivals, fillTicks: entryTick - 1, entryTick, count, shifted, cleared };
}
