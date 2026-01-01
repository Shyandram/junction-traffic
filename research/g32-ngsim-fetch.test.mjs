// G32 phase A Task 13: hardened US-101 downloader and counts-only error/log wrappers.
// All HTTP calls use an injected fake fetchImpl; no network access occurs.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadLocked } from "./g32/acceptance.mjs";
import { NgsimPageError, logCounts, wrapUnexpected } from "./g32/counts-only.mjs";
import {
  BASE,
  EXPECTED_ROWS,
  FETCH_TIMEOUT_S,
  MIN_SPACING_S,
  PAGE,
  PAGES,
  USER_AGENT,
  checkPage,
  countUrl,
  fetchUs101,
  MIN_FREE_BYTES,
  NETWORK_RETRIES,
  isRetryableNetworkError,
  STORE_MOUNT,
  main,
  pageUrl,
  parseCount,
} from "./g32/ngsim-fetch.mjs";

const FETCH_FILE = join(import.meta.dirname, "g32/ngsim-fetch.mjs");
const cols = loadLocked("B").select_columns;
const HEADER = cols.join(",");
const SENTINEL = "SENTINEL-ROW-CONTENT-9137";
const VALID_ROW = cols.map((c) => (c === "location" ? "us-101" : "1")).join(",");
const TINY_COLS = ["location"];
const tinyLockLoader = () => ({ select_columns: TINY_COLS });

