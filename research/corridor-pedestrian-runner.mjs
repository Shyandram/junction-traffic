// G27 1b Task 7C, ruling C-PI1: the shared runner scenario of the pedestrian-impact demos and their "off" twins.
// Under 1b-AI a crosswalk walker is a body the car brakes for, and admission caps an entry speed the car could not stop from, so a car-pedestrian
// impact in "off" needs an exogenous onset: the car enters normally (no walker in view), then a scheduled walker runs a red pedestrian light
// (the persistent `runner` flag, 1b-AJ) when the car can no longer stop. The world judges that at the walker's first physical constraint on the car
// (step-start state, C-ON1 I-4) and reports it through CorridorWorld.runnerOnsets(). Under "pre-g27" the scene is left as it was (the originals).
import { resolveBehaviourLegacy } from "../physics/behaviour-legacy.js";
import { contactPairKey } from "./corridor-contact-incidents.mjs";
import { collisionCounts } from "./corridor-overrun.mjs";
import { requireValid } from "./road-map.mjs";

export const RUNNER_SIGNAL_ID = "runner-walk";

/** true when the scenario runs the "off" behaviour (its closed_loop.behaviour_legacy, else the JUNCTION_BEHAVIOUR_LEGACY switch, as CorridorWorld resolves it). */
export function runsOff(scenario) {
  return !resolveBehaviourLegacy(scenario.manifest.closed_loop?.behaviour_legacy);
}

/**
 * In "off", turns `personId` on `crosswalkId` into a red-light runner that appears at `tick`: the crosswalk gets its own pedestrian signal, red from
 * the start until `greenTick` (default: the tick after the runner's start) and green after, and the walker may enter on red only at its own start
 * (red_entry_until_tick = tick + 1). Other walkers on the crosswalk wait for the green. Under "pre-g27" the scenario is unchanged.
 * Returns whether the scenario was changed.
 */
export function scheduleRedRunner(scenario, { crosswalkId, personId, tick, greenTick = tick + 1 }) {
  if (!runsOff(scenario)) return false;
  const crosswalk = scenario.map.crosswalks.find(row => row.id === crosswalkId);
  const person = scenario.pedestrians.find(row => row.id === personId);
  requireValid(crosswalk && crosswalk.signal_group_id === undefined && person?.crosswalk_id === crosswalkId, "Expected an unsignalised crosswalk and its walker");
  requireValid(Number.isSafeInteger(tick) && tick >= 1 && Number.isSafeInteger(greenTick) && greenTick > tick, "Invalid runner schedule");
  const end = scenario.manifest.duration_ticks + 1;
  scenario.map.signal_groups.push({ id: RUNNER_SIGNAL_ID, movement_ids: [], stop_line_ids: [] });
  crosswalk.signal_group_id = RUNNER_SIGNAL_ID;
  const phase = (state, from, until) => ({ signal_group_id: RUNNER_SIGNAL_ID, state, tick: from, until_tick: until, source: "synthetic" });
  scenario.signalIntervals = [...scenario.signalIntervals ?? [], phase("red", 0, greenTick), ...greenTick < end ? [phase("green", greenTick, end)] : []];
  person.tick = tick;
  person.red_entry_until_tick = tick + 1;
  return true;
}

/**
 * Records, frame by frame, what an "off" twin asserts about the runner impact of `carId` and `personId`:
 * - `first_onset`: the world's first runner-onset judgement of the pair (CorridorWorld.runnerOnsets(), C-ON1 I-4) and its tick;
 * - `first_constraint`: the state the world judged at that tick, to recompute the judgement from the trace: the car's step-start pose and speed (observed
 *   at the end of the previous tick) and the walker's pose of that tick (walkers move first; the world judges their projected bodies of this step);
 * - `car_min_speed_before_mps`: the car's lowest observed speed before that tick (it entered normally and was not yet braking);
 * - the contact events (`contact`, from the physics feed), the world's own car contacts (`vehicle_contact` found by its sweep), the contact incidents
 *   the physics contacts opened (`vehicle_contact` with `source: "external_physics"`, ruling C-PI3), the physics takeovers of the walker, and
 *   collisionCounts over every event.
 * Call observe(world, frame) after every step.
 */
