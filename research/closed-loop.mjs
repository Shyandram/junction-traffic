import { createSyntheticJunctionMap } from "./synthetic-junction.mjs";

const STEP_NS = 100_000_000;
const DT = STEP_NS / 1e9;
const CYCLE = 300;
const CYCLES = 40;
const LAST_CAR_COMMIT_PHASE = 78;
const LAST_BOX_ENTRY_PHASE = 83;
const LAST_BOX_RELEASE_PHASE = 230;
const STOP_LINE = -9;
const START = -29;
const BOX_ID = "scooter-hook-box";
const SLOT_Y = [4.1, 1.3];
const SLOT_X = 7.5;
const CURVE_START_Y = 5.4;
const CURVE_RADIUS = 1.8;
const CURVE_LENGTH = CURVE_RADIUS * Math.PI / 2;
const EXIT_X = -20;
const CAR = { length: 4.5, width: 1.85, exit: 43, gap: 1.7, acceleration: 2.4, braking: 4 };
const SCOOTER = { length: 1.9, width: 0.7, gap: 0.7, acceleration: 3, braking: 3.5 };
const SCOOTER_STOP = STOP_LINE - SCOOTER.length / 2 - 0.25;
const CAR_STOP = STOP_LINE - CAR.length / 2;
const POSITION_EPSILON = 1e-8;

function createArrivalSchedule(seed) {
  let state = seed;
  function random() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  }
  const arrivals = [];
  const recoveryWindows = [];
  for (let cycle = 0; cycle < CYCLES; cycle++) {
    const base = cycle * CYCLE;
    for (const [index, offset] of [5, 100].entries()) {
      arrivals.push({ id: `car-${cycle}-${index}`, type: "car",
        tick: base + offset + Math.floor(random() * 5), desired_mps: 7 + random() });
    }
    if (cycle % 10 < 4) {
      for (const [index, offset] of [4, 15].entries()) {
        arrivals.push({ id: `scooter-${cycle}-${index}`, type: "motorcycle",
          tick: base + offset + Math.floor(random() * 5), desired_mps: 5.5 + random() * 0.4 });
      }
    } else if (cycle % 10 === 4) {
      recoveryWindows.push({ start_tick: base, until_tick: base + 6 * CYCLE });
    }
  }
  arrivals.sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id));
  return { arrivals, recoveryWindows };
}

function experimentMap() {
  const map = createSyntheticJunctionMap();
  map.waiting_areas[0].polygon_m = [[6.8, 0.2, 0], [8.2, 0.2, 0], [8.2, 5.2, 0], [6.8, 5.2, 0]];
  map.waiting_areas[0].slot_centers_m = SLOT_Y.map(y => [SLOT_X, y, 0]);
  map.lanes.find(lane => lane.id === "waiting-box").centerline_m = [[SLOT_X, 0.2, 0], [SLOT_X, 5.2, 0]];
  map.stop_lines.find(line => line.id === "stop-scooter-hook").line_m = [[6.8, 5.2, 0], [8.2, 5.2, 0]];
  map.movements.find(item => item.id === "scooter-hook-entry").path_m = [[SLOT_X, STOP_LINE, 0], [SLOT_X, SLOT_Y[0], 0]];
  const turn = [[SLOT_X, SLOT_Y[0], 0], ...Array.from({ length: 9 }, (_, i) => {
    const angle = i * Math.PI / 16;
    return [SLOT_X - CURVE_RADIUS + CURVE_RADIUS * Math.cos(angle), CURVE_START_Y + CURVE_RADIUS * Math.sin(angle), 0];
  }), [-9, CURVE_START_Y + CURVE_RADIUS, 0]];
  map.movements.find(item => item.id === "scooter-hook-exit").path_m = turn;
  return map;
}

