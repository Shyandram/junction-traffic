import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { crashPhysicsBlock } from "./crash-physics-specs.mjs";
import { tests } from "./engine-field-nhtsa-rear.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";

const [development] = tests;
const testMaterial = {
  yield_force_n: 279153.584, crush_stiffness_n_per_m: 106479.088, unloading_stiffness_n_per_m: 7114784.86,
  load_drop: { compression_m: 0.381178621, retained_force_fraction: 0.011805599 },
};

function nhtsaRearWorldScene(test, measuredAllocation = false) {
  const speed = test.speed_kph / 3.6;
  const scene = twoLaneScenario({ length_m: 200, lane_width_m: 3.5, step_ns: 5_000_000, duration_ticks: 46 });
  scene.map.lanes[1].centerline_m.forEach(point => { point[1] = 0.381; });
  scene.manifest.scenario_id = `nhtsa-${test.id}-crush-traffic`;
  Object.assign(scene.manifest.closed_loop, { diagnostic_only: true, admission: "field-replay-oracle-v1" });
  const crash = crashPhysicsBlock({ compliantContact: testMaterial, permanentContactDeformation: true });
  crash.vehicle_mass_kg = { target: test.target[0], striker: test.striker[0] };
  if (measuredAllocation) {
    // Preserve the aggregate stiffness scale while setting the two compliances in the measured crush ratio.
    const stiffnessScale = testMaterial.crush_stiffness_n_per_m * test.central_length_loss_m;
    crash.permanent_contact_face_stiffness_n_per_m = {
      striker: { front: stiffnessScale / test.central_length_loss_by_vehicle_m.striker },
      target: { rear: stiffnessScale / test.central_length_loss_by_vehicle_m.target },
    };
  }
  scene.manifest.closed_loop.crash_physics = crash;
  const arrival = (id, lane, front, entry) => ({
    id, type: "car", start_lane_id: lane, end_lane_id: lane, entry_front_s_m: front,
    desired_mps: speed, entry_speed_mps: entry, length_m: test[id][1], width_m: test[id][2],
  });
  scene.actions = Array.from({ length: scene.manifest.duration_ticks }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0
      ? { arrivals: [arrival("target", "main", 60 + test.target[1] + 0.25, 0), arrival("striker", "adjacent", 60, speed)] }
      : { accelerations: [{ agent_id: "target", acceleration_mps2: 0 }, { agent_id: "striker", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

function loadingWork(compression) {
  const { yield_force_n: yieldForce, crush_stiffness_n_per_m: crushStiffness,
    unloading_stiffness_n_per_m: unloadingStiffness, load_drop: drop } = testMaterial;
  const yieldTravel = yieldForce / unloadingStiffness;
  const elasticTravel = Math.min(compression, yieldTravel);
  const plasticTravel = Math.max(0, Math.min(compression, drop.compression_m) - yieldTravel);
  const afterDrop = Math.max(0, compression - drop.compression_m);
  const retainedForce = drop.retained_force_fraction * (yieldForce + crushStiffness * (drop.compression_m - yieldTravel));
  return unloadingStiffness * elasticTravel ** 2 / 2 +
    plasticTravel * (yieldForce + crushStiffness * plasticTravel / 2) +
    afterDrop * (retainedForce + crushStiffness * afterDrop / 2);
}

function contactLoadingEvidence(impact) {
  const { closing_speed_mps: speed, normal_impulse_ns: impulse, contact_pulse: pulse } = impact;
  const stiffness = testMaterial.unloading_stiffness_n_per_m;
  const elasticTravel = pulse.peak_compression_m - pulse.residual_compression_m;
  if (!(speed > 0 && impulse > 0 && elasticTravel > 0)) throw new Error("Expected a complete compressive pulse");
  // Full impulse is m*v + sqrt(m*k)*elasticTravel. Solve for sqrt(m).
  const elasticTerm = Math.sqrt(stiffness) * elasticTravel;
  const rootMass = 2 * impulse / (elasticTerm + Math.sqrt(elasticTerm ** 2 + 4 * speed * impulse));
  const effectiveMass = rootMass ** 2;
  const incomingEnergy = effectiveMass * speed ** 2 / 2;
  return {
    effective_normal_mass_kg: effectiveMass,
    incoming_normal_energy_j: incomingEnergy,
    loading_work_to_peak_j: loadingWork(pulse.peak_compression_m),
    work_at_load_drop_j: loadingWork(testMaterial.load_drop.compression_m),
  };
}

function nhtsaRearWorldShortening(rows, test) {
  const frames = rows.filter(row => row.type === "frame");
  const contacts = frames.flatMap(frame => frame.events.filter(event => event.type === "contact"));
  const impact = contacts.find(row => row.source === "campbell" && row.agent_ids.includes("striker") && row.agent_ids.includes("target"));
  if (!impact?.contact_pulse?.permanent_shortening_m || impact.contact_pulse.interrupted) {
    throw new Error("Expected a completed native Campbell pulse with permanent shortening");
  }
  const frame = frames.find(row => row.events.includes(impact));
  const by_vehicle = Object.fromEntries(["striker", "target"].map(id => {
    const body = frame.observation.agents.find(agent => agent.id === id);
    if (!body?.body_bounds_m) throw new Error(`Missing deformed body observation for ${id}`);
    const half = test[id][1] / 2;
    const outline = id === "striker" ? half - body.body_bounds_m.max[0] : half + body.body_bounds_m.min[0];
    const permanent = impact.contact_pulse.permanent_shortening_m[impact.agent_ids.indexOf(id)];
    const measured = test.central_length_loss_by_vehicle_m?.[id];
    return [id, { ...(measured != null && { measured_m: measured }), permanent_m: permanent,
      outline_m: outline, ...(measured != null && { permanent_minus_measured_m: permanent - measured }) }];
  }));
  return {
    case_id: test.id, partition: test === development ? "development" : "holdout", contacts: contacts.length, contact_time_ns: impact.contact_time_ns,
    closing_speed_mps: impact.closing_speed_mps, normal_impulse_ns: impact.normal_impulse_ns,
    duration_s: impact.contact_pulse.duration_s, peak_compression_m: impact.contact_pulse.peak_compression_m,
    residual_compression_m: impact.contact_pulse.residual_compression_m, loading: contactLoadingEvidence(impact),
    measured_residual_compression_m: test.central_length_loss_m, by_vehicle,
  };
}

export function nhtsa8550WorldScene(measuredAllocation = false) {
  return nhtsaRearWorldScene(development, measuredAllocation);
}

export function nhtsa8550WorldShortening(rows) {
  return nhtsaRearWorldShortening(rows, development);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const measuredAllocation = args.length === 1 && args[0] === "--measured-allocation";
  let selected;
  if (args.length === 0 || measuredAllocation) selected = development;
  if (args.length === 2 && args[0] === "--case") selected = tests.find(({ id }) => String(id) === args[1]);
  if (!selected || !process.env.JUNCTION_CORE_CLI) {
    throw new Error("Set JUNCTION_CORE_CLI and run research/g8-nhtsa-crush-world.mjs [--measured-allocation | --case 8550|8551|8552]");
  }
  const scene = nhtsaRearWorldScene(selected, measuredAllocation);
  const root = await mkdtemp(join(tmpdir(), "junction-nhtsa-crush-"));
  try {
    const directory = join(root, "case");
    await writeCorridorPackage(scene, directory);
    const output = execFileSync(process.env.JUNCTION_CORE_CLI, [directory, "--actions", join(directory, "actions.jsonl")],
      { encoding: "utf8", maxBuffer: 32 << 20 });
    const result = nhtsaRearWorldShortening(output.trim().split("\n").map(line => JSON.parse(line)), selected);
    const faceStiffness = scene.manifest.closed_loop.crash_physics.permanent_contact_face_stiffness_n_per_m;
    console.log(JSON.stringify({ mode: faceStiffness ? "measured allocation" : "default allocation",
      ...(faceStiffness && { face_stiffness_n_per_m: faceStiffness }), ...result }, null, 2));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