export function createRunnerWitness(carId, personId) {
  const key = contactPairKey(carId, personId), events = [];
  let previous = null, firstOnset = null, firstConstraint = null, minSpeed = Infinity;
  return {
    observe(world, frame) {
      const { observation } = frame;
      events.push(...frame.events);
      const judged = world.runnerOnsets().find(([pair]) => pair === key);
      if (!firstOnset && judged) {
        firstOnset = { tick: observation.tick, could_not_stop: judged[1] };
        const car = previous?.agents.find(row => row.id === carId);
        const person = observation.agents.find(row => row.id === personId);
        firstConstraint = { tick: observation.tick, car_position_m: [...car.position_m], car_speed_mps: Math.hypot(...car.velocity_mps),
          car_length_m: car.length_m, car_width_m: car.width_m, car_yaw_rad: car.yaw_rad, person_position_m: [...person.position_m] };
      }
      if (!firstOnset) {
        const car = observation.agents.find(row => row.id === carId);
        if (car) minSpeed = Math.min(minSpeed, Math.hypot(...car.velocity_mps));
      }
      previous = observation;
    },
    result() {
      return { first_onset: firstOnset, first_constraint: firstConstraint, car_min_speed_before_mps: minSpeed,
        contacts: events.filter(row => row.type === "contact"),
        vehicle_contacts: events.filter(row => row.type === "vehicle_contact" && row.vehicle_ids?.includes(carId) && row.source === undefined),
        physics_incidents: events.filter(row => row.type === "vehicle_contact" && row.source === "external_physics" && row.vehicle_ids?.includes(carId) &&
          row.vehicle_ids?.includes(personId)),
        takeovers: events.filter(row => row.takeover && row.agent_id === personId &&
          (row.type === "pedestrian_physics_motion" || row.type === "pedestrian_physics_settled")).length,
        collisions: collisionCounts(events) };
    },
  };
}

/**
 * The facts every C-PI1 "off" twin asserts, recomputed from a witness result on a straight lane along +x (yaw 0) with a walker body of half width
 * `halfBody`: the world judged the car unable to stop at the walker's first constraint, and so does the trace (the car's step-start stopping distance at
 * `capability`, v^2 / 2a, exceeds its room to the walker's body); the walker then overlapped the car's lane (`laneY`, `laneHalfWidth`); the car had entered
 * at `desiredMps` and not slowed before; one physics contact of the pair, no contact found by the world itself, one takeover; under C-PI3 the physics contact
 * opens one contact incident of the pair (exogenous onset) and counts as one exogenous collision (no model collision).
 */
export function runnerImpactFacts(runner, { capability, desiredMps, laneY, laneHalfWidth = 1.75, halfBody = 0.25 }) {
  const constraint = runner.first_constraint;
  const front = constraint.car_position_m[0] + constraint.car_length_m / 2;
  const room = constraint.person_position_m[0] - halfBody - front, stopping = constraint.car_speed_mps ** 2 / (2 * capability);
  return {
    straight: constraint.car_yaw_rad === 0,
    judged_could_not_stop: runner.first_onset.could_not_stop,
    trace_could_not_stop: room >= 0 && stopping > room,
    walker_on_lane: Math.abs(constraint.person_position_m[1] - laneY) - halfBody < laneHalfWidth,
    entered_normally: constraint.car_speed_mps === desiredMps && runner.car_min_speed_before_mps === desiredMps,
    contacts: runner.contacts.length,
    world_contacts: runner.vehicle_contacts.length,
    takeovers: runner.takeovers,
    incident_onsets: runner.physics_incidents.map(row => row.onset),
    collisions: runner.collisions,
  };
}

/** The value runnerImpactFacts returns for a twin that passes. */
export const RUNNER_IMPACT = Object.freeze({ straight: true, judged_could_not_stop: true, trace_could_not_stop: true, walker_on_lane: true,
  entered_normally: true, contacts: 1, world_contacts: 0, takeovers: 1, incident_onsets: Object.freeze(["exogenous"]), collisions: Object.freeze({ model: 0, exogenous: 1, total: 1 }) });
