import assert from "node:assert/strict";
import test from "node:test";
import { localMeasures, lengthText, sizeText } from "./units.js";
import { driveRows } from "./drive-info.js";
import { pedalsRows } from "./drive-pedals.js";

test("an event's measures are written in the units of the scene's country, with the speed change in words", () => {
  const detail = "汽車 × 汽車　相對速度 8.0 m/s　車尾凹陷 10 cm　Δv 4.6 m/s　19.9 kJ";
  assert.equal(localMeasures(detail, "TW"), "汽車 × 汽車　相對速度 29 km/h　車尾凹陷 10 cm　Impact delta-v 17 km/h　19.9 kJ");
  assert.equal(localMeasures(detail, "US"), "汽車 × 汽車　相對速度 18 mph　車尾凹陷 3.9 in　Impact delta-v 10 mph　19.9 kJ");
  assert.equal(localMeasures("拋出 12.3 m　間距 5/12 m", "TW"), "拋出 12.3 公尺　間距 5/12 公尺");
  assert.equal(localMeasures("拋出 12.3 m　間距 5/12 m", "GB"), "拋出 13.5 碼　間距 5/13 碼");
  assert.equal(localMeasures("側壁衝量 2.00 kN·s　3.0 m/s²　12 min　法向閉合 2.0 m/s", "TW"), "側壁衝量 2.00 kN·s　3.0 m/s²　12 min　Closing speed 7.2 km/h");
  assert.equal(lengthText(30, "US"), "98 英尺");
  assert.equal(lengthText(4, "GB"), "4.4 碼");
  assert.equal(sizeText([4.5, 1.8], "TW"), "4.5 × 1.8 m");
});

test("the driving panel's distances follow the country", () => {
  const observation = { ego: { speed_mps: 5, off_road: { beyond_edge_m: 1.3, distance_m: 14, duration_s: 3.2 } },
    route: { remaining_route_m: 212, around_m: 100, leader: { gap_m: 7.3, speed_mps: 0 }, crosswalks: [] } };
  const said = country => Object.fromEntries(driveRows(observation, country).map(([name, value]) => [name, value]));
  assert.equal(said("TW")["剩餘路線"], "212 公尺");
  assert.equal(said("GB")["剩餘路線"], "232 碼");
  assert.match(said("US")["前車"], /^間距 24 英尺/u);
  assert.equal(said("US")["行人穿越道"], "前方 328 英尺內沒有");
  assert.match(pedalsRows(observation, "US")[2][1], /^超出路邊 4\.3 英尺；累計 46 英尺/u);
});