const tempRoots = [];
after(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

function emptyStore() {
  const dir = mkdtempSync(join(tmpdir(), "g32-store-"));
  tempRoots.push(dir);
  return dir;
}

function tempLink() {
  const dir = mkdtempSync(join(tmpdir(), "g32-link-"));
  tempRoots.push(dir);
  return join(dir, "ngsim-us101");
}

const pageCache = new Map();
function csvPage(n, { foreign, malformed } = {}) {
  if (!foreign && !malformed) {
    let cached = pageCache.get(n);
    if (!cached) {
      cached = n === 0 ? `${HEADER}\n` : `${HEADER}\n${Array(n).fill(VALID_ROW).join("\n")}\n`;
      pageCache.set(n, cached);
    }
    return cached;
  }
  const rows = Array(n).fill(VALID_ROW);
  if (foreign) {
    const foreignRow = cols.map((c) => (c === "location" ? `other-site-${foreign}` : "1")).join(",");
    if (rows.length > 0) rows[0] = foreignRow;
    else rows.push(foreignRow);
  }
  if (malformed) {
    const badRow = `1,2,"${malformed}`;
    if (rows.length > 0) rows[rows.length - 1] = badRow;
    else rows.push(badRow);
  }
  return `${HEADER}\n${rows.join("\n")}\n`;
}

const tinyCache = new Map();
function tinyCsvPage(n) {
  let cached = tinyCache.get(n);
  if (!cached) {
    cached = n === 0 ? "location\n" : `location\n${Array(n).fill("us-101").join("\n")}\n`;
    tinyCache.set(n, cached);
  }
  return cached;
}

function tinyPagesWith(overrides = {}) {
  const pages = Array.from({ length: PAGES }, (_, i) => tinyCsvPage(i === PAGES - 1 ? EXPECTED_ROWS - (PAGES - 1) * PAGE : PAGE));
  for (const [k, v] of Object.entries(overrides)) pages[Number(k)] = v;
  return pages;
}

function pagesWith(overrides = {}) {
  const pages = Array.from({ length: PAGES }, (_, i) => csvPage(i === PAGES - 1 ? EXPECTED_ROWS - (PAGES - 1) * PAGE : PAGE));
  for (const [k, v] of Object.entries(overrides)) pages[Number(k)] = v;
  return pages;
}

function mockFetch(calls, { count = String(EXPECTED_ROWS), countBody, pages = pagesWith({}), status = 200 } = {}, onCall) {
  return async (url, init = {}) => {
    calls.push({ url, headers: { ...(init.headers ?? {}) }, redirect: init.redirect, hasSignal: init.signal instanceof AbortSignal });
    if (onCall) onCall(url, init);
    if (status !== 200) {
      return { status, ok: false, text: async () => "http-error" };
    }
    if (url === countUrl()) {
      return { status: 200, ok: true, text: async () => countBody ?? JSON.stringify([{ count: String(count) }]) };
    }
    const m = /[?&]\$offset=(\d+)/.exec(url);
    const idx = m ? Number(m[1]) / PAGE : -1;
    return { status: 200, ok: true, text: async () => pages[idx] };
  };
}

function opts(overrides = {}, t) {
  let clock = 0;
  const storeDir = overrides.storeDir ?? emptyStore();
  const linkPath = overrides.linkPath ?? tempLink();
  if (t) {
    t.after(() => {
      rmSync(storeDir, { recursive: true, force: true });
      rmSync(join(linkPath, ".."), { recursive: true, force: true });
    });
  }
  return {
    storeDir,
    linkPath,
    fetchImpl: mockFetch([], {}),
    sleep: async (s) => { clock += s * 1000; },
    now: () => clock,
    storeDev: statSync(tmpdir()).dev,
    freeBytes: () => 1e12,
    log: () => {},
    ...overrides,
  };
}

test("g32 countUrl and pageUrl are exactly the registered templates", () => {
  assert.equal(BASE, "https://data.transportation.gov/resource/8ect-6jqj");
  assert.equal(EXPECTED_ROWS, 4_802_933);
  assert.equal(PAGE, 50_000);
  assert.equal(PAGES, 97);
  assert.equal(MIN_SPACING_S, 41);
  assert.equal(FETCH_TIMEOUT_S, 120);
  assert.equal(USER_AGENT, "research-fetch/1.0");
  assert.equal(countUrl(), "https://data.transportation.gov/resource/8ect-6jqj.json?$select=count(*)&$where=location%3D%27us-101%27");
  assert.equal(
    pageUrl(0),
    `https://data.transportation.gov/resource/8ect-6jqj.csv?$select=${cols.join(",")}&$where=location%3D%27us-101%27&$order=:id&$limit=50000&$offset=0`,
  );
  assert.ok(cols.includes("location"));
  assert.equal(pageUrl(4_800_000).endsWith("&$offset=4800000"), true);
});

test("g32 pageUrl rejects an offset that is not a multiple of 50000 or beyond 4800000", () => {
  for (const o of [1, 49_999, 4_850_000, -50_000, 1.5]) {
    assert.throws(() => pageUrl(o), /offset/);
  }
});

test("g32 parseCount reads the string count and rejects anything else without quoting it", () => {
  assert.equal(parseCount('[{"count":"4802933"}]'), 4_802_933);
  for (const bad of ["not json " + SENTINEL, "[]", '[{"count":"x"}]', '[{"count":""}]', '[{"count":null}]']) {
    try {
      parseCount(bad);
      assert.fail();
    } catch (e) {
      assert.ok(e instanceof NgsimPageError);
      assert.ok(!e.message.includes(SENTINEL));
    }
  }
});

test("g32 checkPage validates header, quotes, column count, location, and page row count", () => {
  assert.deepEqual(checkPage(csvPage(50_000), 0), { rows: 50_000 });
  assert.deepEqual(checkPage(csvPage(2_933), 96), { rows: 2_933 });
  assert.throws(() => checkPage(csvPage(49_999), 0), NgsimPageError);
  assert.throws(() => checkPage(csvPage(50_000, { foreign: SENTINEL }), 2), /page 2/);
  const quoted = `${cols.map((c) => `"${c}"`).join(",")}\n${Array(2_933).fill(cols.map((c) => (c === "location" ? '"us-101"' : "1")).join(",")).join("\n")}\n`;
  assert.deepEqual(checkPage(quoted, 96), { rows: 2_933 });
});

test("g32 a count other than 4802933 aborts before any row request", async () => {
  const calls = [];
  const f = mockFetch(calls, { count: "4802932" });
  await assert.rejects(fetchUs101(opts({ fetchImpl: f })), /count/);
  assert.deepEqual(calls.map((c) => c.url), [countUrl()]);
});

test("g32 a foreign location on page 3 aborts, writes nothing for that page, and leaks no content", async () => {
  const logs = [];
  const dir = emptyStore();
  const f = mockFetch([], { pages: pagesWith({ 3: csvPage(50_000, { foreign: SENTINEL }) }) });
  let err;
  try {
    await fetchUs101(opts({ fetchImpl: f, storeDir: dir, log: (x) => logs.push(JSON.stringify(x)) }));
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof NgsimPageError);
  assert.match(err.message, /page 3/);
  for (const s of [err.message, err.stack ?? "", ...logs, ...readdirSync(dir)]) {
    assert.ok(!String(s).includes(SENTINEL));
    assert.ok(!/other-site/.test(String(s)));
  }
  assert.ok(!existsSync(join(dir, "page-003.csv")) && !readdirSync(dir).some((n) => n.endsWith(".part")));
});

test("g32 malformed, truncated and non-JSON responses never leak their content", async () => {
  for (const make of [
    () => ({ pages: pagesWith({ 0: csvPage(10, { malformed: SENTINEL }) }) }),
    () => ({ pages: pagesWith({ 0: `${HEADER}\n1,2,"${SENTINEL}` }) }),
    () => ({ countBody: `<html>${SENTINEL}` }),
  ]) {
    const logs = [];
    let err;
    try {
      await fetchUs101(opts({ fetchImpl: mockFetch([], make()), log: (x) => logs.push(JSON.stringify(x)) }));
    } catch (e) {
      err = e;
    }
    assert.ok(err);
    for (const s of [err.message, err.stack ?? "", String(err.cause ?? ""), ...logs]) {
      assert.ok(!String(s).includes(SENTINEL));
    }
  }
});

test("g32 a wrapped unexpected error carries only stage, page and class", async () => {
  const e = await wrapUnexpected(async () => {
    throw new SyntaxError(`bad ${SENTINEL}`);
  }, { stage: "page", page: 7 }).catch((x) => x);
  assert.equal(e.message, "ngsim: unexpected failure at page page 7 (error class SyntaxError)");
  assert.equal(e.cause, undefined);
  assert.ok(!e.message.includes(SENTINEL));
});

test("g32 logCounts accepts integers and booleans only", () => {
  const out = [];
  logCounts((x) => out.push(x), { page: 3, rows: 50_000, ok: true });
  assert.deepEqual(out, [{ page: 3, rows: 50_000, ok: true }]);
  assert.throws(() => logCounts(() => {}, { note: "text" }), /counts/);
  assert.throws(() => logCounts(() => {}, { rows: 1.5 }), /counts/);
});

test("g32 a total other than 4802933 voids every page", async (t) => {
  const dir = emptyStore();
  const f = mockFetch([], { pages: tinyPagesWith({ 96: tinyCsvPage(2_932) }) });
  await assert.rejects(fetchUs101(opts({ fetchImpl: f, storeDir: dir, lockLoader: tinyLockLoader }, t)), /2,?933|rows/);
  assert.deepEqual(readdirSync(dir), []);
});

test("g32 consecutive requests are spaced by at least 41 s, including count to page 0", async (t) => {
  const times = [];
  let clock = 0;
  const f = mockFetch([], { pages: tinyPagesWith({}) }, () => times.push(clock));
  await fetchUs101(opts({ fetchImpl: f, lockLoader: tinyLockLoader, now: () => clock, sleep: async (s) => { clock += s * 1000; } }, t));
  assert.equal(times.length, 98);
  for (let i = 1; i < times.length; i++) {
    assert.ok(times[i] - times[i - 1] >= 41_000);
  }
});

test("g32 every request carries the generic user agent, redirect error, timeout signal, and nothing project-specific", async (t) => {
  const calls = [];
  await fetchUs101(opts({ fetchImpl: mockFetch(calls, { pages: tinyPagesWith({}) }), lockLoader: tinyLockLoader }, t));
  assert.equal(calls.length, 98);
  assert.ok(calls.every((c) => c.headers["User-Agent"] === "research-fetch/1.0"));
  assert.ok(calls.every((c) => c.redirect === "error"));
  assert.ok(calls.every((c) => c.hasSignal === true));
  assert.ok(!new RegExp(`junction|${userInfo().username}`, "i").test(JSON.stringify(calls.map((c) => c.headers))));
});

test("g32 a non-200 response or 302 redirect aborts without retry", async (t) => {
  for (const status of [429, 302]) {
    const calls = [];
    await assert.rejects(fetchUs101(opts({ fetchImpl: mockFetch(calls, { status }), lockLoader: tinyLockLoader }, t)), /status|429|302/);
    assert.equal(calls.length, 1);
  }
  const calls = [];
  const redirectThrower = async (url, init) => {
    calls.push({ url, redirect: init?.redirect });
    throw new TypeError("redirect mode is set to error");
  };
  await assert.rejects(fetchUs101(opts({ fetchImpl: redirectThrower, lockLoader: tinyLockLoader }, t)), /unexpected failure at count \(error class TypeError\)/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].redirect, "error");
});

