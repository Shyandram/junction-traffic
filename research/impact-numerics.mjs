import { PhysicsWorld } from "../physics/world.js";
import { overlap } from "../physics/rigid.js";
import { createPileupReplay } from "./corridor-pileup-demo.mjs";
import { createImpactScenario } from "./impact-cli.mjs";

const cases = ["rear-end", "offset", "barrier", "overpass"];
const substeps = [10, 5, 2.5];
const shift = [1_000_000, 1_000_000, 0];
const origin = [0, 0, 0];
const distance = (first, last) => Math.hypot(...last.map((value, i) => value - first[i]));

function momentumAt(world, origin) {
  const linear = [0, 0];
  let yaw = 0;
  for (const body of world.bodies.values()) {
    if (!body.invMass) continue;
    const mass = 1 / body.invMass;
    linear[0] += mass * body.vx;
    linear[1] += mass * body.vy;
    const spin = body.invInertia ? body.r / body.invInertia : 0;
    yaw += spin + mass * ((body.x - origin[0]) * body.vy - (body.y - origin[1]) * body.vx);
  }
  return { linear, yaw };
}

function run(scenario, substepMs, origin, sampleOverlap = false) {
  const bodies = scenario.impact.bodies.map(body => ({ ...body, position_m: body.position_m.map((value, i) => value + origin[i]) }));
  const world = PhysicsWorld.fromImpactScenario({ impact: { ...scenario.impact, bodies } }, { substep: substepMs / 1000 });
  const initialEnergy = world.kineticEnergy();
  const initialMomentum = momentumAt(world, origin);
  const contacts = [];
  const dt = scenario.manifest.step_ns / 1e9;
  const physicalBodies = [...world.bodies.values()];
  let peakOverlap = 0, sustainedLoss = 0;
  for (let i = 0; i < scenario.manifest.duration_ticks; i++) {
    const { events, sustained } = world.step(dt);
    contacts.push(...events);
    for (const event of sustained) sustainedLoss += event.dissipated_energy_j;
    if (!sampleOverlap) continue;
    for (const [index, a] of physicalBodies.entries()) {
      for (const b of physicalBodies.slice(index + 1)) {
        peakOverlap = Math.max(peakOverlap, overlap(a, b)?.depth ?? 0);
      }
    }
  }
  const finalEnergy = world.kineticEnergy();
  const finalMomentum = momentumAt(world, origin);
  const impactLoss = contacts.reduce((sum, event) => sum + event.dissipated_energy_j, 0);
  const reportedLoss = impactLoss + sustainedLoss;
  const isolated = !bodies.some(row => row.static);
  const final = world.observation().filter(actor => !actor.static).map(actor => ({
    id: actor.id, position_m: actor.position_m.map((value, axis) => value - origin[axis]),
    velocity_mps: actor.velocity_mps, yaw_rate_rad_s: actor.yaw_rate_rad_s,
    crush_m: actor.damage?.crush_m ?? {},
  }));
  return { substep_ms: substepMs, contact_count: contacts.length, first_contact_time_ns: contacts[0]?.contact_time_ns ?? null,
    initial_kinetic_energy_j: initialEnergy, final_kinetic_energy_j: finalEnergy, dissipated_energy_j: reportedLoss,
    impact_dissipated_energy_j: impactLoss, sustained_dissipated_energy_j: sustainedLoss,
    ...(sampleOverlap && { peak_sampled_overlap_m: peakOverlap,
      contact_pairs: [...new Set(contacts.map(row => JSON.stringify([...row.agent_ids].sort())))].sort().map(key => JSON.parse(key)) }),
    energy_residual_j: initialEnergy - finalEnergy - reportedLoss,
    linear_momentum_residual_kg_mps: isolated ? distance(initialMomentum.linear, finalMomentum.linear) : null,
    angular_momentum_residual_kg_m2_s: isolated ? Math.abs(initialMomentum.yaw - finalMomentum.yaw) : null, final };
}

