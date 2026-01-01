# AV 埠 P2 最終閘門（Task 10 Step 2）

單一主機，2026-11-30（UTC）至 12-01（本機時間）。測試在 `av-p2` 的 HEAD `e419b3f` 執行，工作樹乾淨（`git status --porcelain` 在三次執行前後都是空的，不計 `.superpowers/`）。`phase1b_merged: false`（G27 第 1b 期尚未併入）。Node v24.22.3。

## 二進位

| 項目 | sha256 |
| --- | --- |
| `$NB` = `.verification/av-p2/nbuild/junction_core.node`（本次以 `cmake -S native/core -B $NB -DCMAKE_BUILD_TYPE=Release && make -C $NB -j8` 重建） | `73b6318db5879772626b22833e24abcf8baeb307e64a1a27ed8bcb911f7efc11` |
| `.junction-env/native-core/junction_core.node`（未動） | `73b6318db5879772626b22833e24abcf8baeb307e64a1a27ed8bcb911f7efc11` |

兩者相同，也與 BASE 記錄的值相同。

## 執行與負載

| 執行 | 開始（UTC） | 結束（UTC） | 開始時 1／5／15 分鐘負載 | 指令 |
| --- | --- | --- | --- | --- |
| JS | 2026-11-30 21:50:51 | 22:10:05 | 3.85／8.46／11.35 | `env -u JUNCTION_NATIVE_CORE JUNCTION_PYTHON=~/miniconda3/bin/python3 SUITE` |
| 原生 | 22:10:05 | 22:26:09 | 1.36／3.83／8.39 | `JUNCTION_NATIVE_CORE=$NB/junction_core.node JUNCTION_PYTHON=… SUITE` |
| pytest | 22:26:09 | 22:26:15 | 1.35／3.38／6.98 | `cd port/python && env -u JUNCTION_NATIVE_CORE .junction-env/venvs/port/bin/python -m pytest -q` |

每次都等到 1 分鐘負載 < 4 才開始（閘門規則）。R16 的 5 分鐘負載條件只管量測重複，不管這個測試閘門；JS 開始時 5 分鐘負載是 8.46，這裡照實記錄。`SUITE` 與 BASE 的指令相同，後面接 ` <removed-script>`。TAP 在 `.verification/av-p2/final-js.tap`、`final-native.tap`，pytest 輸出在 `final-pytest.log`，不進版本庫。

## 與 BASE 比較

BASE 是 `321f8c6`（`BASE.txt`，`.verification/av-p2/base-{js,native}.tap`）。去掉 TAP 編號（`sed -E 's/^( *)(not )?ok [0-9]+ /\1\2ok /'`）後比較。

| 計數 | BASE JS | HEAD JS | BASE 原生 | HEAD 原生 |
| --- | ---: | ---: | ---: | ---: |
| `# tests` | 2603 | 2733 | 2603 | 2733 |
| `# suites` | 0 | 0 | 0 | 0 |
| `# pass` | 2566 | 2696 | 2601 | 2731 |
| `# fail` | 0 | 0 | 0 | 0 |
| `# cancelled` | 0 | 0 | 0 | 0 |
| `# skipped` | 37 | 37 | 2 | 2 |
| `# todo` | 0 | 0 | 0 | 0 |

- 去編號後的 `not ok` 清單：BASE 與 HEAD 都是空的，兩種模式都一樣。
- 差異：測試數與通過數各 +130，其餘計數不變。
- 測試名稱（去編號、去掉 skip 標記後）逐項比對：HEAD 比 BASE 多 130 個名稱，少 0 個；JS 與原生新增的名稱清單完全相同。這 130 個名稱都能對到下面各檔新增的 `test(...)`（比對 `321f8c6` 與 HEAD 的測試檔，沒有剩下的）。所以差異全部由列舉的新增測試解釋，沒有未解釋的差異。
- `capabilities` 斷言：`port/server.test.mjs` 的 `hello handshake` 把 `backends` 從 `["corridor"]` 改成 `["corridor", "hybrid"]`，這是計畫允許的改動；該檔沒有新增測試，測試名稱不變。
- `research/exploration-baseline.test.mjs`、`exploration-corridor.test.mjs`、`exploration-extension.test.mjs` 自 BASE 起沒有改動（`git diff --stat` 為空），兩種模式都通過。LTM 測試同樣沒有改動。
- 已知對時間敏感的 `one map import`（`studio/site-import.test.mjs:34`）這次在兩種模式都通過，沒有逾時。

