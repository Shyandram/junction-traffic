// Readable names for saved replays. The studio service describes each run (catalog case, chosen options, start
// time); runs it cannot describe keep their file name.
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

function describe(run) {
  if (!run.title) return run.name.replace(/\.jsonl$/u, "");
  return run.detail ? `${run.title}・${readableCoordinates(run.detail)}` : run.title;
}

export function runTitle(run) {
  if (!run) return "";
  // A replay made by the C++ traffic core is tagged; JS runs (the default) carry no tag.
  return describe(run) + (run.engine === "cpp" ? " [C++]" : "");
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
