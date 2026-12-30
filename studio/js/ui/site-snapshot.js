// The experiment form asks for a coordinate and for the OSM snapshot to cut it from. Its snapshot default is one Taiwanese
// fixture, so any other coordinate fails every run. A coordinate inside a place we ship takes that place's snapshot.
import { PLACES } from "../places.js";

export const snapshotAt = (lat, lon, places = PLACES) => placeAt(lat, lon, places)?.snapshots[0].path ?? null;

// The shipped place that holds a coordinate, the nearest centre first.
export function placeAt(lat, lon, places = PLACES) {
  let best = null;
  for (const place of places) {
    if (!place.snapshots?.length || !place.halfSizeM) continue;
    const north = (lat - place.lat) * 111_320, east = (lon - place.lon) * 111_320 * Math.cos(place.lat * Math.PI / 180);
    if (Math.abs(north) > place.halfSizeM || Math.abs(east) > place.halfSizeM) continue;
    const distance = Math.hypot(north, east);
    if (!best || distance < best.distance) best = { distance, place };
  }
  return best?.place ?? null;
}

// The site experiment's coordinate has a catalog default (a fixture): left empty it is asked for instead.
export function siteMissing(targetId, params) {
  if (targetId !== "package-site") return null;
  const text = String(params.site?.fixed ?? "").trim();
  if (!text) return "先在「地點」選一個地點，或在下面輸入座標。";
  const at = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/u.exec(text);
  return at && !String(params.osm?.fixed ?? "").trim() && !placeAt(Number(at[1]), Number(at[2]))
    ? "這個座標不在內建地點裡：請在「進階」指定它的 OSM 快照（開啟該地點的重播時會自動帶入）。" : null;
}

// Why the runs of an experiment with nothing to draw failed, in the words of the person looking at it.
const WORDS = { "Site has blocking diagnostics. Inspect the preview before exporting.":
  "這個地點的圖資有無法自動處理的問題（常見原因：座標不在所選的 OSM 快照範圍內）；到「地點」開啟同一座標的預覽可以看到是哪一項。" };

export function failureLine(runs) {
  const failed = (runs ?? []).filter(run => run.error);
  if (!failed.length) return "";
  return `${failed.length} 次執行失敗：${WORDS[failed[0].error] ?? failed[0].error}`;
}