export function createCapacityScenario({ capacity = 1, seed = 42 } = {}) {
  if (capacity !== 1 && capacity !== 2) throw new RangeError("Box capacity must be 1 or 2");
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError("Demand seed must be a uint32");
  }
  return {
    capacity, seed, map: experimentMap(), ...createArrivalSchedule(seed),
    manifest: {
      schema_version: "0.1", scenario_id: "synthetic-capacity-experiment", site_id: "synthetic-site-01",
      coordinate_frame: { axes: "ENU", origin: null },
      step_ns: STEP_NS, duration_ticks: CYCLE * CYCLES, map: "map.json",
      source: { dataset: "synthetic", release: "capacity-1", recording_id: "closed-loop" },
      closed_loop: { experiment: "hook-box-capacity", capacity, seed },
    },
  };
}

function signalsAt(tick) {
  const phase = tick % CYCLE;
  const ns = phase < 108 ? "green" : phase < 130 ? "yellow" : "red";
  const ew = phase < 145 ? "red" : phase < 266 ? "green" : phase < 285 ? "yellow" : "red";
  const walk = phase >= 145 && phase < 269 ? "green" : "red";
  return Object.fromEntries([["ns", ns], ["ew", ew], ["ped-south", walk]]
    .map(([id, state]) => [id, { state, source: "synthetic-closed-loop" }]));
}

function move(progress, speed, limits, barrier, cruise, acceleration = limits.acceleration) {
  const gap = Math.max(0, barrier - progress);
  const brakingStep = limits.braking * DT;
  const slowest = Math.max(0, speed - brakingStep);
  if (gap <= POSITION_EPSILON && slowest === 0) return { progress, speed: 0 };
  // Reserve both the next step's travel and the distance to brake from its ending speed.
  const safeSpeed = Math.sqrt(brakingStep ** 2 + 2 * limits.braking * gap) - brakingStep;
  const nextSpeed = Math.max(slowest, Math.min(cruise, safeSpeed, speed + acceleration * DT));
  const distance = nextSpeed * DT;
  if (distance > gap + POSITION_EPSILON) throw new Error("Insufficient distance for bounded braking");
  return { progress: progress + Math.min(gap, distance), speed: nextSpeed };
}

function departurePose(y, progress) {
  const straight = CURVE_START_Y - y;
  if (progress < straight) return { x: SLOT_X, y: y + progress, yaw: Math.PI / 2 };
  const alongCurve = progress - straight;
  const angle = Math.min(Math.PI / 2, alongCurve / CURVE_RADIUS);
  return {
    x: SLOT_X - CURVE_RADIUS + CURVE_RADIUS * Math.cos(angle) - Math.max(0, alongCurve - CURVE_LENGTH),
    y: CURVE_START_Y + CURVE_RADIUS * Math.sin(angle),
    yaw: Math.PI / 2 + angle,
  };
}

function carAcceleration(car, leader) {
  const free = 1 - (car.speed / car.desired_mps) ** 4;
  if (!leader) return CAR.acceleration * free;
  const gap = Math.max(0.05, leader.y - car.y - CAR.length);
  const closing = car.speed - leader.speed;
  const desired = CAR.gap + Math.max(0, car.speed * 1.2 +
    car.speed * closing / (2 * Math.sqrt(CAR.acceleration * CAR.braking)));
  return CAR.acceleration * (free - (desired / gap) ** 2);
}

function stepCars(cars, canEnter, green) {
  return cars.map((car, index) => {
    const ahead = cars[index - 1];
    const following = ahead ? ahead.y - CAR.length - CAR.gap : Infinity;
    // Once accepted, keep the signal decision until the car has crossed the line.
    const committed = car.committed || (canEnter && car.y >= CAR_STOP - 3 && following >= CAR_STOP + 0.5);
    const signal = committed ? Infinity : CAR_STOP;
    const movement = move(car.y, car.speed, CAR, Math.min(following, signal), car.desired_mps, carAcceleration(car, ahead));
    let waitReason = null;
    if (movement.speed === 0) {
      if (following < signal) waitReason = "queue";
      else if (!committed) waitReason = green ? "entry_clearance" : "entry_signal";
    }
    return { ...car, committed, y: movement.progress, speed: movement.speed, waitReason };
  });
}

