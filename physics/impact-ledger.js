import { kinetic } from "./rigid.js";

const empty = () => ({ mass_kg: 0, kinetic_j: 0, momentum_kg_mps: [0, 0], angular_momentum_kg_m2_s: 0 });

function measure(bodies, [x, y]) {
  const value = empty();
  for (const body of bodies) {
    if (!body.invMass) continue;
    const mass = 1 / body.invMass;
    const px = mass * body.vx, py = mass * body.vy;
    value.mass_kg += mass;
    value.kinetic_j += kinetic(body);
    value.momentum_kg_mps[0] += px;
    value.momentum_kg_mps[1] += py;
    value.angular_momentum_kg_m2_s += (body.invInertia ? body.r / body.invInertia : 0) + (body.x - x) * py - (body.y - y) * px;
  }
  return value;
}

function addDifference(target, after, before) {
  target.mass_kg += after.mass_kg - before.mass_kg;
  target.kinetic_j += after.kinetic_j - before.kinetic_j;
  target.momentum_kg_mps[0] += after.momentum_kg_mps[0] - before.momentum_kg_mps[0];
  target.momentum_kg_mps[1] += after.momentum_kg_mps[1] - before.momentum_kg_mps[1];
  target.angular_momentum_kg_m2_s += after.angular_momentum_kg_m2_s - before.angular_momentum_kg_m2_s;
}

function dissipated(rows) {
  return rows.reduce((sum, event) => sum + event.dissipated_energy_j, 0);
}

export function createImpactLedger(bodies) {
  const reference = [...bodies.values()].find(body => !body.static);
  const origin = reference ? [reference.x, reference.y] : [0, 0];
  const before = measure(bodies.values(), origin);
  const exchanges = { tire_and_powertrain: empty(), loose_ground: empty(), detachment: empty(),
    penetration_correction: empty(), fixed_contact: empty() };

  return {
    origin,
    nativeExchange(kind, [mass, energy, px, py, angular]) {
      const name = ["tire_and_powertrain", "loose_ground", "detachment", "pedestrian_motion"][kind];
      const exchange = exchanges[name] ??= empty();
      exchange.mass_kg += mass;
      exchange.kinetic_j += energy;
      exchange.momentum_kg_mps[0] += px;
      exchange.momentum_kg_mps[1] += py;
      exchange.angular_momentum_kg_m2_s += angular;
    },
    measure: selected => measure(selected, origin),
    record(kind, prior, selected) {
      addDifference(exchanges[kind], measure(selected, origin), prior);
    },
    penetrationCorrection(a, b, motion) {
      const [ax, ay, nextAX, nextAY, bx, by, nextBX, nextBY, avx, avy, ar, bvx, bvy, br,
        invMassA = a.invMass, invInertiaA = a.invInertia, invMassB = b.invMass, invInertiaB = b.invInertia] = motion;
      const first = { invMass: invMassA, invInertia: invInertiaA, x: ax, y: ay, vx: avx, vy: avy, r: ar };
      const second = { invMass: invMassB, invInertia: invInertiaB, x: bx, y: by, vx: bvx, vy: bvy, r: br };
      const prior = measure([first, second], origin);
      first.x = nextAX; first.y = nextAY;
      second.x = nextBX; second.y = nextBY;
      addDifference(exchanges.penetration_correction, measure([first, second], origin), prior);
    },
    fixedContact(a, b, point, [nx, ny], { jn, jt }) {
      if (Boolean(a.invMass) === Boolean(b.invMass) || !(jn > 0)) return;
      const sign = a.invMass ? -1 : 1;
      const x = sign * (jn * nx - jt * ny), y = sign * (jn * ny + jt * nx);
      const exchange = exchanges.fixed_contact;
      exchange.momentum_kg_mps[0] += x;
      exchange.momentum_kg_mps[1] += y;
      exchange.angular_momentum_kg_m2_s += (point[0] - origin[0]) * y - (point[1] - origin[1]) * x;
    },
    finish(impacts, sustained) {
      const after = measure(bodies.values(), origin);
      const impactLoss = dissipated(impacts), sustainedLoss = dissipated(sustained);
      const crushAllocated = [...impacts, ...sustained].reduce((total, event) => total +
        (event.damage ?? []).reduce((sum, damage) => sum + (damage?.energy_j ?? 0), 0), 0);
      const residual = empty();
      addDifference(residual, after, before);
      for (const [name, exchange] of Object.entries(exchanges)) {
        // Detachment is internal. Its momentum and mass changes are left visible in the residual.
        if (name === "detachment") residual.kinetic_j -= exchange.kinetic_j;
        else addDifference(residual, empty(), exchange);
      }
      residual.kinetic_j += impactLoss + sustainedLoss;
      return { origin_xy_m: origin, before, after, exchanges, impact_loss_j: impactLoss,
        sustained_loss_j: sustainedLoss, crush_energy_allocated_j: crushAllocated,
        contact_loss_not_allocated_j: impactLoss + sustainedLoss - crushAllocated, residual };
    },
  };
}

export function summarizeImpactLedger(rows) {
  const summary = { frames: rows.length, initial_kinetic_j: rows[0]?.before.kinetic_j ?? 0,
    final_kinetic_j: rows.at(-1)?.after.kinetic_j ?? 0, tire_and_powertrain_work_j: 0, loose_ground_work_j: 0,
    detachment_work_j: 0, impact_loss_j: 0, sustained_loss_j: 0, crush_energy_allocated_j: 0,
    peak_energy_residual_j: 0, peak_linear_momentum_residual_kg_mps: 0, peak_angular_momentum_residual_kg_m2_s: 0,
    peak_mass_residual_kg: 0 };
  for (const row of rows) {
    summary.tire_and_powertrain_work_j += row.exchanges.tire_and_powertrain.kinetic_j;
    summary.loose_ground_work_j += row.exchanges.loose_ground.kinetic_j;
    summary.detachment_work_j += row.exchanges.detachment.kinetic_j;
    summary.impact_loss_j += row.impact_loss_j;
    summary.sustained_loss_j += row.sustained_loss_j;
    summary.crush_energy_allocated_j += row.crush_energy_allocated_j;
    summary.peak_energy_residual_j = Math.max(summary.peak_energy_residual_j, Math.abs(row.residual.kinetic_j));
    summary.peak_linear_momentum_residual_kg_mps = Math.max(summary.peak_linear_momentum_residual_kg_mps,
      Math.hypot(...row.residual.momentum_kg_mps));
    summary.peak_angular_momentum_residual_kg_m2_s = Math.max(summary.peak_angular_momentum_residual_kg_m2_s,
      Math.abs(row.residual.angular_momentum_kg_m2_s));
    summary.peak_mass_residual_kg = Math.max(summary.peak_mass_residual_kg, Math.abs(row.residual.mass_kg));
  }
  return summary;
}
