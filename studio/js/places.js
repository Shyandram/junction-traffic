// The real places Studio can open on the map. Hand-written, not derived from the data files: each coordinate is the one
// stated in the fixture's README.md or sources.json (`coordinate.source`; places.test.mjs checks they agree). The two
// Taichung places have no README. Route 300 states its site in sources.json; Yingcai Road states only the snapshot
// bbox, so its pin is the bbox centre and is marked `approx`. Browser and server import this same file (it lives under
// studio/js so the static export ships it).
//
// keywords: extra words local search matches (English and alternate spellings of the name).
// country: ISO 3166-1 code, picks the jurisdiction default of the motorcycle share (vehicle-mix-data.js).
// bounds: a place that is a stated rectangle rather than a square of halfSizeM (which is then null).
// snapshots: OSM snapshots the site importer can open (empty = pin only: those fixtures hold only axis or approach subsets).
const OSM = "© OpenStreetMap contributors";
const OVERTURE = "© OpenStreetMap contributors, Overture Maps Foundation（含 Shi et al. 2023 東亞建物資料，CC BY 4.0）";
const fixture = (id, file = "osm.json") => `research/fixtures/${id}/${file}`;
// canopy: trees found in a canopy height map (scenery/canopy.js).
const around = id => fixture(id, "surroundings.json"); // drawing (scenery/surroundings.js); footways for pedestrians

// landmarks: the buildings with a model of their own (scenery/landmarks.js).
// elevation: heights of the land round the place, for the drawing only (scenery/terrain.js); the others are drawn on flat ground.
// land: the same land worked out ahead for the place's own roads, so that the page need not (research/land-cut.mjs makes it).

