// One experiment run of a Studio sandbox scenario on the C++ core (v0.6 T13 Step 5, decision U2): export the package with the Studio
// defaults (studio/builder/sandbox-open.mjs STUDIO_DEFAULTS), write it, stream the core's replay and read the measures from it.
// The JS engine (studio/lab/sandbox-run.mjs) stays only as the internal `engine: "js"` of runTarget, for G29 and tests.
//
// Metric names keep the JS sandbox's vocabulary where the replay has the number (`completed`, `meanTravel`, `averageSpeed`), plus the
// replay's own `events.*`, `agents.*`, `duration_s` and the `traffic.*` measures. Not carried over: `rider.*` (the core reports rider
// outcomes in `events.rider_outcome`) and the JS engine's near-miss and maneuver counters, which the core does not have.
// A scene with a script (the crash scene) needs a live session to send it, so an offline run has no scripted braking; the run says so.
import { join } from "node:path";

import { writePackage } from "../builder/compile.mjs";
import { STUDIO_DEFAULTS } from "../builder/sandbox-open.mjs";
import { sandboxPackage } from "../builder/sandbox-package.mjs";
import { cppBinary, streamReplay } from "./execute.mjs";
import { replayMetrics } from "./metrics.mjs";
import { analyzeReplayFile } from "./traffic-measures.mjs";

const lastLine = text => String(text).split(/\r?\n/).filter(line => line.trim()).at(-1) ?? null;

export async function runSandboxOnCore({ scenario, settings, durationS, workRoot, replayPath, wrapper = null, wrapperAbortCode = null, onChild, isCancelled, warnings }) {
  const cli = cppBinary("cpp");
  if (!cli) throw new Error("找不到 C++ 核心（環境變數 JUNCTION_CORE_CLI 沒有設定）；沙盒只用 C++ 核心執行，不退回 JS");
  const built = sandboxPackage({ scenarioId: scenario, settings, durationS, ...STUDIO_DEFAULTS });
  if (built.scripts.length) warnings.push(`sandbox-script-not-run:${scenario}`);
  const packageDir = writePackage(join(workRoot, "package"), built.files);
  let stderr = null;
  try {
    await streamReplay([packageDir], replayPath, { executable: cli, wrapper, onChild, onStderr: chunk => { stderr = lastLine(chunk) ?? stderr; }, isCancelled });
  } catch (error) {
    const aborted = Boolean(wrapper) && wrapperAbortCode !== null && error.exitCode === wrapperAbortCode;
    const text = Number.isInteger(error.exitCode) ? `C++ 核心拒收或中止（結束代碼 ${error.exitCode}）：${stderr || error.message}` : `C++ 核心無法執行：${error.message}`;
    throw Object.assign(new Error(text), { exitCode: error.exitCode, aborted });
  }
  if (isCancelled?.()) return { command: [cli, "<package>"], metrics: [] };
  const analysis = await analyzeReplayFile(replayPath, {});
  let skipped = analysis.skipped ?? 0;
  const generic = await replayMetrics(replayPath, { onSkipped: count => { skipped += count; } });
  if (skipped) warnings.push(`replay-lines-skipped:${skipped}`);
  const measure = name => analysis.measures.find(item => item.name === `traffic.${name}`)?.value;
  const named = [["completed", measure("completed_count"), "count"], ["meanTravel", measure("travel_time_mean_s"), "s"],
    ["averageSpeed", measure("mean_speed_kmh") === undefined ? undefined : measure("mean_speed_kmh") / 3.6, "m/s"]]
    .filter(([, value]) => value !== undefined).map(([name, value, unit]) => ({ name, value, unit, source: "sandbox" }));
  const traffic = analysis.measures.map(({ name, value, unit }) => ({ name, value, unit, source: "traffic" }));
  return { command: [cli, "<package>"], metrics: [...named, ...traffic, ...generic] };
}
