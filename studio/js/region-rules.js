import { regionLimitFor } from "./region-bounds.js";

// What the region panel's "高速公路區域" checkbox changes (v0.4 Task 8b): the size limit, the texts that quote it and the
// extra fields of the run request. Unchecked, nothing differs from the ordinary 3 km region.
export function regionRules(freeway) {
  const checked = freeway === true;
  const limit = regionLimitFor(checked ? { engine: "cpp", hasMotorway: true } : {});
  const km = limit / 1000;
  return {
    limit,
    request: checked ? { freeway: true, engine: "cpp" } : {},
    areaSuffix: `・超過 ${km} km 上限`,
    sizeText: `微觀模擬的寬和高均須在 ${km} 公里以內。請縮小框選範圍。`,
    label: `高速公路區域（C++，上限 ${regionLimitFor({ engine: "cpp", hasMotorway: true }) / 1000} 公里）`,
  };
}
