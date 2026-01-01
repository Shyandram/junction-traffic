// G32 phase A NGSIM cut-in detector (design spec 7.4 steps 2 and 5; Task 6 brief). Pure functions over rows already in
// memory: this module opens no file and prints nothing. It must stay that way, because later it sees real trajectory
// rows and the data rules allow counts only. Errors name the problem and a column, never a value from a row.
//
// Axes: Row.lat_m is the lateral coordinate (local_x, from the left edge of the section, so it grows with the lane
// number) and Row.lon_m the longitudinal one (local_y). Both are the front centre of the vehicle. A Track is column
// arrays; the keys of buildTracks are "<vehicle_id>#<n>". Vehicle ids are opaque (compared with ===); 0 / "0" / null
// means "none" in preceding.
//
// Every threshold comes from the ngsim section of acceptance-params.json (passed in as cfg). The smoothing cutoff
// (smoothing.cutoff_T) is registered with a cited basis (Task 8, G32A-15); the detector refuses to run while it is null.

import { thiemannSmooth, expSmooth, TIME_EPS_S } from "./smooth.mjs";

export const FT_TO_M = 0.3048; // unit definition; parseRow takes an optional override (the registered cfg.ft_to_m)
const EPS = TIME_EPS_S; // 1e-6 s: NGSIM times (about 1.1e9 s) have a float step of 2.4e-7 s, so a tolerance below that drops boundary samples at random

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
// frame_id is per file and vehicle_id repeats across the three US-101 periods (K3 section 2), so every frame based lookup uses the
// pair (frame_id, time in whole milliseconds): global_time is an integer number of ms, so the rounded value is exact.
const fkey = (frame, t_s) => `${frame}@${Math.round(t_s * 1000)}`;
const isNone = (id) => id === 0 || id === "0" || id === null || id === undefined || id === "";

