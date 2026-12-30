// Where two lanes of one road go on as one (importer setting laneDropTurns, on in Taiwan and Great Britain): one by one in turn while both
// queue, otherwise the give-way alone. A made road of two lanes, then one; a "queue" is made by everyone crawling.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { selectSite } from "../research/site-selection.mjs";
import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "../research/site-scenario.mjs";
import { expandSignalCycles } from "../research/signal-timeline.mjs";

const LAT = 25, LON = 121, M = 111_195; // Taiwan: driving on the right, lane 0 inside
const skip = process.env.JUNCTION_CORE_CLI ? false : "no junction_core_cli";
// light: the single lane runs to a signal that far beyond the drop, and on
const road = light => {
  const elements = [-90, 0, ...(light ? [light] : []), 90].map((y, i) => ({ type: "node", id: i + 1, lat: LAT + y / M, lon: LON,
    ...(y === light && { tags: { highway: "traffic_signals" } }) }));
  ["2", "1", ...(light ? ["1"] : [])].forEach((lanes, i) => elements.push({ type: "way", id: 10 + i, nodes: [i + 1, i + 2],
    tags: { highway: "primary", name: "made road", oneway: "yes", lanes } }));
  return new TextEncoder().encode(JSON.stringify({ version: 0.6, elements }));
};
const plan = ({ light, ...settings }) => planSiteScenario(road(light), selectSite(`${LAT},${LON}`, 120).area,
  { trafficProfile: "mixed", demand: "quiet", ...settings });
const INSIDE = "osm:10:0:0:forward:0", OUTSIDE = "osm:10:0:0:forward:1", ON = "osm:11:0:0:forward:0";

