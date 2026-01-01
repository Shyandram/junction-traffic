// Q12 evidence (spec rev 5.6, section 14; MZ-4 round 2): the round-8 C1 scenes on the engine lookahead. Prints a markdown report: the round-8 brake plan's contact
// step, which family-A plans verify (P-then-P "free", the yielding orders), and the brake/brake stand-off: when both cars are at rest, which wait-for edges form a cycle
// (physical obstruction; tier-3 potential contact) and when the cycle has held for W_s steps at rest; and what the prototype arbiter does in the real run.
// No behaviour change: Q12 is the user's decision. Usage: node research/corridor-merge-q12-evidence.mjs
import { tier1 } from "./corridor-merge-arbiter.mjs";
import { corpusScenes } from "./corridor-merge-corpus.mjs";
import { oracleMembers, playMember } from "./corridor-merge-oracle.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { W_S, cloneWorld, lookahead, obstructionEdges, playPlan, regionProblems, runArbiter, sceneOf, tier3Plan, waitForCycles } from "./corridor-merge-lookahead.mjs";

const all = corpusScenes({ tier: "full", raw: true });
const ids = ["grid:exclusive H=12 off=0.1 bf=22@1.5", ...corpusScenes({ tier: "core", families: ["r8-c1"], raw: true }).map(row => row.id)];
const lines = ["| scene | brake plan (c-ramp Y_B behind b-feeder) | verified plans | brake/brake: both at rest from | cycle (edge types) | proven at rest W_s | real run (prototype) |", "|---|---|---|---|---|---|---|"];
for (const id of ids) {
  const row = all.find(entry => entry.id === id);
  let live = null;
  playPlan(row, new Map(), { steps: 1, onStep: (step, state) => { live = { ...state, world: cloneWorld(state.world, sceneOf(row).json).world }; } });
  const verify = new Map([["out", new Set(["b-feeder", "c-ramp"])]]);
  let brake = "-";
  const verified = [];
  let bb = null;
  for (const member of oracleMembers(row, "A")) {
    const result = lookahead({ row, live, planControls: member.controls, verify, mode: "plan", heldRest: "off" });
    if (member.label === "b-feeder>c-ramp c-ramp:brake/b-feeder") brake = `${result.verdict} (${result.reason} at clone step ${result.at}; full play ${playMember(row, member).contactAt})`;
    if (result.verdict === "verified") verified.push(member.label);
    if (member.label === "stand-off b-feeder:brake c-ramp:brake") bb = member;
  }
  // brake/brake: play it and build the wait-for graph each step (obstruction edges; potential-contact edges of tier 3's B rows on the step's problem)
  let restFrom = null, cycleAt = null, provenAt = null, types = new Set();
  const rest = new Map();
  playPlan(row, bb.controls, { steps: 120, onStep: (step, state) => {
    for (const agent of state.previous) rest.set(agent.id, Math.hypot(...agent.velocity_mps) <= 1e-6 ? (rest.get(agent.id) ?? 0) + 1 : 0);
    if (restFrom === null && ["b-feeder", "c-ramp"].every(name => (rest.get(name) ?? 0) >= 1)) restFrom = step;
    const edges = [...obstructionEdges(row, state.previous)];
    for (const problem of regionProblems(row, state.previous)) {
      const first = tier1(problem);
      if (first.status === "none") edges.push(...tier3Plan(problem, first, row, { agents: state.previous }).edges);
    }
    const found = waitForCycles(edges).find(cycle => cycle.includes("b-feeder") && cycle.includes("c-ramp"));
    if (found && cycleAt === null) { cycleAt = step; types = new Set(edges.map(([, , type]) => type)); }
    if (found && provenAt === null && ["b-feeder", "c-ramp"].every(name => (rest.get(name) ?? 0) >= W_S)) provenAt = step;
  } });
  const run = runArbiter(row);
  const tiers = run.decisions.reduce((counts, entry) => ({ ...counts, [entry.tier]: (counts[entry.tier] ?? 0) + 1 }), {});
  lines.push(`| ${id} | ${brake} | ${verified.join("; ")} | ${restFrom ?? "never"} | ${cycleAt === null ? "none" : `from step ${cycleAt} (${[...types].join(", ")})`} | ${provenAt ?? "-"} | ${run.ended}, tiers ${JSON.stringify(tiers)}, stand-offs ${run.standoffs.length} |`);
}
console.log(lines.join("\n"));

