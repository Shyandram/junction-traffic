// G26 §3.7 static feasibility per scene and setting, and the single-vehicle turn report (plan Task 7; G26-D2, D6 c′, D13).
// Usage: node studio/sandbox/regress/g26-feasibility.mjs <root> > feasibility.md
// Report only: nothing here feeds the engine. The G7 readings are the report-side table of ruling P17; a G7 geometry is
// the Task 3 geometry with kappaMax = 1/R_ra, and the engine never sees it.
import path from "node:path";
import { pathToFileURL } from "node:url";

const G7_READINGS = [
  { variant: "heavy_vehicle.rigid_truck", reading: "G7-A", radius_m: 7.65, cite: "library/notes/g7-braking-friction-turning.md §4.2" },
  { variant: "heavy_vehicle.rigid_truck", reading: "G7-B", radius_m: 6.31, cite: "library/notes/g7-braking-friction-turning.md §4.2" },
  { variant: "bus.city", reading: "G7-A", radius_m: 9.3, note: "note range 9.23–9.33", cite: "library/notes/g7-braking-friction-turning.md §4.2" },
  { variant: "bus.city", reading: "G7-B", radius_m: 6.88, cite: "library/notes/g7-braking-friction-turning.md §4.2" },
];

// Spec §3.7 single-vehicle numbers, beside ours only (「規格單車模擬，迴路不同，不比對」).
const SPEC_RUNS = {
  "north-right|rigid_truck": { offset: "+0.73／+0.65／+1.03 m", excess: "3.21–3.62 m", exit: "+2.09、+2.05／+0.12、−0.11 m" },
  "north-right|bus.city": { offset: "+0.38／+0.35／−0.66 m", excess: "3.76–4.06 m", exit: "+2.42、+2.41／−0.39、−0.56 m" },
  "north-right|car.sedan": { offset: "≤ 0.12 m", excess: "0.84–0.92 m", exit: "不越過" },
  "north-right|scooter": { offset: "≤ 0.12 m", excess: "0.14–0.23 m", exit: "不越過" },
  "north-left|rigid_truck": { offset: "−0.25／−0.10／−0.18 m", excess: "2.32–2.61 m", exit: "−0.84、−0.92／+0.50、+0.30 m" },
  "north-left|bus.city": { offset: "−0.17／−0.11／−0.17 m", excess: "2.94–3.27 m", exit: "−0.85、−0.95／+1.08、+0.80 m" },
};

// The circumradius of three points (Infinity when collinear): abc/(4·area).
function circumradius(a, b, c) {
  const ab = Math.sqrt((b[0] - a[0]) * (b[0] - a[0]) + (b[1] - a[1]) * (b[1] - a[1]));
  const bc = Math.sqrt((c[0] - b[0]) * (c[0] - b[0]) + (c[1] - b[1]) * (c[1] - b[1]));
  const ca = Math.sqrt((a[0] - c[0]) * (a[0] - c[0]) + (a[1] - c[1]) * (a[1] - c[1]));
  const cross = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  return cross === 0 ? Infinity : ab * bc * ca / (2 * cross);
}

// The local minimum radius of a polyline: the smallest circumradius over its consecutive point triples.
export function minCircumradius(points) {
  let best = Infinity;
  for (let i = 0; i + 2 < points.length; i++) best = Math.min(best, circumradius(points[i], points[i + 1], points[i + 2]));
  return best;
}

function polylineStats(points) {
  let length = 0, turn = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const dx = points[i + 1][0] - points[i][0], dy = points[i + 1][1] - points[i][1];
    length += Math.sqrt(dx * dx + dy * dy);
    if (i + 2 < points.length) {
      const a = Math.atan2(dy, dx), b = Math.atan2(points[i + 2][1] - points[i + 1][1], points[i + 2][0] - points[i + 1][0]);
      turn += Math.atan2(Math.sin(b - a), Math.cos(b - a));
    }
  }
  return { length, turn };
}

const distanceToPolyline = (points, x, y) => {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0;
    const px = a[0] + dx * t - x, py = a[1] + dy * t - y;
    best = Math.min(best, Math.sqrt(px * px + py * py));
  }
  return best;
};

const f2 = value => Number.isFinite(value) ? value.toFixed(2) : "∞";
const signed = value => (value >= 0 ? "+" : "−") + Math.abs(value).toFixed(2);

