// Standard traffic measures of a custom-scenario run (UI-5, spec 3.3), computed from the protocol-1 replay of the C++ core and
// the compiled arrivals. Pure: rows in, numbers out; nothing here runs a simulation or touches the network.
//
// Terms. A replay has one `frame` row per step with `observation.agents` (vehicles present) and `events`. A frame at time
// t covers the step that ends at t; its weight is dt = t - (time of the previous frame), and the first frame's dt is the
// scene's step (`manifest.step_ns`), at most its own time (a frame at time 0 has weight 0). "Simulated time" T = the sum of all dt. A vehicle is "completed" when a `despawn` event
// with reason `route_completed` names an id that was seen in `agents` (pedestrians also despawn; they are not counted).
// Speed is |velocity_mps| (3-D norm), length and width are the agent's own.
//
// Measures (all names start with `traffic.`; a measure with no data is left out, never written as 0 or NaN):
//   throughput_veh_h          completed / T * 3600                                              veh/h   whole area
//   exit.<node>.throughput_veh_h   the same, for the vehicles whose last lane ends at <node>      veh/h   (lane.source_end_node)
//   completed_count           number of completed vehicles                                      count
//   travel_time_mean_s        mean over completed vehicles of (time of the frame with the despawn event) - (time of the
//                             first frame the vehicle appears in)                               s
//   delay_mean_s              mean over completed vehicles that have an arrival row of
//                             travel time - path length / desired_mps; path length = sum of |position_m(k) - position_m(k-1)|
//                             (x, y) over the vehicle's frames. Can be slightly negative (a vehicle faster than desired). s/veh
//   mean_speed_kmh            sum(speed * dt) / sum(dt) over every (vehicle, frame), times 3.6   km/h   whole area
//   lane.<lane id>.mean_speed_kmh   the same over the vehicle-frames on that lane                 km/h   (time-mean speed)
//   queue.<lane id>.max_m     for each lane with a stop line (map.stop_lines[].lane_id) and at each frame: take the vehicles
//                             on the lane from the stop line backwards (largest s_m first). The queue is the chain that starts
//                             with the first vehicle if its speed < ASSUMED.queueSpeedMps and its front (s_m + length/2) is
//                             within ASSUMED.queueGapM of the stop line (= the lane's end, the lane's length), and continues
//                             with each next vehicle that is slower than the threshold and whose front is within queueGapM of the
//                             rear of the previous one. Queue length = distance from the stop line to the rear (s_m - length/2)
//                             of the last vehicle in the chain; no chain = 0. The measure is the maximum over frames.   m
//   queue_max_m               the maximum of the lanes above                                    m
//   stops_per_vehicle         mean over completed vehicles of the number of stops. A vehicle is stopped while its speed is
//                             < ASSUMED.stopSpeedMps; a stop counts when it sets off again (speed back at or above the threshold)
//                             after having moved before. Stopped at the start, or still stopped at the end: not a stop.  stops/veh
//   contact_count             `contact` events                                                  count
//   incident_count            accidents: chains of contact as the Studio counts them (studio/js/accident-accounting.js)        count
//   tolerated_touch_count     `tolerated_touch` events                                          count
//   red_light_violation_count `vehicle_signal_violation` events (the core's name for running a red light)   count
//   stop_line_violation_count `stop_sign_violation` (passing a stop line without a full stop; both cores emit it) plus
//                             `stop_sign_rolling_pass` (the older C++ name, kept so saved recordings still count)       count
//   ego.min_ttc_s             with options.egoId: the smallest over frames of gap / (v_ego - v_leader), where the leader is the
//                             nearest vehicle ahead on the same lane (larger s_m), gap = s_leader - s_ego - (length_leader +
//                             length_ego) / 2, and only frames with gap > 0 and v_ego > v_leader count. Leaders on the next
//                             lane are not looked for.                                           s
//   ego.max_decel_mps2        max over steps of (speed(k-1) - speed(k)) / dt, at least 0         m/s^2
//   ego.max_lat_accel_mps2    max over steps of speed(k) * |wrap(yaw(k) - yaw(k-1))| / dt        m/s^2
// The core emits no `near_miss` event, so there is no near-miss count.
//
// The time series (`series`) has one point per bin of `binS` seconds: frames with time in (k*binS, (k+1)*binS] belong to bin k.
// Each point has t_end_s (the end of the bin, the last bin ends at the last frame), speed_kmh (time-mean over the bin's
// vehicle-frames, null with none), flow_veh_h (completions in the bin / the bin's width * 3600, the last bin's width is
// shorter) and queue_m (the largest queue over the bin's frames, over all stop-line lanes) and vehicles (mean number present).
import { createIncidents, linkIds } from "../js/accident-accounting.js";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