// K1 A5 (rev 5.7, section 14: before Q12 closes): the 7 platoon scenes that A5 requires to complete (realised only by F), in every order (3! = 6)
const k1 = corpusScenes({ tier: "full" }).filter(row => row.realised?.completes === "F");
const permutations = list => list.length <= 1 ? [list] : list.flatMap((item, index) => permutations([...list.slice(0, index), ...list.slice(index + 1)]).map(rest => [item, ...rest]));
const k1Lines = ["", "| K1 scene | orders | completes (every body despawned, no vehicle_contact) | vehicle_contact (step/tick follower->leader onset) | first overlapping footprint (pair) | unreported overlaps | despawned | real-run tiers | stand-off episodes |",
  "|---|---|---|---|---|---|---|---|---|"];
const contactsOf = run => run.frames.flatMap((key, step) => JSON.parse(key)[0].map(text => JSON.parse(text)).filter(event => event.type === "vehicle_contact")
  .map(event => `${step}/${event.tick} ${event.follower_id}->${event.leader_id} ${event.onset}`));
for (const row of k1) {
  const outcomes = [];
  for (const order of permutations(row.vehicles.map((_, index) => index))) {
    const run = runArbiter(row, { order });
    const despawned = new Set();
    let overlap = null;
    run.frames.forEach((key, step) => {
      const [events, agents] = JSON.parse(key);
      for (const event of events.map(text => JSON.parse(text))) if (event.type === "despawn") despawned.add(event.agent_id);
      for (let a = 0; a < agents.length && !overlap; a++) for (let b = a + 1; b < agents.length && !overlap; b++)
        if (footprintsOverlap(footprint(agents[a]), footprint(agents[b]))) overlap = `${step} (${agents[a].id}/${agents[b].id})`;
    });
    const tiers = run.decisions.reduce((counts, entry) => ({ ...counts, [entry.tier]: (counts[entry.tier] ?? 0) + 1 }), {});
    const completes = run.ended !== "contact" && row.vehicles.every(([id]) => despawned.has(id));
    outcomes.push(JSON.stringify([completes, contactsOf(run).join("; ") || "no", overlap ?? "none", run.unreported.length, [...despawned].sort().join(", "), tiers,
      run.standoffs.map(entry => `${entry.ids.join("/")} from ${entry.since}`).join("; ") || "0"]));
  }
  const distinct = [...new Set(outcomes)];
  for (const text of distinct) {
    const [completes, contact, overlap, unreported, despawned, tiers, standoffs] = JSON.parse(text);
    k1Lines.push(`| ${row.id} | ${outcomes.filter(entry => entry === text).length} of 6 | ${completes ? "yes" : "**no**"} | ${contact} | ${overlap} | ${unreported} | ${despawned || "none"} | ${JSON.stringify(tiers)} | ${standoffs} |`);
  }
}
console.log(k1Lines.join("\n"));

// The historical completing witnesses (platoon774 rows whose fixer-scan witness completed: basis "witness", completes true), listed order: does the prototype complete them?
if (process.argv.includes("--witnesses")) {
  const witnesses = corpusScenes({ tier: "full" }).filter(row => row.family === "platoon774" && row.basis === "witness" && row.completes === true);
  const failures = [];
  for (const row of witnesses) {
    const run = runArbiter(row);
    const despawned = new Set(run.frames.flatMap(key => JSON.parse(key)[0].map(text => JSON.parse(text)).filter(event => event.type === "despawn").map(event => event.agent_id)));
    const completes = run.ended !== "contact" && row.vehicles.every(([id]) => despawned.has(id));
    if (!completes || run.unreported.length) failures.push(`| ${row.id} | ${completes ? "yes" : "**no**"} | ${contactsOf(run).join("; ") || "no"} | ${run.unreported.length} | ${[...despawned].sort().join(", ") || "none"} | ${run.standoffs.map(entry => `${entry.ids.join("/")} from ${entry.since}`).join("; ") || "0"} |`);
  }
  console.log(["", `Historical completing witnesses (platoon774, listed order): ${witnesses.length - failures.length} of ${witnesses.length} complete with no unreported overlap.`,
    ...(failures.length ? ["", "| witness scene | completes | vehicle_contact (step/tick follower->leader onset) | unreported overlaps | despawned | stand-off episodes |", "|---|---|---|---|---|---|", ...failures] : [])].join("\n"));
}
