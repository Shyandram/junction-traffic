// golden.mjs <root> [--settings <json>] [--legacy pre-g27|off]
// Digests that pin the sandbox without traffic directors (G19 plan, Global Constraints): for junction, narrow,
// obstacle and crash, settingsFor(scene, { seed: 7 }) run 120 s with every frame recorded (default maxFrames),
// sha256 of toJsonl() and of JSON.stringify(metrics()). junction-flagger is the junction with trafficControl
// "flagger": the junction has no obstruction, so it must equal junction. Prints fixtures/director-golden.json.
// --settings <json> (goldenOf's `extra`) is merged into every case's settings before the case's own keys; G26 Task 10
// pins the flag-on set with '{"kinematics":"rear-axle"}' in fixtures-rear-axle/director-golden.json.
// --legacy <value> (G27 1b) sets settings.behaviourLegacy in every case: "pre-g27" prints the BASE pins, "off" the "g27-1b"
// block. Without it the engine follows JUNCTION_BEHAVIOUR_LEGACY (unset: "off"); a tree before 1b ignores the key.
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./common.mjs";

const SECONDS = 120;
const CASES = [["junction", "junction", {}], ["narrow", "narrow", {}], ["obstacle", "obstacle", {}], ["crash", "crash", {}],
  ["junction-flagger", "junction", { trafficControl: "flagger" }]];
const sha256 = text => createHash("sha256").update(text).digest("hex");

export async function goldenOf(root, extra = {}) {
  const { SandboxWorld, SCENARIOS, settingsFor } = await load(root);
  const out = {};
  for (const [id, sceneId, caseExtra] of CASES) {
    const scene = SCENARIOS.find(item => item.id === sceneId);
    const world = new SandboxWorld(scene, settingsFor(scene, { seed: 7, ...extra, ...caseExtra }));
    while (world.time < SECONDS - 1e-9) world.step();
    out[id] = { jsonl_sha256: sha256(world.toJsonl()), metrics_sha256: sha256(JSON.stringify(world.metrics())) };
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2), at = argv.indexOf("--settings");
  const extra = at >= 0 ? JSON.parse(argv.splice(at, 2)[1]) : {};
  const legacyAt = argv.indexOf("--legacy");
  if (legacyAt >= 0) extra.behaviourLegacy = argv.splice(legacyAt, 2)[1];
  const root = argv[0];
  if (!root || (legacyAt >= 0 && !["pre-g27", "off"].includes(extra.behaviourLegacy))) {
    console.error("usage: golden.mjs <root> [--settings <json>] [--legacy pre-g27|off]");
    process.exit(2);
  }
  console.log(JSON.stringify(await goldenOf(root, extra), null, 2));
}
