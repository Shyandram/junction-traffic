import { el } from "./forms.js";
import { trustBadge } from "./trust.js";
import { PHONE_WORKSPACE } from "./shell.js";
import { countryAt } from "../render/signal-styles.js";
import { distanceText } from "../units.js";

export const ROUTE_COLORS = ["#56e7d3", "#81a8ff", "#e8bdff", "#f9d174", "#a9e384", "#ff9fbd"];
const DIAGNOSTICS = {
  driving_side_from_location: "沒有指定通行側，依地點判定為靠左通行。",
  driving_side_unknown: "無法由地點確定通行側（靠近靠左與靠右通行的交界，或位置不在所用地圖資料畫出的陸地上），先按靠右通行；請確認通行側。",
  snapshot_does_not_cover_selection: "快照未涵蓋整個選址範圍。請移動中心、縮小半寬或更新快照。",
  snapshot_coverage_unverified: "此快照未記錄邊界。可以輸入座標調整中心。",
  no_routable_roads_in_selection: "此範圍內沒有可建立車道的道路。",
  no_driveable_preview_route: "此範圍內找不到可供車輛通過的路線。",
  no_crash_placement: "本次需求使用的路線缺少近水平、筆直且至少 24 公尺的車道路段。請調整範圍或交通需求。",
  crash_lane_unavailable: "所選車道不適合目前的追撞案例。請在設定中選擇其他車道。",
  variable_oneway: "道路的單行方向會變動，目前無法建立固定通行方向。",
  busway_mode_override_unresolved: "公車專用道的通行規則無法轉譯。",
  conditional_access_unresolved: "道路有無法解析的條件式通行限制。",
  degenerate_controlled_movement: "有一個受管制的轉向無法建立有效路徑。",
  start_time_assumed: "沒有指定起始時間：此區有依時段生效的限制，按地點時區的平日時刻判定。",
  conditional_access_evaluated: "依起始時間判定條件式通行限制。",
  conditional_access_assumed: "條件式通行限制讀不懂，按保守方式處理（可能禁止通行的道路視為不通行）。",
  demand_over_entry_capacity: "有入口的車流量超過車道可承受量，進不來的車在範圍外排隊，不降低流量。",
  turn_restriction_unresolved: "無法建立此轉向限制。",
  turn_condition_always_active: "無法解析轉向限制的時段，模擬期間全時段套用此限制。",
  osm_turn_lanes_unresolved: "無法解析道路的車道轉向標記。",
  osm_turn_lanes_branch_unresolved: "車道轉向標記找不到對應的出口道路。",
  traffic_signals_without_timing: "OSM 記錄了號誌位置，時相使用模型推定值。",
  inferred_lane_counts: "車道數為推定值。",
  bus_lane_unplaced: "圖資有公車專用車道，但無法判定是哪一條，未限制車種。",
  turn_across_bus_lane: "圖資未標此轉向由哪一車道進行，由緊鄰公車專用道的一般車道轉向。",
  turn_only_from_bus_lane: "圖資只在公車專用道標此轉向，仍由緊鄰的一般車道轉向。",
  junction_priority_unverified: "無號誌路口不另設號誌：支線讓幹線（以地圖道路等級判斷），同級道路依各國規則讓行或輪流通行。現場優先權未核對。",
  junction_path_radius_below_vehicle_minimum: "部分路口轉向半徑小於車種最小迴轉半徑（停止線未後移）。",
  signal_cluster_not_merged: "這個號誌路口由多個節點組成，因轉向規則或行人穿越設定而未合併，路口內可能多出停止線。",
  junction_path_not_tangent: "部分路口動線無法做成與車道相切的連續路徑。",
  unverified_widths_lane_connections_and_road_elevation: "車道寬度、連接與道路高程為推定。",
  only_one_driveable_route: "此範圍內只找到一條可用的行車路線。",
  walkers_assumed_demand: "此地沒有行人量資料，行人數是依所選等級的假設值。",
  walk_paths_inferred: "部分街道沒有標繪人行路徑，行人沿推定的路側行走。",
  walk_way_on_carriageway_omitted: "部分步行線段落在推定的車道範圍內，未採用。",
  walk_crossing_unmarked_unbound: "未畫標線的穿越點不讓行人通過。",
  walk_crossing_unbound: "有行人穿越設施無法接到路口動線，行人不在該處穿越。",
};
// The traffic case the site form starts with (the catalog's own default, "single", is for the command line). A place opened
// from the map names no case and gets the same one.
export const siteFormProfile = options => options?.trafficProfile ?? "mixed";

