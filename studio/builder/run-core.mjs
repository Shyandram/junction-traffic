// Runs the C++ core (junction_core_cli) on a package directory and writes the protocol-1 JSONL replay. The core's exit code and
// stderr are returned as they are: a refusal is the answer, there is no fallback to the JS engine. $JUNCTION_LAB_WRAPPER, when
// set, is split on spaces and put in front of the command (for example a temperature guard); a wrapped run that is stopped
// reports `interrupted`.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { join } from "node:path";

export function coreCli() {
  const cli = process.env.JUNCTION_CORE_CLI;
  return cli && existsSync(cli) ? cli : null;
}

function sha256File(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path).on("data", chunk => hash.update(chunk)).on("end", () => resolve(hash.digest("hex"))).on("error", reject);
  });
}

export async function runCore({ packageDir, replayPath, flags = [], timeoutMs = 10 * 60_000 }) {
  const cli = coreCli();
  if (!cli) return { ok: false, engine: "cpp", error: "找不到 C++ 核心（環境變數 JUNCTION_CORE_CLI 沒有設定或檔案不存在）；自訂場景只用 C++ 核心執行，不退回 JS" };
  const args = [cli, packageDir];
  if (existsSync(join(packageDir, "actions.jsonl"))) args.push("--actions", join(packageDir, "actions.jsonl"));
  args.push(...flags);
  const wrapper = (process.env.JUNCTION_LAB_WRAPPER ?? "").split(" ").filter(Boolean);
  // the wrapper may print its own summary on stdout, so the core writes the replay itself through the shell
  const quote = text => `'${String(text).replaceAll("'", "'\\''")}'`;
  const command = `${args.map(quote).join(" ")} > ${quote(replayPath)} 2> ${quote(`${replayPath}.stderr`)}`;
  const child = spawn(wrapper[0] ?? "bash", wrapper.length ? [...wrapper.slice(1), "bash", "-c", command] : ["-c", command], { stdio: "ignore", detached: true });
  const started = Date.now();
  const code = await new Promise(resolve => {
    // Kill the whole process group (wrapper, shell and core), so a timed-out core never keeps running.
    const timer = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } resolve("timeout"); }, timeoutMs);
    child.on("exit", status => { clearTimeout(timer); resolve(status); });
  });
  const seconds = (Date.now() - started) / 1000;
  const { readFileSync, rmSync } = await import("node:fs");
  const stderr = existsSync(`${replayPath}.stderr`) ? readFileSync(`${replayPath}.stderr`, "utf8").trim() : "";
  rmSync(`${replayPath}.stderr`, { force: true });
  if (code !== 0) return { ok: false, engine: "cpp", exit_code: code, error: code === "timeout" ? "C++ 核心執行逾時" : `C++ 核心拒收或中止（結束代碼 ${code}）：${stderr || "沒有錯誤訊息"}`,
    interrupted: wrapper.length > 0 && code === 4, stderr: stderr.slice(0, 2000), seconds };
  const bytes = statSync(replayPath).size;
  return { ok: true, engine: "cpp", exit_code: 0, replay_path: replayPath, replay_bytes: bytes, replay_sha256: await sha256File(replayPath), seconds };
}
