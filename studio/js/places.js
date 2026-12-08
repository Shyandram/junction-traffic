// The real places Studio can open on the map. Hand-written, not derived from the data files: each coordinate is the one
// stated in the fixture's README.md or sources.json (`coordinate.source`; places.test.mjs checks they agree). The two
// Taichung places have no README. Route 300 states its site in sources.json; Yingcai Road states only the snapshot
// bbox, so its pin is the bbox centre and is marked `approx`. Browser and server import this same file (it lives under
// studio/js so the static export ships it).
//
// keywords: extra words local search matches (English and alternate spellings of the name).
// country: ISO 3166-1 code, picks the jurisdiction default of the motorcycle share (vehicle-mix-data.js).
// vehicleMix: optional { motorcyclePercent, provenance } that overrides the country default for this place alone; none has one
// yet because no place has a cited traffic count in the allowed metadata.
// snapshots: OSM snapshots the site importer can open (empty = pin only: those fixtures hold only axis or approach subsets).
const OSM = "© OpenStreetMap contributors";
const fixture = (id, file = "osm.json") => `research/fixtures/${id}/${file}`;

export const PLACES = [
  { id: "place-a05", keywords: "taoyuan 桃園 a05 amit", name: "桃園春日路與民光東路", lat: 25.006206, lon: 121.312167, halfSizeM: 150, drivingSide: "right", country: "TW",
    summary: "AMIT-SI 的 A05 號誌路口，主幹道加分隔道路。",
    coordinate: { source: fixture("place-a05", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-a05") }, { label: "人行道版", path: fixture("place-a05-walk") }],
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-bridge-tunnel", keywords: "hualien 花蓮 xiulin 秀林 taiwan 9", name: "花蓮台 9 線仁水隧道與清水溪橋", lat: 24.2203678, lon: 121.689306, halfSizeM: 150, drivingSide: "right", country: "TW",
    summary: "隧道南口、橋與路堤，同一旅次逐段穿越。",
    coordinate: { source: fixture("place-bridge-tunnel", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-bridge-tunnel") }],
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-chicago-pilsen", keywords: "chicago illinois usa", name: "芝加哥 Pilsen 四向停車", lat: 41.8560622, lon: -87.6612638, halfSizeM: 65, drivingSide: "right", country: "US",
    summary: "住宅區四向停車路口。",
    coordinate: { source: fixture("place-chicago-pilsen", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-chicago-pilsen") }],
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-london-bloomsbury", keywords: "london england uk", name: "倫敦 Bloomsbury", lat: 51.5238, lon: -0.1295, halfSizeM: 80, drivingSide: "left", country: "GB",
    summary: "Gordon Square 到 Tavistock Square 的街區。",
    coordinate: { source: fixture("place-london-bloomsbury", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-london-bloomsbury") }],
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-london-hammersmith", keywords: "london england uk", name: "倫敦 Hammersmith 轉向箭頭", lat: 51.4927889, lon: -0.2248026, halfSizeM: 80, drivingSide: "left", country: "GB",
    summary: "含轉向關係的路口。",
    coordinate: { source: fixture("place-london-hammersmith", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-london-hammersmith") }],
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-oxford-the-plain", keywords: "oxford england uk roundabout", name: "牛津 The Plain 圓環", lat: 51.75, lon: -1.244, halfSizeM: 100, drivingSide: "left", country: "GB",
    summary: "多路交會的圓環，左側通行。",
    coordinate: { source: fixture("place-oxford-the-plain", "README.md") },
    snapshots: [{ label: "標準", path: fixture("place-oxford-the-plain") }],
    license: "ODbL-1.0", attribution: OSM },
  { id: "place-taichung-route300", keywords: "taichung 臺中 brt bus", name: "台中 300 路公車廊道", lat: 24.15635, lon: 120.661, halfSizeM: 245, drivingSide: "right", country: "TW",
    summary: "快速公車廊道的軸線、站牌與班表；沒有完整路網快照。",
    coordinate: { source: fixture("place-taichung-route300", "sources.json") },
    snapshots: [], license: "ODbL-1.0", attribution: OSM,
    notes: "站牌與班表：臺中市政府交通局，政府資料開放授權條款第 1 版。" },
  { id: "place-taichung-yingcai", keywords: "taichung 臺中", name: "台中英才路 8 路口", lat: 24.15305, lon: 120.667, halfSizeM: null, drivingSide: "right", country: "TW",
    summary: "八個路口的路段與進路子集，加交通量調查；沒有完整路網快照。",
    coordinate: { source: fixture("place-taichung-yingcai", "sources.json"), approx: true },
    snapshots: [], license: "ODbL-1.0", attribution: OSM,
    notes: "座標是快照範圍（bbox）的中心，不是路口的量測位置。" },
];

export const placeById = id => PLACES.find(place => place.id === id) ?? null;