const LEVELS = { blocking: "阻塞", approximation: "推定", information: "資訊" };
const TURN_REASONS = {
  unsupported_rule: "轉向規則的類型或適用對象無法解析。",
  invalid_members: "關係未能指定有效的起點、途經節點或道路及終點。",
  unresolved_lanes: "關係中的道路無法對應到相連的車道。",
};

// The import form's side: the place's own unless one is chosen, and restored as it was saved.
export const sideSelect = () => el("select", {}, ...[["", "自動（依地點）"], ["right", "靠右"], ["left", "靠左"]].map(([value, text]) => el("option", { value, text })));
export const savedSide = options => options.drivingSide || "";

// The side was not chosen and is worth saying: shown beside the status, not only inside the folded diagnostics.
export const drivingSideNote = diagnostics => diagnostics.filter(issue => issue.code.startsWith("driving_side")).map(issue => DIAGNOSTICS[issue.code]).join("");

export function diagnosticText(issue) {
  const identifiers = [
    ...(issue.relation_ids ?? (issue.relation_id ? [issue.relation_id] : [])).map(id => `關係 ${id}`),
    ...(issue.way_id ? [`道路 ${issue.way_id}`] : []), ...(issue.node_id ? [`節點 ${issue.node_id}`] : []),
    ...(issue.lane_id ? [`車道 ${issue.lane_id}`] : []), ...(issue.start_time ? [`${issue.start_time}（${issue.time_zone}）`] : []),
    ...(issue.value !== undefined ? [`${issue.key} = ${issue.value}`] : []),
  ];
  const reason = issue.code === "turn_restriction_unresolved" && TURN_REASONS[issue.reason];
  const level = issue.code === "turn_condition_always_active" ? "警告" : LEVELS[issue.level] ?? issue.level;
  const label = issue.code === "duration_too_short" ? `請將模擬時間設為至少 ${issue.min_duration_seconds} 秒，以涵蓋車輛抵達和清場。` :
    DIAGNOSTICS[issue.code] ?? issue.code;
  return [level, label, reason, ...identifiers].filter(Boolean).join("・");
}

// The chosen area in metres about its origin: a square by its half width, or its own stated rectangle.
export function areaBox({ origin, half_size_m: half, bounds }, [eastM, northM]) {
  if (!bounds) return { west: -half, south: -half, east: half, north: half };
  return { west: (bounds.minlon - origin.lon) * eastM, south: (bounds.minlat - origin.lat) * northM,
    east: (bounds.maxlon - origin.lon) * eastM, north: (bounds.maxlat - origin.lat) * northM };
}
export function areaText({ half_size_m: half, bounds }, country = null) {
  if (!bounds) return `半寬 ${distanceText(half, country)}`;
  const north = (bounds.maxlat - bounds.minlat) * 111_320;
  const east = (bounds.maxlon - bounds.minlon) * 111_320 * Math.cos((bounds.minlat + bounds.maxlat) / 2 * Math.PI / 180);
  return `固定範圍約 ${Math.round(east / 10) * 10} × ${Math.round(north / 10) * 10} m`;
}