export async function report(root) {
  const base = pathToFileURL(path.resolve(root) + "/").href;
  const { SandboxWorld, LATERAL, DT } = await import(new URL("studio/sandbox/engine.js", base));
  const { SCENARIOS, settingsFor } = await import(new URL("studio/sandbox/scenarios.js", base));
  const K = await import(new URL("studio/sandbox/kinematics.js", base));
  const { LIBRARY } = await import(new URL("library/index.js", base));
  const { VEHICLE } = await import(new URL("studio/sandbox/profiles.js", base));
  const libraryValue = (variant, field) => LIBRARY.value(LIBRARY.resolve(variant), field);
  const kindOf = type => type === "motorcycle" ? "motorcycle" : "other";
  const variantGeom = (type, variant, width = libraryValue(variant, "width_m")) => {
    const length = libraryValue(variant, "length_m");
    return K.vehicleGeometry({ type, variant, length, bodyLength: length, width }, { ratio: LATERAL.ratio[kindOf(type)] });
  };
  const VEHICLES = [
    { name: "rigid_truck", geom: variantGeom("heavy_vehicle", "heavy_vehicle.rigid_truck") },
    { name: "bus.city", geom: variantGeom("bus", "bus.city") },
    { name: "car.sedan", geom: variantGeom("car", "car.sedan") },
    { name: "scooter", geom: variantGeom("motorcycle", "motorcycle.scooter") },
    { name: "heavy_vehicle（類別）", geom: K.vehicleGeometry({ type: "heavy_vehicle", length: VEHICLE.heavy_vehicle.length, bodyLength: VEHICLE.heavy_vehicle.length,
      width: VEHICLE.heavy_vehicle.width }, { ratio: LATERAL.ratio.other }) },
    { name: "semi-trailer", geom: K.vehicleGeometry({ type: "articulated_vehicle", variant: "articulated_vehicle.semi_trailer", length: VEHICLE.articulated_vehicle.length,
      bodyLength: VEHICLE.articulated_vehicle.length, width: VEHICLE.articulated_vehicle.width }, { ratio: LATERAL.ratio.other }) },
  ];
  const g7Of = (vehicle, reading) => {
    const row = G7_READINGS.find(item => item.reading === reading && vehicle.geom.donor === item.variant && (vehicle.name === "rigid_truck" || vehicle.name === "bus.city"));
    return row ? { ...vehicle.geom, kappaMax: 1 / row.radius_m, g7: row } : null;
  };
  const geometries = vehicle => [["legacy", vehicle.geom], ["G7-A", g7Of(vehicle, "G7-A")], ["G7-B", g7Of(vehicle, "G7-B")]];
  const POINTS = [["rear", "後軸"], ["centre", "中心"], ["front", "前軸"]];

  const lines = [];
  const out = text => lines.push(text);
  out("# G26 §3.7 靜態可行性與單車轉彎報告");
  out("");
  out(`產生：\`node studio/sandbox/regress/g26-feasibility.mjs ${root}\`（計畫 Task 7）。只報告，不進引擎。`);
  out("");
  out("- 可行性：動線的局部最小半徑（相鄰三點的外接圓）≥ 追蹤點的最小動線半徑（§3.7：後軸 1/κ_max、中心 √(1/κ_max² + ℓ_c²)、前軸 √(1/κ_max² + ℓ²)）為「可行」，否則「不可行」。");
  out("- 幾何：legacy 是 Task 3 的幾何（G26-D6 (c′)）；G7-A、G7-B 只用於 rigid_truck 與 bus.city（P17），是同一幾何換成 κ_max = 1/R_ra，引擎不讀。");
  out("");
  out("## G7 讀值（報告用，P17）");
  out("");
  out("| 型號 | 讀值 | R_ra | 出處 |");
  out("| --- | --- | --- | --- |");
  for (const row of G7_READINGS) out(`| ${row.variant} | ${row.reading} | ${row.radius_m} m${row.note ? `（${row.note}）` : ""} | ${row.cite} |`);
  out("");
  out("## 各車的最小動線半徑");
  out("");
  out("| 車 | 幾何 | 後軸 | 中心 | 前軸 |");
  out("| --- | --- | --- | --- | --- |");
  for (const vehicle of VEHICLES) for (const [label, geom] of geometries(vehicle)) {
    if (!geom) continue;
    const r = K.minPathRadius(geom);
    out(`| ${vehicle.name} | ${label} | ${f2(r.rear)} m | ${f2(r.centre)} m | ${f2(r.front)} m |`);
  }
  out("");

  // Scenes and settings.
  const configurations = [];
  for (const scene of SCENARIOS) {
    if (scene.id === "scene") continue;
    if (scene.id === "junction") {
      for (const lanesPerApproach of [1, 2, 3]) for (const leftTurnLane of ["off", "on"]) configurations.push({ scene, extra: { lanesPerApproach, leftTurnLane } });
    } else if (scene.id === "narrow") {
      for (const bays of [0, 1, 2, 3, 4, 5]) configurations.push({ scene, extra: { bays } });
    } else configurations.push({ scene, extra: {} });
  }
  out("## 各場景與設定的動線");
  out("");
  for (const { scene, extra } of configurations) {
    const world = new SandboxWorld(scene, settingsFor(scene, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0, ...extra }));
    const label = `${scene.id}${Object.keys(extra).length ? `（${Object.entries(extra).map(([k, v]) => `${k} ${v}`).join("、")}）` : "（預設）"}`;
    out(`### ${label}`);
    out("");
    const lanes = [...world.lanes.values()].map(lane => ({ id: lane.id, radius: minCircumradius(lane.centerline_m) }));
    const minLane = lanes.reduce((a, b) => b.radius < a.radius ? b : a, { id: "—", radius: Infinity });
    out(`車道中心線的最小半徑：${f2(minLane.radius)} m（${minLane.id}）。`);
    out("");
    const movements = [...world.movements.values()];
    if (!movements.length) { out("沒有動線。"); out(""); continue; }
    out("| 動線 | 轉角 | 長度 | 平均半徑 | 局部最小半徑 |");
    out("| --- | --- | --- | --- | --- |");
    const rows = [];
    for (const movement of movements) {
      const { length, turn } = polylineStats(movement.path_m);
      const radius = minCircumradius(movement.path_m);
      rows.push({ id: movement.id, turn, length, radius });
      out(`| ${movement.id} | ${(turn * 180 / Math.PI).toFixed(1)}° | ${length.toFixed(1)} m | ${Math.abs(turn) > 1e-6 ? f2(length / Math.abs(turn)) + " m" : "—"} | ${f2(radius)} m |`);
    }
    out("");
    // Verdicts per turning movement (straight movements have no finite radius).
    const turning = rows.filter(row => Number.isFinite(row.radius) && Math.abs(row.turn) > 0.1);
    if (!turning.length) continue;
    out("可行性（每格：後軸／中心／前軸）：");
    out("");
    out(`| 動線 | 半徑 | ${VEHICLES.flatMap(vehicle => geometries(vehicle).filter(([, g]) => g).map(([l]) => `${vehicle.name} ${l}`)).join(" | ")} |`);
    out(`| --- | --- | ${VEHICLES.flatMap(vehicle => geometries(vehicle).filter(([, g]) => g).map(() => "---")).join(" | ")} |`);
    for (const row of turning) {
      const cells = [];
      for (const vehicle of VEHICLES) for (const [, geom] of geometries(vehicle)) {
        if (!geom) continue;
        const r = K.minPathRadius(geom);
        cells.push(POINTS.map(([key]) => row.radius >= r[key] ? "可行" : "不可行").join("／"));
      }
      out(`| ${row.id} | ${f2(row.radius)} m | ${cells.join(" | ")} |`);
    }
    out("");
  }

  // Single-vehicle turns at the default junction.
  const scene = SCENARIOS.find(item => item.id === "junction");
  const world = new SandboxWorld(scene, settingsFor(scene, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0 }));
  const centrelines = [...[...world.lanes.values()].map(lane => ({ id: lane.id, points: lane.centerline_m })),
    ...[...world.movements.values()].map(movement => ({ id: movement.id, points: movement.path_m }))];
  out("## 單車轉彎（預設路口，後軸追蹤，dTarget 0）");
  out("");
  out("- 後軸最大偏移是 |e_r| 的最大值（帶號，正為左；G26-D13 的追蹤誤差）。");
  out("- 外前角超出量是轉彎外側前角在路線座標的側向位置超出車身側緣 e_r ± W/2 的最大量；位置是離動線起點的距離。");
  out("- 進口／出口車道的越過量：外框四角在進口與出口車道段上越過車道左緣／右緣的最大量（負值表示沒有越過）。");
  out("- 落點：外前角超出量最大時，距該點 1.25 m 內的車道與動線中心線。");
  out("- 最後一欄是規格 §3.7 的數字，標記「規格單車模擬，迴路不同，不比對」。");
  out("");
  out("| 動線 | 車 | 幾何 | 速度 | 後軸最大偏移 | 外前角超出量（位置） | 進口段 左／右 | 出口段 左／右 | 落點 | 規格單車模擬，迴路不同，不比對 |");
  out("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  const runVehicles = VEHICLES.slice(0, 4);
  for (const movement of world.movements.values()) {
    const { turn } = polylineStats(movement.path_m);
    if (Math.abs(turn) < 0.1) continue;
    const route = world.route([movement.incoming_lane_id, movement.outgoing_lane_id]);
    const routePath = route.path;
    const entry = routePath.pieces.find(piece => piece.kind === "lane" && piece.id === movement.incoming_lane_id);
    const exit = routePath.pieces.find(piece => piece.kind === "lane" && piece.id === movement.outgoing_lane_id);
    const turnPiece = routePath.pieces.find(piece => piece.kind === "movement");
    const outerSide = turn < 0 ? 1 : -1; // right turn: the outer side is the left (+d)
    for (const vehicle of runVehicles) for (const [label, geom] of geometries(vehicle)) {
      if (!geom) continue;
      for (const v of [2, 4, 6]) {
        const kind = kindOf(geom.type);
        const kin = K.createKinState(geom, routePath, turnPiece.s0 - 20, 0);
        let offset = 0, excess = -Infinity, at = null, corner = null;
        const edges = { entry: [-Infinity, -Infinity], exit: [-Infinity, -Infinity] };
        const limit = Math.ceil((turnPiece.s1 - turnPiece.s0 + 45) / (v * DT));
        for (let i = 0; i < limit && kin.sR < turnPiece.s1 + 20; i++) {
          K.kinStep(kin, geom, { path: routePath, lat: LATERAL, kind, vAvg: v, vNew: v, dTarget: 0, shuffle: false, mu: Infinity, dt: DT });
          if (Math.abs(kin.eR) > Math.abs(offset)) offset = kin.eR;
          const corners = K.bodyCorners(geom, kin); // RR, FR, FL, RL
          const front = outerSide > 0 ? corners[2] : corners[1];
          const p = K.projectExtended(routePath, front[0], front[1], kin.sR - geom.length, kin.sR + geom.length);
          const over = outerSide * (p.d - kin.eR) - geom.width / 2;
          if (over > excess) { excess = over; at = p.s - turnPiece.s0; corner = front; }
          for (const [x, y] of corners) {
            const q = K.projectExtended(routePath, x, y, kin.sR - geom.length, kin.sR + geom.length);
            for (const [name, piece] of [["entry", entry], ["exit", exit]]) {
              if (!piece || q.s < piece.s0 || q.s >= piece.s1) continue;
              const half = piece.lane.width_m / 2;
              edges[name] = [Math.max(edges[name][0], q.d - half), Math.max(edges[name][1], -half - q.d)];
            }
          }
        }
        const lands = corner ? centrelines.filter(line => distanceToPolyline(line.points, corner[0], corner[1]) <= 1.25).map(line => line.id).join("、") || "—" : "—";
        const spec = label === "legacy" && v === 2 ? SPEC_RUNS[`${movement.id}|${vehicle.name}`] : null;
        const edge = pair => pair.map(value => Number.isFinite(value) ? signed(value) : "—").join("／");
        out(`| ${movement.id} | ${vehicle.name} | ${label} | ${v} m/s | ${signed(offset)} m | ${excess.toFixed(2)} m（${at.toFixed(1)} m） | ${edge(edges.entry)} m | ${edge(edges.exit)} m | ${lands} | ${spec ? `偏移 ${spec.offset}；超出 ${spec.excess}；出口段 ${spec.exit}` : ""} |`);
      }
    }
  }
  out("");
  return lines.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.stdout.write(await report(process.argv[2] ?? ".") + "\n");
}
