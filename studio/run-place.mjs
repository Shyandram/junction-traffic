// What a replay made at one of the listed places is called: the place's name, and its traffic level.
// record: the site package's studio-run.json.
import { TRAFFIC_WORDS } from "./js/traffic-words.js";

export function placeRun(record, places) {
  const settings = record?.settings, origin = record?.input?.parsed?.origin, bounds = settings?.bounds;
  const metres = place => Math.hypot((origin.lat - place.lat) * 111320, (origin.lon - place.lon) * 111320 * Math.cos(place.lat * Math.PI / 180));
  // A listed rectangle is imported by exactly those bounds; any other listed place around its point.
  const same = place => ["minlat", "minlon", "maxlat", "maxlon"].every(key => Math.abs(place.bounds[key] - bounds?.[key]) < 1e-6);
  const at = place => (place.bounds ? same(place) : !bounds && Boolean(origin) && metres(place) <= place.halfSizeM);
  const place = places.find(row => row.snapshots.some(snapshot => snapshot.path === (record?.snapshot?.original_path ?? record?.snapshot?.path)) && at(row));
  if (!place) return null;
  const demand = settings?.demand?.level;
  return { title: place.name, detail: TRAFFIC_WORDS[demand ?? "trips"] ?? demand };
}

// What a drive saved by hand is called (studio/place-drive.mjs names the file by the UTC time it was saved). sidecar: its
// "<name>.run.json"; sourceTitle: the title of the run it was driven from.
export function driveTitle(name, sidecar, places, sourceTitle) {
  const place = places.find(row => row.snapshots.some(snapshot => snapshot.path === sidecar.osm));
  const at = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-/u.exec(name);
  const title = place?.name ?? sourceTitle;
  return { title: title ?? "手動駕駛", ...(title && { detail: "駕駛" }), ...(at && { created: `${at[1]}-${at[2]}-${at[3]}T${at[4]}:${at[5]}:${at[6]}Z` }) };
}
