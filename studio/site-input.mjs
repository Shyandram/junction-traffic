// Site input for "座標選址": the core's own parser (research/site-selection.mjs) decides what is accepted,
// so Studio and the core never disagree. On top of it Studio adds two things the core leaves out:
//   - Google Maps place links that carry the pin in their data parameter (…/maps/place/Name/@…/data=…!3d<lat>!4d<lon>):
//     the pin is exact, so it is passed to the core as "lat,lon" (the viewport after @ is not used).
//   - Short share links (maps.app.goo.gl): expanded on request by following Google's redirects, then parsed as above.
// Inputs that name a place without one coordinate (store names, Place IDs, routes) are rejected with a hint to
// enter latitude and longitude directly. The map data itself always comes from an OSM snapshot.
import { selectSite } from "../research/site-selection.mjs";
import { validateTurnCalendarClock } from "../research/site-turn-calendar.mjs";

const SHORT_HOSTS = new Set(["maps.app.goo.gl", "goo.gl"]);
const GOOGLE_HOST = /^(www\.|maps\.)?google\.com(\.tw)?$/;
const NUMBER = "([+-]?\\d{1,3}(?:\\.\\d+)?)";

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// datetime-local has no offset. Resolve it in the selected zone, which can differ from the browser's.
export function siteImportClock(startTime, timeZone) {
  if (startTime === undefined && timeZone === undefined) return undefined;
  if (typeof startTime !== "string" || typeof timeZone !== "string" || !startTime.trim() || !timeZone.trim()) {
    throw fail("請一併指定有效的模擬起始時間與時區。");
  }
  let start_time = startTime.trim();
  const time_zone = timeZone.trim();
  const local = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(:\d\d)?$/.exec(start_time);
  try {
    if (local) {
      const wall = local[1] + (local[2] ?? ":00");
      const { start_time: utcWall } = validateTurnCalendarClock({ start_time: wall + "Z", time_zone });
      const wallMs = Date.parse(utcWall);
      const offsetFormat = new Intl.DateTimeFormat("en-GB", { timeZone: time_zone, timeZoneName: "longOffset" });
      const offsetAt = instant => {
        const { value } = offsetFormat.formatToParts(instant).find(part => part.type === "timeZoneName");
        const [, sign, hours, minutes, seconds = "0"] = /^GMT([+-])(\d\d):(\d\d)(?::(\d\d))?$/.exec(value) ?? [];
        return sign ? (sign === "-" ? -1 : 1) * (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000 : 0;
      };
      // Try the offsets on both sides of a possible daylight-saving transition.
      const day = 86_400_000;
      const candidates = [wallMs - day, wallMs, wallMs + day].map(sample => wallMs - offsetAt(sample))
        .filter(instant => instant + offsetAt(instant) === wallMs);
      if (!candidates.length) throw fail("所選時區沒有這個起始時間，請調整日期或時間。");
      // A repeated wall time starts at its first occurrence.
      start_time = new Date(Math.min(...candidates)).toISOString();
    }
    const clock = validateTurnCalendarClock({ start_time, time_zone });
    return { start_time: clock.start_time, time_zone: clock.time_zone };
  } catch (error) {
    if (error.status === 400) throw error;
    throw fail("模擬起始時間或時區無效。時區請使用 Asia/Taipei 等 IANA 名稱。");
  }
}

export function isShortLink(value) {
  try {
    const url = new URL(String(value).trim());
    return url.protocol === "https:" && SHORT_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

// → { origin: { lat, lon }, input: "coordinates" | "google-pin" | "google-viewport" | "google-place-pin", core }
// where `core` is the text handed to research/site-scenario-cli.mjs.
export function parseSite(value, halfSizeM = 300) {
  const text = String(value ?? "").trim();
  if (!text) throw fail("請輸入「緯度,經度」或 Google Maps 連結。");
  if (isShortLink(text)) throw fail("這是 Google Maps 短網址，請先按「展開短網址」取得座標。");
  try {
    const { area, input } = selectSite(text, halfSizeM);
    return { origin: { lat: area.origin.lat, lon: area.origin.lon }, input, core: text };
  } catch (error) {
    const pin = placePin(text);
    if (pin) return { origin: pin, input: "google-place-pin", core: `${pin.lat},${pin.lon}` };
    throw fail("無法從這個輸入取得單一座標（店名、Place ID 或路線連結沒有確定的座標）。請在 Google 地圖上對地點按右鍵複製「緯度,經度」直接貼上。"
      + (error?.message ? `（核心：${error.message}）` : ""));
  }
}

function placePin(text) {
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== "https:" || !GOOGLE_HOST.test(url.hostname) || url.username || url.password || url.port) return null;
  let path;
  try { path = decodeURIComponent(url.pathname); } catch { return null; }
  if (!/^\/maps\/place\//.test(path)) return null;
  const match = new RegExp(`!3d${NUMBER}!4d${NUMBER}`).exec(path);
  if (!match) return null;
  const lat = Number(match[1]), lon = Number(match[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

// Follow the redirects of a short share link (user-triggered: only the link itself is sent to Google).
export async function expandShortLink(value) {
  if (!isShortLink(value)) throw fail("不是 Google Maps 短網址。");
  let current = String(value).trim();
  for (let hop = 0; hop < 6; hop++) {
    const response = await fetch(current, { method: "GET", redirect: "manual", headers: { "User-Agent": "junction-studio/1.0" },
      signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (!response) throw fail("無法連線 Google 展開短網址，請改貼「緯度,經度」。", 502);
    const location = response.headers.get("location");
    response.body?.cancel?.().catch?.(() => {});
    if (!location || response.status < 300 || response.status >= 400) break;
    const next = new URL(location, current);
    if (next.protocol !== "https:") break;
    current = next.href;
    if (GOOGLE_HOST.test(next.hostname) && next.pathname.startsWith("/maps")) return current;
    if (!SHORT_HOSTS.has(next.hostname)) break; // e.g. a consent page: stop rather than follow elsewhere
  }
  throw fail("短網址沒有導向 Google 地圖頁（可能需要同意頁面）。請在 Google 地圖上複製「緯度,經度」直接貼上。", 422);
}