### 新增測試（每檔列出）

#### `port/hybrid-episode.test.mjs`（11）

- long-corridor ids are not in listScenarios and SUITE_VERSION stays 0.1.0
- reset waits for the rear margin; a lane-change zone and an invalid cap are invalid_action
- 10 km B-RULE reproduces and replay matches
- a 3 m/s cap is applied braking-limited for 50 ticks
- B-CAP 10 km reproduces and replays
- map_update appears exactly on extension and unload ticks and is an exact lane delta
- step_result bytes do not grow with distance over stdio
- ego_blocked: under 1 m of progress over egoBlockedS ends the episode at the earliest allowed tick
- time_limit: the run ends truncated at the time limit
- engine_error: a window overrun throws engine_error and ends the episode
- M4 hooks: hashFrames off, onFrame sees every raw frame, exploration and egoStateSizes read the live world

#### `port/measure/judge.test.mjs`（18）

- judge gives one verdict per T1–T5, each with a basis and values
- T1 passes on the lower 95% CI of the JS rtf, fails below 50, and reports native beside it
- T1 is not_judged on host_busy (R16), and on a missing distance
- T2 fails when only its first half (T2a, ego error) fails, and names it
- T2b: a null WAPE (empty or incomplete span) is judged not-pass, never pass (P2-T6a, P2-T6b)
- T3 fails when one native rerun differs, and reports JS = native without judging it
- T3 fails when the replay differs and is not judged without three reruns
- T4 needs goal_reached, sim_s >= 7200, no conservation violation and no overrun on the 100 km runs
- T5 stationary noise passes
- T5 leaking fixture fails
- T5 is not_judged (no power) when the unload-off control's slope is under 10x the threshold
- dry-run and contrast records never enter a verdict
- T1 and T3 for B-CAP read only B-CAP records, and B-CAP records never enter the B-RULE verdicts
- leastSquaresSlope and the T6 proposal arithmetic
- the judge CLI reads record files (single records and arrays) and writes the verdicts
- a record that differs from the default only in c154: false never enters T3 or T4
- T5 is not_judged when the main rss series stops before km 100 (an engine error ends the run early)
- T4 passes at exactly sim_s 7200 (the bound is inclusive)

#### `port/measure/load-scenario.test.mjs`（2）

- the synchronous load scenario runs to the end
- the ego enters

#### `port/measure/m1-step-cost.test.mjs`（12）

- percentiles are nearest rank, and spanSlice covers from..to inclusive
- phase labels and the closed share of a span
- R16: the third discard of one repeat fails the cell as host_busy and charges each discarded run
- R16: a discarded repeat is rerun, and below the threshold the repeat is kept
- review M1: a spent budget fails the cell as host_busy without waiting or running
- review M10 and I3: a syncnoego span source must be a finished L0 or L1proxy record from the same code and cell
- review I2: syncnoego needs --span-from, and its headline numbers cover that span only
- P2-T1f: every attempt, a rerun after a discard included, waits afresh and starts at the loads that wait accepted
- review N1: the ego-cost difference uses the --span-from record as checked at start, never a re-read
- P2-T2g: the guard names node --test, perf and other measurement harnesses, and nothing else
- P2-T2g: the harness's own process tree is never foreign
- P2-T2g: the exclusive wait holds while a foreign process runs, and a repeat that saw one is discarded and rerun

#### `port/measure/m23.test.mjs`（8）

- M2 covers 7 cases × 3 substeps
- M3 stdio and in-process give the same episode hashes
- review I1: each M2 sample is one PhysicsWorld.step at the substep asked for, with construction outside the span
- review I1: M3 refuses held-out and out-of-dev seeds, non-cap actions for Python, and native mode
- review I1: M2 takes its ratio only from a finished M1 L0 4-corridor JS record of the named ego tick
- M3 on long-corridor/10km: B-RULE through the hybrid episode, stdio equal to in-process
- Task 2 carry: the M2 crash window is the sum of a pass's step spans, not their max or mean
- Task 2 carry: summarizeM2 takes each statistic as the median over the repeats and the window ratio per tick

#### `port/measure/m4.test.mjs`（11）

