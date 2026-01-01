// G32 phase A Task 15: NGSIM US-101 structural probe (quality counts only, no row content).
// All unit tests here use synthetic pages in a temp directory or read only the committed counts JSON; no real NGSIM data files are opened.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, loadLocked } from "./g32/acceptance.mjs";
import { assertG32Usable, loadG32Ledger } from "./g32/ledger.mjs";
import { EXPECTED_ROWS, PAGES, main, probeQuality, streamPageLines } from "./g32/ngsim-probe.mjs";

const PROBE_FILE = join(ROOT, "research/g32/ngsim-probe.mjs");
const RESULTS_FILE = join(ROOT, "research/g32/results/ngsim-us101-quality-counts.json");
const SENTINEL = "SENTINEL-ROW-CONTENT-9137";
const REGISTERED_COUNT_KEYS = [
  "duplicate_rows",
  "duplicate_vehicle_time",
  "id_reuse_breaks",
  "lane_order_inversions",
  "lane_x_mismatch",
  "leader_missing_in_frame",
  "leader_overruns",
  "nonfinite_rows",
  "rows",
  "rows_by_class",
  "rows_by_lane",
  "track_time_gaps",
];

const cols = loadLocked("B").select_columns;
const HEADER = cols.join(",");

const tempRoots = [];
after(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

// Task 14 flipped the committed ledger to `local`; build a `not_acquired` copy with `{ACCESSED}` restored.
const notAcquired = () => {
  const base = loadG32Ledger();
  return {
    ...base,
    datasets: [{
      ...base.datasets[0],
      status: "not_acquired",
      files: [],
      license: base.datasets[0].license.replace(/Accessed \d{4}-\d{2}-\d{2}/, "Accessed {ACCESSED}"),
    }],
  };
};

const localLedger = (files = []) => {
  const base = notAcquired();
  return {
    ...base,
    datasets: [{
      ...base.datasets[0],
      status: "local",
      files,
      license: base.datasets[0].license.replace("{ACCESSED}", "2026-12-02"),
    }],
  };
};

function makeCsvRow(overrides = {}) {
  const defaults = {
    vehicle_id: 1,
    frame_id: 100,
    global_time: 1118846980000,
    local_x: 15,
    local_y: 100,
    v_length: 15,
    v_width: 6,
    v_class: 2,
    v_vel: 30,
    v_acc: 0,
    lane_id: 2,
    preceding: 0,
    following: 0,
    space_headway: 50,
    time_headway: 2,
    location: "us-101",
  };
  const row = { ...defaults, ...overrides };
  return cols.map((c) => String(row[c])).join(",");
}

// assumed: 2 synthetic pages with 6 rows total (SYNTH_ROWS = 6) cover multiple lanes, classes, and an overrun
const SYNTH_ROWS = 6;
function syntheticPages() {
  const root = makeTempDir("g32-probe-");
  const relDir = ".junction-env/data/ngsim-us101";
  mkdirSync(join(root, relDir), { recursive: true });
  const page0Rows = [
    makeCsvRow({ vehicle_id: 1, frame_id: 100, global_time: 1118846980000, local_x: 15, lane_id: 2, v_class: 2, preceding: 0, space_headway: 0 }),
    makeCsvRow({ vehicle_id: 2, frame_id: 100, global_time: 1118846980000, local_x: 15, lane_id: 2, v_class: 2, preceding: 1, space_headway: 10 }), // spacing 10 ft < len 15 ft -> overrun
    makeCsvRow({ vehicle_id: 3, frame_id: 100, global_time: 1118846980000, local_x: 25, lane_id: 3, v_class: 3, preceding: 0, space_headway: 0 }),
  ];
  const page1Rows = [
    makeCsvRow({ vehicle_id: 1, frame_id: 101, global_time: 1118846980100, local_x: 15, lane_id: 2, v_class: 2, preceding: 0, space_headway: 0 }),
    makeCsvRow({ vehicle_id: 2, frame_id: 101, global_time: 1118846980100, local_x: 15, lane_id: 2, v_class: 2, preceding: 1, space_headway: 50 }),
    makeCsvRow({ vehicle_id: 3, frame_id: 101, global_time: 1118846980100, local_x: 25, lane_id: 3, v_class: 3, preceding: 0, space_headway: 0 }),
  ];
  const pages = [
    { rel: `${relDir}/page-000.csv`, text: `${HEADER}\n${page0Rows.join("\n")}\n` },
    { rel: `${relDir}/page-001.csv`, text: `${HEADER}\n${page1Rows.join("\n")}\n` },
  ];
  for (const p of pages) writeFileSync(join(root, p.rel), p.text, "utf8");
  const files = pages.map((p) => ({ path: p.rel, sha256: "0".repeat(64), bytes: Buffer.byteLength(p.text) }));
  return { root, files, pages };
}

const allIntegers = (o) => Object.values(o).every((v) => Number.isInteger(v) || (v && typeof v === "object" && !Array.isArray(v) && allIntegers(v)));

test("g32 probeQuality refuses when the ledger row is not local", async () => {
  assert.doesNotThrow(() => assertG32Usable("ngsim-us101", "probe_structural", loadG32Ledger()));
  await assert.rejects(probeQuality({ ledger: notAcquired() }), /not_acquired/);
});

test("g32 probeQuality refuses when lock B fails", async () => {
  let readCalled = false;
  await assert.rejects(
    probeQuality({
      ledger: localLedger([{ path: ".junction-env/data/ngsim-us101/page-000.csv", sha256: "0".repeat(64), bytes: 1 }]),
      lockLoader: () => {
        throw new Error("G32 lock B is not locked: x");
      },
      readPage: () => {
        readCalled = true;
        return [];
      },
    }),
    /not locked/,
  );
  assert.equal(readCalled, false);
});

test("g32 probeQuality over synthetic pages returns only the registered integer count keys", async () => {
  const { root, files } = syntheticPages();
  const syntheticReader = (p) => readFileSync(p, "utf8").trimEnd().split("\n");
  for (const counts of [
    await probeQuality({ ledger: localLedger(files), root, readPage: syntheticReader }),
    await probeQuality({ ledger: localLedger(files), root }),
  ]) {
    assert.deepEqual(Object.keys(counts).sort(), REGISTERED_COUNT_KEYS);
    assert.equal(allIntegers(counts), true);
    assert.equal(counts.rows, SYNTH_ROWS);
    assert.equal(counts.leader_overruns, 1);
    assert.deepEqual(counts.rows_by_lane, { 2: 4, 3: 2 });
    assert.deepEqual(counts.rows_by_class, { 2: 4, 3: 2 });
    assert.doesNotMatch(JSON.stringify(counts), /us-101/);
  }
});

test("g32 streamPageLines streams across chunk boundaries without buffering the whole file", () => {
  const dir = makeTempDir("g32-stream-");
  const file = join(dir, "chunks.csv");
  // assumed: 3,000 lines (~100 KB) exceeds the 64 KiB chunk size to force multi-chunk boundary splits
  const lines = Array.from({ length: 3_000 }, (_, i) => `row-${i},${"x".repeat(25)}`);
  writeFileSync(file, `${lines.slice(0, 1500).join("\r\n")}\r\n${lines.slice(1500).join("\n")}`, "utf8");
  assert.deepEqual([...streamPageLines(file)], lines);
});

test("g32 a malformed page makes the probe fail with class and page only", async () => {
  const { root, files } = syntheticPages();
  const nonUs101Row = makeCsvRow({ location: `other-${SENTINEL}` });
  const badNumRow = cols.map((c) => (c === "local_x" ? SENTINEL : c === "location" ? "us-101" : "1")).join(",");
  const badHeader = `${HEADER},${SENTINEL}`;
  const cases = [
    () => [`1,2,"${SENTINEL}`],
    () => [HEADER, nonUs101Row],
    () => [HEADER, badNumRow],
    () => [badHeader, makeCsvRow()],
    () => [],
  ];
  for (const readPage of cases) {
    let err;
    try {
      await probeQuality({ ledger: localLedger(files), root, readPage });
    } catch (e) {
      err = e;
    }
    assert.ok(err);
    assert.match(err.message, /page 0/);
    assert.match(err.message, /error class /);
    for (const s of [err.message, err.stack ?? "", String(err.cause ?? "")]) {
      assert.ok(!s.includes(SENTINEL));
    }
  }
});

test("g32 main prints no row content and its error output carries no sentinel", async () => {
  const { root, files } = syntheticPages();
  const out = [];
  const err = [];
  const code = await main({
    argv: [],
    deps: {
      root,
      ledgerLoader: () => localLedger(files),
      lockLoader: () => ({}),
      readPage: () => [`1,2,"${SENTINEL}`],
    },
    out: { write: (x) => out.push(x) },
    err: { write: (x) => err.push(x) },
  });
  assert.notEqual(code, 0);
  assert.ok(![...out, ...err].join("").includes(SENTINEL));
  const src = readFileSync(PROBE_FILE, "utf8");
  assert.doesNotMatch(src, /--pages-dir|lock-root|lockRoot|process\.env/);

  for (const badArgv of [["--pages-dir", "/tmp"], ["--lock-root", "/tmp"], ["--bogus"]]) {
    const uOut = [];
    const uErr = [];
    assert.equal(await main({ argv: badArgv, out: { write: (x) => uOut.push(x) }, err: { write: (x) => uErr.push(x) } }), 2);
  }
  assert.equal(spawnSync(process.execPath, [PROBE_FILE, "--bogus"]).status, 2);
});

test("g32 main writes only counts and attribution on success and prints only path and key count", async () => {
  const { root, files } = syntheticPages();
  const outDir = makeTempDir("g32-probe-out-");
  const outPath = join(outDir, "counts.json");
  const out = [];
  const err = [];
  const code = await main({
    argv: [],
    deps: {
      root,
      outPath,
      expectedPages: files.length,
      expectedRows: SYNTH_ROWS,
      ledgerLoader: () => localLedger(files),
    },
    out: { write: (x) => out.push(x) },
    err: { write: (x) => err.push(x) },
  });
  assert.equal(code, 0, err.join(""));
  assert.equal(err.length, 0);
  const printed = JSON.parse(out.join(""));
  assert.deepEqual(Object.keys(printed).sort(), ["keys", "path"]);
  assert.equal(printed.keys, REGISTERED_COUNT_KEYS.length);

  const written = JSON.parse(readFileSync(outPath, "utf8"));
  assert.deepEqual(Object.keys(written).sort(), ["attribution", "counts", "pages"]);
  assert.equal(written.pages, files.length);
  assert.match(written.attribution, /CC BY-SA 3\.0/);
  assert.match(written.attribution, /Accessed 2026-12-02/);
  assert.doesNotMatch(written.attribution, /\{ACCESSED\}/);
  assert.deepEqual(Object.keys(written.counts).sort(), REGISTERED_COUNT_KEYS);
  assert.equal(allIntegers(written.counts), true);

  const badOutPath = join(outDir, "should-not-exist.json");
  const badCode = await main({
    argv: [],
    deps: {
      root,
      outPath: badOutPath,
      expectedPages: files.length,
      expectedRows: SYNTH_ROWS + 1,
      ledgerLoader: () => localLedger(files),
    },
    out: { write() {} },
    err: { write() {} },
  });
  assert.equal(badCode, 1);
  assert.equal(existsSync(badOutPath), false);
});

test("g32 the committed counts file has only the registered keys, integer values and the CC BY-SA attribution", () => {
  const f = JSON.parse(readFileSync(RESULTS_FILE, "utf8"));
  assert.deepEqual(Object.keys(f).sort(), ["attribution", "counts", "pages"]);
  assert.equal(f.pages, PAGES);
  assert.match(f.attribution, /CC BY-SA 3\.0/);
  assert.match(f.attribution, /Accessed \d{4}-\d{2}-\d{2}/);
  assert.doesNotMatch(f.attribution, /\{ACCESSED\}/);
  assert.deepEqual(Object.keys(f.counts).sort(), REGISTERED_COUNT_KEYS);
  assert.equal(allIntegers(f.counts), true);
  assert.equal(f.counts.rows + f.counts.nonfinite_rows, EXPECTED_ROWS);
});
