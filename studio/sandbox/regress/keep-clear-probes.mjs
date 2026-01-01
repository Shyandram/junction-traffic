// keep-clear-probes.mjs <root> <crawl|latehold|kerb|threat-sweep> [--settings <json>]
// Grid probes from the G20 keep-clear review, on the empty junction:
//   crawl        a slow leader (heavy_vehicle 2.0 / 1.5 m/s, car 2.0 m/s) on the near crosswalk, straight and left:
//                when the follower's front passes its stop line, and how many ticks it is held with wait reason "box";
//   latehold     follower speed × distance short of the far crosswalk × position of the standing car ahead: the
//                follower's least acceleration (and the keep-clear gap then), where it comes to rest;
//   kerb         two lanes; a heavy vehicle standing on cross-east releases at 3/4/5 s while a pedestrian waits at
//                the kerb and a left-turning car arrives: worst acceleration, least clearance, contacts;
//   threat-sweep two lanes; a pedestrian already on cross-east at p0, a car standing on it, a left-turning car
//                arriving: ticks the pedestrian is held, ticks the car yields to them, least clearance, least
//                acceleration, contacts.
// G26: a trailing --settings <json> is merged into every probe world's settings.
import { addPedestrian, emptyWorld as emptyBase, load, place } from "./common.mjs";

const argv = process.argv.slice(2);
const settingsAt = argv.indexOf("--settings");
const extraSettings = settingsAt >= 0 ? JSON.parse(argv.splice(settingsAt, 2)[1]) : {};
const [root, name] = argv;
const lib = await load(root);
const { DT } = lib;
const emptyWorld = (library, extra = {}) => emptyBase(library, { ...extra, ...extraSettings });

// Least distance between the pedestrian's body and the vehicle's rectangle.
function clearance(agent, person) {
  const c = Math.cos(agent.yaw), s = Math.sin(agent.yaw), dx = person.x - agent.x, dy = person.y - agent.y;
  const ex = Math.max(0, Math.abs(dx * c + dy * s) - agent.length / 2), ey = Math.max(0, Math.abs(-dx * s + dy * c) - agent.width / 2);
  return Math.hypot(ex, ey) - person.width / 2;
}

