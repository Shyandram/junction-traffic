# AV 埠 P2：執行期主控裁定與延後的小問題

從執行紀錄（`.superpowers/sdd/2026-11-27-av-port-p2/progress.md`，不進版本控制）原文抄出，2026-12-01 合併 main（d3e67b2）時保存。每條裁定的格式是「決定 — 理由 — 錯了的代價」。

## 裁定（依時間順序）

- Task 0: complete (on main ca5e757..aa0ee1d, merged 9965098; review clean after fix round 1). Rulings: T0-R1 lazy projection build on first physics row; T0-R2 corridor-boundary import; T0-R3 physics:{} accepted; T0-R4 external-flow physics only disabled/moving/objects/cleared/cleared_objects, others throw naming AV P3/D2. Deferred minors: physics null/[] message; test 7 assert.throws matcher. (Ledger rebuilt here after the av-p2-d1 worktree was removed.)
- Pre-flight: Ruling: interface scan taken from the three plan reviews (scratchpad/briefs/av-p2-plan-review.md) — cost: later mismatch gets a ruling then.
- Ruling P2-T1a: add a congested ego-entry cell set (after tick 3100 closure, ~1000+ samples near full-run peak) beside the warm-up set; same corridors/modes/repeats + syncnoego baselines — why: P2 needs per-step cost under congestion; warm-up set never sees it — cost: extra measuring time.
- Ruling P2-T1b: git_dirty ignores untracked .superpowers/ and .verification/ only; records state the rule.
- Ruling P2-T1c: pytest fallback ok; phase1b_merged hand constant ok with a flip guard/comment; native slower recorded as observation for Task 8; discard reading accepted.
- Ruling P2-T1d: CONGESTED_EGO_TICK = 6000 accepted as assumed (3200/4000 end ego_blocked; 5000 near limit) — cost: congested numbers are for one entry tick.
- Ruling P2-T1e: one syncnoego baseline per source level over its exact span; stored ego_cost_quantile_diff_ms_* labelled as quantile differences; the 0.92 ms figure above is superseded.
- Ruling P2-T1f: R16 amended for the rest of P2 — each repeat starts only when 1-min AND 5-min load ≤ 4, both recorded; applied retroactively to all 54 Task 1 cells (any kept repeat with 5-min load > 4 → re-time, old kept) — why: the implementer re-timed one cell because its value looked off, a post-hoc selection — cost: more waiting.
- Ruling P2-T1g: mixed provenance accepted — 52 records at 3a05e43 source hash, 2 at 8e77ab3; the diff touches only the start gate and load recording, not the measured step path; M10 (source and baseline same hash) holds per pair; Task 8 report lists both hashes and the pairing — cost: if the gate change affected timing, the 2 re-timed cells would differ slightly; re-timing 52 cells not justified.
- Ruling P2-T2a: free-driving body reported as a separate free_body block (21 crash/pile-up rows) — accepted.
- Ruling P2-T2b: extra_vs_l0_4corr divides by warm-up M1 L0-4 JS (plan interface) with the congested ratio beside it; cross-version pairing noted — accepted.
- Ruling P2-T2c: M2 warm-up pass + ~1000 pooled samples and M3 1+4 episodes are [選擇] sample sizes; impact p95 at the 5% boundary → read p99/max — accepted, labelled in Task 8 report.
- Ruling P2-T2d: port/suite imports freeway-exit-queued.mjs which reads research/fixtures/ankeng-vd (P1 code); controller checked the data ledger: dataset ankeng-2025-03-17, role development, not contaminated — allowed; report wording corrected. Records' p99/max derived from stored repeats (no re-timing).
- Ruling P2-T2e: re-time M2 (JS + native, ~50 s) after committing code instead of deriving — one commit, every metric measured; old records to records/m2-superseded-4462772/; M3 unchanged, new per-tick fields absent in existing record.
- Ruling P2-T2f: Task 8 copies M2 records as compact re-serialisations (JSON.stringify, no indent, ~121 KB) of identical content; a test asserts deep-equal to the source; both sha256 recorded in the copied manifest — why: same data, limit met without re-timing or dropping M2 — cost if wrong: copy differs from source in formatting only.
- Finding (after Task 2 closed): M2 re-time contaminated. JS repeats 21:23:27–21:23:54 local overlapped G27 1b census suite (21:04–21:29) and a probe at 21:23 — explains JS p50 +1–11% and 1-min load 3.46–3.83; native 21:23:54–21:34:21 overlapped a 5 s perf check at 21:33:18. Ruling P2-T2g: the 23490d2 M2 records are not quiet-host measurements; re-time M2 (JS + native) before Task 8 with an exclusive guard (no other node --test or perf process for the whole run, checked per repeat), supersede the current records; until then the Task 2 M2 numbers are provisional — cost: ~50 s re-time.
- Ruling P2-T3a: the 10 km "goal" assertions (this test's full spawn-to-goal run and Task 4's 10 km assertions) move to Task 5, where extension-ahead exists; Task 3/4 assert within the loaded window only; the route-3 run covers spawn-to-goal now — why: window follow and extension are Tasks 4–5, no cross-task carry of code — cost: goal-on-long-route evidence arrives one task later.
- Ruling P2-T3b: timeLimitTicks required (no default in brief) — accepted.
- Ruling P2-T4a: Task 4's 10 km follow test asserts per tick until the ego is in the last loaded chunk (no extension until Task 5); full 10 km to goal in Task 5 (per P2-T3a).
- Task 4 review (Pi opus): spec ✅, approved with fixes; 0 C, 2 I (I1 C-152 test doesn't prove check runs before meso/micro — moved-check mutant survives; I2 strand guard only unit-tested — removable; reviewer shows moves:[{tick:900,micro_from:1}] triggers it e2e), 4 Minor. Rulings P2-T4b, P2-T4c accepted (reviewer concurs). Task 5 carry: #followEgo silent skip → named error once extension exists.
- Ruling P2-T5a: adopt — the ≤0.25 unloaded-share bound cannot hold on the one-lane corridor; test stays todo — BUT with the cause corrected per review I1 (trips lost in upstream meso: meso-vs-window race at 13 m/s and inlet throttling behind the platoon; 296/301, 275/285 never active in micro; none ahead of ego) — cost if wrong: Task 8 bound re-chosen; C-151/C-153 go to user.
- Ruling P2-T5c (plan amendment for C-154 = P2-T5b): keep C-154 (cause shown; overrun returns at tick 4920 without it; non-ego trials unchanged). Amend Task 8 Step 4a: report seam-occupied held ticks (count, max, total) alongside deferred ticks; the stop-and-report condition becomes max held ticks > 300 OR max deferred ticks > 300; add a C-154-off contrast run to the Task 8 record. Task 5 fix adds the held-tick counters to the exploration output — cost if wrong: one extra Task 8 run. C-154 stays 待簽核.
- Ruling P2-T6a: accept plan amendment (T2 completion counted to the all-micro ego goal; empty sample → bias null) — the comparison must cover one span in both arms — cost if wrong: the "all-trip bias vs −6.6%" figure is structurally empty at 10 km preload; Task 8 reports it as undefined, never as a pass.
- Ruling P2-T6b: accept plan amendment (detector rebin from hybrid spawn to full-micro goal; incomplete span → WAPE undefined, judged as not-pass) — cost if wrong: fewer judged cells.
- Ruling P2-T7a: accept plan clarification (map_update applies lanes by ID incl. successor) — cost: none.
- Ruling P2-T6c: Codex's Task 6/7 code has no RED evidence; accept it on the condition that each task review mutation-tests every key test (substitute for test-first proof) — cost if wrong: a vacuous test survives to Task 8.
- Ruling P2-T6d: Codex's private T2b fixes (meso speed = min(13, desired), 2.1 s reopen floor) are NOT adopted — new rules → user sign-off.
- Ruling P2-T8a: Task 8 converts the stale P2-T5a ≤0.25 todo into never-ahead assertion + reported share (user C-151/C-153) — cost: none. Task 8 implementer dispatched (Opus) at a8bd69e; host load 0.72/1.20 at dispatch.
- Ruling P2-T8b: controller edits inventory C-151/C-153 rows (I3) after the Task 8 fix round commits, to avoid concurrent commits in the av-p2 worktree — cost: none.
- Task 10: Sonnet implementer dispatched 2026-12-01 (BASE 5ab9558). Ruling P2-C10a: no docs/realism-goals.md edit on the branch (controller owns it on main; avoids merge conflict) — G14 status sentence goes into final-gate.md for the controller; brief's sentence outdated by the 2026-11-30 user decision. Ruling P2-C10b: C-152 row gains physics-ego pose projection (待簽核); Task 9 doc minors folded in.
- Ruling P2-C10c: fix I1 plus the two factual doc errors m1 (results.md:319 still lists C-151/C-153 as 待簽核) and m3 (spec §7.3 note date range; M1 measured 2026-11-27) in the same round — why: wrong status text would propagate into realism-goals and the progress page — cost: one small doc commit.
- Ruling P2-C10d: the scoped re-review of this 3-line doc fix is folded into the final whole-branch review (controller read the diff: each line addresses its finding) — why: a separate reviewer seat for 3 doc lines duplicates the final review — cost if wrong: one doc error survives to the final review, which reads it anyway.

## 延後的小問題

- Task 7: minor (deferred): see task-7-review.md m1–m7 (entry tick, 100 km time limit, byte-growth bound 1.5× slack, etc.)
- Task 6: minor (deferred): see task-6-review.md minors
- Task 7: minor (deferred): blockedSince >= spawnTick guard not killable by synthetic build (ego spawns at 2.3 m)
- Task 6: minor (deferred): desired_mps not compared directly (needs accessor); exits-loop end_lane assertion reads reference row only
- Task 9: minor (deferred → Task 10 docs): physics-ego pose projection feeds goal_reached and C-152 margins — note in Task 10 docs and C-152 row; trip-*/ramp-*/ego object-id guard documented as a validity rule; map_update not applied by gym env — line in port/README.md.
- Task 9: minor (deferred): 227e556 is red by construction (committed-verdicts test) until 5ab9558.
- Task 9: minor (deferred): same-step window shift / first physics tick can latch the world (L0 cannot reach) — add one test pinning the latch.
- Task 9: minor (deferred): engine_rejected_step branch unreachable — stub test or delete.
- Task 9: minor (deferred → results.md in Task 10): B-CAP per-step 2× is confounded (B-RULE p50 measured at 0d468e0; 227e556 added per-step #microVehicles rebuild + stepActions/structuredClone on B-RULE path too) — one B-RULE 10 km JS timing at HEAD separates them; C-154 9×/6× platoon explanation is a hypothesis (longest deferrals 60/76 ticks ≪ 300).
- Task 9: minor (deferred): three new pytest check_env warnings; B-CAP provenance date 2026-12-01 vs records 2026-11-30 UTC; results.md depends-on table lacks a B-CAP row; two unneeded M3 comment edits.
- Task 10: minor (deferred): m2 report says 11 test files (10 carry new tests; server.test.mjs is the 11th changed); m4 Task 9's 2757/55 unexplained; m5 JS start 5-min load 8.46.
- Final: minor (deferred): judgeT4 silently drops failed/host_busy 100 km runs (T1/T3 return not_judged); stale exploration-corridor.mjs line refs in C-151..C-154; other final-review minors in final-review.md.

## 合併

- MERGED: av-p2 d3e67b2 pushed to main 2026-12-01 after merge gate (JS 3117/3079 pass, 0 fail, 1 cancelled 'one map import' timing; native 3117/3114, 1 fail P2-T1b git_dirty race with site-import's tracked-file rewrite; both files pass alone at load 3.81; pytest 13).
