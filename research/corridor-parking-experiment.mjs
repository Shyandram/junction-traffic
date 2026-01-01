import { createHash } from "node:crypto";

import { CorridorWorld } from "./corridor-world.mjs";

const STEP_NS = 100_000_000;
const DURATION_TICKS = 20_000;
const VENUE_TRIPS = 150;
const ARRIVAL_HEADWAY_TICKS = 40;
const RELEASE_TICK = 12_500;
const ENTRY_SERVICE_TICKS = 120;
const FACILITY_ID = "venue-parking";
const APPROACH_ID = "public-approach";
const RECEIVING_ID = "receiving-road";

const seconds = ticks => ticks * STEP_NS / 1e9;
// G27 1b Ruling 1b-W: an inbound car on the approach lane that is slower than this counts as waiting to enter the gate, whether it is at rest or
// creeping (a queue advanced every 6 s by two gates never comes to rest under leader-braking-v1). [assumed] a metric definition: 2 m/s is a fifth
// of the venue cars' 10 m/s desired speed, above the queue's mean advance speed (about 1 m/s) and below any free-flow speed.
const WAITING_SPEED_MPS = 2;

function lane(id, centerline_m, successors = []) {
  return { id, centerline_m, successors, allowed_types: ["car", "motorcycle"] };
}

export function createParkingSurgeScenario({ entryGates = 2 } = {}) {
  if (entryGates !== 2 && entryGates !== 3) throw new RangeError("Expected 2 or 3 entry gates");

  const map = {
    topology_version: "connected-3d-v1",
    lanes: [
      lane(APPROACH_ID, [[0, 0, 0], [600, 0, 0]], ["main-east", "lot-entry"]),
      lane("main-east", [[600, 0, 0], [700, 0, 0]], [RECEIVING_ID]),
      lane("lot-entry", [[600, 0, 0], [615, 20, 0], [640, 60, -3]]),
      lane("lot-exit", [[645, 60, -3], [650, 12, 0], [700, 0, 0]], [RECEIVING_ID]),
      lane(RECEIVING_ID, [[700, 0, 0], [850, 0, 0]]),
    ],
    movements: [],
    stop_lines: [],
    signal_groups: [],
  };

  const arrivals = Array.from({ length: VENUE_TRIPS }, (_, index) => ({
    id: `venue-${index + 1}`,
    type: index % 5 === 4 ? "motorcycle" : "car",
    tick: 1 + index * ARRIVAL_HEADWAY_TICKS,
    start_lane_id: APPROACH_ID,
    end_lane_id: "lot-entry",
    desired_mps: 10,
    parking: {
      facility_id: FACILITY_ID,
      dwell_ticks: 600,
      release_tick: RELEASE_TICK,
      exit_end_lane_id: RECEIVING_ID,
    },
  }));
  for (let tick = 100, index = 1; tick <= 18_000; tick += 240, index++) {
    arrivals.push({
      id: `background-${index}`,
      type: index % 3 === 0 ? "motorcycle" : "car",
      tick,
      start_lane_id: APPROACH_ID,
      end_lane_id: RECEIVING_ID,
      desired_mps: 12,
    });
  }
  arrivals.sort((a, b) => a.tick - b.tick);

  return {
    manifest: {
      schema_version: "0.1", scenario_id: "synthetic-parking-surge", site_id: "synthetic-venue",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: DURATION_TICKS,
      source: { dataset: "synthetic", release: "parking-surge-1", recording_id: "venue-pulse" },
      closed_loop: { model: "lane-following-v1", experiment: {
        facility_id: FACILITY_ID,
        public_approach_lane_id: APPROACH_ID,
        venue_arrivals: VENUE_TRIPS,
        entry_gates: entryGates,
        entry_service_ticks: ENTRY_SERVICE_TICKS,
        release_tick: RELEASE_TICK,
      } },
    },
    map,
    arrivals,
    parking: {
      facilities: [{
        id: FACILITY_ID, entry_lane_id: "lot-entry", exit_lane_id: "lot-exit",
        capacity: VENUE_TRIPS, entry_gates: entryGates, entry_service_ticks: ENTRY_SERVICE_TICKS,
        exit_gates: 3, exit_service_ticks: 70,
      }],
      initial_parked: [],
    },
  };
}

