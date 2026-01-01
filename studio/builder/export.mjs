// Export of a compiled scenario as a zip: the package folder the C++ core reads (manifest.json, map.json, arrivals.json, ...) plus the
// scenario file, a hash list and a short how-to. Running `junction_core_cli <id>/package` (with `--actions <id>/package/actions.jsonl`
// when the package has one) on the unpacked folder gives the same replay as the interface's own run: the package files are the very
// bytes compileScenario produced. Stored zip, no dependency (package-zip.mjs).
import { compileScenario } from "./compile.mjs";
import { createZip } from "./package-zip.mjs";

export function buildExport(raw) {
  const result = compileScenario(raw);
  if (!result.ok) return { ok: false, report: result.report };
  const id = result.manifest.scenario_id.replace(/^user\//, "");
  const hasActions = Boolean(result.files["actions.jsonl"]);
  const readme = [
    `場景 ${id} 的 C++ 核心套件`,
    "",
    "package/ 是核心直接讀的套件資料夾，內容與 Studio 執行時完全相同。解壓縮後在資料夾外執行：",
    "",
    hasActions ? `  junction_core_cli ${id}/package --actions ${id}/package/actions.jsonl > replay.jsonl` : `  junction_core_cli ${id}/package > replay.jsonl`,
    "",
    "同一份套件與同一個核心得到逐位元相同的重播（可用 sha256sum replay.jsonl 比對）。",
    "scenario.json 是畫面上的場景檔（junction-user-scenario-v1），hashes.json 是各檔的 SHA-256。",
    "套件中沒有出處的預設值（車道寬、圓角半徑、號誌秒數、泊松到達等）在 Studio 的驗證報告中標為「假設」。",
    "",
  ].join("\n");
  const hashes = { scenario_sha256: result.scenario_sha256, package_sha256: result.package_sha256, files: result.hashes };
  const entries = [
    ...Object.entries(result.files).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, text]) => ({ name: `${id}/package/${name}`, data: text })),
    { name: `${id}/scenario.json`, data: `${JSON.stringify(raw, null, 2)}\n` },
    { name: `${id}/hashes.json`, data: `${JSON.stringify(hashes, null, 2)}\n` },
    { name: `${id}/README.txt`, data: readme },
  ];
  return { ok: true, id, filename: `${id}-package.zip`, zip: createZip(entries), package_sha256: result.package_sha256, scenario_sha256: result.scenario_sha256 };
}
