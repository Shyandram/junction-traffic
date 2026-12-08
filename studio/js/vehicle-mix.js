import { countryForPoint } from "./country-coarse.js";
import { GLOBAL_MIX, JURISDICTION_MIX } from "./vehicle-mix-data.js";
import { PLACES } from "./places.js";

// Which motorcycle share a run uses, and where it comes from. Order: the run's own setting, then the place's own value, then the
// default of the place's country, then the global fallback (undefined percent = the generator's original every-third rule).
// Absent everything the answer is the global fallback, so a scene with no country default is generated exactly as before.

// The place a snapshot belongs to, by the snapshot path (fixtures and the copies a run pins both keep the fixture name).
export function placeForSnapshot(path, places = PLACES) {
  if (typeof path !== "string") return null;
  const normal = path.replaceAll("\\", "/").replace(/^\.\//u, "");
  return places.find(place => place.snapshots.some(snapshot => snapshot.path === normal)) ?? null;
}

export function resolveVehicleMix({ explicit, place = null, origin = null, jurisdictions = JURISDICTION_MIX } = {}) {
  if (explicit !== undefined && explicit !== null) {
    return { percent: explicit, displayPercent: explicit, kind: "run", sourceId: null, country: null,
      text: explicit === 0 ? "機車比例 0%（本次設定，不會有機車）" : `機車比例 ${explicit}%（本次設定）` };
  }
  const own = place?.vehicleMix?.motorcyclePercent;
  if (Number.isFinite(own)) {
    return { percent: own, displayPercent: own, kind: "place", sourceId: place.id, country: place.country ?? null,
      label: place.vehicleMix.provenance,
      text: `機車比例 ${own}%（${place.name} 的設定：${place.vehicleMix.provenance}，可修改）` };
  }
  const country = place?.country ?? (origin ? countryForPoint(origin.lat, origin.lon) : null);
  const entry = country ? jurisdictions[country] : null;
  if (entry?.status === "cited" && Number.isFinite(entry.percent)) {
    return { percent: entry.percent, displayPercent: entry.percent, kind: "jurisdiction", sourceId: country, country,
      label: entry.label, measured_percent: entry.measured_percent,
      text: `機車比例 ${entry.percent}%（${entry.label}，可修改）`,
      detail: `${entry.name}：${entry.measure}，約 ${entry.measured_percent}%，取整數 ${entry.percent}%。這是全國數字，不代表這個地點。` };
  }
  const why = entry ? `${entry.name}尚無可引用的車流比例` : country ? "" : "無法判斷此地點的國家";
  return { percent: undefined, displayPercent: GLOBAL_MIX.percent, kind: "global", sourceId: null, country,
    text: `機車比例約 ${GLOBAL_MIX.percent}%（預設假設${why ? `，${why}` : ""}，可修改）`, detail: `${GLOBAL_MIX.text}。這不是量測值。` };
}

// What goes into a package manifest: only a default that was applied (a run's own number is already generation.motorcycle_percent).
export function mixRecord(mix) {
  return mix.kind === "place" || mix.kind === "jurisdiction" ?
    { kind: mix.kind, source_id: mix.sourceId, label: mix.label, ...(mix.measured_percent !== undefined && { measured_percent: mix.measured_percent }) } :
    undefined;
}
