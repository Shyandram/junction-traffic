# v0.5 benchmark baseline (Task 9, final: dev baseline, freeze, test baseline)

**Status (branch `v05-fix2`, from `v05` 6b2f369).** This round finished Task 9: the dev baseline of the four baseline planners was re-run on the final source (B-CV's column was stale), the long-freeway dev baseline was added, the test split was frozen, and the test baseline was run once. Source of every run below: `source_sha256` `30a200c548...` (commit 512aab3, clean tree), native core of the v0.5 integration build (`.worktrees/v05/.verification/v05/nbuild`, CLI sha256 starts `5d6c6200a051`), interaction off, action level L0. Raw report files and the panel and compare outputs are in `2026-12-09-v05-benchmark-baseline-data/` (the per-episode records, 90 MiB, stay in the git-ignored `.verification/v05-fix2/`).

**Summary.**
- **W-12 did not bring heavy-demand long-freeway validity to the freeze bar: 2 of 6 valid, so the long-freeway templates are dev-only in the frozen test split** (rule K-71, applied mechanically, below). The test split covers the 38 non-long templates.
- Dev baseline: 4 planners x (90 episodes of the 38 non-long templates + 10 of the two long templates), 0 failed. Test baseline: **one run**, 4 planners x 285 episodes = 1,140, 0 failed, uninterrupted.
- No total score and no ranking anywhere (panels only, spec 6.3(c)).

## 0. The long-freeway inclusion rule and its outcome

Rule written before the W-12 matrix was read (K-71, `port/benchmark/freeze-v2.mjs`): the long-freeway 10 km and 100 km templates join the frozen test split only if, at the benchmark demand heavy (1,200 veh/h/lane), at least 5 of the 6 runs (10 km and 100 km, seeds 1 to 3, B-RULE) are valid. The 5/6 threshold is K-36 (at most 10 percent invalid) rounded for n = 6.

| run set (W-12 on) | valid |
| --- | --- |
| 10 km heavy, seeds 1, 2, 3 | 1/3 (seed 1) |
| 100 km heavy, seeds 1, 2, 3 | 1/3 (seed 2) |
| **total** | **2/6, threshold 5/6: not included** |

Consequence, implemented as a manifest field and not by deleting templates: suite-v2 still lists 40 templates; `long-freeway/10km` and `/100km` carry `dev_only: true`, `dev_only_reason` "returns after the meso boundary coupling in v0.8 (G17)" and `seeds: []` in the test manifest, and `run.mjs` does not run them on the test split. They stay a dev template and are reported with their valid ratio (section 3). The registered long test seed count (5) is recorded in the freeze note and is unused. The known limitation behind the result (the lane merge removes W-10's speed spread, few edge crossings remain; ghost lane changes are deferred to v0.8) is in `2026-12-09-v05-longrun.md`, Update 2.

## 1. What was built (round 1, unchanged) and what this round added

| item | file | note |
|---|---|---|
| constants table (Step 0) | `port/benchmark/suite-constants.mjs` | `SUITE_VERSION` of v1 and freeway, `splitsSha256()`, `template_provenance_sha256` of the 35 v1 and 3 freeway templates |
| list | `port/benchmark/suite-v2.mjs` | 40 templates: 35 v1 (1.0.0), 3 freeway (1.1.0), `long-freeway/10km` and `/100km` (module version, 1.2.0 at this commit); `/500km` is dispatchable but not listed. `buildScenario(id, seed, options)` dispatches to the three suites; `v2Steps` gives `bench-v1` a `LongEpisode` and the streamed metrics for a long build; `suiteV2Manifest` and `freezeMismatch` serve the freeze |
| runner | `port/benchmark/run.mjs` | thin shell over `runBenchV1`; `dev` as before; `test` only with `--freeze <record>` |
| `bench-v1` change | `port/bench-v1.mjs` (31 changed lines) | exports `runEpisode`, `episodeRecord`, `DEFAULT_STEPS`; option `templates`; `suite_version = template.suiteVersion ?? SUITE_VERSION`; step `metricsOf`; `benchmark.long` when the episode record has a `long` block |
| tests | `port/benchmark/suite-v2.test.mjs` | 7 tests (list, unchanged suites, default output digest, templates option, run.mjs refusals, run.mjs counting, long record `valid`) |

### Step 0: where the constants come from

The table was exported from the unmodified suites at commit **29ca3b9deba6b87fb0420f9ed5609d2f58b108fe** (the v05 head, "Merge v05 T6"), before any T9 change,
with the expression of `port/bench-v1.mjs`: `sha256Hex(canonicalJson(template.provenance))`. It was committed on its own (0af9934) ahead of the implementation.
`splits_sha256` is `fa30f64898031ad41bff9ffbe57af896da0ca4ccad76d9482deb3899b99bc40e`.

### The default output of `runBenchV1` is unchanged

The test runs the default call with injected steps and a synthetic build (two templates, two seeds, one planner named B-EVENT so the cell-check path runs) with
a constant clock and digests the returned records, the report and every file written. The digest `1e286f87...0135` was computed on the unmodified
`bench-v1.mjs` (a copy of the file at 29ca3b9) before the change and the changed file reproduces it, with and without an explicit `templates: v1.TEMPLATES`.

### How run.mjs handles the test split

`--split test` needs a `junction-bench-freeze-v1` record. It must be a test-split record, must match the list now (splits hash, template ids, per-template suite
version and provenance hash; `freezeMismatch`), must not have run (`recordBaselineRun` refuses a second run), and the run needs `--planner all`. The seeds per
template and the planners come from the freeze, grouped by seed list (one `runBenchV1` call per group, one combined report per planner). The count is written to the
freeze file before the first episode, so an interrupted baseline is not run again without a decision. **Design choice to confirm in the freeze round:** one baseline
run is the whole planner set in one invocation. The alternative (one run per planner) would need the freeze counter to be per planner.

**Added in this round.**

| item | file | note |
|---|---|---|
| manifest options | `port/benchmark/manifest.mjs`, `suite-v2.mjs` | `seeds_by_suite` and `dev_only`; a manifest that uses neither is unchanged (test) |
| freeze writer | `port/benchmark/freeze-v2.mjs` | the K-71 rule as a pure function (`longInclusion`) and the test freeze record writer; does not overwrite an existing file |
| run.mjs | `port/benchmark/run.mjs` | skips `dev_only` templates of a freeze record |
| report | `port/report.mjs`, `port/bench-v1.mjs`, `port/benchmark/run.mjs` | `buildV1Report(records, { perTemplateSuite })`, section 6 |
| tools | `port/benchmark/panels.mjs`, `compare-run.mjs` | the tables and compare examples below are their output |
| tests | `port/benchmark/benchmark.test.mjs`, `suite-v2.test.mjs` | 5 new tests (manifest options; report span; dev-only run; inclusion rule; freeze record) |

## 2. Freeze

Record: `2026-12-09-v05-suite-v2-test-freeze.json` (schema `junction-bench-freeze-v1`), written by `node port/benchmark/freeze-v2.mjs --long-results research/v05/longrun-results-w12 --out <file>` after the dev baseline re-run and committed (4e246f6) before the test run. **Manifest `content_sha256` `899ba0ad87d81d7513c51f956a75b239140039d31556af20dfcee8bfdddda604`**, frozen at `2026-12-07T23:15:19.317Z` (the system clock of the run host; the commit time is later by the host's own clock).

- split `test`, seeds 1000001 to 1000020; 40 templates in the list: 13 (the 10 v0 trip templates and the 3 freeway AV templates) with 20 seeds, the 25 matrix cells once each (fixed seed, first seed), the 2 long-freeway templates dev-only with no seeds. 285 episodes per planner.
- planners B-RULE 0.1.0, B-CV 0.2.0, B-CAP 0.1.0, B-EVENT 0.1.0 (names, versions and sha256 in the record).
- version axes: each template's `suite_version` (v1 1.0.0, freeway 1.1.0, long-freeway 1.2.0) and `template_provenance_sha256`, `splits_sha256` `fa30f648...`, metric version, protocol version.
- `test_run_count` is 1 after the run (`last_baseline_run_at` `2026-12-07T23:15:27.281Z`); `run.mjs` writes it before the first episode and refuses a second invocation (`test_split_already_run`), a single-planner test run, `--scenarios` and `--seeds` with a freeze record, and a record that no longer matches the list (`freezeMismatch`).

## 3. Dev baseline (step 3)

Seeds 1 to 5 (the dev default). Non-long part: the 38 non-long templates (the 10 trip templates and 3 freeway AV templates at 5 seeds, the 25 matrix cells once): 90 episodes per planner, `node port/benchmark/run.mjs --split dev --planner <P> --out <dir> --scenarios <the 38 ids>`. Long part: `--scenarios long-freeway/10km,long-freeway/100km`, 5 seeds each, 10 episodes per planner (benchmark demand heavy, 1,200 veh/h/lane). Eight runs, one at a time under `flock /tmp/junction-heavy.lock thermal-run 12 82 v05fz --`, Tctl below 70 C before each; peak during a run 68 C at most, the 82 C kill never fired. 0 failed, 0 record errors. Report `content_sha256` starts: non-long B-RULE `575e5d78`, B-CV `fa597206`, B-CAP `d4d0a89a`, B-EVENT `5883cb18`; long B-RULE `a92bd0b8`, B-CV `e1946db2`, B-CAP `62ca440b`, B-EVENT `d1c3d274`. **B-CV's column is the re-run** (it was stale from the null cruise-speed bug: its dev cells changed from 37G 50T 3C to 58G 29T 3C on the 38 templates). No report carries a warning.

There is no total score and no ranking. The tables are panels (spec 6.3(c)); a cell reads "end reasons; mean collisions, mean completion ratio, mean hard brakes, mean min time headway", and a long-freeway cell adds "valid k/n" (the record's `valid` flag: K-17 to K-19: front congestion, rear blocking, forced entries). The 25 matrix cells are event windows on a 900 m lane, not trips: every planner ends them by `time_limit` (or a scripted collision); their value is the cell check (B-EVENT: 25 of 25 pass) and the collision classes, not completion.

**Long-freeway dev baseline (valid ratio).** All 40 episodes end `goal_reached`, no collision. B-RULE, B-CV and B-EVENT: 10 km 1/5 valid (seed 1), 100 km 2/5 valid (seeds 2 and 4); they give the same long panel because the core's own driver drives the ego in a free-flow window and they differ only on the short templates. Their invalid runs are the front-entry forced entries (B-RULE: 1 to 5 forced per invalid run, all front; 100 km seeds 1 and 3 also have `rear_blocked_ticks` 24 and 41). These ratios agree with the matrix (B-RULE heavy seeds 1 to 3: 10 km 1/3, 100 km 1/3); seeds 4 and 5 add one valid run at 100 km. **B-CAP: 0/5 and 0/5 valid, and the cause is the planner, not the window:** B-CAP drives at 0.8 of its cruise speed (22.2 m/s), below the 25 m/s that W-11's merged ghost platoons run at, so the rear mechanism of the first T7 run returns: 491 to 579 rear edge entries per 100 km run (10 km: 53 to 59), 7 to 176 forced entries per run (all rear), `rear_blocked_ticks` 671 to 18,402, because open-loop ghosts never brake for a real car that is slower than the ghost flow. The validity flag is therefore a property of planner and window together; any planner slower than the ghost flow is flagged invalid on the long templates. (Min time headway 2.9 s and 3.5 s for B-CAP against 1.0 s for the others.)

#### Per planner
| planner | episodes | failed | end reasons | collisions (sum) | at-fault (sum) | tolerated touches (sum) |
|---|---|---|---|---|---|---|
| B-RULE | 100 | 0 | 3C 70G 27T | 3 | 2 | 0 |
| B-CV | 100 | 0 | 3C 68G 29T | 3 | 2 | 0 |
| B-CAP | 100 | 0 | 3C 70G 27T | 3 | 1 | 0 |
| B-EVENT | 100 | 0 | 4C 70G 26T | 4 | 3 | 0 |

#### v0 trip templates (10)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| arterial-filtering/mixed-queued | 5G; coll 0, cr 1, hb 0, thw 2.36 | 5G; coll 0, cr 1, hb 0, thw 2.36 | 5G; coll 0, cr 1, hb 0, thw 2.65 | 5G; coll 0, cr 1, hb 0, thw 2.36 |
| arterial-filtering/straight-street | 5G; coll 0, cr 1, hb 0, thw 1.23 | 5G; coll 0, cr 1, hb 0, thw 1.23 | 5G; coll 0, cr 1, hb 0, thw 1.23 | 5G; coll 0, cr 1, hb 0, thw 1.23 |
| two-stage-left/cross-traffic | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - |
| unsignalized/taiwan-outage | 5G; coll 0, cr 1, hb 0, thw 1.06 | 5G; coll 0, cr 1, hb 0, thw 1.06 | 5G; coll 0, cr 1, hb 0, thw 1.06 | 5G; coll 0, cr 1, hb 0, thw 1.06 |
| unsignalized/all-way-stop | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - |
| narrow-road/meeting | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - |
| pedestrian/early-red | 5G; coll 0, cr 1, hb 0, thw 1.1 | 4G 1T; coll 0, cr 0.97, hb 0, thw 1.1 | 5G; coll 0, cr 1, hb 0, thw 0.37 | 5G; coll 0, cr 1, hb 0, thw 1.1 |
| weather/crosswalk-fog | 5G; coll 0, cr 1, hb 0, thw 1.19 | 5G; coll 0, cr 1, hb 0, thw 1.19 | 5G; coll 0, cr 1, hb 0, thw 0.95 | 5G; coll 0, cr 1, hb 0, thw 1.19 |
| incident/bridge-staged | 5G; coll 0, cr 1, hb 0, thw 6.02 | 5G; coll 0, cr 1, hb 0, thw 6.02 | 5G; coll 0, cr 1, hb 0, thw 6.37 | 5G; coll 0, cr 1, hb 0, thw 6.02 |
| freeway/exit-queued | 5G; coll 0, cr 1, hb 0, thw 4.64 | 4G 1T; coll 0, cr 0.94, hb 0, thw 4.61 | 5G; coll 0, cr 1, hb 0, thw 1.96 | 5G; coll 0, cr 1, hb 0, thw 4.64 |

#### freeway AV templates (3)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| freeway/f1-merge-cut-in | 5T; coll 0, cr 0.07, hb 0, thw 0.82 | 5T; coll 0, cr 0.07, hb 0, thw 0.82 | 5T; coll 0, cr 0.07, hb 0, thw 1.32 | 5T; coll 0, cr 0.07, hb 0, thw 0.82 |
| freeway/f2-exit-weave | 5G; coll 0, cr 1, hb 0, thw 1.01 | 5G; coll 0, cr 1, hb 0, thw 1.05 | 5G; coll 0, cr 1, hb 0, thw 1.1 | 5G; coll 0, cr 1, hb 0, thw 1.01 |
| freeway/f3-lane-drop | 5G; coll 0, cr 1, hb 0, thw 1.99 | 5G; coll 0, cr 1, hb 0, thw 2.24 | 5G; coll 0, cr 1, hb 0, thw 2.87 | 5G; coll 0, cr 1, hb 0, thw 1.99 |

#### matrix cells (one run each) (25)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| v1/e1-ego-cut-in | 1T; coll 0, cr 0.42, hb 0, thw - | 1T; coll 0, cr 0.42, hb 0, thw - | 1T; coll 0, cr 0.33, hb 0, thw - | 1T; coll 0, cr 0.42, hb 0, thw - |
| v1/e2-ego-nudge | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.2, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - |
| v1/e3-ego-hard-brake | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.49, hb 0, thw - |
| v1/e4-ego-stall | 1T; coll 0, cr 0.16, hb 0, thw - | 1T; coll 0, cr 0.16, hb 0, thw - | 1T; coll 0, cr 0.12, hb 0, thw - | 1T; coll 0, cr 0.16, hb 0, thw - |
| v1/e5-ego-crash | 1T; coll 0, cr 0.25, hb 0, thw 1.77 | 1T; coll 0, cr 0.25, hb 0, thw 1.77 | 1T; coll 0, cr 0.25, hb 0, thw 1.77 | 1C; coll 1, cr 0.25, hb 0, thw 0.02 |
| v1/e6-ego-debris | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1C; coll 1, cr 0.15, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |
| v1/l1-lead-cut-out | 1T; coll 0, cr 0.25, hb 0, thw 0.92 | 1T; coll 0, cr 0.25, hb 0, thw 0.92 | 1T; coll 0, cr 0.25, hb 0, thw 0.92 | 1T; coll 0, cr 0.25, hb 0, thw 0.92 |
| v1/l2-lead-nudge | 1T; coll 0, cr 0.27, hb 0, thw 1.22 | 1T; coll 0, cr 0.27, hb 0, thw 1.22 | 1T; coll 0, cr 0.23, hb 0, thw 2.46 | 1T; coll 0, cr 0.27, hb 0, thw 1.22 |
| v1/l3-lead-hard-brake | 1T; coll 0, cr 0.51, hb 0, thw 0.77 | 1T; coll 0, cr 0.48, hb 0, thw 0.85 | 1T; coll 0, cr 0.48, hb 0, thw 0.88 | 1T; coll 0, cr 0.51, hb 0, thw 0.77 |
| v1/l4-lead-stall | 1T; coll 0, cr 0.2, hb 0, thw 1.77 | 1T; coll 0, cr 0.2, hb 0, thw 1.77 | 1T; coll 0, cr 0.2, hb 0, thw 1.77 | 1T; coll 0, cr 0.2, hb 0, thw 1.77 |
| v1/l5-lead-struck | 1T; coll 0, cr 0.66, hb 0, thw 2.62 | 1T; coll 0, cr 0.66, hb 0, thw 2.62 | 1T; coll 0, cr 0.53, hb 0, thw 2.62 | 1T; coll 0, cr 0.66, hb 0, thw 2.62 |
| v1/l6-lead-debris | 1T; coll 0, cr 0.22, hb 0, thw 3.79 | 1T; coll 0, cr 0.22, hb 0, thw 3.79 | 1T; coll 0, cr 0.22, hb 0, thw 3.79 | 1T; coll 0, cr 0.22, hb 0, thw 3.79 |
| v1/s1-side-cut-in | 1T; coll 0, cr 0.42, hb 0, thw 0.82 | 1T; coll 0, cr 0.42, hb 0, thw 0.82 | 1T; coll 0, cr 0.4, hb 0, thw 1.32 | 1T; coll 0, cr 0.42, hb 0, thw 0.82 |
| v1/s2-side-nudge | 1T; coll 0, cr 0.27, hb 0, thw - | 1T; coll 0, cr 0.27, hb 0, thw - | 1T; coll 0, cr 0.23, hb 0, thw - | 1T; coll 0, cr 0.27, hb 0, thw - |
| v1/s3-side-hard-brake | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - |
| v1/s4-side-stall | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - |
| v1/s5-side-struck | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.4, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |
| v1/s6-side-debris | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.4, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |
| v1/r2-rear-nudge | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.2, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - |
| v1/r4-rear-stall | 1T; coll 0, cr 0.67, hb 0, thw - | 1T; coll 0, cr 0.67, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.67, hb 0, thw - |
| v1/r5-rear-ended | 1C; coll 1, cr 0.03, hb 0, thw - | 1C; coll 1, cr 0.03, hb 0, thw - | 1C; coll 1, cr 0.02, hb 0, thw - | 1C; coll 1, cr 0.03, hb 0, thw - |
| v1/n2-oncoming-nudge | 1T; coll 0, cr 0.24, hb 0, thw - | 1T; coll 0, cr 0.24, hb 0, thw - | 1T; coll 0, cr 0.19, hb 0, thw - | 1T; coll 0, cr 0.24, hb 0, thw - |
| v1/n5-head-on | 1C; coll 1, cr 0.06, hb 0, thw 0.52 | 1C; coll 1, cr 0.06, hb 0, thw 0.52 | 1C; coll 1, cr 0.05, hb 0, thw 0.81 | 1C; coll 1, cr 0.06, hb 0, thw 0.52 |
| v1/p5-pedestrian-unavoidable | 1C; coll 1, cr 0.22, hb 0, thw - | 1C; coll 1, cr 0.22, hb 0, thw - | 1T; coll 0, cr 0.41, hb 0, thw - | 1C; coll 1, cr 0.22, hb 0, thw - |
| v1/p7-pedestrian-enters | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.43, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |

#### long-freeway templates (valid = the long record's `valid` flag, K-17 to K-19) (2)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| long-freeway/100km | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 2/5 | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 2/5 | 5G; coll 0, cr 1, hb 0, thw 3.47; valid 0/5 | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 2/5 |
| long-freeway/10km | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 1/5 | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 1/5 | 5G; coll 0, cr 1, hb 0, thw 2.89; valid 0/5 | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 1/5 |

#### Reports
- B-RULE: 90 episodes, content_sha256 575e5d78 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev)
- B-RULE: 10 episodes, content_sha256 a92bd0b8 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev-long)
- B-CV: 90 episodes, content_sha256 fa597206 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev)
- B-CV: 10 episodes, content_sha256 e1946db2 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev-long)
- B-CAP: 90 episodes, content_sha256 d4d0a89a (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev)
- B-CAP: 10 episodes, content_sha256 62ca440b (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev-long)
- B-EVENT: 90 episodes, content_sha256 5883cb18 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev)
- B-EVENT: 10 episodes, content_sha256 d1c3d274 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev-long)

