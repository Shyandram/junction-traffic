// G32 phase A NGSIM quality counters (design spec 7.4 step 1; Task 6 brief). Returns integers only: no row content,
// no per-row or per-event value, nothing is printed, and errors never quote a value. This module opens no file;
// rows come from rowsFactory, called twice (pass 1 stores typed columns and the lane histograms, pass 2 counts the
// lane / lateral mismatches against the medians of pass 1).
//
// Memory: about 80 bytes per row in typed arrays (4.8M rows is a few hundred MB), no per-row objects are kept.
//
// Definitions (all from cfg = the ngsim section of acceptance-params.json):
//   nonfinite_rows           rows with a non-finite time, lat, lon, frame, lane, spacing, length or speed: counted and left out of everything else
//   leader_overruns          rows whose preceding vehicle is in the same frame and spacing_m - len_m of the leader's row in that frame < 0
//   leader_missing_in_frame  rows with a preceding vehicle that has no row in the same frame
//   lane_order_inversions    per frame, mainline rows sorted by lat_m: adjacent pairs with strictly larger lat_m and
//                            strictly smaller lane_id (lane numbers grow to the right, like local_x); rows with the same
//                            lat_m are ordered by lane_id, so the result does not depend on the row order
//   lane_x_mismatch          mainline rows whose lat_m is nearer to the lat_m median of another mainline lane than
//                            to the median of its own lane_id (medians from a 1 cm histogram; the midpoint between
//                            neighbouring medians is the boundary)
//   track_time_gaps          per vehicle, consecutive rows (sorted by time) more than cut_in.track_gap_split_s apart
//   duplicate_vehicle_time   rows repeating the t_s of the previous row of the same vehicle
//   duplicate_rows           of those, the rows identical in every stored column to the previous row (the detector keeps one of
//                            those; rows that differ at the same time are all dropped by the detector)
//   id_reuse_breaks          per vehicle, consecutive rows more than cut_in.id_reuse_gap_s apart: the id comes back in another
//                            15 minute period (K3 section 2), so this is not a missing-frame gap and is not in track_time_gaps
// A frame is the pair (frame_id, time): frame_id is per file and the three periods reuse the numbers.

import { TIME_EPS_S } from "./smooth.mjs";

const EPS = TIME_EPS_S;
const LAT_BIN_M = 0.01, LAT_MIN_M = -20, LAT_MAX_M = 60; // histogram support; values outside are clamped to the edge bins
const N_BINS = Math.round((LAT_MAX_M - LAT_MIN_M) / LAT_BIN_M);

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const isNone = (id) => id === 0 || id === "0" || id === null || id === undefined || id === "";
const binOf = (lat) => Math.min(N_BINS - 1, Math.max(0, Math.floor((lat - LAT_MIN_M) / LAT_BIN_M)));
const binCentre = (b) => LAT_MIN_M + (b + 0.5) * LAT_BIN_M;

function grow(arr, Type, cap) {
  const next = new Type(cap);
  next.set(arr);
  return next;
}