test("g32 the store must be on the data device, have free space and be empty (G32A-28)", async () => {
  await assert.rejects(fetchUs101(opts({ storeDev: -1 })), /data device/);
  const calls = [];
  await assert.rejects(fetchUs101(opts({ freeBytes: () => MIN_FREE_BYTES - 1, fetchImpl: mockFetch(calls, {}) })), /free space/);
  assert.deepEqual(calls, []);
  assert.equal(STORE_MOUNT, fileURLToPath(new URL("../", import.meta.url)));
  assert.ok(isAbsolute(STORE_MOUNT));
  const dir = emptyStore();
  writeFileSync(join(dir, "x"), "");
  await assert.rejects(fetchUs101(opts({ storeDir: dir })), /empty/);
});

test("g32 the symlink is absolute and points at the store", async (t) => {
  const dir = emptyStore();
  const link = tempLink();
  const res = await fetchUs101(opts({ storeDir: dir, linkPath: link, fetchImpl: mockFetch([], { pages: tinyPagesWith({}) }), lockLoader: tinyLockLoader }, t));
  assert.deepEqual(res, { pages: 97, rows: 4_802_933 });
  assert.equal(readlinkSync(link), resolve(dir));
  assert.ok(isAbsolute(readlinkSync(link)));
});

test("g32 the module has no export or v3 route and no override hook", () => {
  const src = readFileSync(FETCH_FILE, "utf8");
  for (const bad of ["export.csv", "rows.csv", "api/v3", "api/views", "process.env", 'process.argv.includes("--url']) {
    assert.ok(!src.includes(bad), bad);
  }
});