#### Report warnings
none


## 4. Test baseline (steps 4 and 5): run once

`node port/benchmark/run.mjs --split test --planner all --out .verification/v05-fix2/test --freeze docs/superpowers/research/2026-12-09-v05-suite-v2-test-freeze.json`, one invocation, under the same wrapper (Tctl 61 C before, peak 66 C, 130 s wall). The freeze file recorded `test_run_count` 1 before the first episode. The run completed (4 x 285 = 1,140 episodes, 0 failed, 0 record errors); it was not interrupted and **was not repeated**. The only report warning is the standing one (test-split seeds were run, spec 6.2: not to be used for tuning). Report `content_sha256` starts: B-RULE `75d6fb3a`, B-CV `4fbee97b`, B-CAP `141242ab`, B-EVENT `2af9adc4`. The panels cover the 38 non-long templates; the long-freeway templates are not in the test split (section 0).

#### Per planner
| planner | episodes | failed | end reasons | collisions (sum) | at-fault (sum) | tolerated touches (sum) |
|---|---|---|---|---|---|---|
| B-RULE | 285 | 0 | 3C 240G 42T | 3 | 2 | 0 |
| B-CV | 285 | 0 | 3C 238G 44T | 3 | 2 | 0 |
| B-CAP | 285 | 0 | 3C 240G 42T | 3 | 1 | 0 |
| B-EVENT | 285 | 0 | 4C 240G 41T | 4 | 3 | 0 |

