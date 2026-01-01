# G26 before-runs on BASE: reconciliation with the published tables (plan Task 2 Step 7, spec §5.2)

- Measured tree: BASE = `3163969` (`git archive` snapshot, `BASE.txt`), measured with the G26 tools from branch `g26-impl` (tools as committed with this file).
- Node: v24.22.3 (`.junction-env/activate.sh`), with `JUNCTION_NATIVE_CORE` as `activate.sh` exports it (native mode; `physics/` reads it). The identity runs of BASE's own tools ran in the same environment.
- Date: 2026-11-26.

## Commands

```bash
R=docs/superpowers/research/2026-11-26-g26-results/before
# identity of the new tools against BASE's tools (Step 5): all 9 IDENTICAL (gate A 48 rows, 4 probes, 4 plausibility settings)
bash studio/sandbox/regress/keep-clear-sweep.sh $SCR/g26-base $SCR/g26-id-gateA.jsonl && diff $R/gateA.jsonl $SCR/g26-id-gateA.jsonl
# gate B with the R1 detail
KC_ARGS="--detail" KC_WALL_LOG=$R/wall-gateB.jsonl bash studio/sandbox/regress/keep-clear-sweep.sh $SCR/g26-base $R/gateB.jsonl '{"directors":{"p1":{"role":"police","kind":"junction","junction_id":"J1"}}}'
node studio/sandbox/regress/g26-residuals.mjs $SCR/g26-base r2 > $R/r2r3.json
node studio/sandbox/regress/g26-residuals.mjs $SCR/g26-base r4 > $R/r4.json
node studio/sandbox/regress/keep-clear-summary.mjs $R/gateA.jsonl
node studio/sandbox/regress/keep-clear-summary.mjs $R/gateB.jsonl
```

Wall times: gate A sweep 749 s (`wall.txt`); gate B sweep 502 s elapsed, 4899 s summed over the 48 runs, longest run 345 s (`wall-gateB.jsonl`); R2/R3 921 s; R4 508 s; baseline suites JS 950 s, native 1645 s.

## Gate A (no director) against README 「斑馬線淨空與行人等候」, 改動後 column

| 設定 | 種子 | README 鎖死／完成／行人接觸 動｜停／斑馬線 車·秒 | BASE | 結果 |
| --- | --- | --- | --- | --- |
| default | 1 2 3 5 7 11 | 0／3831／0.00｜0.00／4363 | 0／3831／0.00｜0.00／4363 | 相同 |
| user | 1 2 3 5 7 11 | 0／3713／0.00｜0.05／2245 | 0／3713／0.00｜0.05／2245 | 相同 |
| heavy15 | 1 2 3 5 7 11 | 0／3352／0.03｜0.00／19037 | 0／3352／0.03｜0.00／19037 | 相同 |
| heavy30 | 1 2 3 5 7 11 | 2／3018／0.00｜0.00／25960 | 2／3018／0.00｜0.00／25960 | 相同 |
| default | 4 6 8 9 10 12 | 0／3909／0.00｜0.00／3136 | 0／3909／0.00｜0.00／3136 | 相同 |
| user | 4 6 8 9 10 12 | 0／3642／0.03｜0.00／3394 | 0／3642／0.03｜0.00／3394 | 相同 |
| heavy15 | 4 6 8 9 10 12 | 0／3451／0.03｜0.00／13259 | 0／3451／0.03｜0.00／13259 | 相同 |
| heavy30 | 4 6 8 9 10 12 | 1／2810／0.07｜0.00／23984 | 1／2810／0.07｜0.00／23984 | 相同 |

## Gate B (J1 police) against README 閘門 B

Per seed, police completions (lock start):

| 種子 | default | user | heavy15 | heavy30 | 結果 |
| --- | --- | --- | --- | --- | --- |
| 1 | 655 | 619 | 539（1495 s） | 659 | 相同 |
| 2 | 670 | 601 | 681 | 42（160 s） | 相同 |
| 3 | 648 | 615 | 654 | 52（210 s） | 相同 |
| 5 | 635 | 606 | 657 | 185（665 s） | 相同 |
| 7 | 701 | 612 | 583 | 332（955 s） | 相同 |
| 11 | 651 | 595 | 634 | 344（1025 s） | 相同 |
| 4 | 632 | 557 | 281（925 s） | 29（255 s） | 相同 |
| 6 | 22（90 s） | 629 | 240（675 s） | 139（460 s） | 相同 |
| 8 | 620 | 608 | 629 | 346（1015 s） | 相同 |
| 9 | 109（345 s） | 572 | 495（1440 s） | 207（690 s） | 相同 |
| 10 | 645 | 587 | 630 | 553 | 相同 |
| 12 | 671 | 456（1480 s） | 255（765 s） | 111（375 s） | 相同 |

Totals:

| 項目 | README | BASE | 結果 |
| --- | --- | --- | --- |
| 鎖死 | 18/48（default 2、user 1、heavy15 5、heavy30 10） | 18/48（2、1、5、10） | 相同 |
| 完成數合計 | 22993（default 6659、user 7057、heavy15 6278、heavy30 2999） | 22993（6659、7057、6278、2999） | 相同 |
| 行穿線佔用 車·秒 | 44523 | 44523 | 相同 |
| 行人接觸 | 0 | 0 | 相同 |
| `director_violation`、`simultaneous_go_steps` | 0、0 | 0、0 | 相同 |
| 鎖死根因 | 全部 `police`，heavy30 種子 4 另有 3 個 `oncoming:cycle` | 同（roots police，heavy30 留出 `oncoming:cycle` 3） | 相同 |
| 車與車接觸（`contact`，不含行人） | 112；不同進口 3 | 112；crossEntry 3 | 相同 |

No row differs, so nothing is attributed to post-G31 main.

## R1 detail (new, no published counterpart)

`--detail` records 109 pairs over the 48 runs (at the lock-detection step, so only the 18 locked runs: A waits for B, B held by the officer). They include same-lane followers (negative `g_old`, the follower's path overlaps the held leader by design), not only the turning heavy vehicle against a held motorcycle (`g_old` 0.07–0.23 m). Task 11 R1 should filter on cross-entry pairs or report both groups.

## R2/R3 and R4

- R4 reproduces the existing diagnostics: east57 gap 0.2276 (closing 0.1819), west26 gap 0.243 (closing 0.1140), seed-3 car creep actual 0.6894; own schedules max excess 0 over 27216 cases; grid max excess 0.1012 (car, random 14).
- R2/R3 (obstacle, T1 settings): 14 runs recorded in `r2r3.json`. Seed 2 stalls with the flagger (13 completions, last at 159 s, also over 3600 s) and stalls over 3600 s without control (33, last at 337.4 s). Reported only, no gate.
