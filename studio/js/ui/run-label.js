// Readable names for saved replays. The studio service describes each run (catalog case, chosen options, start
// time); runs it cannot describe keep their file name.
import { PLACES } from "../places.js";

const pad = value => String(value).padStart(2, "0");

// "30.04715, 31.21173" is how the service describes a site picked by coordinates: say it as 北緯／東經 instead.
const COORDINATES = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/u;
export function readableCoordinates(text) {
  const match = COORDINATES.exec(String(text ?? ""));
  if (!match) return text;
  const [lat, lon] = [Number(match[1]), Number(match[2])];
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return text;
  return `${lat >= 0 ? "北緯" : "南緯"} ${Math.abs(lat).toFixed(3)}°、${lon >= 0 ? "東經" : "西經"} ${Math.abs(lon).toFixed(3)}°`;
}

// A file the Studio stamped itself has nothing to say in its name; one somebody else named keeps it.
const STAMPED = /^\d{8}-\d{6}-/u;

function describe(run) {
  if (!run.title) return STAMPED.test(run.name) ? "重播" : run.name.replace(/\.jsonl$/u, "");
  return run.detail ? `${run.title}・${readableCoordinates(run.detail)}` : run.title;
}

export function runTitle(run) {
  // Which program computed it is no part of its title (the run list says it on hover).
  return run ? describe(run) : "";
}

// The name for lists on the start page: no engine tag, a readable time after it.
export function runDisplayTitle(run) {
  if (!run) return "";
  const time = runTime(run);
  return time ? `${describe(run)}（${time}）` : describe(run);
}

export function runTime(run) {
  const value = run?.created ?? run?.modified;
  const time = value === undefined ? null : new Date(value);
  if (!time || Number.isNaN(time.getTime())) return "";
  return `${time.getMonth() + 1}/${time.getDate()} ${pad(time.getHours())}:${pad(time.getMinutes())}`;
}

// One line for menus: "四向 STOP・yield-right（11/23 22:14）".
export function runOptionLabel(run) {
  const time = runTime(run);
  return time ? `${runTitle(run)}（${time}）` : runTitle(run);
}

// A map snapshot as a reader knows it; the path stays where it is looked up (hover).
export function snapshotName(path) {
  for (const place of PLACES) {
    const snapshot = place.snapshots.find(row => row.path === path);
    if (snapshot) return snapshot.label === "標準" ? place.name : `${place.name}（${snapshot.label}）`;
  }
  const downloaded = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(-?\d+\.\d+)_(-?\d+\.\d+)-[^/]*\.json$/u.exec(path);
  if (downloaded) {
    const [, y, mo, d, h, mi, s, lat, lon] = downloaded;
    return `下載的地圖・${readableCoordinates(`${lat}, ${lon}`)}（${runTime({ created: `${y}-${mo}-${d}T${h}:${mi}:${s}Z` })}）`;
  }
  if (/\/osm\/job-[^/]+\/osm\.json$/u.test(path)) return "這次執行用的地圖";
  return `內建地圖（${String(path).split("/").at(-2) ?? path}）`;
}