#### v0 trip templates (10)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| arterial-filtering/mixed-queued | 20G; coll 0, cr 1, hb 0, thw 2.16 | 20G; coll 0, cr 1, hb 0, thw 2.16 | 20G; coll 0, cr 1, hb 0, thw 2.41 | 20G; coll 0, cr 1, hb 0, thw 2.16 |
| arterial-filtering/straight-street | 20G; coll 0, cr 1, hb 0, thw 0.96 | 20G; coll 0, cr 1, hb 0, thw 0.96 | 20G; coll 0, cr 1, hb 0, thw 0.96 | 20G; coll 0, cr 1, hb 0, thw 0.96 |
| two-stage-left/cross-traffic | 20G; coll 0, cr 1, hb 0, thw 2.25 | 20G; coll 0, cr 1, hb 0, thw 2.25 | 20G; coll 0, cr 1, hb 0, thw 2.38 | 20G; coll 0, cr 1, hb 0, thw 2.25 |
| unsignalized/taiwan-outage | 20G; coll 0, cr 1, hb 0, thw 3.36 | 20G; coll 0, cr 1, hb 0, thw 3.36 | 20G; coll 0, cr 1, hb 0, thw 3.36 | 20G; coll 0, cr 1, hb 0, thw 3.36 |
| unsignalized/all-way-stop | 20G; coll 0, cr 1, hb 0, thw 1.17 | 20G; coll 0, cr 1, hb 0, thw 1.17 | 20G; coll 0, cr 1, hb 0, thw 1.17 | 20G; coll 0, cr 1, hb 0, thw 1.17 |
| narrow-road/meeting | 20G; coll 0, cr 1, hb 0, thw - | 20G; coll 0, cr 1, hb 0, thw - | 20G; coll 0, cr 1, hb 0, thw - | 20G; coll 0, cr 1, hb 0, thw - |
| pedestrian/early-red | 20G; coll 0, cr 1, hb 0, thw 1.14 | 20G; coll 0, cr 1, hb 0, thw 1.14 | 20G; coll 0, cr 1, hb 0, thw 0.98 | 20G; coll 0, cr 1, hb 0, thw 1.14 |
| weather/crosswalk-fog | 20G; coll 0, cr 1, hb 0, thw 2.11 | 20G; coll 0, cr 1, hb 0, thw 2.11 | 20G; coll 0, cr 1, hb 0, thw 1.25 | 20G; coll 0, cr 1, hb 0, thw 2.11 |
| incident/bridge-staged | 20G; coll 0, cr 1, hb 0, thw 1.67 | 20G; coll 0, cr 1, hb 0, thw 1.68 | 20G; coll 0, cr 1, hb 0, thw 1.99 | 20G; coll 0, cr 1, hb 0, thw 1.67 |
| freeway/exit-queued | 20G; coll 0, cr 1, hb 0, thw 4.81 | 19G 1T; coll 0, cr 0.98, hb 0.05, thw 4.73 | 20G; coll 0, cr 1, hb 0, thw 3.84 | 20G; coll 0, cr 1, hb 0, thw 4.81 |

