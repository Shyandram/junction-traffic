// Experiment target of kind "user-scenario" (UI-5): a custom scenario file (junction-user-scenario-v1) whose numbers can be swept.
// The target's parameters are read off the scenario; a design point is the scenario with those numbers changed. Each run applies
// its parameter values to the scenario, compiles it (studio/builder/compile.mjs) and runs the package on the C++ core.
//
// Parameter keys (the id is the scenario's own id of the entry, node or road):
//   flow.<entry>                 multiplier of the entry's vehicles_per_hour (default 1)
//   mix.<entry>.<type>           weight of one vehicle type in the entry's mix (relative weight, as in the file; default = the file's)
//   signal.<node>.green_s        green seconds of every phase without its own green (when the signal lists no phases)
//   signal.<node>.phase.<i>.green_s   green seconds of phase i (when it lists phases)
//   signal.<node>.yellow_s, .all_red_s, .offset_s
//   corner.<node>                corner radius of the junction, m
//   speed.<road>                 speed limit of the road, m/s (default null: the file gives none)
//   lanes.<road>.forward / .backward   lane count of that direction (a direction's explicit turn lists are dropped when it changes)
//   seed                         demand seed (the lab's seeds field sets it)
//   durationS                    run length, s (a field of the design, not swept)
// A parameter equal to its default is not applied, so the default design point compiles to exactly the scenario file.
import { compileScenario } from "../builder/compile.mjs";
import { LIMITS, validateScenario } from "../builder/scenario.mjs";

const SEED_MAX = 4294967295;
export const DURATION_RANGE = [1, LIMITS.duration_s];
const MULTIPLIER_MAX = 20;

const fail = message => Object.assign(new Error(message), { status: 400 });
const round3 = value => Math.floor(value * 1000) / 1000;

export function userScenarioTarget(raw) {
  const checked = validateScenario(raw);
  if (!checked.ok) {
    const first = checked.issues.find(issue => issue.level === "block");
    throw fail(`場景檔不合法：${first?.message ?? "未知原因"}（${first?.path ?? ""}）`);
  }
  const scenario = checked.scenario;
  const parameters = [];
  const add = (key, label, type, fields) => parameters.push({ key, label, type, ...fields, sweepable: fields.sweepable ?? true });

  for (const entry of scenario.demand.entries) {
    if (entry.vehicles_per_hour > 0) {
      add(`flow.${entry.id}`, `入口 ${entry.id} 流量倍率（原 ${entry.vehicles_per_hour} 輛／小時）`, "number",
        { min: 0, max: round3(Math.min(MULTIPLIER_MAX, LIMITS.vehicles_per_hour / entry.vehicles_per_hour)), default: 1, bind: { kind: "flow", entry: entry.id } });
    }
    for (const [type, weight] of Object.entries(entry.mix)) {
      add(`mix.${entry.id}.${type}`, `入口 ${entry.id} 車種權重：${type}`, "number", { min: 0, max: 1000, default: weight, bind: { kind: "mix", entry: entry.id, type } });
    }
  }
  for (const junction of scenario.junctions) {
    const node = junction.node;
    const signal = junction.signal;
    if (signal) {
      if (signal.phases) {
        signal.phases.forEach((phase, i) => add(`signal.${node}.phase.${i}.green_s`, `路口 ${node} 第 ${i + 1} 相綠燈（s）`, "number",
          { max: 300, default: phase.green_s, bind: { kind: "signal", node, field: "green_s", phase: i } }));
      } else {
        add(`signal.${node}.green_s`, `路口 ${node} 綠燈（s）`, "number", { max: 300, default: signal.green_s, bind: { kind: "signal", node, field: "green_s" } });
      }
      add(`signal.${node}.yellow_s`, `路口 ${node} 黃燈（s）`, "number", { max: 300, default: signal.yellow_s, bind: { kind: "signal", node, field: "yellow_s" } });
      add(`signal.${node}.all_red_s`, `路口 ${node} 全紅（s）`, "number", { min: 0, max: 300, default: signal.all_red_s, bind: { kind: "signal", node, field: "all_red_s" } });
      add(`signal.${node}.offset_s`, `路口 ${node} 時差（s）`, "number", { min: 0, max: 3600, default: signal.offset_s, bind: { kind: "signal", node, field: "offset_s" } });
    }
    add(`corner.${node}`, `路口 ${node} 圓角半徑（m）`, "number", { max: 200, default: junction.corner_radius_m, bind: { kind: "corner", node } });
  }
  for (const road of scenario.roads) {
    add(`speed.${road.id}`, `道路 ${road.id} 速限（m/s）`, "number", { max: 50, default: road.speed_limit_mps ?? null, bind: { kind: "speed", road: road.id } });
    for (const direction of ["forward", "backward"]) {
      add(`lanes.${road.id}.${direction}`, `道路 ${road.id}${direction === "forward" ? "正向" : "反向"}車道數`, "integer",
        { min: 0, max: LIMITS.lanes, default: road.lanes[direction], bind: { kind: "lanes", road: road.id, direction } });
    }
  }
  add("seed", "需求種子", "integer", { min: 0, max: SEED_MAX, default: scenario.demand.seed, bind: { kind: "seed" } });
  add("durationS", "模擬時長（秒）", "number", { min: DURATION_RANGE[0], max: DURATION_RANGE[1], default: scenario.run.duration_s, sweepable: false, bind: { kind: "duration" } });

  const target = {
    kind: "user-scenario", id: scenario.id, label: scenario.name ?? scenario.id, group: "自訂場景", parameters, seedKey: "seed",
    metricSources: ["traffic", "replay"], defaultDurationS: scenario.run.duration_s, durationRange: DURATION_RANGE,
    assumptions: checked.assumptions,
    note: `自訂場景只用 C++ 核心執行（核心拒收就是失敗，不退回 JS）。流量倍率、車種權重、號誌秒數等都是對場景檔的修改；沒有出處的預設值標為假設（${checked.assumptions.length} 項）。`,
  };
  // The scenario travels with the target but is not part of its JSON (the browser gets the parameter list only).
  Object.defineProperty(target, "scenario", { value: structuredClone(raw), enumerable: false });
  return target;
}