export const PLACES = [
  { id: "place-a05", keywords: "taoyuan 桃園 a05 amit", name: "桃園春日路與民光東路", lat: 25.006206, lon: 121.312167, halfSizeM: 150, drivingSide: "right", country: "TW", abreastTurn: true,
    summary: "號誌路口，主幹道加分隔道路。", code: "AMIT-SI A05",
    coordinate: { source: fixture("place-a05", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-a05") }, { label: "人行道版", path: fixture("place-a05-walk") }],
    surroundings: around("place-a05"),
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-bridge-tunnel", keywords: "hualien 花蓮 xiulin 秀林 taiwan 9", name: "花蓮台 9 線仁水隧道與清水溪橋", lat: 24.2203678, lon: 121.689306, halfSizeM: 150, drivingSide: "right", country: "TW",
    summary: "公開版僅含 OSM 路網，未附地形與橋面高程。",
    coordinate: { source: fixture("place-bridge-tunnel", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-bridge-tunnel") }],
    surroundings: around("place-bridge-tunnel"),
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-chicago-pilsen", keywords: "chicago illinois usa", name: "芝加哥 Pilsen 四向停車", lat: 41.8560622, lon: -87.6612638, halfSizeM: 65, drivingSide: "right", country: "US",
    summary: "住宅區四向停車路口。",
    coordinate: { source: fixture("place-chicago-pilsen", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-chicago-pilsen") }],
    surroundings: around("place-chicago-pilsen"),
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-london-bloomsbury", keywords: "london england uk", name: "倫敦 Bloomsbury", lat: 51.5238, lon: -0.1295, halfSizeM: 80, drivingSide: "left", country: "GB",
    summary: "Gordon Square 到 Tavistock Square 的街區。",
    coordinate: { source: fixture("place-london-bloomsbury", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-london-bloomsbury") }],
    surroundings: around("place-london-bloomsbury"),
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-london-hammersmith", keywords: "london england uk", name: "倫敦 Hammersmith 轉向箭頭", lat: 51.4927889, lon: -0.2248026, halfSizeM: 80, drivingSide: "left", country: "GB",
    summary: "含轉向關係的路口。",
    coordinate: { source: fixture("place-london-hammersmith", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-london-hammersmith") }],
    surroundings: around("place-london-hammersmith"),
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-oxford-the-plain", keywords: "oxford england uk roundabout", name: "牛津 The Plain 圓環", lat: 51.75, lon: -1.244, halfSizeM: 100, drivingSide: "left", country: "GB",
    summary: "多路交會的圓環，左側通行。",
    coordinate: { source: fixture("place-oxford-the-plain", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-oxford-the-plain") }],
    surroundings: around("place-oxford-the-plain"),
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-taipei-songjiang", keywords: "taipei 臺北 台北 songjiang minsheng 民生東路 中山區", name: "臺北松江路與民生東路", lat: 25.058, lon: 121.5332, halfSizeM: 150, drivingSide: "right", country: "TW", abreastTurn: true,
    summary: "市區大路口：公車專用道、大量機車。",
    coordinate: { source: fixture("place-taipei-songjiang", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-taipei-songjiang") }],
    license: "ODbL-1.0", attribution: OSM,
    notes: "這裡有分時段的交通管制：沒有指定起始時間時，按平日的假設時刻判定。" },
  { id: "place-hsinchu-station", keywords: "hsinchu 新竹 station 火車站", name: "新竹車站一帶", lat: 24.801577, lon: 120.9716085, halfSizeM: null, drivingSide: "right", country: "TW", abreastTurn: true,
    bounds: { minlat: 24.798882, minlon: 120.96765, maxlat: 24.804272, maxlon: 120.975567 },
    summary: "800×600 公尺的市中心街廓，有虛線可換道。",
    coordinate: { source: fixture("place-hsinchu-station", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-hsinchu-station") }],
    license: "ODbL-1.0", attribution: OSM,
    notes: "這裡有分時段的交通管制：沒有指定起始時間時，按平日的假設時刻判定。" },
  { id: "place-cishan", keywords: "cishan qishan 高雄 kaohsiung 旗山", name: "高雄旗山市區", lat: 22.8884, lon: 120.4813, halfSizeM: 150, drivingSide: "right", country: "TW",
    summary: "小鎮街道與無號誌路口。",
    coordinate: { source: fixture("place-cishan", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-cishan") }],
    license: "ODbL-1.0", attribution: OSM,
    notes: "建築物僅顯示 OpenStreetMap 已收錄的輪廓。" },
  { id: "place-oak-park", keywords: "oak park chicago illinois usa lake street", name: "芝加哥近郊 Oak Park", lat: 41.8885, lon: -87.7945, halfSizeM: 150, drivingSide: "right", country: "US",
    summary: "Lake Street 與 Oak Park Avenue 的郊區市中心。",
    coordinate: { source: fixture("place-oak-park", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-oak-park") }],
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-st-albans", keywords: "st albans hertfordshire england uk", name: "St Albans 市中心", lat: 51.7521, lon: -0.3399, halfSizeM: 150, drivingSide: "left", country: "GB",
    summary: "英國老市中心，左側通行。",
    coordinate: { source: fixture("place-st-albans", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-st-albans") }],
    license: "ODbL-1.0", attribution: OSM,
    notes: "這裡有分時段的交通管制：沒有指定起始時間時，按平日的假設時刻判定。" },
  { id: "place-tokyo-ginza", keywords: "tokyo 東京 銀座 ginza 三原橋 miharabashi 歌舞伎座 kabukiza japan 日本", name: "東京銀座四丁目到三原橋", lat: 35.67035, lon: 139.76615, halfSizeM: null, drivingSide: "left", country: "JP",
    bounds: { minlat: 35.6689, minlon: 139.7637, maxlat: 35.6718, maxlon: 139.7686 },
    summary: "晴海通り上的兩個大路口，左側通行。",
    coordinate: { source: fixture("place-tokyo-ginza", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-tokyo-ginza") }],
    license: "ODbL-1.0", attribution: OSM,
    notes: "公開版使用 OpenStreetMap 快照，車種比例採預設值。" },
  { id: "place-taichung-route300", keywords: "taichung 臺中 brt bus", name: "台中 300 路公車廊道", lat: 24.15635, lon: 120.661, halfSizeM: 245, drivingSide: "right", country: "TW",
    summary: "定位點，僅附部分 OpenStreetMap 路段，無完整路網。",
    coordinate: { source: fixture("place-taichung-route300", "sources.json") },
    snapshots: [], license: "ODbL-1.0", attribution: OSM,
    notes: "公開版不含站牌與班表。" },
  { id: "place-taichung-yingcai", keywords: "taichung 臺中", name: "台中英才路 8 路口", lat: 24.15305, lon: 120.667, halfSizeM: null, drivingSide: "right", country: "TW",
    summary: "定位點，僅附部分 OpenStreetMap 路段，無完整路網。",
    coordinate: { source: fixture("place-taichung-yingcai", "sources.json"), approx: true },
    snapshots: [], license: "ODbL-1.0", attribution: OSM,
    notes: "座標是快照範圍（bbox）的中心，不是路口的量測位置。" },
];

// What each place's form starts with, by measurement, not by rule: "normal" where every measured seed flowed (30 min, no vehicle
// left at the end that had stood over 180 s; a longer wait that ended is not counted: 244 s at A05, seed 2), else "none". The levels stay selectable. A place picked on the map, or not listed here, starts "none".
export const PLACE_DEMAND = {
  run: null, runs: {}, jams: {}, night: {},
  timed: ["place-taipei-songjiang", "place-hsinchu-station", "place-st-albans", "place-tokyo-ginza"],
  level: {
    "place-a05": "normal", // flows; chosen by the user 2026-12-26, as Oxford
    "place-bridge-tunnel": "normal",
    "place-chicago-pilsen": "normal",
    "place-london-bloomsbury": "normal",
    "place-london-hammersmith": "none",
    "place-oxford-the-plain": "normal",
    // 2026-12-25 research (why-vehicles-stay-outside.md): 30 min, seeds 1-3; only Cishan had nobody standing. Three of the others
    // have timed rules (until 2026-12-26 they could not run without a level, which was what gave the clock): they start
    // at the night level (measured separately as the form runs it: PLACE_DEMAND.night).
    "place-taipei-songjiang": "quiet",
    "place-hsinchu-station": "quiet",
    "place-cishan": "normal",
    "place-oak-park": "quiet", // chosen by the user 2026-12-26: something to see from the start
    "place-st-albans": "quiet",
    "place-tokyo-ginza": "quiet",
  },
};
export const demandDefault = place => PLACE_DEMAND.level[place?.id] ?? "none";
export const demandNote = place => {
  const level = PLACE_DEMAND.level[place?.id];
  if (!level) return "";
  if (!PLACE_DEMAND.run) return "公開版車流依可用統計或道路等級推估，非現場量測。";
  if (["place-taipei-songjiang", "place-chicago-pilsen", "place-oak-park", "place-tokyo-ginza"].includes(place.id)) {
    return "車流依道路等級推估，尚未量測。" + (PLACE_DEMAND.timed.includes(place.id) ? "預設夜間 20 時，分時段管制依此判定。固定旅次按平日 11 時判定。" : "");
  }
  const run = PLACE_DEMAND.runs[place.id] ?? PLACE_DEMAND.run, measured = `（${run.measured} 量測，版本 ${run.commit}）`;
  const timed = PLACE_DEMAND.timed.includes(place.id), jams = PLACE_DEMAND.jams[place.id] ?? "實際車流量下，這個地點目前仍會塞住";
  if (level === "quiet") return `${jams}${measured}。預設離峰夜間車流（20 時）${timed ? "；這個地點有分時段的管制，按這個時刻判定" : ""}。模擬 13 分鐘、4 個種子：${
    PLACE_DEMAND.night[place.id]}${measured}。${timed ? "選「示範（固定旅次）」時改按平日 11 時判定。" : ""}`;
  if (level === "none") return `${jams}，所以預設不加車流${measured}。`;
  return `預設車流量是估計值：由公開交通量統計或道路等級推估，預覽後列出來源。要回到原本的示範車流，選「示範（固定旅次）」${measured}。`;
};

export const placeById = id => PLACES.find(place => place.id === id) ?? null;