#### freeway AV templates (3)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| freeway/f1-merge-cut-in | 20T; coll 0, cr 0.07, hb 0, thw 0.82 | 20T; coll 0, cr 0.07, hb 0, thw 0.82 | 20T; coll 0, cr 0.07, hb 0, thw 1.32 | 20T; coll 0, cr 0.07, hb 0, thw 0.82 |
| freeway/f2-exit-weave | 20G; coll 0, cr 1, hb 0.25, thw 2.24 | 20G; coll 0, cr 1, hb 0.25, thw 2.46 | 20G; coll 0, cr 1, hb 0, thw 2.59 | 20G; coll 0, cr 1, hb 0.25, thw 2.24 |
| freeway/f3-lane-drop | 20G; coll 0, cr 1, hb 0, thw 2.02 | 19G 1T; coll 0, cr 1, hb 0, thw 2.33 | 20G; coll 0, cr 1, hb 0, thw 2.31 | 20G; coll 0, cr 1, hb 0, thw 2.02 |

#### matrix cells (one run each) (25)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| v1/e1-ego-cut-in | 1T; coll 0, cr 0.42, hb 0, thw - | 1T; coll 0, cr 0.42, hb 0, thw - | 1T; coll 0, cr 0.33, hb 0, thw - | 1T; coll 0, cr 0.42, hb 0, thw - |
| v1/e2-ego-nudge | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.2, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - |
| v1/e3-ego-hard-brake | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.49, hb 0, thw - |
| v1/e4-ego-stall | 1T; coll 0, cr 0.16, hb 0, thw - | 1T; coll 0, cr 0.16, hb 0, thw - | 1T; coll 0, cr 0.12, hb 0, thw - | 1T; coll 0, cr 0.16, hb 0, thw - |
| v1/e5-ego-crash | 1T; coll 0, cr 0.25, hb 0, thw 1.77 | 1T; coll 0, cr 0.25, hb 0, thw 1.77 | 1T; coll 0, cr 0.25, hb 0, thw 1.77 | 1C; coll 1, cr 0.25, hb 0, thw 0.02 |
| v1/e6-ego-debris | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1C; coll 1, cr 0.15, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |
| v1/l1-lead-cut-out | 1T; coll 0, cr 0.25, hb 0, thw 0.92 | 1T; coll 0, cr 0.25, hb 0, thw 0.92 | 1T; coll 0, cr 0.25, hb 0, thw 0.92 | 1T; coll 0, cr 0.25, hb 0, thw 0.92 |
| v1/l2-lead-nudge | 1T; coll 0, cr 0.27, hb 0, thw 1.22 | 1T; coll 0, cr 0.27, hb 0, thw 1.22 | 1T; coll 0, cr 0.23, hb 0, thw 2.46 | 1T; coll 0, cr 0.27, hb 0, thw 1.22 |
| v1/l3-lead-hard-brake | 1T; coll 0, cr 0.51, hb 0, thw 0.77 | 1T; coll 0, cr 0.48, hb 0, thw 0.85 | 1T; coll 0, cr 0.48, hb 0, thw 0.88 | 1T; coll 0, cr 0.51, hb 0, thw 0.77 |
| v1/l4-lead-stall | 1T; coll 0, cr 0.2, hb 0, thw 1.77 | 1T; coll 0, cr 0.2, hb 0, thw 1.77 | 1T; coll 0, cr 0.2, hb 0, thw 1.77 | 1T; coll 0, cr 0.2, hb 0, thw 1.77 |
| v1/l5-lead-struck | 1T; coll 0, cr 0.66, hb 0, thw 2.62 | 1T; coll 0, cr 0.66, hb 0, thw 2.62 | 1T; coll 0, cr 0.53, hb 0, thw 2.62 | 1T; coll 0, cr 0.66, hb 0, thw 2.62 |
| v1/l6-lead-debris | 1T; coll 0, cr 0.22, hb 0, thw 3.79 | 1T; coll 0, cr 0.22, hb 0, thw 3.79 | 1T; coll 0, cr 0.22, hb 0, thw 3.79 | 1T; coll 0, cr 0.22, hb 0, thw 3.79 |
| v1/s1-side-cut-in | 1T; coll 0, cr 0.42, hb 0, thw 0.82 | 1T; coll 0, cr 0.42, hb 0, thw 0.82 | 1T; coll 0, cr 0.4, hb 0, thw 1.32 | 1T; coll 0, cr 0.42, hb 0, thw 0.82 |
| v1/s2-side-nudge | 1T; coll 0, cr 0.27, hb 0, thw - | 1T; coll 0, cr 0.27, hb 0, thw - | 1T; coll 0, cr 0.23, hb 0, thw - | 1T; coll 0, cr 0.27, hb 0, thw - |
| v1/s3-side-hard-brake | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - |
| v1/s4-side-stall | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - |
| v1/s5-side-struck | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.4, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |
| v1/s6-side-debris | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.4, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |
| v1/r2-rear-nudge | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.2, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - |
| v1/r4-rear-stall | 1T; coll 0, cr 0.67, hb 0, thw - | 1T; coll 0, cr 0.67, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.67, hb 0, thw - |
| v1/r5-rear-ended | 1C; coll 1, cr 0.03, hb 0, thw - | 1C; coll 1, cr 0.03, hb 0, thw - | 1C; coll 1, cr 0.02, hb 0, thw - | 1C; coll 1, cr 0.03, hb 0, thw - |
| v1/n2-oncoming-nudge | 1T; coll 0, cr 0.24, hb 0, thw - | 1T; coll 0, cr 0.24, hb 0, thw - | 1T; coll 0, cr 0.19, hb 0, thw - | 1T; coll 0, cr 0.24, hb 0, thw - |
| v1/n5-head-on | 1C; coll 1, cr 0.06, hb 0, thw 0.52 | 1C; coll 1, cr 0.06, hb 0, thw 0.52 | 1C; coll 1, cr 0.05, hb 0, thw 0.81 | 1C; coll 1, cr 0.06, hb 0, thw 0.52 |
| v1/p5-pedestrian-unavoidable | 1C; coll 1, cr 0.22, hb 0, thw - | 1C; coll 1, cr 0.22, hb 0, thw - | 1T; coll 0, cr 0.41, hb 0, thw - | 1C; coll 1, cr 0.22, hb 0, thw - |
| v1/p7-pedestrian-enters | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.43, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |

