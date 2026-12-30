// Start a browser or a server that ends with this script, however this script ends. A handler in the script is not enough (SIGKILL,
// a runner's time limit): a small shell beside the program holds a pipe from this process, and when the pipe closes, as it does when
// this process is gone, it kills the program's whole process group. Not on Windows, which has no process groups of this kind.
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";

// $0 is a name for the shell, "$@" the program and its arguments. Descriptor 3 is the pipe; the program does not get it.
const GUARD = '"$@" 3<&- & program=$!\n{ read -r _ <&3; kill -9 0; } >/dev/null 2>&1 & watcher=$!\nexec 3<&-\n' +
  'wait $program; status=$?\nkill $watcher 2>/dev/null\nexit $status';

export function spawnGuarded(file, args, options = {}) {
  if (process.platform === "win32") return spawn(file, args, options);
  const stdio = Array.isArray(options.stdio) ? options.stdio.slice(0, 3) : Array(3).fill(options.stdio ?? "pipe");
  const child = spawn("sh", ["-c", GUARD, "guard", file, ...args], { ...options, detached: true, stdio: [...stdio, "pipe"] });
  child.stdio[3]?.on("error", () => {});
  return child;
}

// The program and everything it started.
export function stopGuarded(child) {
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch { /* already gone */ }
}

// A script's scratch folders (a browser profile, say) go when the script ends, however it ends: the same kind of shell holds a
// pipe from this process, and when it closes it first kills the groups it was told of (guarded children, which may still be
// writing there) and then removes exactly the paths it was given. It has a group of its own, so that stopping the script's
// group does not stop it.
const REMOVE = 'groups=; while read -r group; do groups="$groups $group"; done\n' +
  'for group in $groups; do kill -9 -- "-$group" 2>/dev/null; done\n' +
  'sleep 0.5; rm -rf -- "$@" 2>/dev/null || { sleep 2; rm -rf -- "$@"; }';

export function removeAtEnd(paths) {
  if (process.platform === "win32") {
    process.on("exit", () => { for (const path of paths) rmSync(path, { recursive: true, force: true }); });
    return { alsoStop() {} };
  }
  const shell = spawn("sh", ["-c", REMOVE, "remove", ...paths], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
  shell.stdin.on("error", () => {});
  shell.unref();
  shell.stdin.unref?.();
  return { alsoStop(child) { if (child.pid) shell.stdin.write(`${child.pid}\n`); } };
}
