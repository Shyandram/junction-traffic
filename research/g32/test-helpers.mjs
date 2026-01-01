// Shared test helpers for the G32 phase A modules. Not locked; used by research/g32-*.test.mjs.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const REPO_ROOT = join(import.meta.dirname, "..", "..");
const made = [];
process.on("exit", () => { for (const dir of made) try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });

const GIT = ["-c", "user.name=g32-test", "-c", "user.email=g32-test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"];
const git = (dir, ...args) => execFileSync("git", [...GIT, ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const dirOf = (repo) => typeof repo === "string" ? repo : repo.dir;

export function write(repo, rel, text) {
  const file = join(dirOf(repo), rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

export function tmp(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "g32-"));
  made.push(dir);
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  return dir;
}

export function tempGitRepo(files) {
  const dir = tmp({});
  git(dir, "init", "-q", "-b", "main");
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "base");
  return { dir, base: git(dir, "rev-parse", "HEAD") };
}

export function commit(repo, files, message = "commit") {
  for (const [rel, text] of Object.entries(files)) write(repo, rel, text);
  git(dirOf(repo), "add", "-A");
  git(dirOf(repo), "commit", "-q", "--allow-empty", "-m", message);
  return git(dirOf(repo), "rev-parse", "HEAD");
}

// Commit on `branch` (created from the current HEAD when absent), then return to the branch we were on.
export function branchCommit(repo, branch, files) {
  const dir = dirOf(repo);
  const previous = git(dir, "rev-parse", "--abbrev-ref", "HEAD");
  let exists = true;
  try { git(dir, "rev-parse", "--verify", "-q", `refs/heads/${branch}`); } catch { exists = false; }
  git(dir, "checkout", "-q", ...(exists ? [branch] : ["-b", branch]));
  try { return commit(repo, files, `commit on ${branch}`); } finally { git(dir, "checkout", "-q", previous); }
}

// Copy the named repo files (paths relative to the repository root) into a temporary root, then apply `mutate(root)`.
export function withCopy(files, mutate = () => {}) {
  const root = tmp({});
  for (const rel of files) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    copyFileSync(join(REPO_ROOT, rel), join(root, rel));
  }
  mutate(root);
  return root;
}

export function appendByte(root, rel) {
  const file = join(root, rel);
  writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from("\n")]));
}

export function setJson(root, rel, fn) {
  const file = join(root, rel);
  const value = JSON.parse(readFileSync(file, "utf8"));
  const next = fn(value);
  writeFileSync(file, `${JSON.stringify(next === undefined ? value : next, null, 2)}\n`);
}

export function prependLine(root, rel, line) {
  const file = join(root, rel);
  writeFileSync(file, `${line}\n${readFileSync(file, "utf8")}`);
}

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