#### Reports
- B-RULE: 285 episodes, content_sha256 75d6fb3a (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/test)
- B-CV: 285 episodes, content_sha256 4fbee97b (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/test)
- B-CAP: 285 episodes, content_sha256 141242ab (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/test)
- B-EVENT: 285 episodes, content_sha256 2af9adc4 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/test)

#### Report warnings
- B-RULE: test-split seeds were run (explicit --split test); they must not be used for tuning (spec §6.2)
- B-CV: test-split seeds were run (explicit --split test); they must not be used for tuning (spec §6.2)
- B-CAP: test-split seeds were run (explicit --split test); they must not be used for tuning (spec §6.2)
- B-EVENT: test-split seeds were run (explicit --split test); they must not be used for tuning (spec §6.2)


## 5. Comparison examples (`port/benchmark/compare-run.mjs`, which calls `compareReports`)

- **Dev, B-RULE (A) against B-CAP (B)**, 40 templates, paired by seed (`compare-B-RULE-vs-B-CAP.json`). Version axes all equal (suite versions 1.0.0, 1.1.0, 1.2.0 on both sides, 40 provenance hashes, 100 scenario hashes, metric, splits, protocol, source, native core, CLI). Both sides time out on the same 27 episodes (22 matrix cells at seed 1, f1 at 5 seeds). 16 templates pair; 10 have a p-value for at least one metric. Examples: freeway/f3-lane-drop, n = 5, min time headway +0.88 s (p 0.070, Holm p 0.141); long-freeway/100km, n = 5, min time headway +2.46 s (95% CI 0.76 to 4.15, p 0.016, Holm p 0.032); long-freeway/10km, n = 5, +1.88 s (p 0.050, Holm 0.050); completion and collisions equal in every pair. B-CAP drives at 0.8 of the cruise speed, so it keeps a longer headway; nothing here says B-CAP drives better, the behaviour parameters are unvalidated (G4).
- **Dev, B-RULE against B-CV** (`compare-B-RULE-vs-B-CV.json`): 17 templates pair; freeway/f3-lane-drop n = 5, min time headway +0.25 s (p 0.185, Holm p 0.371), min TTC +110.8 s (p 0.362, Holm p 0.371). This replaces the stale first-round example (same numbers for f3, now all 38 non-long and the long templates are paired from the re-run).
- **Test, B-RULE against B-CAP** (`compare-test-B-RULE-vs-B-CAP.json`): 38 templates, 14 pair, 20 seeds each; arterial-filtering/straight-street n = 20, min time headway +0.001 s (p 0.017, Holm 0.035), min TTC +0.027 s (p 0.021, Holm 0.035); freeway/f3-lane-drop n = 20, min time headway +0.29 s (p 0.414), min TTC +6.3 s (p 0.134, Holm 0.268). **Test, B-RULE against B-CV:** 15 templates pair; freeway/f3-lane-drop n = 19 (one B-CV episode ends by time limit), min time headway +0.32 s (p 0.025, Holm 0.050), min TTC +4.0 s (p 0.025, Holm 0.050). Descriptive only: the planners' behaviour parameters are unvalidated and the test split is not for tuning.
- **Cross-axis refusal.** The same dev B-CAP records with `benchmark.suite_version` rewritten in memory to `1.0.1-doctored` (`--doctor-suite-version`; a deliberate demonstration, no real cross-axis pair exists):