const PROBES = {
  crawl() {
    const out = [];
    for (const [type, vA] of [["heavy_vehicle", 2.0], ["heavy_vehicle", 1.5], ["car", 2.0]]) for (const lanes of [["south-in", "south-out"], ["south-in", "west-out"]]) {
      const world = emptyWorld(lib);
      const route = world.route(lanes);
      const stopS = route.stops.find(stop => !stop.virtual).s;
      const A = place(world, lib, type, lanes, 0, vA);
      A.s = stopS + 4 + A.length / 2; // rear 4 m past the stop line, i.e. on the near crosswalk
      const pose = route.path.offsetPose(A.s, A.d);
      Object.assign(A, { x: pose.x, y: pose.y, yaw: pose.yaw });
      A.profile = { ...A.profile, v0: vA };
      const B = place(world, lib, "car", lanes, stopS - 0.3 - 2.5 - 0.5, 0);
      let crossed = null, held = 0;
      for (let i = 0; i < 25 / DT; i++) {
        world.step({ observe: false });
        if (B.waitReason === "box") held++;
        if (crossed === null && B.s + B.length / 2 > stopS + 0.5) crossed = world.time;
      }
      out.push(`${type} vA ${vA} ${lanes[1]}: B crosses stop line at ${crossed?.toFixed(2)} s; ticks held 'box' ${held}`);
    }
    return out;
  },

  latehold() {
    const lanes = ["south-in", "south-out"];
    const out = [];
    for (const vB of [3, 3.5, 4]) for (const short of [2, 3, 4, 6]) for (const cAt of [142, 145, 148]) {
      const world = emptyWorld(lib);
      const route = world.route(lanes);
      const far = [...route.crossings].sort((a, b) => a.s0 - b.s0).at(-1);
      const C = place(world, lib, "car", lanes, cAt, 0); C.profile = { ...C.profile, v0: 0.01 };
      const A = place(world, lib, "car", lanes, far.s1 + 0.5 + 2.25 - 1.5, 3.0); // rear 1 m short of clearing, 3 m/s, stops behind C
      const B = place(world, lib, "car", lanes, far.s0 - 1 - short - 2.25, vB);
      let worst = 0, worstGap = null, kc = null;
      const orig = world.keepCrosswalksClear?.bind(world);
      if (orig) world.keepCrosswalksClear = (agent, front, cons) => { const n = cons.length; orig(agent, front, cons); if (agent === B) kc = cons.length > n ? cons.at(-1).gap : null; };
      for (let i = 0; i < 12 / DT; i++) {
        world.step({ observe: false }); C.stoppedFor = 0;
        if (B.acc < worst) { worst = B.acc; worstGap = kc; }
      }
      out.push(`vB=${vB} short=${short} C=${cAt}: B min acc ${worst.toFixed(1)} (keep-clear gap then ${worstGap?.toFixed(2) ?? "-"}) B front rest ${(B.s + B.length / 2).toFixed(1)} v ${B.v.toFixed(2)} A rear ${(A.s - A.length / 2).toFixed(1)}`);
    }
    return out;
  },

  kerb() {
    const rows = [];
    let worstAll = 0, minClearAll = Infinity, contactsAll = 0;
    for (const release of [3, 4, 5]) for (const bStart of [60, 65, 70, 75, 80, 85, 90]) for (const vB of [5, 7]) {
      const world = emptyWorld(lib, { lanesPerApproach: 2 });
      const xLanes = ["west-in-1", "west-out-1"];
      const xc = world.route(xLanes).crossings.find(c => c.id === "cross-east");
      const X = place(world, lib, "heavy_vehicle", xLanes, (xc.s0 + xc.s1) / 2, 0);
      const v0 = X.profile.v0; X.profile = { ...X.profile, v0: 0.01 };
      const person = addPedestrian(world, "cross-east", { direction: 1, offset: 0, speed: 1.3 });
      const B = place(world, lib, "car", ["south-in-2", "west-out-2"], bStart, vB);
      let worst = 0, minClear = Infinity, contacts = 0, kerbTicks = 0, startT = null;
      for (let i = 0; i < 20 / DT; i++) {
        if (world.time >= release) X.profile = { ...X.profile, v0 }; else X.stoppedFor = 0;
        const { events } = world.step({ observe: false });
        contacts += events.filter(e => e.type === "contact").length;
        if (person.kerbHold) kerbTicks++;
        if (startT === null && person.state === "walking") startT = world.time;
        if (!world.agents.has(B.id)) break;
        worst = Math.min(worst, B.acc);
        if (person.state !== "done") minClear = Math.min(minClear, clearance(B, person));
      }
      worstAll = Math.min(worstAll, worst); minClearAll = Math.min(minClearAll, minClear); contactsAll += contacts;
      rows.push(`release=${release} bStart=${bStart} vB=${vB}: kerbHold ${kerbTicks} starts ${startT?.toFixed(2)} B min acc ${worst.toFixed(1)} minClear ${minClear.toFixed(2)} contacts ${contacts}`);
    }
    // Only the hard cases (≤ −5 m/s² or < 0.4 m clearance), then the totals and the first row as a sample.
    return [...rows.filter(r => / B min acc -[5-9]/.test(r) || /minClear 0\.[0-3]/.test(r)),
      `runs ${rows.length} worst ${worstAll.toFixed(1)} minClear ${minClearAll.toFixed(2)} contacts ${contactsAll}`, rows[0]];
  },

  "threat-sweep"() {
    const rows = [];
    for (const p0 of [10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 15, 16]) for (const bStart of [70, 75, 80, 85, 90]) for (const vB of [4, 6, 8]) {
      const world = emptyWorld(lib, { lanesPerApproach: 2 });
      const xLanes = ["west-in-1", "west-out-1"];
      const xc = world.route(xLanes).crossings.find(c => c.id === "cross-east");
      const X = place(world, lib, "car", xLanes, (xc.s0 + xc.s1) / 2, 0);
      X.profile = { ...X.profile, v0: 0.01 };
      const B = place(world, lib, "car", ["south-in-2", "west-out-2"], bStart, vB);
      const person = addPedestrian(world, "cross-east", { direction: -1, offset: 0, speed: 1.3 });
      person.state = "walking"; person.p = p0; world.integratePedestrian(person);
      let minClear = Infinity, bMin = 0, contacts = 0, yieldTicks = 0, heldTicks = 0;
      for (let i = 0; i < 20 / DT; i++) {
        const { events } = world.step({ observe: false });
        X.stoppedFor = 0;
        contacts += events.filter(e => e.type === "contact").length;
        if (!world.agents.has(B.id)) break;
        if (B.waitFor === person.id) yieldTicks++;
        if (person.blockedBy === X.id) heldTicks++;
        bMin = Math.min(bMin, B.acc);
        if (person.state !== "done") minClear = Math.min(minClear, clearance(B, person));
      }
      rows.push(`p0=${p0} bStart=${bStart} vB=${vB}: held ${heldTicks} yieldTicks ${yieldTicks} minClear ${minClear.toFixed(2)} Bmin ${bMin.toFixed(1)} contacts ${contacts} person ${person.state} p=${person.p.toFixed(1)}`);
    }
    return rows;
  },
};

if (!root || !PROBES[name]) {
  console.error(`usage: keep-clear-probes.mjs <root> <${Object.keys(PROBES).join("|")}>`);
  process.exit(2);
}
console.log(PROBES[name]().join("\n"));