function makeViewport(preview, width, height) {
  const { origin } = preview.area;
  const { bounds } = preview.overview;
  const [eastM, northM] = preview.overview.meters_per_degree ?? [1, 1];
  const geographic = ([lon, lat]) => [(lon - origin.lon) * eastM, (lat - origin.lat) * northM];
  const own = areaBox(preview.area, [eastM, northM]);
  const [west, south] = bounds ? geographic([bounds.minlon, bounds.minlat]) : [own.west, own.south];
  const [east, north] = bounds ? geographic([bounds.maxlon, bounds.maxlat]) : [own.east, own.north];
  const pad = width < 400 ? 20 : 32;
  const scale = Math.min((width - pad * 2) / (east - west), (height - pad * 2) / (north - south));
  const left = (width - (east - west) * scale) / 2;
  const top = (height - (north - south) * scale) / 2;
  const screen = ([x, y]) => [left + (x - west) * scale, top + (north - y) * scale];
  const location = (x, y) => {
    if (!bounds || x < left || x > width - left || y < top || y > height - top) return null;
    return { lon: origin.lon + (west + (x - left) / scale) / eastM, lat: origin.lat + (north - (y - top) / scale) / northM };
  };
  return { geographic, screen, location, scale, left, top };
}

function drawMap(canvas, preview) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!preview || width < 80 || height < 80) return null;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  const view = makeViewport(preview, width, height);
  const { geographic, screen, scale, left, top } = view;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.fillStyle = "#0b131c";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#131f2a";
  ctx.fillRect(left, top, width - left * 2, height - top * 2);
  ctx.strokeStyle = "#60788e";
  ctx.strokeRect(left, top, width - left * 2, height - top * 2);
  const line = (points, color, weight) => {
    ctx.beginPath();
    points.forEach((point, index) => index ? ctx.lineTo(...screen(point)) : ctx.moveTo(...screen(point)));
    ctx.strokeStyle = color;
    ctx.lineWidth = weight;
    ctx.stroke();
  };
  const dot = (point, color, radius) => {
    ctx.beginPath();
    ctx.arc(...screen(point), radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = "#0b131c";
    ctx.lineWidth = 2;
    ctx.stroke();
  };
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, width - left * 2, height - top * 2);
  ctx.clip();
  for (const road of preview.overview.roads) line(road.map(geographic), "#405669", 2);
  ctx.restore();
  const box = areaBox(preview.area, preview.overview.meters_per_degree ?? [1, 1]);
  const [x, y] = screen([box.west, box.north]);
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = preview.canRun ? "#c4e4e9" : "#ffa568";
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, (box.east - box.west) * scale, (box.north - box.south) * scale);
  ctx.setLineDash([]);
  for (const road of preview.roads) line(road, "#8097a8", 1.5);
  preview.routes.forEach((route, index) => {
    const color = ROUTE_COLORS[index % ROUTE_COLORS.length];
    line(route.path_m, color, 2.5);
    dot(route.path_m[0], color, 4);
  });
  dot([0, 0], "#f5f9ff", 5);
  if (preview.crash) dot(preview.crash.point_m, "#ffa568", 6);
  ctx.fillStyle = "#d7e3eb";
  ctx.font = "12px sans-serif";
  ctx.fillText("↑ 北", 12, 18);
  const barM = 10 ** Math.floor(Math.log10(Math.min(100, width / 4 / scale)));
  ctx.fillRect(12, height - 24, barM * scale, 2);
  ctx.fillText(`${barM} m`, 12, height - 9);
  return view;
}

