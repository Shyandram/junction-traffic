// keep-clear-run.mjs <root> <seed> <label> <secs> [--rules <json>] [--settings <json>] [--arm <name>] [--detail]
// One junction run for the G20 keep-clear regression (studio/README.md, 「斑馬線淨空與行人等候」量測): first lock
// (a 300 s stretch without a completion), completions, pedestrian contacts split by vehicle motion, vehicle-seconds at
// rest on a crosswalk of their route, pedestrian-seconds outside the marked crossing, and the roots of the lock (end
// of the wait chain from vehicles in the box). Prints one JSON line. With --rules (passed as settings.rules) the line
// also carries director_violations (events) and simultaneous_go_steps (summed from metrics().directors).
// G26 (plan Task 2): --settings is merged after the label's settings; --arm becomes the constructor option lateralArm;
// --detail adds contacts { vehicle, crossEntry } (contact events other than pedestrian ones, and those between agents
// whose routes start on different lanes) and r1 (spec §5.4 R1: at the lock-detection step, every pair A, B with
// A.waitFor === B.id and B.waitReason === "police", with g_old, the least rectGap of B's rectangle to A's centre body
// sampled every 0.5 m from A.s to the end of A's current movement piece (probeClear geometry: offsetPose(s, A.d),
// tangent yaw, no pad), and g_kin, the least rectGap of B's rectangle to A's kinematic sweep to the same end (the root's
// kinematics.js probeSweep: sweepAhead at v_lo and v_hi, union; Task 11), null unless the root has kinematics.js and the
// world runs with settings.kinematics "rear-axle"), and, with the flag on, kinematics (kinematicsReport()). With env
// KC_WALL_LOG=<file>, one
// {"label","seed","wall_s"} line is appended to that file (never to stdout). Without the new options stdout is as before.
import { appendFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load, rectGap } from "./common.mjs";

const SETTINGS = {
  default: {},
  user: { pedestrianScale: 3, motorcycleShare: 0.15, heavyShare: 0.04 },
  heavy15: { heavyShare: 0.15 },
  heavy30: { heavyShare: 0.3 },
};

// The positional arguments and the options (anywhere after them; each option is taken out before the positionals are read).
export function parseArgs(argv) {
  const args = [...argv];
  const take = name => {
    const at = args.indexOf(name);
    return at >= 0 ? args.splice(at, 2)[1] : undefined;
  };
  const rulesText = take("--rules"), settingsText = take("--settings"), arm = take("--arm");
  const detailAt = args.indexOf("--detail");
  if (detailAt >= 0) args.splice(detailAt, 1);
  const [root, seedS, label, secsS] = args;
  const out = { root, seed: +seedS, label, seconds: +secsS, settings: settingsText === undefined ? {} : JSON.parse(settingsText),
    arm: arm ?? null, detail: detailAt >= 0 };
  if (rulesText !== undefined) out.rules = JSON.parse(rulesText); // only when given (the gate B runs)
  return out;
}

// The end of the movement piece A is on (or, short of the junction, of the next movement piece on its route); the
// route's end when there is none.
function movementEnd(agent) {
  const path = agent.route.path;
  const here = path.pieceAt(agent.s);
  if (here.kind === "movement") return here.s1;
  const next = path.pieces.find(piece => piece.kind === "movement" && piece.s1 > agent.s);
  return next ? next.s1 : path.length;
}

// g_old (spec §5.4 R1): B's rectangle against A's centre body along A's path, d fixed, tangent yaw, no pad.
function gapOld(a, b) {
  const path = a.route.path, end = movementEnd(a);
  const box = { x: b.x, y: b.y, yaw: b.yaw, length: b.length, width: b.width };
  let best = Infinity;
  for (let step = 0; a.s + step <= end + 1e-9; step += 0.5) {
    const pose = path.offsetPose(a.s + step, a.d);
    best = Math.min(best, rectGap({ x: pose.x, y: pose.y, yaw: pose.yaw, length: a.length, width: a.width }, box));
  }
  return Number.isFinite(best) ? best : null;
}

// g_kin (spec §5.4 R1, plan Task 11): B's rectangle against A's kinematic sweep from its current state to the same end,
// s_r progress end − A.s (the union at v_lo and v_hi of the root's probeSweep).
function gapKin(world, kinematics, a, b) {
  const box = { x: b.x, y: b.y, yaw: b.yaw, length: b.length, width: b.width };
  let best = Infinity;
  for (const rect of kinematics.probeSweep(world, a, Math.max(0, movementEnd(a) - a.s))) best = Math.min(best, rectGap(rect, box));
  return Number.isFinite(best) ? best : null;
}

// The R1 pairs at this step: every A (a moving road user) with A.waitFor === B.id and B.waitReason === "police".
// `kinematics` is the root's kinematics.js module, or null.
export function r1Pairs(world, kinematics = null) {
  const pairs = [];
  for (const a of world.agents.values()) {
    const b = a.static || !a.route ? null : world.agents.get(a.waitFor);
    if (!b || b.waitReason !== "police") continue;
    pairs.push({ a: a.id, b: b.id, aType: a.type, bType: b.type, g_old: gapOld(a, b),
      g_kin: kinematics && world.rearAxle ? gapKin(world, kinematics, a, b) : null });
  }
  return pairs;
}

