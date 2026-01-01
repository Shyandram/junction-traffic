import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PhysicsWorld } from "./world.js";

const PACKAGE = "@dimforge/rapier2d-deterministic-compat";
const VERSION = "0.19.3";
const STEP_S = 1 / 240;
const STEPS = 150;
const LENGTH_M = 2;
const WIDTH_M = 1;
const RESTITUTION = 0.35;
const FRICTION = 0;
const TOLERANCES = {
  velocity_mps: 1e-5,
  yaw_rate_rad_s: 1e-5,
  momentum_kg_mps: 0.01,
  impulse_ns: 0.01,
  energy_j: 0.02,
  restitution: 1e-5,
};
const INCOMING = { x_m: -4, y_m: 0, mass_kg: 1500, vx_mps: 6 };
const TARGET = { x_m: 0, y_m: 0, mass_kg: 750, vx_mps: 0 };

function runJunction(bodies) {
  const world = new PhysicsWorld({
    restitution: RESTITUTION, friction: FRICTION, substep: STEP_S,
    tyres: false, damage: false, deform: false, detach: false,
  });
  const objects = bodies.map((body, index) => world.add(String(index), {
    type: "car", x: body.x_m, y: body.y_m, vx: body.vx_mps, mass: body.mass_kg,
    length: LENGTH_M, width: WIDTH_M,
  }));
  let contactStep = null;
  const contacts = [];
  for (let step = 1; step <= STEPS; step++) {
    const { events } = world.step(STEP_S);
    if (events.length) contactStep ??= step;
    contacts.push(...events);
  }
  return {
    final: objects.map(body => ({ vx: body.vx, vy: body.vy, yawRate: body.r })),
    contactCount: contacts.length,
    contactStep,
    contact_time_s: contacts.length ? contacts[0].contact_time_ns / 1e9 : null,
    reported_normal_impulse_ns: contacts.reduce((total, event) => total + event.normal_impulse_ns, 0),
  };
}

function runRapier(rapier, bodies) {
  const world = new rapier.World({ x: 0, y: 0 });
  const queue = new rapier.EventQueue(true);
  try {
    world.timestep = STEP_S;
    const objects = bodies.map(body => {
      const object = world.createRigidBody(rapier.RigidBodyDesc.dynamic()
        .setTranslation(body.x_m, body.y_m).setLinvel(body.vx_mps, 0)
        .setCanSleep(false).setCcdEnabled(true));
      const collider = world.createCollider(rapier.ColliderDesc.cuboid(LENGTH_M / 2, WIDTH_M / 2)
        .setDensity(body.mass_kg / (LENGTH_M * WIDTH_M))
        .setFriction(FRICTION).setRestitution(RESTITUTION)
        .setActiveEvents(rapier.ActiveEvents.COLLISION_EVENTS), object);
      return { object, collider };
    });
    const [{ collider: first }, { collider: second }] = objects;
    let contactStep = null;
    let contactCount = 0;
    let normalImpulse = 0;
    for (let step = 1; step <= STEPS; step++) {
      world.step(queue);
      queue.drainCollisionEvents((_first, _second, started) => {
        if (started) {
          contactStep ??= step;
          contactCount++;
        }
      });
      // Read the impact step once. Rapier can retain manifold impulses on later steps while the pair separates.
      if (contactStep === step) {
        world.contactPair(first, second, manifold => {
          for (let i = 0; i < manifold.numContacts(); i++) normalImpulse += manifold.contactImpulse(i);
        });
      }
    }
    return {
      final: objects.map(({ object }) => {
        const { x, y } = object.linvel();
        return { vx: x, vy: y, yawRate: object.angvel() };
      }),
      contactCount,
      contactStep,
      reported_normal_impulse_ns: normalImpulse,
    };
  } finally {
    queue.free();
    world.free();
  }
}