export const SERIES_SCHEMA = "junction-traffic-series-v1";

// Thresholds with no source in the project: labelled 假設 wherever they are shown. Each can be overridden by an option of the
// same name.
export const ASSUMED = Object.freeze({
  queueSpeedMps: { value: 0.5, status: "假設", note: "排隊車的速度門檻（約 1.8 km/h），沒有出處" },
  queueGapM: { value: 5, status: "假設", note: "車列連續的最大間距（停止線到第一輛的車頭，與前後車之間），沒有出處" },
  stopSpeedMps: { value: 0.1, status: "假設", note: "判定停車的速度門檻，沒有出處" },
});
export const DEFAULT_BIN_S = 5;

const KMH = 3.6;
const norm = vector => Math.hypot(...vector);
const wrap = angle => {
  let a = angle % (2 * Math.PI);
  if (a > Math.PI) a -= 2 * Math.PI;
  if (a <= -Math.PI) a += 2 * Math.PI;
  return a;
};
const finite = value => typeof value === "number" && Number.isFinite(value);
const polylineLength = points => points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - points[i][0], point[1] - points[i][1], (point[2] ?? 0) - (points[i][2] ?? 0)), 0);

export function createAnalyzer(options = {}) {
  const queueSpeed = options.queueSpeedMps ?? ASSUMED.queueSpeedMps.value;
  const queueGap = options.queueGapM ?? ASSUMED.queueGapM.value;
  const stopSpeed = options.stopSpeedMps ?? ASSUMED.stopSpeedMps.value;
  const binS = options.binS ?? DEFAULT_BIN_S;
  const binNs = Math.round(binS * 1e9);
  const desired = new Map((options.arrivals ?? []).filter(row => row?.id !== undefined && finite(row.desired_mps)).map(row => [row.id, row.desired_mps]));
  const egoId = options.egoId ?? null;

  const lanes = new Map(); // id -> { length, endNode }
  let stopLanes = new Set();
  let stepNs = null;
  let prevNs = null;
  let lastNs = null;
  let simulated = 0;
  const tracks = new Map(); // id -> { firstNs, lastLane, path, lastPos, moved, inStop, stops, completedNs }
  const laneSpeed = new Map(); // lane -> { sum, time }
  let allSpeed = 0;
  let allTime = 0;
  const queueMax = new Map(); // lane -> max queue
  const counts = { contact: 0, tolerated: 0, red: 0, stopLine: 0 };
  const incidents = createIncidents(); // accidents, grouped as the Studio shows them
  const bins = new Map(); // k -> { speed, time, vehicleFrames, frames, queue, completed }
  let ego = { prev: null, minTtc: null, maxDecel: null, maxLat: null, seen: false };
  let frames = 0;

  const bin = k => {
    let b = bins.get(k);
    if (!b) bins.set(k, b = { speed: 0, time: 0, vehicleFrames: 0, frames: 0, queue: 0, completed: 0 });
    return b;
  };

  function queueOf(laneId, list) {
    const lane = lanes.get(laneId);
    if (!lane) return 0;
    const ordered = [...list].sort((a, b) => b.s - a.s);
    let boundary = lane.length; // the stop line, then the rear of the last vehicle in the chain
    let last = null;
    for (const car of ordered) {
      if (!(car.speed < queueSpeed) || !(boundary - (car.s + car.length / 2) <= queueGap)) break;
      boundary = car.s - car.length / 2;
      last = car;
    }
    return last ? lane.length - boundary : 0;
  }

  function push(row) {
    if (!row || typeof row !== "object") return;
    if (row.type === "scene") {
      stepNs = finite(row.manifest?.step_ns) ? row.manifest.step_ns : stepNs;
      for (const lane of row.map?.lanes ?? []) {
        if (typeof lane?.id !== "string" || !Array.isArray(lane.centerline_m)) continue;
        lanes.set(lane.id, { length: polylineLength(lane.centerline_m), endNode: lane.source_end_node ?? null });
      }
      stopLanes = new Set((row.map?.stop_lines ?? []).map(line => line?.lane_id).filter(id => typeof id === "string"));
      return;
    }
    if (row.type !== "frame" || !row.observation || !finite(row.observation.time_ns)) return;
    const ns = row.observation.time_ns;
    // The first frame covers at most the time since the start (a frame at time 0 covers none and carries no weight).
    const dtNs = prevNs === null ? Math.min(stepNs ?? ns, ns) : ns - prevNs;
    if (prevNs !== null && !(dtNs > 0)) return;
    const dt = dtNs / 1e9;
    prevNs = ns;
    lastNs = ns;
    frames++;
    simulated += dt;
    const k = Math.max(0, Math.ceil(ns / binNs) - 1);
    const b = bin(k);
    b.frames++;

    const byLane = new Map();
    const present = [];
    for (const agent of Array.isArray(row.observation.agents) ? row.observation.agents : []) {
      if (!agent || agent.id === undefined || !Array.isArray(agent.velocity_mps)) continue;
      const speed = norm(agent.velocity_mps);
      const car = { id: agent.id, speed, s: agent.s_m, length: finite(agent.length_m) ? agent.length_m : 0, lane: agent.lane_id, yaw: agent.yaw_rad };
      present.push(car);
      let track = tracks.get(agent.id);
      if (!track) tracks.set(agent.id, track = { firstNs: ns, lastLane: null, path: 0, lastPos: null, moved: false, inStop: false, stops: 0, completedNs: null });
      if (Array.isArray(agent.position_m) && agent.position_m.length >= 2) {
        if (track.lastPos) track.path += Math.hypot(agent.position_m[0] - track.lastPos[0], agent.position_m[1] - track.lastPos[1]);
        track.lastPos = agent.position_m;
      }
      track.lastLane = agent.lane_id ?? track.lastLane;
      if (speed < stopSpeed) {
        if (track.moved) track.inStop = true;
      } else {
        if (track.inStop) track.stops++;
        track.inStop = false;
        track.moved = true;
      }
      allSpeed += speed * dt;
      allTime += dt;
      b.speed += speed * dt;
      b.time += dt;
      b.vehicleFrames++;
      if (typeof agent.lane_id === "string") {
        const stat = laneSpeed.get(agent.lane_id) ?? { sum: 0, time: 0 };
        stat.sum += speed * dt;
        stat.time += dt;
        laneSpeed.set(agent.lane_id, stat);
        if (finite(car.s)) (byLane.get(agent.lane_id) ?? byLane.set(agent.lane_id, []).get(agent.lane_id)).push(car);
      }
    }

    let frameQueue = 0;
    for (const laneId of stopLanes) {
      const queue = queueOf(laneId, byLane.get(laneId) ?? []);
      queueMax.set(laneId, Math.max(queueMax.get(laneId) ?? 0, queue));
      frameQueue = Math.max(frameQueue, queue);
    }
    b.queue = Math.max(b.queue, frameQueue);

    if (egoId !== null) {
      const car = present.find(item => item.id === egoId);
      if (car) {
        ego.seen = true;
        const leader = byLane.get(car.lane)?.filter(other => other.id !== car.id && other.s > car.s).sort((a, c) => a.s - c.s)[0];
        if (leader) {
          const gap = leader.s - car.s - (leader.length + car.length) / 2;
          const closing = car.speed - leader.speed;
          if (gap > 0 && closing > 0) ego.minTtc = Math.min(ego.minTtc ?? Infinity, gap / closing);
        }
        if (ego.prev) {
          ego.maxDecel = Math.max(ego.maxDecel ?? 0, (ego.prev.speed - car.speed) / dt, 0);
          if (finite(car.yaw) && finite(ego.prev.yaw)) ego.maxLat = Math.max(ego.maxLat ?? 0, car.speed * Math.abs(wrap(car.yaw - ego.prev.yaw)) / dt);
        }
        ego.prev = car;
      } else ego.prev = null;
    }

    for (const event of Array.isArray(row.events) ? row.events : []) {
      switch (event?.type) {
        case "contact": counts.contact++; incidents.add(ns / 1e9, linkIds(event)); break;
        case "tolerated_touch": counts.tolerated++; break;
        case "vehicle_signal_violation": counts.red++; break;
        case "stop_sign_rolling_pass":
        case "stop_sign_violation": counts.stopLine++; break;
        case "despawn": {
          const track = tracks.get(event.agent_id);
          if (track && event.reason === "route_completed" && track.completedNs === null) {
            track.completedNs = ns;
            b.completed++;
          }
          break;
        }
        default:
      }
    }
  }

  function finish() {
    const measures = [];
    const add = (name, value, unit) => {
      if (finite(value)) measures.push({ name: `traffic.${name}`, value, unit });
    };
    if (frames === 0) return { measures, series: { schema: SERIES_SCHEMA, bin_s: binS, points: [] } };
    const completed = [...tracks.entries()].filter(([, track]) => track.completedNs !== null);
    const hours = simulated / 3600;
    add("throughput_veh_h", completed.length / hours, "veh/h");
    const exits = new Map();
    for (const [, track] of completed) {
      const exit = lanes.get(track.lastLane)?.endNode ?? track.lastLane;
      if (exit) exits.set(exit, (exits.get(exit) ?? 0) + 1);
    }
    for (const [exit, n] of [...exits].sort(([a], [b]) => (a < b ? -1 : 1))) add(`exit.${exit}.throughput_veh_h`, n / hours, "veh/h");
    add("completed_count", completed.length, "count");
    if (completed.length) {
      const travel = completed.map(([, track]) => (track.completedNs - track.firstNs) / 1e9);
      add("travel_time_mean_s", travel.reduce((a, c) => a + c, 0) / travel.length, "s");
      const delays = completed.flatMap(([id, track], i) => (desired.has(id) ? [travel[i] - track.path / desired.get(id)] : []));
      if (delays.length) add("delay_mean_s", delays.reduce((a, c) => a + c, 0) / delays.length, "s/veh");
      add("stops_per_vehicle", completed.reduce((a, [, track]) => a + track.stops, 0) / completed.length, "stops/veh");
    }
    if (allTime > 0) add("mean_speed_kmh", (allSpeed / allTime) * KMH, "km/h");
    for (const [id, stat] of [...laneSpeed].sort(([a], [b]) => (a < b ? -1 : 1))) add(`lane.${id}.mean_speed_kmh`, (stat.sum / stat.time) * KMH, "km/h");
    for (const [id, value] of [...queueMax].sort(([a], [b]) => (a < b ? -1 : 1))) add(`queue.${id}.max_m`, value, "m");
    if (queueMax.size) add("queue_max_m", Math.max(...queueMax.values()), "m");
    add("contact_count", counts.contact, "count");
    add("incident_count", incidents.count(), "count");
    add("tolerated_touch_count", counts.tolerated, "count");
    add("red_light_violation_count", counts.red, "count");
    add("stop_line_violation_count", counts.stopLine, "count");
    if (egoId !== null && ego.seen) {
      add("ego.min_ttc_s", ego.minTtc, "s");
      add("ego.max_decel_mps2", ego.maxDecel, "m/s^2");
      add("ego.max_lat_accel_mps2", ego.maxLat, "m/s^2");
    }

    const lastT = lastNs / 1e9;
    const points = [...bins].sort(([a], [b]) => a - b).map(([k, b]) => {
      const start = (k * binNs) / 1e9;
      const end = Math.min(((k + 1) * binNs) / 1e9, lastT);
      return {
        t_end_s: end,
        speed_kmh: b.time > 0 ? (b.speed / b.time) * KMH : null,
        flow_veh_h: (b.completed / (end - start)) * 3600,
        queue_m: b.queue,
        vehicles: b.frames ? b.vehicleFrames / b.frames : 0,
      };
    });
    return { measures, series: { schema: SERIES_SCHEMA, bin_s: binS, points } };
  }

  return { push, finish };
}

export function analyzeRows(rows, options = {}) {
  const analyzer = createAnalyzer(options);
  for (const row of rows) analyzer.push(row);
  return analyzer.finish();
}

// Streams a replay file; lines that do not parse are skipped and counted in `skipped`.
export async function analyzeReplayFile(path, options = {}) {
  const analyzer = createAnalyzer(options);
  let skipped = 0;
  const lines = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    try {
      analyzer.push(JSON.parse(line));
    } catch {
      skipped++;
    }
  }
  return { ...analyzer.finish(), skipped };
}