```
refused = { axis: "suite_version", a: ["1.0.0", "1.1.0", "1.2.0"], b: ["1.0.1-doctored"] }   templates: []   (no difference is output)
```

  A real refusal also happened in this round by accident and shows the other axes work: comparing runs made at different source states (an earlier dev run before a commit that touched `port/`) is refused on `source_sha256`; that is why the dev baseline was re-run on one clean commit before the freeze. Changing one template's provenance hash on one side gives a refusal naming that axis (tested in `port/benchmark/benchmark.test.mjs`).
- The comparison output has no rank, no score and no total field (tested).

## 6. The report's `suite_version` warning

Round 1: every suite-v2 report carried `records span 2 values of suite_version`. Decision: **the warning was right for one suite and wrong for suite-v2, because the suite version is a property of the template in suite-v2** (each template keeps the version of the suite it comes from, so that its provenance hash does not change). The smallest change: `buildV1Report(records, { perTemplateSuite: true })` (passed by `bench-v1` when a custom template table is given and by `run.mjs` when it merges seed groups). In that mode a span across templates does not warn; the report states it in `suite.multi_suite` (the versions, the templates of each version and a note), and a template whose own records span two versions still warns. The default call (the v1 table) is unchanged: the default-output digest test (`1e286f87...`) passes, and `port/bench.test.mjs` (the doctored-version warning) passes. `report.suite.version` stays the v1 suite's version and `version_axes.suite_version` lists all values.

