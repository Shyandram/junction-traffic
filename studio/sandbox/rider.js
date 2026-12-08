// What happens to a motorcycle rider in a crash: stays on, goes down with the bike, is thrown over the
// struck vehicle or object, or is thrown aside. The outcome is drawn from weights that depend on the
// closing speed, where the bike was hit and what it hit, so the same crash can end differently.
//
// The weights and launch ranges are a heuristic for the interactive sandbox. They have not been
// calibrated against crash data: use them for illustration, not as validated injury or trajectory results.

export const RIDER_OUTCOMES = ["stayed", "fell_with_bike", "thrown_over", "thrown_aside"];
const HEAVY = new Set(["heavy_vehicle", "bus", "truck", "articulated_vehicle"]);
const G = 9.81;
// Sliding friction on dry asphalt: a rider in clothing, and a motorcycle on its side (scaled by road grip).
export const RIDER_SLIDE_MU = 0.65;
export const BIKE_SLIDE_MU = 0.45;
// A person lying on the road, in the body frame (forward, left, up).
export const LYING_BOUNDS = { min: [-0.85, -0.25, 0], max: [0.85, 0.25, 0.35] };

// Which part of the bike took the hit, from the direction toward the other party.
export function impactSide(bike, towardOther) {
  const forward = Math.cos(bike.yaw) * towardOther[0] + Math.sin(bike.yaw) * towardOther[1];
  return forward > 0.6 ? "front" : forward < -0.6 ? "rear" : "side";
}

export function otherKind(other) {
  if (other.static) return "object";
  if (other.type === "pedestrian") return "pedestrian";
  if (other.type === "motorcycle" || other.type === "bicycle") return "two_wheeler";
  if (HEAVY.has(other.type) || (other.height ?? 0) > 2.4) return "heavy";
  return "vehicle";
}

// Outcome weights [stayed, fell_with_bike, thrown_over, thrown_aside].
export function outcomeWeights({ speed, impact, other }) {
  if (other === "pedestrian") return speed < 4 ? [0.8, 0.2, 0, 0] : [0.3, 0.55, 0.15, 0];
  if (speed < 2) return [0.85, 0.15, 0, 0];
  if (speed < 5) {
    if (impact === "side") return [0.35, 0.4, 0, 0.25];
    if (impact === "front") return [0.35, 0.45, other === "heavy" ? 0 : 0.2, 0];
    return [0.5, 0.5, 0, 0];
  }
  if (impact === "front") return other === "heavy" ? [0.05, 0.75, 0, 0.2] : [0.05, 0.25, 0.7, 0];
  if (impact === "side") return [0.05, 0.35, 0, 0.6];
  return [0.25, 0.55, 0.2, 0]; // hit from behind: pushed off forward
}

export function chooseRiderOutcome(crash, random) {
  const weights = outcomeWeights(crash);
  const total = weights.reduce((sum, value) => sum + value, 0);
  let pick = random() * total;
  for (let i = 0; i < weights.length; i++) {
    if (weights[i] <= 0) continue;
    pick -= weights[i];
    if (pick < 0) return RIDER_OUTCOMES[i];
  }
  return RIDER_OUTCOMES[weights.findLastIndex(value => value > 0)];
}

// Initial motion of a separated rider. `before` / `after` are the bike's ground velocities around the
// impact, `away` the unit direction from the other party toward the bike. Returns velocity, start height
// above the road and the side it falls to (+1 left, -1 right).
export function launchRider(outcome, { bike, before, after, away, closing }, random) {
  const heading = [Math.cos(bike.yaw), Math.sin(bike.yaw)];
  const lateral = [-heading[1], heading[0]];
  const side = away[0] * lateral[0] + away[1] * lateral[1] >= 0 ? 1 : -1;
  const speedBefore = Math.hypot(...before), speedAfter = Math.hypot(...after);
  if (outcome === "thrown_over") {
    // Carries on over the bars and the struck front: most of the riding speed, launched upward.
    const horizontal = Math.max(speedBefore, speedAfter) * (0.65 + 0.25 * random());
    return { velocity: [heading[0] * horizontal, heading[1] * horizontal, 2.2 + 2.3 * random()], height: 1.0, side,
      pitchRate: -(2.5 + 2 * random()), rollRate: 0 };
  }
  if (outcome === "thrown_aside") {
    // Flung away from the side that was struck, on top of what the bike keeps.
    const push = closing * (0.3 + 0.3 * random());
    return { velocity: [after[0] + away[0] * push, after[1] + away[1] * push, 1.4 + 1.6 * random()], height: 0.9, side,
      pitchRate: 0, rollRate: side * (2 + 2 * random()) };
  }
  // Goes down with the bike: slides beside it on the side it falls to.
  const drift = 0.4 + 0.6 * random();
  return { velocity: [after[0] * (0.9 + 0.1 * random()) + lateral[0] * side * drift, after[1] * (0.9 + 0.1 * random()) + lateral[1] * side * drift, 0.6],
    height: 0.6, side, pitchRate: 0, rollRate: side * 3 };
}

// One step of a separated rider: ballistic flight, then sliding to rest with body friction.
// `mu` is the sliding friction for this place. Returns "landed" or "rest" on the step those happen.
export function stepRider(person, dt, mu) {
  const rider = person.rider;
  if (rider.phase === "airborne") {
    person.vz -= G * dt;
    person.x += person.vx * dt;
    person.y += person.vy * dt;
    person.z += person.vz * dt;
    rider.pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, rider.pitch + rider.pitchRate * dt));
    rider.roll = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, rider.roll + rider.rollRate * dt));
    rider.airtime += dt;
    if (person.z > rider.groundZ || person.vz > 0) return null;
    // Landing: the impact with the road takes part of the horizontal speed.
    person.z = rider.groundZ;
    person.vz = 0;
    person.vx *= 0.7;
    person.vy *= 0.7;
    if (Math.hypot(person.vx, person.vy) > 0.3) person.yaw = Math.atan2(person.vy, person.vx);
    rider.phase = "sliding";
    return "landed";
  }
  if (rider.phase !== "sliding") return null;
  const speed = Math.hypot(person.vx, person.vy);
  const next = Math.max(0, speed - mu * G * dt);
  if (speed > 0) {
    person.x += (person.vx + person.vx * next / speed) / 2 * dt;
    person.y += (person.vy + person.vy * next / speed) / 2 * dt;
    person.vx *= next / speed;
    person.vy *= next / speed;
  }
  person.v = next;
  if (next > 0.05) return null;
  person.vx = 0;
  person.vy = 0;
  person.v = 0;
  rider.phase = "rest";
  return "rest";
}
