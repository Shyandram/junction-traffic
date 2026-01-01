import { validateYellowCommitmentSettings, yellowApproachKinematics } from "./corridor-yellow-commitment.mjs";
import { compileDirectedLine, inferredFront } from "./directed-line-observer.mjs";
import { intervalAt, redSignalWindows, yellowSignalWindows } from "./signal-timeline.mjs";

const types = ["car", "motorcycle"];
const outcomes = ["yellow", "early_red"];
const tolerance = 1e-8;

export function createAmitYellowOnsetObserver({ stop, signal_group_id }, intervals, stepNs, settings,
  { include = () => true, front = inferredFront, braking = () => Infinity } = {}) {
  const { reaction, comfortable, carry } = validateYellowCommitmentSettings(settings);
  const line = compileDirectedLine(stop);
  const directionLength = Math.hypot(...stop.direction_xy);
  const [dx, dy] = stop.direction_xy.map(value => value / directionLength);
  const [originX, originY, originZ] = stop.line_m[0];
  const progress = line.project([originX + dx, originY + dy, originZ]).distance;
  const reds = redSignalWindows(intervals);
  const yellows = yellowSignalWindows(intervals);
  const windowsByTick = new Map(yellows.map(row => [row.tick, row]));
  const byOnset = new Map(yellows.filter(row => row.knownOnset).map(row => [row.tick, new Map()]));
  const observedOnsets = new Set();
  const precedingYellow = new Map(yellows.filter(row => row.redUntilTick > row.until_tick).map(row => [row.until_tick, row]));
  const seconds = ticks => ticks * stepNs / 1e9;

  function measure(actor) {
    const xy = front(actor);
    const velocity = actor.velocity_mps;
    if (!xy?.every(Number.isFinite) || !velocity?.every(Number.isFinite) || !Number.isFinite(actor.position_m?.[2])) return null;
    const [x, y] = xy, z = actor.position_m[2];
    const distance = -line.project([x, y, z]).distance / progress;
    const { along } = line.project([x + dx * distance, y + dy * distance, z]);
    if (distance < -tolerance || along < -tolerance || along > line.length + tolerance) return null;
    const station = Math.max(0, Math.min(1, along / line.length));
    if (Math.abs(z - (line.z0 * (1 - station) + line.z1 * station)) > line.vertical_tolerance_m + tolerance) return null;
    return { distance_m: Math.max(distance, 0), speed_mps: Math.hypot(...velocity), braking_mps2: Math.min(comfortable, braking(actor.type)) };
  }

  function diagnose(window, agentId) {
    const onset = byOnset.get(window.tick);
    if (!onset) return { status: "unobserved_onset" };
    if (!onset.has(agentId)) return { status: "missing_onset_sample" };
    const sample = onset.get(agentId);
    if (sample === null) return { status: "invalid_onset_pose" };
    const budget = seconds(window.until_tick - window.tick) + Math.min(carry, seconds(window.redUntilTick - window.until_tick));
    const prediction = yellowApproachKinematics(sample.speed_mps, sample.distance_m, sample.braking_mps2, reaction, budget);
    const status = prediction.can_stop ? "able_to_stop" : prediction.within_time_budget ? "kinematic_candidate" : "outside_time_budget";
    return { ...sample, ...prediction, modeled_window_s: budget, status };
  }

  return {
    observe({ tick, signals, agents }) {
      const onset = byOnset.get(tick);
      if (!onset || signals?.[signal_group_id]?.state !== "yellow") return;
      observedOnsets.add(tick);
      for (const actor of agents) {
        if (actor.valid === true && types.includes(actor.type) && include(actor)) onset.set(actor.id, measure(actor));
      }
    },

    result(records) {
      const events = [];
      const by_type = Object.fromEntries(types.map(type => [type, Object.fromEntries(outcomes.map(outcome => [outcome, { total: 0, by_status: {} }]))]));
      for (const row of records) {
        const { line_id, type, agent_id, time_ns, signal_state } = row;
        if (line_id !== "stop" || !types.includes(type) || (signal_state !== "yellow" && signal_state !== "red")) continue;
        const passageTick = time_ns / stepNs;
        const red = signal_state === "red" ? intervalAt(reds, passageTick) : undefined;
        const redElapsed = red?.knownOnset ? seconds(passageTick - red.tick) : null;
        if (signal_state === "red" && (redElapsed === null || redElapsed >= 3)) continue;
        const window = red ? precedingYellow.get(red.tick) : intervalAt(yellows, passageTick);
        const outcome = red ? "early_red" : "yellow";
        const event = { agent_id, type, outcome, crossing_time_ns: time_ns, ...(red && { red_elapsed_s: redElapsed }) };
        if (!window) event.status = red ? "no_preceding_yellow" : "unmatched_yellow";
        else {
          event.yellow_tick = window.tick;
          event.yellow_duration_s = seconds(window.until_tick - window.tick);
          Object.assign(event, diagnose(window, agent_id));
        }
        const counts = by_type[type][outcome];
        counts.total++;
        counts.by_status[event.status] = (counts.by_status[event.status] ?? 0) + 1;
        events.push(event);
      }
      return { by_type, events };
    },

    pairFieldCandidates(fieldEvents, records, arrivals, spawnTicks, corePassages = new Map()) {
      const requests = new Map(arrivals.map(({ id, tick }) => [id, tick]));
      const stops = new Map(records.filter(row => row.line_id === "stop").map(row => [row.agent_id, row]));
      const by_type = Object.fromEntries(types.map(type => [type, { total: 0, same_yellow_passages: 0, by_status: {} }]));
      const pairs = [];
      for (const field of fieldEvents) {
        if (field.status !== "kinematic_candidate") continue;
        const { agent_id, type, yellow_tick } = field;
        const request = requests.get(agent_id), spawn = spawnTicks.get(agent_id), stop = stops.get(agent_id);
        const window = windowsByTick.get(yellow_tick);
        const corePass = corePassages.get(agent_id);
        const simulated = { request_tick: request ?? null, spawn_tick: spawn ?? null,
          crossing: stop ? { time_ns: stop.time_ns, signal_state: stop.signal_state } : null, core_passage: corePass ?? null };
        let diagnosis;
        if (!observedOnsets.has(yellow_tick)) diagnosis = { status: "unobserved_onset" };
        else if (stop?.time_ns < yellow_tick * stepNs) diagnosis = { status: "already_passed" };
        else if (request === undefined) diagnosis = { status: "not_requested" };
        else if (request > yellow_tick) diagnosis = { status: "request_after_onset" };
        else if (spawn === undefined || spawn > yellow_tick) diagnosis = { status: "waiting_for_admission" };
        else diagnosis = diagnose(window, agent_id);

        const counts = by_type[type];
        counts.total++;
        if (stop?.signal_state === "yellow" && window && stop.time_ns >= yellow_tick * stepNs && stop.time_ns < window.until_tick * stepNs) {
          counts.same_yellow_passages++;
        }
        counts.by_status[diagnosis.status] = (counts.by_status[diagnosis.status] ?? 0) + 1;
        pairs.push({ agent_id, type, yellow_tick, field, simulated: { ...simulated, ...diagnosis },
          ...(diagnosis.distance_m !== undefined && { distance_error_m: diagnosis.distance_m - field.distance_m,
            speed_error_mps: diagnosis.speed_mps - field.speed_mps }) });
      }
      return { by_type, pairs };
    },
  };
}