- a 3-chunk dry run writes a valid record
- a replay of the dry-run actions in its own process reproduces both hashes
- --planner B-CAP: every step after reset carries the cap, and the replay reproduces it
- timing and rss dry runs write valid records with their metrics
- the T5 bounds come from the trial: 2 + 4 + 2 + 4 chunks, two waves, and meso storage + window capacity + 24
- scenario options: --unload off, and the C-154-off contrast at seed 47, entry tick 800
- routeOrder ranks micro rows along the main lanes: chunk first, then s
- t2-run record fields: null bias and WAPE stay out of the metrics, and judge reads the stored t2 block
- Step 4a gate: a trip once ahead of the ego and later unloaded is flagged; a trip only ever behind is not
- Step 4a gate: a deferral still open at termination counts to the last tick, per index and continuous
- frame accounting counts identity violations, the loaded-chunk peak and incomplete observations after reset only

#### `port/measure/record.test.mjs`（11）

- a measure record validates
- a null metric is rejected before writing
- waitForQuietHost retries every retryMs and gives up at maxWaitMs
- P2-T1b git_dirty ignores untracked .superpowers/ and .verification/ only
- review I1: a code change between harness start and record time makes the record dirty and keeps both snapshots
- P2-T1c phase1b_merged is flipped once the G27 phase 1b marker is in research/corridor-world.mjs
- P2-T1f: a repeat starts only when both the 1-minute and the 5-minute load are <= 4, and records that break it are refused
- review N2: buildMeasureRecord throws when the phase 1b marker and PHASE1B_MERGED disagree, unless the caller states it
- Task 2 review M4: a done record must list its kept repeats as an array
- Task 8: a dry-run record skips the R16 start-load check and says so
- P2-T2f: a compact copy re-serialises the same content and records both sha256

#### `port/measure/results-records.test.mjs`（3）

- every committed P2 record is under 200 KiB and a valid junction-result-v1 record
- P2-T2f: each M2 copy matches its manifest hash and deep-equals its measured source
- the committed verdicts are judge() over the committed M4 and T2 records

#### `research/exploration-ego-compare.test.mjs`（10）

- T2 preloads the complete route and retains the fixed terminal
- every completed trip crosses each detector once
- every agent's detector crossings are contiguous and conserved against trip positions at every tick
- the hybrid arm requests the full-micro arm's demand and exits at the shared terminal
- the comparator is deterministic and T2 fields are finite at seed 1
- both T2 arms share terminal, demand and destinations
- T2 rejects configurations that change its unload or preload controls
- compareT2Runs bins from the hybrid spawn to the micro goal and gives an absolute WAPE, ego error and bias
- compareT2Runs gives WAPE null and pass_b false for an incomplete span or a detector with no micro crossings
- compareT2Runs passes exactly at the 5% ego-error and 10% WAPE gates and fails just above

#### `research/exploration-ego.test.mjs`（44）

- wave demand matches the default trial for waves 0..7
- wave demand is pinned
- ego mode rejects scheduled moves, extensions, merge and ltm
- entryTick, routeChunks and timeLimitTicks have no default in ego mode
- a route past CHUNK_INDEX_LIMIT is rejected at reset
- duration is the time limit
- the ego enters micro and never meso
- the window follows the ego over 10 km
- extension keeps two meso chunks ahead
- C-153 unload: removes queued and pending trips once and keeps the identity
- C-153 unload: unloadPolicy keeps upstreamChunks behind the window
- C-153 unload: no F10 trip is unloaded before the second shift after its request
- C-153 unload: no unloaded trip was ever ahead of the ego
- C-153 unload: a kept section holding a migrated queue above its storage is restored
- C-153 unload: trips pending at a dropped section are removed with it
- C-154 inlet hold: a deferred follow hands no trip from meso to micro until the shift
- C-154 off (inletHold: false): the 10 km run ends with EgoWindowOverrun at tick 4920 and holds nothing
- C-154 inlet hold: the held ticks are counted in the exploration output
- C-151 worst case: an unobstructed ego at 13 m/s
- loaded chunks stay bounded
- R12: ego-mode state is trimmed on completion and unload
- unload off stops cleanly at the loaded-chunk limit
- two identical runs give identical traces
- a follow target beyond the loaded chunks is a named error (R8)
- the window reaches the goal chunk without a selectWindow error
- goal ends the run
- the time limit ends the run before the goal
- a deferred follow reports window_shift_deferred once and the shift carries deferred_ticks
- R5: a window that would strand the ego is deferred with would_strand_ego
- egoWindowCheck refuses a window without the ego lane
- windowMargins and egoOverrunCheck measure from the ego centre and front (R6, R7)
- manual window_index and extend_chunks are rejected in ego mode
- C-152 overrun: a deferred follow ends with EgoWindowOverrun before the exit, tick unchanged
- observation_complete turns false before overrun
- reset rejects radius_m beyond the window
- the lazy-demand guard refuses a trip due before the tick
- reset clears the failure latch
- ego: null is ignored, as before ego mode
- checkpoint is rejected in ego mode
- C-151 demand source: fixed with unload off, next to the window with unload on
- a cap naming a meso trip is rejected with the tick unchanged
- empty pass-through keys leave the ego-mode frames unchanged
- a forwarded lane_change_request is reported deferred unavailable_zone
- a physics row defers the window with reason physical_actor