function enterBox(rider, events) {
  const movement = move(rider.y, rider.speed, SCOOTER, SLOT_Y[rider.slot], rider.desired_mps);
  const reached = movement.progress >= SLOT_Y[rider.slot] - POSITION_EPSILON;
  if (reached) events.push({ type: "box_enter", agent_id: rider.id, slot: rider.slot, request_tick: rider.requestTick });
  return { ...rider, y: movement.progress, speed: reached ? 0 : movement.speed, behavior: reached ? "box_waiting" : "box_entering" };
}

function leaveBox(rider, events) {
  const curveEnd = CURVE_START_Y - rider.departY + CURVE_LENGTH;
  const length = curveEnd + SLOT_X - CURVE_RADIUS - EXIT_X;
  const cruise = rider.progress >= curveEnd ? 7.8 : 3.8;
  const movement = move(rider.progress, rider.speed, SCOOTER, length, cruise);
  const clears = rider.slot !== null && movement.progress >= curveEnd;
  if (clears) events.push({ type: "box_clear", agent_id: rider.id, slot: rider.slot });
  return { ...rider, ...departurePose(rider.departY, movement.progress), ...movement,
    slot: clears ? null : rider.slot, finished: movement.progress >= length - POSITION_EPSILON };
}

function stepScooters(riders, capacity, canEnter, canExit, green, events) {
  const reserved = new Set(riders.map(rider => rider.slot).filter(slot => slot !== null));
  const nextSlot = SLOT_Y.slice(0, capacity).findIndex((_, index) => !reserved.has(index));
  const entering = riders.find(rider => rider.behavior === "box_entering");
  const leaving = riders.some(rider => rider.behavior === "box_exiting");
  const head = riders.find(rider => rider.behavior === "approach");
  const release = canExit && !leaving
    ? riders.filter(rider => rider.behavior === "box_waiting").sort((a, b) => a.slot - b.slot)[0] : undefined;
  let precedingApproach = entering;
  return riders.map(rider => {
    if (rider.behavior === "box_entering") return enterBox(rider, events);
    if (rider.behavior === "box_exiting") return leaveBox(rider, events);
    if (rider === release) {
      events.push({ type: "box_release", agent_id: rider.id, slot: rider.slot, signal_group_id: "ew" });
      return leaveBox({ ...rider, behavior: "box_exiting", departY: rider.y, progress: 0 }, events);
    }
    if (rider.behavior === "box_waiting") return rider;
    const leader = precedingApproach;
    precedingApproach = rider;
    const clearance = leader ? leader.y - SCOOTER.length - SCOOTER.gap : Infinity;
    if (rider === head && !entering && nextSlot !== -1 && canEnter && rider.y >= SCOOTER_STOP - POSITION_EPSILON) {
      events.push({ type: "box_reserved", agent_id: rider.id, slot: nextSlot, signal_group_id: "ns" });
      return enterBox({ ...rider, slot: nextSlot, waitReason: null }, events);
    }
    const movement = move(rider.y, rider.speed, SCOOTER, Math.min(SCOOTER_STOP, clearance), rider.desired_mps);
    let waitReason = null;
    if (movement.speed === 0) {
      if (rider !== head || clearance < SCOOTER_STOP) waitReason = "queue";
      else if (!canEnter) waitReason = green ? "entry_clearance" : "entry_signal";
      else waitReason = nextSlot === -1 ? "capacity" : "entry_busy";
    }
    return { ...rider, y: movement.progress, speed: movement.speed, waitReason };
  });
}

function snapshot(agent) {
  const limits = agent.type === "car" ? CAR : SCOOTER;
  const { id, type, x, y, yaw, speed } = agent;
  let lane = {};
  if (y <= STOP_LINE) lane = { lane_id: "northbound-in", s_m: y + 76 };
  else if (type === "car" && y >= 9) lane = { lane_id: "northbound-out", s_m: y - 9 };
  else if (agent.behavior === "box_exiting" && x <= -9) lane = { lane_id: "westbound-out", s_m: -x - 9 };
  return {
    id, source_track_id: id, type, length_m: limits.length, width_m: limits.width, valid: true,
    position_m: [x, y, 0], yaw_rad: yaw, velocity_mps: [Math.cos(yaw) * speed, Math.sin(yaw) * speed, 0],
    request_tick: agent.requestTick, behavior: agent.behavior, wait_reason: agent.waitReason, ...lane,
    ...(agent.behavior === "box_waiting" ? { waiting_area_id: BOX_ID, slot: agent.slot } : {}),
  };
}