export function qualityCounts(rowsFactory, cfg) {
  if (typeof rowsFactory !== "function") throw new Error("qualityCounts needs a rows factory function");
  const ci = cfg?.cut_in;
  if (!ci || !Array.isArray(ci.mainline_lanes) || !isNum(ci.track_gap_split_s) || !isNum(ci.id_reuse_gap_s)) throw new Error("qualityCounts needs the ngsim cfg (cut_in.mainline_lanes, cut_in.track_gap_split_s, cut_in.id_reuse_gap_s)");
  const mainline = new Set(ci.mainline_lanes);

  // ---- pass 1
  let cap = 1 << 16, n = 0;
  let vehicle = new Int32Array(cap), frame = new Float64Array(cap), time = new Float64Array(cap), lat = new Float64Array(cap);
  let lane = new Int16Array(cap), prec = new Int32Array(cap), spacing = new Float64Array(cap), rowLen = new Float64Array(cap);
  let lon = new Float64Array(cap), speed = new Float64Array(cap);   // only for telling an exact duplicate row from a conflicting one
  const dense = new Map();
  const denseOf = (id) => { let d = dense.get(id); if (d === undefined) { d = dense.size; dense.set(id, d); } return d; };
  const rowsByLane = new Map(), rowsByClass = new Map();
  const hist = new Map();
  let nonfinite_rows = 0;
  for (const r of rowsFactory()) {
    if (!isNum(r.t_s) || !isNum(r.lat_m) || !isNum(r.frame_id) || !isNum(r.lane) || !isNum(r.spacing_m) || !isNum(r.len_m) || !isNum(r.lon_m) || !isNum(r.v_mps)) { nonfinite_rows++; continue; }
    if (n === cap) {
      cap *= 2;
      vehicle = grow(vehicle, Int32Array, cap); frame = grow(frame, Float64Array, cap); time = grow(time, Float64Array, cap);
      lat = grow(lat, Float64Array, cap); lane = grow(lane, Int16Array, cap); prec = grow(prec, Int32Array, cap); spacing = grow(spacing, Float64Array, cap); rowLen = grow(rowLen, Float64Array, cap);
      lon = grow(lon, Float64Array, cap); speed = grow(speed, Float64Array, cap);
    }
    const d = denseOf(r.vehicle_id);
    rowLen[n] = r.len_m; lon[n] = r.lon_m; speed[n] = r.v_mps;
    vehicle[n] = d; frame[n] = r.frame_id; time[n] = r.t_s; lat[n] = r.lat_m; lane[n] = r.lane; spacing[n] = r.spacing_m;
    prec[n] = isNone(r.preceding) ? -1 : denseOf(r.preceding);
    n++;
    rowsByLane.set(r.lane, (rowsByLane.get(r.lane) ?? 0) + 1);
    rowsByClass.set(r.cls, (rowsByClass.get(r.cls) ?? 0) + 1);
    if (mainline.has(r.lane)) {
      let h = hist.get(r.lane);
      if (!h) hist.set(r.lane, (h = new Int32Array(N_BINS)));
      h[binOf(r.lat_m)]++;
    }
  }
  const V = dense.size;

  // ---- per vehicle: time gaps and duplicate times
  let track_time_gaps = 0, duplicate_vehicle_time = 0, duplicate_rows = 0, id_reuse_breaks = 0;
  {
    const start = new Int32Array(V + 1);
    for (let i = 0; i < n; i++) start[vehicle[i] + 1]++;
    for (let v = 0; v < V; v++) start[v + 1] += start[v];
    const fill = start.slice(0, V), order = new Int32Array(n);
    for (let i = 0; i < n; i++) order[fill[vehicle[i]]++] = i;
    for (let v = 0; v < V; v++) {
      const block = order.subarray(start[v], start[v + 1]);
      block.sort((a, b) => time[a] - time[b]);
      for (let j = 1; j < block.length; j++) {
        const dt = time[block[j]] - time[block[j - 1]];
        if (dt === 0) {
          duplicate_vehicle_time++;
          const x = block[j], y = block[j - 1];
          if (frame[x] === frame[y] && lat[x] === lat[y] && lon[x] === lon[y] && speed[x] === speed[y] && lane[x] === lane[y] && prec[x] === prec[y] && spacing[x] === spacing[y] && rowLen[x] === rowLen[y]) duplicate_rows++;
        } else if (dt > ci.id_reuse_gap_s) id_reuse_breaks++;   // the same vehicle_id in another period, not a missing-frame gap
        else if (dt > ci.track_gap_split_s + EPS) track_time_gaps++;
      }
    }
  }

  // ---- per frame: leader overruns, missing leaders, lane order inversions
  let leader_overruns = 0, leader_missing_in_frame = 0, lane_order_inversions = 0;
  {
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => frame[a] - frame[b] || time[a] - time[b]);   // frame_id is per file: a frame is the pair (frame_id, time)
    let s = 0;
    while (s < n) {
      let e = s + 1;
      while (e < n && frame[order[e]] === frame[order[s]] && Math.abs(time[order[e]] - time[order[s]]) <= EPS) e++;
      const present = new Map();
      for (let j = s; j < e; j++) if (!present.has(vehicle[order[j]])) present.set(vehicle[order[j]], order[j]);
      const lanes = [];
      for (let j = s; j < e; j++) {
        const r = order[j];
        if (prec[r] >= 0) {
          if (!present.has(prec[r])) leader_missing_in_frame++;
          else if (spacing[r] - rowLen[present.get(prec[r])] < 0) leader_overruns++;
        }
        if (mainline.has(lane[r])) lanes.push(r);
      }
      lanes.sort((a, b) => lat[a] - lat[b] || lane[a] - lane[b]); // equal lat_m: lower lane first, so the count does not depend on input order
      for (let j = 1; j < lanes.length; j++) {
        if (lat[lanes[j]] > lat[lanes[j - 1]] && lane[lanes[j]] < lane[lanes[j - 1]]) lane_order_inversions++;
      }
      s = e;
    }
  }

  // ---- lane medians, then pass 2
  const medians = [];
  for (const [ln, h] of [...hist.entries()].sort((a, b) => a[0] - b[0])) {   // by lane id, so a distance tie never depends on row order
    let total = 0;
    for (let b = 0; b < N_BINS; b++) total += h[b];
    let acc = 0, b = 0;
    while (b < N_BINS - 1 && acc + h[b] < (total + 1) / 2) { acc += h[b]; b++; }
    medians.push({ lane: ln, lat_m: binCentre(b) });
  }
  let lane_x_mismatch = 0;
  for (const r of rowsFactory()) {
    if (!mainline.has(r.lane) || !isNum(r.lat_m) || !isNum(r.t_s) || !isNum(r.frame_id) || !isNum(r.spacing_m) || !isNum(r.len_m)) continue;
    let best = null;
    for (const m of medians) if (best === null || Math.abs(r.lat_m - m.lat_m) < Math.abs(r.lat_m - best.lat_m)) best = m;
    if (best !== null && best.lane !== r.lane) lane_x_mismatch++;
  }

  const toObject = (m) => Object.fromEntries([...m.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => [String(k), v]));
  return {
    rows: n, nonfinite_rows, rows_by_lane: toObject(rowsByLane), rows_by_class: toObject(rowsByClass),
    leader_overruns, leader_missing_in_frame, lane_order_inversions, lane_x_mismatch, track_time_gaps, duplicate_vehicle_time,
    duplicate_rows, id_reuse_breaks,
  };
}