test("g32 the CLI rejects --url, --lock-root and unknown flags with exit code 2", async () => {
  for (const argv of [["--url", "x"], ["--store", "/tmp/x", "--bogus"], ["--store", "/tmp/x", "--lock-root", "/tmp/y"], []]) {
    const out = [];
    const err = [];
    assert.equal(await main({ argv, out: { write: (x) => out.push(x) }, err: { write: (x) => err.push(x) } }), 2);
  }
  assert.equal(spawnSync(process.execPath, [FETCH_FILE, "--url", "x"]).status, 2);
  assert.doesNotMatch(readFileSync(FETCH_FILE, "utf8"), /lock-root|lockRoot/);
});

test("g32 fetchUs101 refuses to start when the lock loader throws, and requests nothing", async () => {
  const calls = [];
  await assert.rejects(
    fetchUs101(opts({
      fetchImpl: mockFetch(calls, {}),
      lockLoader: () => {
        throw new Error("G32 lock B is not locked: ngsim-detector.mjs differs from ngsim.lock.json");
      },
    })),
    /lock B is not locked/,
  );
  assert.deepEqual(calls, []);
  const err = [];
  assert.notEqual(
    await main({
      argv: ["--store", emptyStore()],
      deps: {
        lockLoader: () => {
          throw new Error("G32 lock B is not locked: x");
        },
      },
      out: { write() {} },
      err: { write: (x) => err.push(x) },
    }),
    0,
  );
  assert.match(err.join(""), /lock B is not locked/);
});