function prepareComparison(bodies, result, expected) {
  const [incoming, target] = bodies;
  const [first, second] = result.final;
  const initialEnergy = bodies.reduce((total, body) => total + 0.5 * body.mass_kg * body.vx_mps ** 2, 0);
  const finalEnergy = bodies.reduce((total, body, index) => {
    const { vx, vy, yawRate } = result.final[index];
    const inertia = body.mass_kg * (LENGTH_M ** 2 + WIDTH_M ** 2) / 12;
    return total + 0.5 * (body.mass_kg * (vx ** 2 + vy ** 2) + inertia * yawRate ** 2);
  }, 0);
  const momentum = [
    incoming.mass_kg * first.vx + target.mass_kg * second.vx,
    incoming.mass_kg * first.vy + target.mass_kg * second.vy,
  ];
  // In this fixture the target's change in x momentum is the net normal impulse.
  const impulse = target.mass_kg * (second.vx - target.vx_mps);
  const energyLoss = initialEnergy - finalEnergy;
  const restitution = result.contactCount ? (second.vx - first.vx) / (incoming.vx_mps - target.vx_mps) : null;
  const contactWindow = result.contactStep === null ? null : [(result.contactStep - 1) * STEP_S, result.contactStep * STEP_S];
  const { velocity_mps, yaw_rate_rad_s, momentum_kg_mps, impulse_ns, energy_j } = TOLERANCES;
  const checks = {
    contact_count: result.contactCount === expected.contact_count,
    detection_step: expected.contact_time_s === null ? contactWindow === null
      : contactWindow !== null && expected.contact_time_s >= contactWindow[0] - STEP_S
        && expected.contact_time_s <= contactWindow[1] + STEP_S,
    velocities: result.final.every((body, index) => Math.abs(body.vx - expected.final_vx_mps[index]) <= velocity_mps
      && Math.abs(body.vy) <= velocity_mps && Math.abs(body.yawRate) <= yaw_rate_rad_s),
    momentum: Math.abs(momentum[0] - expected.momentum_kg_mps[0]) <= momentum_kg_mps
      && Math.abs(momentum[1]) <= momentum_kg_mps,
    normal_impulse: Math.abs(impulse - expected.normal_impulse_ns) <= impulse_ns,
    reported_impulse: Math.abs(result.reported_normal_impulse_ns - impulse) <= impulse_ns,
    kinetic_energy: Math.abs(energyLoss - expected.kinetic_energy_loss_j) <= energy_j,
    restitution: expected.restitution === null ? restitution === null
      : restitution !== null && Math.abs(restitution - expected.restitution) <= TOLERANCES.restitution,
  };
  return {
    contact_count: result.contactCount,
    first_contact_step: result.contactStep,
    contact_step_interval_s: contactWindow,
    contact_time_s: result.contact_time_s,
    final_velocity_mps: result.final.map(({ vx, vy }) => [vx, vy]),
    final_yaw_rate_rad_s: result.final.map(body => body.yawRate),
    momentum_kg_mps: momentum,
    normal_impulse_ns: impulse,
    reported_normal_impulse_ns: result.reported_normal_impulse_ns,
    kinetic_energy_loss_j: energyLoss,
    restitution,
    checks,
    pass: Object.values(checks).every(Boolean),
  };
}

function compare(rapier, name, target, collides) {
  const bodies = [INCOMING, target];
  const closingSpeed = INCOMING.vx_mps - target.vx_mps;
  const reducedMass = INCOMING.mass_kg * target.mass_kg / (INCOMING.mass_kg + target.mass_kg);
  const impulse = collides ? reducedMass * (closingSpeed + RESTITUTION * closingSpeed) : 0;
  const expected = {
    contact_count: Number(collides),
    contact_time_s: collides ? (target.x_m - INCOMING.x_m - LENGTH_M) / closingSpeed : null,
    final_vx_mps: [INCOMING.vx_mps - impulse / INCOMING.mass_kg, target.vx_mps + impulse / target.mass_kg],
    momentum_kg_mps: [INCOMING.mass_kg * INCOMING.vx_mps + target.mass_kg * target.vx_mps, 0],
    normal_impulse_ns: impulse,
    kinetic_energy_loss_j: collides ? 0.5 * reducedMass * closingSpeed ** 2 * (1 - RESTITUTION ** 2) : 0,
    restitution: collides ? RESTITUTION : null,
  };
  const junction = prepareComparison(bodies, runJunction(bodies), expected);
  const reference = prepareComparison(bodies, runRapier(rapier, bodies), expected);
  return { name, bodies, expected, junction, rapier: reference, pass: junction.pass && reference.pass };
}

async function main() {
  const [flag, path, ...extra] = process.argv.slice(2);
  if (flag !== "--rapier-module" || !path || extra.length) {
    throw new Error("Usage: node physics/rapier-comparison.mjs --rapier-module <path-to-extracted-rapier.mjs>");
  }
  const modulePath = resolve(path);
  const metadata = JSON.parse(await readFile(join(dirname(modulePath), "package.json"), "utf8"));
  if (metadata.name !== PACKAGE || metadata.version !== VERSION) {
    throw new Error(`Expected ${PACKAGE}@${VERSION}, received ${metadata.name}@${metadata.version}.`);
  }
  const moduleHash = createHash("sha256").update(await readFile(modulePath)).digest("hex");
  const { default: rapier } = await import(pathToFileURL(modulePath).href);
  await rapier.init();
  if (rapier.version() !== VERSION) throw new Error(`Unexpected Rapier runtime version: ${rapier.version()}.`);

  const cases = [
    compare(rapier, "centered-impact", TARGET, true),
    compare(rapier, "separated-control", { ...TARGET, y_m: 1.25 }, false),
  ];
  const pass = cases.every(result => result.pass);
  console.log(JSON.stringify({
    benchmark: "planar-rigid-contact",
    rapier: { name: PACKAGE, version: VERSION, module_sha256: moduleHash },
    fixture: {
      step_s: STEP_S, steps: STEPS, length_m: LENGTH_M, width_m: WIDTH_M, restitution: RESTITUTION, friction: FRICTION,
    },
    tolerances: { ...TOLERANCES, detection_interval_slack_steps: 1 },
    cases,
    pass,
  }, null, 2));
  if (!pass) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