export function createSitePreview({ onPick, dock, onRun }) {
  const info = el("section", { class: "site-preview-panel", hidden: true, "aria-label": "選址預覽資訊" });
  const canvas = el("canvas", { class: "site-preview-map", role: "img", "aria-label": "OpenStreetMap 道路、選址框與預估路線" });
  const caption = el("p", { class: "site-preview-caption" });
  const returnButton = el("button", { type: "button", text: "調整車流與設定", title: "改車流量、機車比例、種子或半寬，再按「預覽場景」更新。" });
  const close = el("button", { type: "button", text: "關閉預覽" });
  // The form's 執行場景 sits far down its tray; the preview carries its own copy so the scene can be run from here.
  const runButton = onRun ? el("button", { type: "button", class: "primary", text: "執行場景", disabled: true, title: "預覽完成後才能執行", dataset: { previewRun: "" } }) : null;
  const toolbar = el("div", { class: "site-preview-toolbar" }, el("span", {}, el("strong", { text: "選址預覽" }), " ", trustBadge()), runButton, returnButton, close);
  // What to do next, in plain words, plus the live state of the run (the form's own status line is out of sight).
  const NEXT = { ready: "下一步：按「執行場景」開始模擬。想改車流量或機車比例，按「調整車流與設定」。",
    pending: "正在準備預覽，完成後就能按「執行場景」。", failed: "預覽失敗。按「調整車流與設定」修改後再試一次。" };
  returnButton.addEventListener("click", () => { if (dock?.dataset) delete dock.dataset.formAway; });
  const nextStep = el("p", { class: "site-preview-next", text: NEXT.ready });
  const statusLine = el("p", { class: "site-preview-status", role: "status", "aria-live": "polite", hidden: true });
  // The motorcycle share this scene will use and where it comes from (a run's own setting, a place or country default, or the assumption).
  const mixLine = el("p", { class: "site-preview-mix", hidden: true, dataset: { motorcycleMix: "" } });
  const inlineMap = dock ? null : el("div", { class: "site-preview-inline" }, canvas, caption);
  const mapButton = dock ? el("button", { type: "button", text: "在地圖選點" }) : null;
  if (dock) dock.append(toolbar, nextStep, mixLine, statusLine, canvas, caption);
  let preview, view;
  let pending = false;
  let failed = false;
  let visible = true;
  // With the form's sheet shut (a phone, or a place just opened from the list) the dock also carries the waiting and failed states.
  const setVisibility = () => {
    if (!dock) return;
    const waiting = (pending || failed) && (dock.dataset?.formAway || window.matchMedia(PHONE_WORKSPACE).matches);
    dock.hidden = !(preview || waiting) || !visible;
    nextStep.textContent = NEXT[failed ? "failed" : preview ? "ready" : "pending"];
    statusLine.classList.toggle("failed", failed);
  };
  const redraw = () => { view = drawMap(canvas, preview); };
  const resize = new ResizeObserver(redraw);
  resize.observe(canvas);
  const reveal = () => { visible = true; setVisibility(); redraw(); };
  const dismiss = () => { visible = false; setVisibility(); };
  const returnToForm = () => dock.dispatchEvent(new Event("site-preview-form-request", { bubbles: true }));
  close.addEventListener("click", () => { dismiss(); returnToForm(); });
  returnButton.addEventListener("click", returnToForm);
  runButton?.addEventListener("click", () => onRun());
  const setRunnable = enabled => {
    if (!runButton) return;
    runButton.disabled = !enabled;
    runButton.title = enabled ? "用目前的設定執行場景" : "預覽完成後才能執行（正在更新預覽，或有阻塞診斷要先處理）";
  };
  const setStatus = text => {
    statusLine.textContent = text ?? "";
    statusLine.hidden = !text;
  };
  dock?.addEventListener("site-preview-dismiss", dismiss);
  mapButton?.addEventListener("click", () => {
    reveal();
    mapButton.dispatchEvent(new Event("site-preview-map-request", { bubbles: true }));
  });
  canvas.addEventListener("click", event => {
    const point = !pending && view?.location(event.offsetX, event.offsetY);
    if (point) onPick(point);
  });

  const show = data => {
    preview = data;
    pending = failed = false;
    info.removeAttribute("aria-busy");
    info.hidden = !data;
    setVisibility();
    if (!data) return;
    const { area, canRun, candidateCount, crash, diagnostics, routes, signals, source, sourceRecord, traffic } = data;
    const resolution = `中心 ${area.origin.lat.toFixed(6)}, ${area.origin.lon.toFixed(6)}・${areaText(area, countryAt(area.origin.lat, area.origin.lon, area.driving_side))}`;
    caption.textContent = `${resolution}。${data.overview.bounds ? "在快照框內點選中心，也可在設定輸入座標。" : "可在設定輸入座標。"}${crash ? "橙色標記為追撞路段。" : ""}`;
    canvas.classList.toggle("pickable", Boolean(data.overview.bounds));
    mixLine.textContent = traffic.motorcycleMix?.text ?? "";
    mixLine.title = traffic.motorcycleMix?.detail ?? "";
    mixLine.hidden = !traffic.motorcycleMix;
    const phases = signals.length ? el("details", { class: "site-preview-details" },
      el("summary", { text: `推定時相（${signals.length} 組週期）` }),
      el("ul", {}, signals.map(({ cycle_s, phases }, index) => el("li", {},
        `週期 ${index + 1}・${cycle_s} 秒`, el("ul", {}, phases.map(phase => el("li", { text:
          `${phase.group_id} 綠燈 ${phase.green_from_s}–${phase.green_until_s} 秒` }))))))) :
      el("p", { text: "選址範圍內沒有推定號誌時相。" });
    const issues = [...diagnostics].sort((a, b) => Number(b.level === "blocking") - Number(a.level === "blocking"));
    const issuesBox = el("details", { class: "site-preview-diagnostics", open: !canRun },
      el("summary", { text: `診斷（${issues.length} 項）` }), el("ul", {}, issues.map(issue =>
        el("li", { text: diagnosticText(issue), dataset: { level: issue.level } }))));
    const sourceLink = el("a", { href: source.attribution_url, target: "_blank", rel: "noopener", text: "© OpenStreetMap contributors · ODbL 1.0" });
    const provenance = el("details", { class: "site-preview-details" }, el("summary", { text: "圖資與來源紀錄" }),
      el("p", { text: `快照 ${data.snapshot.path}` }), el("p", { text: `SHA-256 ${source.sha256}` }),
      source.source_url ? el("p", { text: source.source_url }) : null,
      sourceRecord ? el("p", { text: `來源紀錄 ${sourceRecord.path}・SHA-256 ${sourceRecord.sha256}` }) : null);
    const content = [inlineMap, mapButton, el("p", { text: resolution }),
      el("p", {}, sourceLink, source.snapshot_time ? `・${source.snapshot_time}` : ""), provenance,
      el("p", { text: `種子 ${traffic.seed}・${traffic.trips} 旅次・使用 ${routes.length}／${candidateCount} 條路線${traffic.clearanceSeconds ? `・清場 ${traffic.clearanceSeconds} 秒` : ""}` }),
      traffic.motorcycleMix ? el("p", { text: traffic.motorcycleMix.text, title: traffic.motorcycleMix.detail ?? "" }) : null,
      crash ? el("p", { text: `追撞車道 ${crash.lane_id}・後車初速 ${crash.rear_initial_kmh} km/h` }) : null,
      routes.length ? el("ul", { class: "site-preview-routes", "aria-label": "本次使用的候選路線" }, routes.map((route, index) => {
        const mark = el("span", { "aria-hidden": "true", text: "●" });
        mark.style.color = ROUTE_COLORS[index % ROUTE_COLORS.length];
        const text = `路線 ${index + 1}・${Math.round(route.length_m)} m${route.motorcycle_allowed ? "・可通行機車" : ""}`;
        return el("li", { title: route.lane_ids.join(" → ") }, mark, ` ${text}`);
      })) : null, phases, issuesBox];
    info.replaceChildren(...content.filter(Boolean));
    redraw();
  };
  const setPending = () => {
    pending = true;
    failed = false;
    info.setAttribute("aria-busy", "true");
    canvas.classList.remove("pickable");
    if (preview) caption.textContent = "設定已變更，正在更新選址預覽。";
    setVisibility();
  };
  // The preview request failed: drop the old picture; the reason arrives through setStatus().
  const fail = () => {
    show(null);
    failed = true;
    canvas.width = canvas.width; // clears the drawing
    caption.textContent = "";
    mixLine.hidden = true;
    setVisibility();
  };
  return { element: info, show, fail, reveal, dismiss, setPending, setRunnable, setStatus };
}
