// One repo-document source per legacy engine table. Each cites the file whose values were snapshotted into ../legacy.js.
import { LEGACY } from "../legacy.js";

const RETRIEVED = "2026-11-24";

// Models whose parameters each table feeds today.
const SUPPORTS = {
  sandbox: ["idm-sandbox", "pedestrian-walk", "rider-separation", "articulated-rigid-outline"],
  corridor: ["corridor-longitudinal", "articulated-rigid-outline"],
  physics_vehicle: ["planar-two-axle", "single-track-lean"],
  physics_damage: ["campbell-zones"],
  physics_traffic_mass: ["planar-two-axle", "single-track-lean"],
  render_height: ["box-template"],
  weather_surface: ["surface-friction-states", "horne-hydroplaning"],
  weather_conditions: ["koschmieder-visibility", "horne-hydroplaning"],
};

export const SOURCES = Object.entries(LEGACY).map(([engine, table]) => ({
  id: table.source,
  kind: "repo-document",
  title: `${table.path} 的 ${table.symbol}：現有引擎數值`,
  publisher: "Junction 專案（本儲存庫）",
  url: table.path,
  retrieved: RETRIEVED,
  applies: `引擎 ${engine} 目前使用的車種、人員或天氣數值`,
  supports: SUPPORTS[engine],
  note: `數值快照見 library/data/legacy.js，由 library/legacy.test.mjs 逐項比對引擎匯出。${table.note}`,
}));