async function main() {
  const started = process.hrtime.bigint();
  const { root, seed, label, seconds, rules = null, settings, arm, detail } = parseArgs(process.argv.slice(2));
  if (!root || !SETTINGS[label] || !(seconds > 0)) {
    console.error("usage: keep-clear-run.mjs <root> <seed> <default|user|heavy15|heavy30> <secs> [--rules <json>] [--settings <json>] [--arm <name>] [--detail]");
    process.exit(2);
  }
  const { SandboxWorld, settingsFor, junction } = await load(root);
  const kinPath = resolve(root, "studio/sandbox/kinematics.js");
  const kinematics = detail && existsSync(kinPath) ? await import(pathToFileURL(kinPath).href) : null;
  // Gate B measures police, which is built but not released (Task 12 ruling): --rules runs opt in with allowPolice.
  const world = new SandboxWorld(junction, settingsFor(junction, { seed, maxFrames: 0, ...SETTINGS[label], ...settings, ...(rules ? { rules } : {}) }),
    { ...(rules ? { allowPolice: true } : {}), ...(arm ? { lateralArm: arm } : {}) });
  let last = -1, since = 0, lock = null, violations = 0;
  const roots = {};
  const hits = { moving: 0, standing: 0 };
  const inv = { onCrosswalk: 0, offCrossing: 0 };
  const contacts = { vehicle: 0, crossEntry: 0 };
  const r1 = [];
  while (world.time < seconds) {
    const { events } = world.step({ observe: false });
    for (const e of events) {
      if (e.type === "director_violation") violations++;
      if (e.type === "contact" && e.kind === "pedestrian") {
        const v = world.agents.get(e.agent_ids.find(id => !id.startsWith("ped")));
        hits[v && Math.abs(v.v) > 0.3 ? "moving" : "standing"]++;
      }
      if (detail && e.type === "contact" && e.kind !== "pedestrian") {
        contacts.vehicle++;
        const lanes = e.agent_ids.map(id => world.agents.get(id)?.route?.path.pieces[0].lane?.id);
        if (lanes.every(id => id !== undefined) && lanes[0] !== lanes[1]) contacts.crossEntry++;
      }
    }
    if (world.tick % 20 === 0) {
      // Sampled each second: vehicles at rest (> 3 s) with their body on a crosswalk of their route;
      // pedestrians more than 1.5 m outside the marked crossing.
      for (const a of world.agents.values()) {
        if (a.static || !a.route || a.v > 0.1 || a.stoppedFor < 3) continue;
        if (a.route.crossings.some(c => a.s + a.length / 2 > c.s0 && a.s - a.length / 2 < c.s1)) inv.onCrosswalk++;
      }
      for (const p of world.pedestrians.values()) if (p.walk && Math.abs(p.offset) > (p.walk.crossing.width_m ?? 3) / 2 + 1.5 + 1e-6) inv.offCrossing++;
    }
    if (world.tick % 100) continue;
    if (world.stats.completed !== last) { last = world.stats.completed; since = world.time; }
    if (lock === null && world.time - since >= 300) {
      lock = since;
      for (const a of world.agents.values()) {
        if (Math.abs(a.x) > 20 || Math.abs(a.y) > 20) continue;
        let cur = a; const seen = new Set();
        while (cur && !seen.has(cur.id)) { seen.add(cur.id); const next = world.agents.get(cur.waitFor); if (!next) break; cur = next; }
        const ped = world.pedestrians.get(cur.waitFor);
        const key = `${cur.waitReason ?? "none"}${ped ? (ped.blockedBy ? ":ped-blocked" + (ped.blockedBy === cur.id ? "-by-root" : "") : ped.detourDir ? ":ped-detour" : ":ped-free") : seen.size > 1 && world.agents.get(cur.waitFor) ? ":cycle" : ""}`;
        roots[key] = (roots[key] ?? 0) + 1;
      }
      if (detail) r1.push(...r1Pairs(world, kinematics));
    }
  }
  const row = { label, seed, lock, done: world.stats.completed, ...hits, ...inv, roots };
  if (rules) {
    // metrics().directors: a list or a map of per-director entries, each with simultaneous_go_steps (spec §8). null unless
    // there is an entry and every entry carries it, so a hard gate never passes vacuously.
    const d = world.metrics().directors ?? {};
    const list = Array.isArray(d) ? d : Object.values(d);
    const counts = list.map(entry => entry?.simultaneous_go_steps);
    const simultaneous = counts.length && counts.every(Number.isFinite) ? counts.reduce((sum, n) => sum + n, 0) : null;
    Object.assign(row, { director_violations: violations, simultaneous_go_steps: simultaneous });
  }
  if (detail) Object.assign(row, { contacts, r1 });
  // G26 Task 11: the flag-on diagnostics (kinematicsReport()) of the run, only with --detail and the flag on.
  if (detail && world.rearAxle) row.kinematics = world.kinematicsReport();
  console.log(JSON.stringify(row));
  if (process.env.KC_WALL_LOG) {
    appendFileSync(process.env.KC_WALL_LOG, JSON.stringify({ label, seed, wall_s: Number(process.hrtime.bigint() - started) / 1e9 }) + "\n");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
