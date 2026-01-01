// v0.5 Task 2a: a lock-step driver for one junction_core_cli child on --stdin-actions. It sends one action line per tick and
// reads one frame line, keeps no frames, and reports byte counts and the child's own memory (VmRSS and VmHWM from /proc).
// It adds no model value and changes nothing in the core; the probe uses it only to measure.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

export const procKiB = (pid, key) => {
  try {
    const line = readFileSync(`/proc/${pid}/status`, "utf8").split("\n").find(row => row.startsWith(`${key}:`));
    return line ? Number(line.split(/\s+/)[1]) : null;
  } catch { return null; }
};

export class CoreDriver {
  #child; #chunks = []; #queued = 0; #lineReady = false; #waiter = null; #exit = null; #stderr = ""; #ended = false; #spawned;
  constructor(cli, packageDir) {
    this.#spawned = process.hrtime.bigint();
    this.#child = spawn(cli, [packageDir, "--stdin-actions"], { stdio: ["pipe", "pipe", "pipe"] });
    this.pid = this.#child.pid;
    this.#child.stdin.on("error", () => {});
    this.#child.stderr.on("data", chunk => { if (this.#stderr.length < 4000) this.#stderr += chunk; });
    this.#child.stdout.on("data", chunk => { this.#chunks.push(chunk); this.#queued += chunk.length; if (chunk.includes(10)) { this.#lineReady = true; this.#wake(); } });
    this.#child.on("close", (code, signal) => { this.#exit = { code, signal }; this.#wake(); });
    this.#child.on("error", error => { this.#exit = { code: -1, signal: null, spawn_error: error.message }; this.#wake(); });
  }
  #wake() { const wake = this.#waiter; this.#waiter = null; if (wake) wake(); }
  get exit() { return this.#exit; }
  get stderr() { return this.#stderr.trim(); }
  // One line (without the newline) as a Buffer, or null when the child exited before a full line arrived.
  async readLine() {
    for (;;) {
      if (this.#lineReady) {
        const joined = this.#chunks.length === 1 ? this.#chunks[0] : Buffer.concat(this.#chunks);
        const at = joined.indexOf(10);
        const line = joined.subarray(0, at);
        const rest = joined.subarray(at + 1);
        this.#chunks = rest.length ? [rest] : [];
        this.#queued = rest.length;
        this.#lineReady = rest.includes(10);
        return line;
      }
      if (this.#exit) return null;
      await new Promise(resolve => { this.#waiter = resolve; });
    }
  }
  // Send one action line and wait for the answer. Returns { line, bytes, parse_ms: null } or { line: null } when the core stopped.
  async step(input) {
    if (this.#exit) return { line: null };
    this.#child.stdin.write(`${typeof input === "string" ? input : JSON.stringify(input)}\n`);
    const line = await this.readLine();
    return { line, bytes: line ? line.length + 1 : 0 };
  }
  hwm_kib() { return procKiB(this.pid, "VmHWM"); }
  rss_kib() { return procKiB(this.pid, "VmRSS"); }
  seconds_since_spawn() { return Number(process.hrtime.bigint() - this.#spawned) / 1e9; }
  async close() {
    if (this.#ended) return;
    this.#ended = true;
    try { this.#child.stdin.end(); } catch { /* closed */ }
    const stopped = new Promise(resolve => { if (this.#exit) resolve(); else this.#child.once("close", resolve); });
    const timer = setTimeout(() => { try { this.#child.kill("SIGKILL"); } catch { /* gone */ } }, 3000);
    await stopped;
    clearTimeout(timer);
  }
  kill() { try { this.#child.kill("SIGKILL"); } catch { /* gone */ } }
}