export const scenarioOf = target => target.scenario;

// The scenario with the parameter values applied; `values` maps a key to a value, missing keys and defaults leave the scenario as it is.
export function applyParameters(raw, target, values) {
  const out = structuredClone(raw);
  const find = (list, id, what) => {
    const found = (list ?? []).find(item => item.id === id || item.node === id);
    if (!found) throw new Error(`場景檔裡沒有${what} ${id}`);
    return found;
  };
  for (const param of target.parameters) {
    const value = values?.[param.key];
    if (value === undefined || value === null || Object.is(value, param.default)) continue;
    const bind = param.bind;
    switch (bind.kind) {
      case "flow": {
        const entry = find(out.demand?.entries, bind.entry, "入口");
        entry.vehicles_per_hour *= value;
        break;
      }
      case "mix": {
        const entry = find(out.demand?.entries, bind.entry, "入口");
        entry.mix = { ...(entry.mix ?? { car: 1 }), [bind.type]: value };
        break;
      }
      case "signal": {
        const junction = (out.junctions ?? []).find(item => item.node === bind.node);
        if (!junction) throw new Error(`場景檔裡沒有路口 ${bind.node}`);
        junction.signal ??= {};
        if (bind.phase !== undefined) junction.signal.phases[bind.phase].green_s = value;
        else junction.signal[bind.field] = value;
        break;
      }
      case "corner": {
        const junction = (out.junctions ?? []).find(item => item.node === bind.node);
        if (!junction) throw new Error(`場景檔裡沒有路口 ${bind.node}`);
        junction.corner_radius_m = value;
        break;
      }
      case "speed": find(out.roads, bind.road, "道路").speed_limit_mps = value; break;
      case "lanes": {
        const road = find(out.roads, bind.road, "道路");
        road.lanes = { forward: road.lanes?.forward ?? 1, backward: road.lanes?.backward ?? 1 };
        road.lanes[bind.direction] = value;
        // Explicit turn lists have one entry per lane; with another lane count they no longer describe the road.
        if (road.turns?.[bind.direction]) delete road.turns[bind.direction];
        if (road.turns && !Object.keys(road.turns).length) delete road.turns;
        break;
      }
      case "seed": out.demand = { ...out.demand, seed: value }; break;
      case "duration": out.run = { ...out.run, duration_s: value }; break;
      default: throw new Error(`不認得的參數綁定 ${bind.kind}`);
    }
  }
  return out;
}

// Applies the values and compiles the scenario: the compiler's result (ok, files, hashes, package_sha256, scenario_sha256, report).
export const compileRun = (target, values) => compileScenario(applyParameters(scenarioOf(target), target, values));