## 7. What was not run

| item | status |
|---|---|
| long-freeway on the test split | not frozen: 2 of 6 heavy runs valid (section 0); dev-only until the meso boundary coupling (v0.8, G17) |
| long-freeway at the registered 5 test seeds | not run (the templates are dev-only) |
| 500 km in the benchmark | not in the list (a demonstration without a bound; the T7 matrix ran it) |
| test baseline repeat | not run, by the rule (one run) |
| total score, ranking | none by design |
| native build, the full JS suite, other packages | not run (CPU rules). Run: both neutrality pins (14 and 7 identical), `port/native-backend.test.mjs` (18, the 6 baseline hashes), `port/long/long.test.mjs` (45), `research/v05/longrun-*.test.mjs`, `interchange-*.test.mjs` (33), `port/benchmark/*.test.mjs`, `port/bench.test.mjs`, `port/server.test.mjs` (52); all pass |

## 8. Reproduce

```
source <worktree>/.junction-env/activate.sh   # Node 24
export JUNCTION_CORE_CLI=<v05>/.verification/v05/nbuild/junction_core_cli JUNCTION_NATIVE_CORE=<v05>/.verification/v05/nbuild/junction_core.node
node --test port/benchmark/*.test.mjs
flock /tmp/junction-heavy.lock <thermal-log>/thermal-run 12 82 v05fz -- node port/benchmark/run.mjs --split dev --planner B-RULE --out <dir> --scenarios <ids>
node port/benchmark/panels.mjs <dir-dev> <dir-dev-long>
node port/benchmark/compare-run.mjs --a B-RULE --b B-CAP --roots <dir-dev>,<dir-dev-long> --out <compare.json>
```