// counts: cars from each lane, one every `every` s, at `mps`; stop: (frame, ids that passed) -> vehicle_failures. Who reached
// the single lane, in order, and when.
const BEYOND = "osm:12:0:0:forward:0"; // past the made light
async function run(settings, counts, { mps = 0.8, every = 8, seconds = 600, long = {}, fail } = {}) {
  const scenario = createApproximateSiteScenario(plan(settings), { seed: 1, durationSeconds: seconds });
  const [model] = scenario.arrivals;
  const arrivals = [INSIDE, OUTSIDE].flatMap((lane, side) => Array.from({ length: counts[side] }, (_, i) => ({ ...model,
    id: `${side ? "out" : "in"}-${i + 1}`, type: "car", tick: 1 + i * every * 10, start_lane_id: lane,
    end_lane_id: settings.light ? BEYOND : ON, route_lane_ids: [lane, ON, ...(settings.light ? [BEYOND] : [])],
    desired_mps: mps, entry_speed_mps: mps }))).sort((a, b) => a.tick - b.tick);
  const directory = await mkdtemp(join(tmpdir(), "junction-turns-"));
  try {
    // the made light is green one third of a minute in each minute, so that its queue comes back over the drop
    const signalCycles = settings.light && { ...scenario.signalCycles,
      groups: scenario.signalCycles.groups.map(group => ({ ...group, cycle_ticks: 600, green_from_tick: 0, green_until_tick: 200 })) };
    const path = await writeCorridorPackage({ ...scenario, arrivals,
      ...(signalCycles && { signalCycles, signalIntervals: expandSignalCycles(signalCycles, seconds * 10) }) }, join(directory, "package"));
    const child = spawn(process.env.JUNCTION_CORE_CLI, [dirname(path), ...(fail ? ["--stdin-actions"] : [])], { stdio: ["pipe", "pipe", "pipe"] });
    let text = "", error = "";
    child.stdout.on("data", data => { text += data; });
    child.stderr.on("data", data => { error = `${error}${data}`.slice(-400); });
    child.stdin.on("error", () => {});
    child.stdin.end(fail ? Array.from({ length: seconds * 10 }, (_, i) => `${JSON.stringify({ target_tick: i + 1, ...fail(i + 1) })}\n`).join("") : "");
    const code = await new Promise(done => child.on("close", done));
    // with actions fed in, the core asks for one more tick after the last it is given
    if (!(fail && /Missing boundary action/.test(error))) assert.equal(code, 0, error);
    const passed = new Map(), contacts = [];
    let red = 0;
    for (const line of text.split("\n")) {
      if (!line.includes('"type":"frame"')) continue;
      const { observation, events } = JSON.parse(line);
      contacts.push(...(events ?? []).filter(event => event.type === "contact"));
      red += observation.agents.filter(agent => agent.wait_reason === "signal").length;
      for (const agent of observation.agents) if (agent.lane_id === ON && !passed.has(agent.id)) passed.set(agent.id, observation.tick);
    }
    return { order: [...passed.keys()], at: Object.fromEntries(passed), contacts: contacts.length, red };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
const sides = order => order.map(id => id.startsWith("in") ? "i" : "o").join("");

test("the give-way of a lane drop is marked; laneDropTurns: false is for comparison", () => {
  const rules = settings => plan(settings).map.yield_rules;
  assert.equal(rules({}).length, 1);
  assert.equal(rules({})[0].lane_drop_turns, true);
  assert.equal(rules({ laneDropTurns: false })[0].lane_drop_turns, undefined);
  assert.match(rules({})[0].movement_id, new RegExp(`${OUTSIDE}>`)); // the outside lane gives way (art. 98: no lane goes straight)
});

test("two queued lanes go one by one", { skip }, async () => {
  const off = await run({ laneDropTurns: false }, [10, 10]), on = await run({ laneDropTurns: true }, [10, 10]);
  assert.equal(on.order.length, 20, sides(on.order));
  assert.equal(on.contacts, 0);
  assert.match(sides(off.order), /i{5}/, "without it the lane that goes on keeps the road");
  // once both queue no lane has two in a row, until one of them is empty
  const mixed = sides(on.order).slice(4, 16);
  assert.doesNotMatch(mixed, /ii|oo/, sides(on.order));
});

test("one queued lane does not wait for an empty one", { skip }, async () => {
  for (const counts of [[0, 8], [8, 0]]) {
    const off = await run({ laneDropTurns: false }, counts), on = await run({ laneDropTurns: true }, counts);
    assert.equal(on.order.length, 8);
    assert.deepEqual(on.at, off.at);
  }
});

test("a front that cannot go loses its turn, and nobody is locked in", { skip }, async () => {
  const on = await run({ laneDropTurns: true }, [10, 10]);
  // the third of the outside lane breaks down just before it would pass
  const broken = "out-3", from = on.at[broken] - 200; // some 16 m short, so short of the merge too
  const failed = await run({ laneDropTurns: true }, [10, 10], { fail: tick => tick === from ? { vehicle_failures: [{ agent_id: broken, max_speed_mps: 0 }] } : {} });
  assert.equal(failed.order.filter(id => id.startsWith("in")).length, 10, sides(failed.order));
  assert.equal(failed.order.includes(broken), false);
});

test("a full exit holds both lanes, and both go again once it clears", { skip }, async () => {
  const on = await run({ laneDropTurns: true }, [10, 10]);
  // the second through breaks down on the single lane beyond, and is repaired two minutes later
  const broken = on.order[1], stop = on.at[broken] + 20, repair = stop + 1200;
  const held = await run({ laneDropTurns: true }, [10, 10], { seconds: 900, fail: tick =>
    tick === stop ? { vehicle_failures: [{ agent_id: broken, max_speed_mps: 0 }] } : tick === repair ? { vehicle_repairs: [{ agent_id: broken }] } : {} });
  assert.equal(held.order.length, 20, sides(held.order));
  assert.equal(held.contacts, 0);
});

test("a red light ahead: the queue reaches the drop, both lanes wait and then take turns", { skip }, async () => {
  const on = await run({ laneDropTurns: true, light: 25 }, [12, 12], { mps: 8, every: 3, seconds: 900 });
  assert.equal(on.order.length, 24, sides(on.order));
  assert.equal(on.contacts, 0);
  assert.ok(on.red > 0, "the light held somebody");
  // the light is red from tick 230 to 600: those who reach the lane beyond the drop after that stood in the queue over it
  const later = run => sides(run.order.filter(id => run.at[id] >= 600));
  assert.match(later(on), /ioio|oioi/, later(on));
  const off = await run({ laneDropTurns: false, light: 25 }, [12, 12], { mps: 8, every: 3, seconds: 900 });
  assert.doesNotMatch(later(off), /ioio|oioi/, later(off));
});