function measure(entryGates) {
  const scenario = createParkingSurgeScenario({ entryGates });
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  const demandById = new Map(scenario.arrivals.map(request => [request.id, request]));
  const backgroundTravel = [];
  let requested = 0;
  let completed = 0;
  let parked = 0;
  let departed = 0;
  let peakParked = 0;
  let peakPublicQueue = 0;
  let peakWaitingInbound = 0;
  let publicQueueTicks = 0;
  let peakRoadPending = 0;
  let peakExitBlocked = 0;
  let lastDeparture = null;
  let lastPublicMerge = null;
  let lastEntry = null;
  let result;

  world.reset(scenario);
  do {
    result = world.step();
    trace.update(JSON.stringify(result));
    for (const event of result.events) {
      switch (event.type) {
        case "arrival_requested": requested++; break;
        case "despawn": {
          completed++;
          const request = demandById.get(event.agent_id);
          if (!request.parking) backgroundTravel.push(event.tick - request.tick);
          break;
        }
        case "parking_parked": parked++; lastEntry = event.tick; break;
        case "parking_exit": departed++; lastDeparture = event.tick; break;
        case "lane_enter":
          if (event.lane_id === RECEIVING_ID && demandById.get(event.agent_id).parking) lastPublicMerge = event.tick;
          break;
      }
    }

    const { tick, agents, pending, parking: { [FACILITY_ID]: facility } } = result.observation;
    const roadPending = pending.car + pending.motorcycle;
    const publicQueue = agents.filter(agent => agent.parking_leg === "inbound" &&
      agent.lane_id === APPROACH_ID && agent.wait_reason === "queue").length;
    if (publicQueue > 0) publicQueueTicks++;
    peakPublicQueue = Math.max(peakPublicQueue, publicQueue);
    const waitingInbound = agents.filter(agent => agent.parking_leg === "inbound" && agent.lane_id === APPROACH_ID &&
      Math.hypot(...agent.velocity_mps) < WAITING_SPEED_MPS).length;
    peakWaitingInbound = Math.max(peakWaitingInbound, waitingInbound);
    peakParked = Math.max(peakParked, facility.parked);
    peakExitBlocked = Math.max(peakExitBlocked, facility.exit_waiting_for_road);
    peakRoadPending = Math.max(peakRoadPending, roadPending);

    if (requested !== completed + agents.length + roadPending + facility.entering + facility.parked + facility.exiting ||
      facility.capacity !== facility.free_spaces + facility.entering + facility.parked || facility.free_spaces < 0) {
      throw new Error(`Parking conservation failed at tick ${tick}`);
    }
  } while (!result.done);
  backgroundTravel.sort((a, b) => a - b);
  const backgroundP95 = backgroundTravel[Math.ceil(backgroundTravel.length * 0.95) - 1];
  return {
    entry_gates: entryGates, requested, completed, parked, departed, unfinished: requested - completed,
    peak_public_queue: peakPublicQueue, peak_waiting_inbound: peakWaitingInbound, public_queue_s: seconds(publicQueueTicks),
    peak_parked: peakParked, peak_road_pending: peakRoadPending, peak_exit_waiting_for_road: peakExitBlocked,
    last_parking_s: lastEntry === null ? null : seconds(lastEntry),
    last_departure_s: lastDeparture === null ? null : seconds(lastDeparture),
    last_public_merge_s: lastPublicMerge === null ? null : seconds(lastPublicMerge),
    background_travel_p95_s: backgroundP95 === undefined ? null : seconds(backgroundP95),
    trace_sha256: trace.digest("hex"),
  };
}

export function runParkingSurgeExperiment() {
  return {
    experiment: "parking-surge",
    duration_s: seconds(DURATION_TICKS),
    venue_arrivals: VENUE_TRIPS,
    arrival_pulse_s: seconds(VENUE_TRIPS * ARRIVAL_HEADWAY_TICKS),
    entry_service_s: seconds(ENTRY_SERVICE_TICKS),
    release_s: seconds(RELEASE_TICK),
    runs: [measure(2), measure(3)],
  };
}