export class ClosedLoopWorld {
  #scenario;
  #tick;
  #cursor;
  #pending;
  #cars;
  #riders;

  reset(scenario) {
    this.#scenario = scenario;
    this.#tick = 0;
    this.#cursor = 0;
    this.#pending = { car: [], motorcycle: [] };
    this.#cars = [];
    this.#riders = [];
    return this.#observe();
  }

  #observe() {
    return {
      tick: this.#tick, time_ns: this.#tick * STEP_NS,
      signals: signalsAt(this.#tick),
      agents: [...this.#cars, ...this.#riders].map(snapshot),
      pending: { car: this.#pending.car.length, motorcycle: this.#pending.motorcycle.length },
    };
  }

  #admitRequests(events) {
    const arrivals = this.#scenario.arrivals;
    while (arrivals[this.#cursor]?.tick <= this.#tick) {
      const request = arrivals[this.#cursor++];
      this.#pending[request.type].push(request);
      events.push({ type: "arrival_requested", agent_id: request.id, agent_type: request.type });
    }
    for (const [type, agents, limits, x] of [
      ["car", this.#cars, CAR, 2.2], ["motorcycle", this.#riders, SCOOTER, SLOT_X],
    ]) {
      const queue = this.#pending[type];
      if (queue.length === 0) continue;
      const room = agents.reduce((available, agent) => agent.behavior === "box_exiting"
        ? available : Math.min(available, agent.y - START - limits.length - limits.gap), Infinity);
      if (room < 0) continue;
      const { id, tick, desired_mps } = queue.shift();
      agents.push({ id, type, desired_mps, requestTick: tick, x, y: START, yaw: Math.PI / 2,
        speed: Math.min(4, Math.sqrt(2 * limits.braking * room)), behavior: "approach", slot: null, waitReason: null });
      events.push({ type: "spawn", agent_id: id, agent_type: type, request_tick: tick });
    }
  }

  step(actions = {}) {
    const duration = this.#scenario?.manifest.duration_ticks;
    if (duration === undefined || this.#tick >= duration) throw new Error("Call reset before stepping the closed loop");
    if (!actions || typeof actions !== "object" || Array.isArray(actions) || Object.keys(actions).length) {
      throw new Error("This rule-controlled experiment requires empty actions");
    }
    const decisionTick = this.#tick;
    const phase = decisionTick % CYCLE;
    const signals = signalsAt(decisionTick);
    const events = [];
    const green = signals.ns.state === "green";
    const nextCars = stepCars(this.#cars, green && phase <= LAST_CAR_COMMIT_PHASE, green);
    const nextRiders = stepScooters(this.#riders, this.#scenario.capacity,
      green && phase <= LAST_BOX_ENTRY_PHASE, signals.ew.state === "green" && phase <= LAST_BOX_RELEASE_PHASE, green, events);
    const applied_actions = Object.fromEntries([...this.#cars, ...this.#riders].map((agent, index) => {
      const next = index < nextCars.length ? nextCars[index] : nextRiders[index - nextCars.length];
      return [agent.id, { speed_mps: next.speed, acceleration_mps2: (next.speed - agent.speed) / DT }];
    }));
    this.#tick++;
    const stillActive = agent => {
      if (agent.finished || (agent.type === "car" && agent.y >= CAR.exit)) {
        events.push({ type: "despawn", agent_id: agent.id, agent_type: agent.type, reason: "route_completed" });
        return false;
      }
      return true;
    };
    this.#cars = nextCars.filter(stillActive);
    this.#riders = nextRiders.filter(stillActive);
    this.#admitRequests(events);
    const done = this.#tick === duration;
    return {
      observation: this.#observe(), applied_actions,
      events: events.map(event => ({ ...event, decision_tick: decisionTick, tick: this.#tick })),
      done, end_reason: done ? "duration_reached" : null,
    };
  }
}