## pytest

這次 `13 passed, 6 warnings`。BASE 時主機沒有 pytest，只有 12 個測試的後備執行（`BASE.txt`），所以不能直接比 13 對 12 的通過數。以名稱比：後備的 12 個（`test_check_env`、`test_spaces_follow_the_feature_lists`、`test_same_seed_same_obs`、`test_server_death_raises`、`test_engine_error_keeps_the_client`、`test_non_json_reply_is_protocol_and_close_still_ends_the_server`、`test_unseeded_resets_draw_dev_seeds`、`test_test_split_seed_warns`、`test_discrete_faster_raises_cap`、`test_lane_action_without_options_is_idle_with_a_note`、`test_lane_right_requests_the_zone_on_the_right`、`test_continuous_action_is_the_cap`）都還在，新增的是 `test_long_corridor_steps`（`port/python/tests/test_env.py`）。6 個警告是 gymnasium 的 `check_env` 對無界觀測空間等的 3 種警告，`test_check_env` 與 `test_long_corridor_steps` 各觸發一次。

## 與先前報告數字的差別

Task 9 的報告寫「全套 2757 個測試、略過 JS 55／原生 20」，與這次的 2733（略過 37／2）不同。這次的檔案集合與指令跟 BASE 相同（BASE 2603、略過 37／2），Task 8 的最終閘門是 2719（略過 37／2），所以這次的 2733 比 Task 8 多 14 個，是 Task 8 之後新增的測試（我沒有逐一對應這 14 個）。Task 9 那次的 55／20 個略過顯示它展開的檔案集合不同；原因我沒有查，這裡不作結論。與 BASE 的比較只依這次的兩份 TAP。

## G14 status (for the controller)

依裁定 P2-C10a，`docs/realism-goals.md` 沒有在這個分支上改。下面是 G14 狀態欄建議的句子，內容取自 `results.md` 目前的狀態（使用者 2026-11-30 決定接受在自車後方卸載，閘門改為沒有被卸載的趟次曾在自車前方，卸載比例只報告）：

> P2 實作完成（分支 `av-p2`，尚未併入 main；最終閘門見 `final-gate.md`）：D1 已上 main；M1–M4 已量（單一主機，2026-11-27 至 12-01），M5 延到 P5。T1 通過（B-RULE JS 即時倍數下限 10 km 1,336.5、100 km 2,677.3；B-CAP 981.2、1,428.4）；T2 未通過：T2a 通過（最大 0.54%），T2b 在 10 組都不成立，但判定依據不完整（比較器讓混合臂在自己的自車到達時結束，WAPE 為 null；兩臂都完整觀測的分箱每組最大 22.2%–100%），T2 只就卸載關、預載配置判定，比較器要修還是修改 R15 待使用者決定；T3 通過（B-RULE 與 B-CAP）；T4 通過（B-RULE，7 次 100 km 執行，8,333.1 s，守恆違反 0；B-CAP 未重判）；T5 未判定（卸載關的對照斜率 +0.0271 MiB/km 低於檢定力所需的 0.1）。T6 提案每核心單一環境 L0 ≥ 5,041 steps/s，待使用者決定。C-151、C-153 已由使用者決定（接受後方卸載）；C-150、C-152、C-154 待簽核。T2b 的處置（修比較器，或修改 R15）待使用者決定。

## 檢查表

1. 重建 `$NB` 並記錄 sha256：完成。
2. JS、原生、pytest 都在 1 分鐘負載 < 4 時開始：完成（3.85、1.36、1.35）。
3. 與 BASE 比較：去編號的 `not ok` 清單相同（空），計數差異全部由 130 個列舉的新增測試解釋。
4. `exploration-baseline.test.mjs` 未改動且通過：完成。
5. `phase1b_merged`: false。