function compare(run, reference) {
  let finalPosition = 0, finalVelocity = 0, yawRate = 0, crush = 0;
  const hasMotion = reference.final.every(row => row.velocity_mps !== undefined);
  const byId = new Map(reference.final.map(row => [row.id, row]));
  for (const row of run.final) {
    const target = byId.get(row.id);
    finalPosition = Math.max(finalPosition, distance(row.position_m, target.position_m));
    if (hasMotion) {
      finalVelocity = Math.max(finalVelocity, distance(row.velocity_mps, target.velocity_mps));
      yawRate = Math.max(yawRate, Math.abs(row.yaw_rate_rad_s - target.yaw_rate_rad_s));
    }
    for (const side of ["front", "rear", "left", "right"]) {
      crush = Math.max(crush, Math.abs((row.crush_m[side] ?? 0) - (target.crush_m[side] ?? 0)));
    }
  }
  const firstTime = run.first_contact_time_ns === null || reference.first_contact_time_ns === null ? null :
    Math.abs(run.first_contact_time_ns - reference.first_contact_time_ns);
  return { ...run, drift: { contact_count: run.contact_count - reference.contact_count, first_contact_time_ns: firstTime,
    final_position_m: finalPosition, crush_m: crush,
    ...(hasMotion && { final_velocity_mps: finalVelocity, final_yaw_rate_rad_s: yawRate }) } };
}

export function auditImpactNumerics() {
  return cases.map(name => {
    const scenario = createImpactScenario(name);
    const runs = substeps.map(ms => run(scenario, ms, origin));
    const refined = runs.at(-1);
    return { case: name, reference_substep_ms: refined.substep_ms, runs: runs.map(row => compare(row, refined)),
      origin_shift: { shift_m: [...shift], ...compare(run(scenario, refined.substep_ms, shift), refined) } };
  });
}

export function auditPileupNumerics() {
  return [2, 5, 7].map(vehicles => {
    const runs = substeps.map(substep_ms => {
      const { actions, actors, settled_tick } = createPileupReplay(vehicles, { substep: substep_ms / 1000 });
      const contacts = actions.flatMap(row => row.physics?.contacts ?? []);
      const firstByPair = new Map();
      for (const event of contacts) {
        const key = JSON.stringify([...event.agent_ids].sort());
        if (!firstByPair.has(key)) firstByPair.set(key, event.contact_time_ns);
      }
      return { substep_ms, contact_count: contacts.length, first_contact_time_ns: contacts[0].contact_time_ns,
        firstByPair, settled_tick, final: actors.map(row => ({
          id: row.id, position_m: row.final_position_m, crush_m: row.damage?.crush_m ?? {},
        })) };
    });
    const refined = runs.at(-1);
    return { vehicles, reference_substep_ms: refined.substep_ms, runs: runs.map(run => {
      const { firstByPair, drift, ...compared } = compare(run, refined);
      const common = [...firstByPair].filter(([key]) => refined.firstByPair.has(key));
      return { ...compared, distinct_pairs: firstByPair.size, drift: { ...drift,
        unmatched_first_pairs: firstByPair.size + refined.firstByPair.size - 2 * common.length,
        first_contact_by_pair_ns: common.length ? Math.max(...common.map(([key, time]) => Math.abs(time - refined.firstByPair.get(key)))) : null,
        settled_ticks: run.settled_tick - refined.settled_tick } };
    }) };
  });
}

export function auditMultiContactNumerics() {
  const base = createImpactScenario("rear-end");
  const [shape] = base.impact.bodies;
  return [0, 0.001].map(gapDifference => {
    // Both approaches have the same closing speed. The small gap difference changes only their arrival offset.
    const bodies = [
      { ...shape, id: "west", position_m: [0, -0.35, 0], velocity_mps: [15, 0, 0] },
      { ...shape, id: "middle", position_m: [12, 0, 0], velocity_mps: [0, 0, 0] },
      { ...shape, id: "east", position_m: [24 + gapDifference, 0.35, 0], velocity_mps: [-15, 0, 0] },
    ];
    const orders = [bodies, [...bodies].reverse()];
    const runs = substeps.map(ms => orders.map(order => run({ ...base, impact: { ...base.impact, bodies: order } }, ms, origin, true)));
    const [forwardReference, reverseReference] = runs.at(-1);
    return { initial_gap_difference_m: gapDifference, sample_period_ns: base.manifest.step_ns,
      reference_substep_ms: forwardReference.substep_ms, runs: runs.map(([forward, reverse]) => ({
        substep_ms: forward.substep_ms, forward: compare(forward, forwardReference), reverse: compare(reverse, reverseReference),
        insertion_order_drift: compare(reverse, forward).drift,
      })) };
  });
}

if (import.meta.main) console.log(JSON.stringify({ isolated: auditImpactNumerics(), pileups: auditPileupNumerics(),
  multi_contact: auditMultiContactNumerics() }, null, 2));