test("g32 checkPage rejects headers that drop, add, or reorder columns relative to select_columns without leaking header text", () => {
  const reordered = [...cols.slice(1), cols[0]].join(",");
  const dropped = cols.slice(0, -1).join(",");
  const added = `${HEADER},${SENTINEL}`;
  for (const hdr of [reordered, dropped, added]) {
    let err;
    try {
      checkPage(`${hdr}\n${VALID_ROW}\n`, 0);
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof NgsimPageError);
    assert.match(err.message, /page 0/);
    assert.ok(!err.message.includes(SENTINEL));
  }
});

test("g32 fetchUs101 fails closed when an injected lockLoader omits select_columns or location", async () => {
  for (const bad of [{}, null, { select_columns: [] }, { select_columns: ["vehicle_id"] }]) {
    const calls = [];
    await assert.rejects(
      fetchUs101(opts({ fetchImpl: mockFetch(calls, {}), lockLoader: () => bad })),
      /select_columns/,
    );
    assert.deepEqual(calls, []);
  }
});

test("g32 fetchUs101 rejects a storeDir in the main checkout even from a linked worktree, and accepts git-ignored or outside stores", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "g32-wt-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const mainRepo = join(base, "main");
  const worktree = join(base, "wt");
  const outsideDir = join(base, "outside");
  mkdirSync(mainRepo);
  mkdirSync(outsideDir);
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=g32-test", "-c", "user.email=g32-test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "ignore" });
  git(mainRepo, "init", "-q", "-b", "main");
  writeFileSync(join(mainRepo, ".gitignore"), "ignored-store/\n");
  writeFileSync(join(mainRepo, "README.md"), "ok\n");
  git(mainRepo, "add", "-A");
  git(mainRepo, "commit", "-q", "-m", "base");
  git(mainRepo, "worktree", "add", "-q", "-b", "wt-branch", worktree);

  const mainTracked = join(mainRepo, "tracked-store");
  const mainIgnored = join(mainRepo, "ignored-store", "data");
  const wtTracked = join(worktree, "tracked-wt-store");
  const wtIgnored = join(worktree, "ignored-store", "wt-data");
  for (const d of [mainTracked, mainIgnored, wtTracked, wtIgnored]) mkdirSync(d, { recursive: true });

  const prevCwd = process.cwd();
  process.chdir(worktree);
  try {
    // Rejects a store in the main checkout and a store in the linked worktree when not git-ignored.
    for (const badDir of [mainTracked, wtTracked]) {
      const calls = [];
      await assert.rejects(
        fetchUs101(opts({
          storeDir: badDir,
          storeDev: statSync(badDir).dev,
          fetchImpl: mockFetch(calls, {}),
          lockLoader: tinyLockLoader,
        }, t)),
        /git-ignored/,
      );
      assert.deepEqual(calls, []);
    }

    // Accepts a git-ignored store (in main or worktree) and an outside store (stops at count mismatch without 97-page write).
    for (const okDir of [mainIgnored, wtIgnored, outsideDir]) {
      const calls = [];
      await assert.rejects(
        fetchUs101(opts({
          storeDir: okDir,
          storeDev: statSync(okDir).dev,
          fetchImpl: mockFetch(calls, { count: "1" }),
          lockLoader: tinyLockLoader,
        }, t)),
        /count/,
      );
      assert.equal(calls.length, 1);
    }
  } finally {
    process.chdir(prevCwd);
  }
});

test("g32 fetchUs101 refuses to overwrite an existing symlink pointing to a different store or non-symlink", async (t) => {
  const otherStore = emptyStore();
  const link = tempLink();
  symlinkSync(otherStore, link);
  t.after(() => rmSync(otherStore, { recursive: true, force: true }));

  const calls = [];
  await assert.rejects(
    fetchUs101(opts({
      linkPath: link,
      fetchImpl: mockFetch(calls, {}),
      lockLoader: tinyLockLoader,
    }, t)),
    /different store/,
  );
  assert.deepEqual(calls, []);
  assert.equal(readlinkSync(link), otherStore);

  const fileLink = tempLink();
  writeFileSync(fileLink, "existing");
  await assert.rejects(
    fetchUs101(opts({
      linkPath: fileLink,
      fetchImpl: mockFetch(calls, {}),
      lockLoader: tinyLockLoader,
    }, t)),
    /not a symlink/,
  );
  assert.deepEqual(calls, []);
});