function requireCfg(cfg) {
  if (!cfg?.cut_in || !cfg?.smoothing) throw new Error("ngsim config needs cut_in and smoothing sections");
  if (!isNum(cfg.compare?.replay_start_before_t0_s) || !(cfg.compare.replay_start_before_t0_s >= 0)) throw new Error("ngsim config needs compare.replay_start_before_t0_s");
  if (!isNum(cfg.cut_in.max_frame_dt_s) || !(cfg.cut_in.max_frame_dt_s > 0)) throw new Error("ngsim config needs cut_in.max_frame_dt_s (finite, > 0) (G32A-19)");
  if (!isNum(cfg.smoothing.cutoff_T) || !(cfg.smoothing.cutoff_T > 0)) {
    throw new Error("ngsim smoothing.cutoff_T is not registered (G32A-15); the detector will not run without it");
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Rows

const NUMERIC = ["vehicle_id", "frame_id", "global_time", "local_x", "local_y", "v_length", "v_width", "v_class", "v_vel", "lane_id", "preceding", "following", "space_headway"];

// fields: string[] of one CSV line; header: the column names. Header names are matched case-insensitively.
// Throws on a missing column or a non-numeric field, naming the column only.
export function parseRow(fields, header, ft_to_m = FT_TO_M) {
  const col = new Map(header.map((h, i) => [String(h).trim().toLowerCase(), i]));
  const num = (name) => {
    const i = col.get(name);
    if (i === undefined || i >= fields.length) throw new Error(`parseRow: missing column ${name}`);
    const s = String(fields[i]).trim();
    const v = s === "" ? NaN : Number(s);
    if (!Number.isFinite(v)) throw new Error(`parseRow: non-numeric field in column ${name}`);
    return v;
  };
  const v = Object.fromEntries(NUMERIC.map((n) => [n, num(n)]));
  const li = col.get("location");
  if (li === undefined || li >= fields.length) throw new Error("parseRow: missing column location");
  return {
    vehicle_id: v.vehicle_id, frame_id: v.frame_id, t_s: v.global_time / 1000,
    lat_m: v.local_x * ft_to_m, lon_m: v.local_y * ft_to_m,
    len_m: v.v_length * ft_to_m, wid_m: v.v_width * ft_to_m, cls: v.v_class, v_mps: v.v_vel * ft_to_m,
    lane: v.lane_id, preceding: v.preceding, following: v.following, spacing_m: v.space_headway * ft_to_m,
    location: String(fields[li]).trim(),
  };
}

const sameRow = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);

// Group by vehicle_id, sort by time, handle rows at exactly the same time as described below (the quality counter reports those),
// and start a new track "<id>#<n>" where the time gap exceeds cut_in.track_gap_split_s. Tracks keep Map insertion
// order (vehicle first seen, then segment).
export function buildTracks(rows, cfg) {
  const gap = cfg?.cut_in?.track_gap_split_s;
  if (!isNum(gap) || !(gap > 0)) throw new Error("buildTracks needs cut_in.track_gap_split_s");
  const byVehicle = new Map();
  for (const r of rows) {
    let a = byVehicle.get(r.vehicle_id);
    if (!a) byVehicle.set(r.vehicle_id, (a = []));
    a.push(r);
  }
  const tracks = new Map();
  for (const [vid, arr] of byVehicle) {
    arr.sort((a, b) => a.t_s - b.t_s);
    // Rows of one vehicle at exactly the same time: identical rows count once, rows that differ are all dropped (no choice
    // that depends on the input order); the quality counter reports both kinds.
    const clean = [];
    for (let a = 0; a < arr.length;) {
      let b = a + 1;
      while (b < arr.length && arr[b].t_s === arr[a].t_s) b++;
      if (b - a === 1 || arr.slice(a + 1, b).every((r) => sameRow(r, arr[a]))) clean.push(arr[a]);
      a = b;
    }
    let n = 0, cur = null, last = null;
    for (const r of clean) {
      if (cur === null || r.t_s - last.t_s > gap + EPS) {
        n++;
        cur = { key: `${vid}#${n}`, vehicle_id: vid, cls: r.cls, len_m: r.len_m, wid_m: r.wid_m,
          t_s: [], frame_id: [], lat_m: [], lon_m: [], v_mps: [], lane: [], preceding: [], spacing_m: [] };
        tracks.set(cur.key, cur);
      }
      cur.t_s.push(r.t_s); cur.frame_id.push(r.frame_id); cur.lat_m.push(r.lat_m); cur.lon_m.push(r.lon_m);
      cur.v_mps.push(r.v_mps); cur.lane.push(r.lane); cur.preceding.push(r.preceding); cur.spacing_m.push(r.spacing_m);
      last = r;
    }
  }
  return tracks;
}

// ---------------------------------------------------------------------------------------------------------------
// Groups

const bandLabel = (lo, hi) => `[${lo},${hi === null ? "inf" : hi})`;

// The band that holds the speed ([lo, hi), the last band open-ended), or null below the first band.
export function assignGroup(speed_mps, cfg) {
  if (!isNum(speed_mps)) throw new Error("assignGroup needs a finite speed");
  for (const [lo, hi] of cfg.groups.bands_mps) if (speed_mps >= lo && (hi === null || speed_mps < hi)) return bandLabel(lo, hi);
  return null;
}

// Every group an event belongs to: its band, plus "all" when groups.include_all.
export function groupsOf(speed_mps, cfg) {
  const g = assignGroup(speed_mps, cfg);
  return [...(g === null ? [] : [g]), ...(cfg.groups.include_all ? ["all"] : [])];
}

// ---------------------------------------------------------------------------------------------------------------
// Headway recovery (an own copy of the rule in measure.headwayRecovery; the test compares the two)

// samples: { rel_s, thw_s }[] (time from t0, time headway = front-to-front spacing / follower speed; the caller drops
// samples without a positive speed). First sample in [0, recovery_max_s] with thw >= recovery_fraction * pre_thw_s
// -> { time_s, recovered: true }; none -> { time_s: recovery_max_s, recovered: false }; no sample in the window -> null.
export function thwRecovery(samples, pre_thw_s, cut_in) {
  const { recovery_fraction: fraction, recovery_max_s: max_s } = cut_in;
  if (!isNum(max_s) || !(max_s > 0)) throw new Error("thwRecovery needs a finite positive recovery_max_s");
  const target = fraction * pre_thw_s, slack = TIME_EPS_S;
  let usable = 0;
  for (const s of samples) {
    if (s.rel_s < -slack || s.rel_s > max_s + slack) continue;
    usable++;
    if (s.thw_s >= target) return { time_s: Math.max(s.rel_s, 0), recovered: true };
  }
  return usable === 0 ? null : { time_s: max_s, recovered: false };
}

// ---------------------------------------------------------------------------------------------------------------
// Detection

const frameIndexOf = new WeakMap();
function idxAtFrame(track, frame, t_s) {
  let m = frameIndexOf.get(track);
  if (!m) { m = new Map(track.frame_id.map((f, i) => [fkey(f, track.t_s[i]), i])); frameIndexOf.set(track, m); }
  return m.get(fkey(frame, t_s));
}

// The row of vehicle_id at this frame AND time (a vehicle id can come back in another period with the same frame numbers).
function locate(ctx, vehicle_id, frame, t_s) {
  for (const tr of ctx.segments.get(vehicle_id) ?? []) {
    const i = idxAtFrame(tr, frame, t_s);
    if (i !== undefined) return { tr, i };
  }
  return null;
}

function isCandidate(cut_in, La, Lb) {
  return Math.abs(La - Lb) === 1 && cut_in.mainline_lanes.includes(La) && cut_in.mainline_lanes.includes(Lb);
}

function buildContext(tracks, cfg) {
  const ci = cfg.cut_in;
  const segments = new Map(), changeTimes = new Map(), cutterIds = new Set();
  for (const tr of tracks.values()) {
    if (!segments.has(tr.vehicle_id)) segments.set(tr.vehicle_id, []);
    segments.get(tr.vehicle_id).push(tr);
    for (let i = 1; i < tr.lane.length; i++) {
      if (tr.lane[i] === tr.lane[i - 1]) continue;
      if (!changeTimes.has(tr.vehicle_id)) changeTimes.set(tr.vehicle_id, []);
      changeTimes.get(tr.vehicle_id).push(tr.t_s[i]);
      if (tr.cls === ci.vehicle_class && isCandidate(ci, tr.lane[i - 1], tr.lane[i])) cutterIds.add(tr.vehicle_id);
    }
  }
  // Rows that follow a possible cutter: only those are kept, so the index stays small on a full data set.
  const followersOf = new Map();
  for (const tr of tracks.values()) {
    for (let k = 0; k < tr.preceding.length; k++) {
      const p = tr.preceding[k];
      if (isNone(p) || !cutterIds.has(p)) continue;
      if (!followersOf.has(p)) followersOf.set(p, []);
      followersOf.get(p).push({ tr, k });
    }
  }
  return { segments, changeTimes, followersOf };
}

const TRACK_COLUMNS = ["t_s", "frame_id", "lat_m", "lon_m", "v_mps", "lane", "preceding", "spacing_m"];
function cropTrack(tr, lo, hi) {
  const keep = [];
  for (let k = 0; k < tr.t_s.length; k++) if (tr.t_s[k] >= lo - EPS && tr.t_s[k] <= hi + EPS) keep.push(k);
  const out = { ...tr };
  for (const col of TRACK_COLUMNS) if (tr[col] !== undefined) out[col] = keep.map((k) => tr[col][k]);
  return out;
}

// Paired noise for the replay (rulings G32A-16, G32A-17): the observed follower's own high-frequency residual,
// r = raw lon_m - expSmooth(raw lon_m, Tx_s, cutoff_T) computed on the FULL follower track and then restricted to the replay
// window [t0 - replay_start_before_t0_s, t0 + analysis_window_s[1]]. (Computed on the cropped series the shrinking window
// would damp r to 0 at the window ends and the simulation would carry almost no noise there.) Returns { t_s, r_m } on the
// observed time grid. The residual is
// row-level information about a real trajectory: keep it in memory, never log or write it (counts only).
export function followerResidual(f, t0_s, cfg) {
  requireCfg(cfg);
  const [lo, hi] = replayWindow(cfg, t0_s);
  const smooth = expSmooth(f.t_s, f.lon_m, cfg.smoothing.Tx_s, { cutoff_T: cfg.smoothing.cutoff_T });   // on the FULL track
  const t_s = [], r_m = [];
  for (let k = 0; k < f.t_s.length; k++) if (f.t_s[k] >= lo - EPS && f.t_s[k] <= hi + EPS) { t_s.push(f.t_s[k]); r_m.push(f.lon_m[k] - smooth[k]); }
  if (t_s.length === 0) throw new Error("followerResidual: the follower has no sample in the replay window");
  return { t_s, r_m };
}

// Replay window of an event: from replay_start_before_t0_s before t0 to the end of analysis_window_s after t0. The
// NGSIM tracks are cropped to it before smoothing (see cutInFeatures) and short_track checks that it is covered.
const replayWindow = (cfg, t0) => [t0 - cfg.compare.replay_start_before_t0_s, t0 + cfg.cut_in.analysis_window_s[1]];

export function detectCutIns(tracks, cfg) {
  requireCfg(cfg);
  const ci = cfg.cut_in, br = ci.boundary_ride, [w0, w1] = ci.analysis_window_s;
  const ctx = buildContext(tracks, cfg);
  const exclusions = {};
  const exclude = (reason) => { exclusions[reason] = (exclusions[reason] ?? 0) + 1; };
  const latSmoothed = new Map();
  const smoothedLat = (tr) => {
    if (!latSmoothed.has(tr)) latSmoothed.set(tr, expSmooth(tr.t_s, tr.lat_m, cfg.smoothing.Tx_s, { cutoff_T: cfg.smoothing.cutoff_T }));
    return latSmoothed.get(tr);
  };
  const survivors = [];

  for (const cut of tracks.values()) {
    if (cut.cls !== ci.vehicle_class) continue;
    for (let i = 1; i < cut.lane.length; i++) {
      const La = cut.lane[i - 1], Lb = cut.lane[i];
      if (La === Lb || !isCandidate(ci, La, Lb)) continue;
      const t_lc = cut.t_s[i], direction = Math.sign(Lb - La);

      // 1. another lane change of the same vehicle within the window (itself counts once).
      const near = (ctx.changeTimes.get(cut.vehicle_id) ?? []).filter((t) => Math.abs(t - t_lc) <= ci.no_other_lane_change_window_s + EPS);
      if (near.length > 1) { exclude("other_lane_change"); continue; }

      // 2. boundary riding: time spent within half_width_m of the boundary during the window before the change.
      const latS = smoothedLat(cut), B = latS[i];
      let inBand = 0;
      for (let k = i - 1; k >= 0 && cut.t_s[k] >= t_lc - br.window_s - EPS; k--) {
        if (Math.abs(latS[k] - B) <= br.half_width_m) inBand += cut.t_s[k + 1] - cut.t_s[k];
      }
      if (inBand > br.min_s + EPS) { exclude("boundary_ride"); continue; }

      // 3. t0: the last time the leading body edge crosses the boundary from the inner side.
      const edge = latS.map((y) => y + direction * cut.wid_m / 2);
      let t0 = null;
      for (let k = i; k >= 1; k--) {
        const a = direction * (edge[k - 1] - B), b = direction * (edge[k] - B);
        if (a < 0 && b >= 0) { t0 = cut.t_s[k - 1] + (-a / (b - a)) * (cut.t_s[k] - cut.t_s[k - 1]); break; }
      }
      if (t0 === null) { exclude("t0_undefined"); continue; }

      // 4. new follower: first row after the change whose preceding is the cutter, in the target lane.
      let fol = null;
      for (const e of ctx.followersOf.get(cut.vehicle_id) ?? []) {
        const t = e.tr.t_s[e.k];
        if (e.tr.lane[e.k] !== Lb || t < t_lc - EPS || t > t_lc + ci.follower_search_s + EPS) continue;
        if (fol === null || t < fol.tr.t_s[fol.k]) fol = e;
      }
      if (fol === null) { exclude("no_follower"); continue; }
      if (fol.tr.cls !== ci.vehicle_class) { exclude("follower_not_car"); continue; }

      // 5. old leader: the last preceding of the follower that is not the cutter, before the follower's first flip to the
      // cutter (the flip may come a few frames before the lane label changes).
      const f = fol.tr;
      let j = fol.k;
      while (j > 0 && f.preceding[j - 1] === cut.vehicle_id) j--;
      let oldLeader = null;
      if (j > 0 && !isNone(f.preceding[j - 1])) {
        const at = locate(ctx, f.preceding[j - 1], f.frame_id[j - 1], f.t_s[j - 1]);
        if (at && at.tr.lane[at.i] === Lb) oldLeader = at.tr;   // the OLD LEADER's own row must be in the target lane (G32A-19)
      }
      if (oldLeader === null) { exclude("no_pre_leader"); continue; }

      // 6. the cutter and the follower must cover the whole replay window.
      const [lo, hi] = replayWindow(cfg, t0);
      const covers = (tr) => tr.t_s[0] <= lo + EPS && tr.t_s[tr.t_s.length - 1] >= hi - EPS;
      if (!covers(cut) || !covers(f)) { exclude("short_track"); continue; }

      // 6b. no missing frame in the replay window for the cutter and the follower: every pair of consecutive samples that
      // overlaps the window is at most max_frame_dt_s + TIME_EPS_S apart, so both sides share one uniform 0.1 s grid.
      const complete = (tr) => { for (let k = 1; k < tr.t_s.length; k++) if (tr.t_s[k] > lo && tr.t_s[k - 1] < hi && tr.t_s[k] - tr.t_s[k - 1] > ci.max_frame_dt_s + EPS) return false; return true; };
      if (!complete(cut) || !complete(f)) { exclude("frame_gap"); continue; }

      // 7. leader overrun: front-to-front spacing smaller than the leader's length (taken from the leader's row in the
      // same frame), follower behind the cutter or the old leader.
      const inWindow = (t) => t >= t0 + w0 - EPS && t <= t0 + w1 + EPS;
      let overrun = false;
      for (let k = 0; k < f.t_s.length && !overrun; k++) {
        if (!inWindow(f.t_s[k])) continue;
        const p = f.preceding[k];
        if (isNone(p) || (p !== cut.vehicle_id && p !== oldLeader.vehicle_id)) continue;
        const at = locate(ctx, p, f.frame_id[k], f.t_s[k]);
        if (at && f.spacing_m[k] - at.tr.len_m < 0) overrun = true;
      }
      if (overrun) { exclude("leader_overrun"); continue; }

      const frames = new Set();
      for (const tr of [cut, f]) for (let k = 0; k < tr.t_s.length; k++) if (inWindow(tr.t_s[k])) frames.add(fkey(tr.frame_id[k], tr.t_s[k]));
      survivors.push({ cut, f, frames, event: { cutter: cut.key, follower: f.key, old_leader: oldLeader.key, lane_from: La, lane_to: Lb,
        t_lane_change_s: t_lc, t0_s: t0, boundary_lat_m: B, direction } });
    }
  }

  // 8. lane order inversion: in every frame of the window where the cutter or the follower is present, the mainline rows
  // of ALL vehicles sorted by lat_m (ties by lane_id); an adjacent pair with strictly larger lat_m and strictly smaller
  // lane_id that contains the cutter or the follower excludes the event. Only the frames that are needed are indexed; a frame is
  // identified by (frame_id, time) so that the three 15-minute periods never share a frame.
  const needed = new Set(), neededFrames = new Set();
  for (const sv of survivors) for (const fr of sv.frames) { needed.add(fr); neededFrames.add(Number(fr.slice(0, fr.indexOf("@")))); }
  const byFrame = new Map();
  if (needed.size > 0) {
    for (const tr of tracks.values()) {
      for (let k = 0; k < tr.t_s.length; k++) {
        if (!neededFrames.has(tr.frame_id[k]) || !ci.mainline_lanes.includes(tr.lane[k])) continue;
        const key = fkey(tr.frame_id[k], tr.t_s[k]);
        if (!needed.has(key)) continue;
        let a = byFrame.get(key);
        if (!a) byFrame.set(key, (a = []));
        a.push({ lat: tr.lat_m[k], lane: tr.lane[k], vid: tr.vehicle_id });
      }
    }
    for (const a of byFrame.values()) a.sort((x, y) => x.lat - y.lat || x.lane - y.lane);
  }
  const events = [];
  for (const sv of survivors) {
    const mine = (r) => r.vid === sv.cut.vehicle_id || r.vid === sv.f.vehicle_id;
    let invert = false;
    for (const fr of sv.frames) {
      const a = byFrame.get(fr) ?? [];
      for (let q = 1; q < a.length && !invert; q++) {
        if (a[q].lat > a[q - 1].lat && a[q].lane < a[q - 1].lane && (mine(a[q]) || mine(a[q - 1]))) invert = true;
      }
      if (invert) break;
    }
    if (invert) exclude("lane_order_inversion"); else events.push(sv.event);
  }
  events.sort((a, b) => a.t0_s - b.t0_s || (a.cutter < b.cutter ? -1 : a.cutter > b.cutter ? 1 : 0)); // independent of the input row order
  return { events, exclusions };
}

// ---------------------------------------------------------------------------------------------------------------
// Features of one event (the new follower's reaction)

function interpolate(t_s, y, t) {
  if (t < t_s[0] - EPS || t > t_s[t_s.length - 1] + EPS) return null;
  let hi = t_s.findIndex((x) => x >= t - EPS);
  if (hi <= 0) return y[Math.max(hi, 0)];
  const lo = hi - 1;
  return y[lo] + ((y[hi] - y[lo]) * (t - t_s[lo])) / (t_s[hi] - t_s[lo]);
}

// Features of one event. The follower, the cutter and the leaders are cropped to the replay window [t0 -
// replay_start_before_t0_s, t0 + end of analysis_window_s] BEFORE smoothing, so the NGSIM side and the replay (which
// starts at t0 - 5 s) smooth on the same support; Thiemann's method (ii) (thiemannSmooth, follower lon_m) and the position-only kernel
// (cutter and leaders, the same Tx stage) run on the cropped series.
// Spacing = smoothed leader position - smoothed follower position, same frame (front to front, as the NGSIM time_headway and
// measure.headwayRecovery define it, no length subtraction); time headway = spacing / smoothed follower speed. The leader is the cutter from t0 (also before the lane label flips) until the follower's
// preceding label flips to the cutter (t_flip, searched up to follower_search_s after the lane change) and while the label says
// cutter, afterwards the follower's own preceding vehicle; a sample whose
// leader has no row in that frame is skipped.
// pre_thw_s: mean time headway to the old leader over pre_thw_window_s (null when no sample). max_decel: largest -a_s over
// decel_window_s, floored at 0 (null when no sample). Recovery: thwRecovery on the samples from t0; no usable sample ->
// headway_recovery_s null, recovered false.
// Inputs versus compared outputs: the compared outputs (max decel, headway recovery, pre_thw_s) come from the CROPPED smoothing
// (same support as the replay). The group variable follower_speed_t0_minus_5s_mps and the replay's initial follower state
// (follower_lon_t0_minus_5s_m, the smoothed position at the same time) come from the follower's FULL-track smoothing (same
// kernels and cutoff): in the cropped series t0 - 5 s is the first sample, where every window shrinks to one sample and the
// position noise (about 0.3 m) would give a speed error of a few m/s.
export function cutInFeatures(event, tracks, cfg) {
  requireCfg(cfg);
  const ci = cfg.cut_in, f = tracks.get(event.follower), o = tracks.get(event.old_leader), c = tracks.get(event.cutter), t0 = event.t0_s;
  if (!f || !o || !c) throw new Error("cutInFeatures: the event refers to a track that is not in tracks");
  const [lo, hi] = replayWindow(cfg, t0);
  const crop = (tr) => cropTrack(tr, lo, hi);
  const fc = crop(f);
  if (fc.t_s.length === 0) throw new Error("cutInFeatures: the follower has no sample in the replay window");
  const { x_s, v_s, a_s } = thiemannSmooth(fc.t_s, fc.lon_m, cfg.smoothing);
  const full = thiemannSmooth(f.t_s, f.lon_m, cfg.smoothing);

  const byVehicle = new Map();
  for (const tr of tracks.values()) {
    if (!byVehicle.has(tr.vehicle_id)) byVehicle.set(tr.vehicle_id, []);
    byVehicle.get(tr.vehicle_id).push(tr);
  }
  const smoothedSegment = new Map();
  const leaderAt = (vid, frame, t_s) => {
    for (const tr of byVehicle.get(vid) ?? []) {
      if (!smoothedSegment.has(tr)) {
        const cr = crop(tr);
        smoothedSegment.set(tr, cr.t_s.length === 0 ? null
          : { row: new Map(cr.frame_id.map((fr, i) => [fkey(fr, cr.t_s[i]), i])), x: expSmooth(cr.t_s, cr.lon_m, cfg.smoothing.Tx_s, { cutoff_T: cfg.smoothing.cutoff_T }) });
      }
      const seg = smoothedSegment.get(tr), i = seg?.row.get(fkey(frame, t_s));
      if (i !== undefined) return { x: seg.x[i] };
    }
    return null;
  };
  const thwTo = (k, leaderId) => {
    const l = leaderAt(leaderId, fc.frame_id[k], fc.t_s[k]);
    if (l === null || !(v_s[k] > 0)) return null;
    return Math.max(l.x - x_s[k], 0) / v_s[k];   // a spacing of 0 or below is a headway of 0 (below any target), as in measure.headwayRecovery
  };

  const pre = [];
  for (let k = 0; k < fc.t_s.length; k++) {
    const rel = fc.t_s[k] - t0;
    if (rel >= ci.pre_thw_window_s[0] - EPS && rel <= ci.pre_thw_window_s[1] + EPS && fc.preceding[k] === o.vehicle_id) {
      const thw = thwTo(k, o.vehicle_id);
      if (thw !== null) pre.push(thw);
    }
  }
  const pre_thw_s = pre.length === 0 ? null : pre.reduce((a, b) => a + b, 0) / pre.length;

  // The follower's preceding label can lag the lane change: until the first row at or after t0 (searched up to t_lane_change_s +
  // follower_search_s) whose preceding is the cutter, the cutter is the new leader whatever the label says; afterwards it is the
  // cutter while the label says so, else the follower's own preceding vehicle.
  // The scan starts at the lane change, so a one-frame flicker of the label between t0 and the lane change does not count as the
  // flip; only when the label is the cutter continuously from t0 does it start at t0 (G32A-19).
  const lcFrom = Math.max(event.t_lane_change_s - EPS, t0 - EPS);
  let early = true;
  for (let k = 0; k < fc.t_s.length; k++) {
    if (fc.t_s[k] >= t0 - EPS && fc.t_s[k] < lcFrom && fc.preceding[k] !== c.vehicle_id) { early = false; break; }
  }
  const scanFrom = early ? t0 - EPS : lcFrom;
  let t_flip = event.t_lane_change_s + ci.follower_search_s;
  for (let k = 0; k < fc.t_s.length; k++) {
    if (fc.t_s[k] >= scanFrom && fc.t_s[k] <= event.t_lane_change_s + ci.follower_search_s + EPS && fc.preceding[k] === c.vehicle_id) { t_flip = fc.t_s[k]; break; }
  }
  const post = [];
  let maxDecel = null;
  for (let k = 0; k < fc.t_s.length; k++) {
    const rel = fc.t_s[k] - t0;
    if (rel >= -EPS && rel <= ci.recovery_max_s + EPS) {
      const leader = fc.t_s[k] < t_flip - EPS || fc.preceding[k] === c.vehicle_id ? c.vehicle_id : fc.preceding[k];
      const thw = isNone(leader) ? null : thwTo(k, leader);
      if (thw !== null) post.push({ rel_s: rel, thw_s: thw });
    }
    if (rel >= ci.decel_window_s[0] - EPS && rel <= ci.decel_window_s[1] + EPS) maxDecel = maxDecel === null ? -a_s[k] : Math.max(maxDecel, -a_s[k]);
  }
  const rec = pre_thw_s === null ? null : thwRecovery(post, pre_thw_s, ci);
  return {
    pre_thw_s,
    max_decel_smoothed_mps2: maxDecel === null ? null : Math.max(maxDecel, 0),
    headway_recovery_s: rec === null ? null : rec.time_s,
    recovered: rec === null ? false : rec.recovered,
    follower_speed_t0_minus_5s_mps: interpolate(f.t_s, full.v_s, t0 - cfg.compare.replay_start_before_t0_s),
    follower_lon_t0_minus_5s_m: interpolate(f.t_s, full.x_s, t0 - cfg.compare.replay_start_before_t0_s),
  };
}