test("g32 fetchUs101 cleans up a partially written page when writing fails", async (t) => {
  const dir = emptyStore();
  const f = mockFetch([], { pages: tinyPagesWith({}) }, (url) => {
    if (url.includes("&$offset=50000")) {
      const p = join(dir, "page-001.csv");
      writeFileSync(p, "partial");
      chmodSync(p, 0o444);
    }
  });
  await assert.rejects(fetchUs101(opts({ storeDir: dir, fetchImpl: f, lockLoader: tinyLockLoader }, t)));
  assert.deepEqual(readdirSync(dir), []);
});

test("g32 a transient network failure is retried, spaced >= 41 s, and the run completes (G32A-29)", async (t) => {
  const times = [];
  let clock = 0;
  const logs = [];
  const base = mockFetch([], { pages: tinyPagesWith({}) });
  let failed = 0;
  const flaky = async (url, init) => {
    times.push(clock);
    if (/[?&]\$offset=150000\b/.test(url) && failed < 2) {
      failed++;
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket"), { code: "ECONNRESET" }) });
    }
    if (/[?&]\$offset=250000\b/.test(url) && failed === 2) {
      failed++;
      return { status: 200, ok: true, text: async () => { throw new TypeError("terminated"); } };
    }
    return base(url, init);
  };
  await fetchUs101(opts({ fetchImpl: flaky, lockLoader: tinyLockLoader, log: (o) => logs.push(o), now: () => clock, sleep: async (s) => { clock += s * 1000; } }, t));
  assert.equal(times.length, 98 + 3);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 41_000);
  assert.deepEqual(logs.filter((o) => o.network_error), [
    { page: 3, retry: 1, network_error: true },
    { page: 3, retry: 2, network_error: true },
    { page: 5, retry: 1, network_error: true },
  ]);
  assert.ok(logs.some((o) => o.pages === 97 && o.ok === true));
});

test("g32 a network failure beyond NETWORK_RETRIES aborts and voids every page (G32A-29)", async (t) => {
  const dir = emptyStore();
  const calls = [];
  const base = mockFetch(calls, { pages: tinyPagesWith({}) });
  const dead = async (url, init) => {
    if (/[?&]\$offset=100000\b/.test(url)) {
      calls.push({ url });
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket"), { code: "UND_ERR_SOCKET" }) });
    }
    return base(url, init);
  };
  await assert.rejects(fetchUs101(opts({ fetchImpl: dead, storeDir: dir, lockLoader: tinyLockLoader }, t)), /unexpected failure at page page 2 \(error class TypeError\)/);
  assert.equal(calls.filter((c) => /offset=100000\b/.test(c.url)).length, 1 + NETWORK_RETRIES);
  assert.deepEqual(readdirSync(dir), []);
});

test("g32 isRetryableNetworkError: transport failures only, never redirects, statuses or plain errors", () => {
  const net = (code) => new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code }) });
  assert.equal(isRetryableNetworkError(net("ECONNRESET")), true);
  assert.equal(isRetryableNetworkError(net("UND_ERR_SOCKET")), true);
  assert.equal(isRetryableNetworkError(new TypeError("terminated")), true);
  assert.equal(isRetryableNetworkError(Object.assign(new Error("t"), { name: "TimeoutError" })), true);
  assert.equal(isRetryableNetworkError(new TypeError("redirect mode is set to error")), false);
  assert.equal(isRetryableNetworkError(new TypeError("fetch failed", { cause: new Error("redirect mode is set to error") })), false);
  assert.equal(isRetryableNetworkError(net("ENOTFOUND")), false);
  assert.equal(isRetryableNetworkError(new Error("x")), false);
  assert.equal(isRetryableNetworkError(new TypeError("Cannot read properties of undefined")), false);
});
