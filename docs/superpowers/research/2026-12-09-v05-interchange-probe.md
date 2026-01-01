# v0.5 T2b: C++ probe of the eight ungated interchange types (2026-12-09)

Plan: `docs/superpowers/plans/2026-12-08-v05-long-distance-benchmark.md`, Task 2b. Probe only. No rule was added, nothing was tuned, no fixture, demand or geometry was changed, `native/` and `research/v04/*` are untouched.

Code: `research/v05/interchange-probe.mjs` (`probeInterchange(type, { switches, seed, ... })`, also a one-run CLI) and `research/v05/interchange-probe.test.mjs` (4 tests, 4 pass). It reuses `research/v04/interchange-run.mjs` (scenario and run), `research/v04/probe.mjs` (`probeScenario`, loader message and source line) and `research/v04/interchange-gates.mjs` (A1 to A6, unchanged).

## 1. Conditions

- Core: the v05 integration build, read-only (`junction_core_cli` and `junction_core.node` in `.worktrees/v05/.verification/v05/nbuild`). No rebuild.
- Configuration (v0.4 final gate section 5, called `rec` below): `closed_loop.freeway { version "g12-v1", required_room "relative-braking-v1", missed_exit_scope "exit-zones" }`, template rule `exit_gap_policy "relative-braking-v1"`, arrivals with the missed-exit continuation. `weave_priority` is not in `rec`; it was run as a separate variant (section 4).
- Demand, geometry and rules: the committed `research/g12-interchanges/<type>.json`, unchanged. 600 s (6,000 ticks of 0.1 s). Seed 1 is the plan's run; seeds 2 and 3 were added because each is about 10 to 20 s (24 runs in all). Each `rec` run was made twice (A2 compares the sha256 of the whole stdout stream).
- One run at a time under `thermal-run 12 82 v05t2b`, started only below 70 C Tctl (peak seen 68 C). The two neutrality pins were checked at the end: `node research/g32/v1-neutrality-pin.mjs --check` 7 identical; `node research/v04/neutrality-pin.mjs --check` 14 identical (7 packages and 7 more).
- The gates are the v0.4 ones: A1 exit code 0 with end reason `duration_reached` or `all_complete`; A2 repeat hash; A3 no `contact` event; A4 no stall over 60 s below 0.1 m/s without an exempt wait reason (signal, merge queue, queue, queue behind a stopped leader); A5 conservation, no step over 5 m, no non-finite state; A6 lane speed cap (+0.01 m/s) and class. The 600 s drain is report only.

## 2. Result in one paragraph

All eight types build, load on C++ with no rejection, run to the end and pass A1 to A6 on seed 1 with `rec`. On seeds 2 and 3, 15 of 16 further runs pass; the one failure is `double_c` seed 3 (A4: one 148.7 s entrance-merge stall, section 3.2). No type needs a new loader key. The three types the plan expected to need new rules (`stack` and `turbine` for two-lane ramps, `directional_y` for the left side) run without any, because the templates build both cases as ordinary lane and zone data (section 3.3). The result is not a success in the sense of exits: exit-bound cars miss their exit in 19 to 76 per cent of cases (taken: 24 to 81 per cent), and the signalised types leave cars on the network at 600 s. Without `rec` (the `base` variant) six of the eight types fail A4 on seed 1, so the passes depend on the configuration.

## 3. Table: one row per type

Column "gates (seeds 1 / 2 / 3)" is A1 to A6 with `rec`. "Exit-bound / missed / taken" is arrivals carrying a missed-exit continuation, `missed_exit` events, and the difference, seeds 1 / 2 / 3. Hashes are the first 12 hex of the stream sha256 (seed 1 shown).

| type | builds | loads (loader text) | gates (seeds 1 / 2 / 3) | completed of admitted (seed 1 / 2 / 3) | drain at 600 s (report only) | exit-bound / missed / taken | failure mechanism | gap that blocks | handled by |
|---|---|---|---|---|---|---|---|---|---|
| `ddi` | yes | accepted, no message | A1 to A6 pass / pass / pass | 442/448, 441/441, 437/447 | fail (6), pass, fail (10) | 275/208/67, 274/208/66, 266/200/66 | none in the gates; 1 `red_overrun` per run (not A3); 76 per cent of exit-bound cars miss the exit | none for A1 to A6 | T5 |
| `spui` | yes | accepted | pass / pass / pass | 305/361, 283/354, 288/349 | fail (56), fail (71), fail (61) | 184/123/61, 170/111/59, 173/113/60 | none in the gates; 130 to 156 exempt `queue` stall episodes and 12 `signal` ones per run at the single signalised terminal, 14 to 19 cars queued on `eb-off` and `CR-NB-in` at the end | none for A1 to A6; the queue is the drain loss | T5 |
| `double_c` | yes | accepted | pass / pass / **A4 fail** | 412/419, 403/408, 410/412 | fail (7), fail (5), fail (2) | 273/208/65, 246/179/67, 263/195/68 | seed 3: one car on entrance ramp `WB-ramp-e1`, `required_lane_change`, stationary 148.7 s (section 3.2). Seeds 1 and 2 have 3 to 5 `downstream_queue_overrun` events and 1 to 5 `red_overrun`, not gates | entrance merge gap (fixed 1.0 s room, section 3.2); not one of the four named gaps | T5 |
| `basketweave` | yes | accepted | pass / pass / pass | 120/120, 117/117, 111/111 | pass x3 | 54/34/20, 34/17/17, 43/22/21 | none; weave zones present, 35 `merge_zone_enter` events (seed 1) | none | T8 |
| `cloverleaf_cd` | yes | accepted | pass / pass / pass | 321/321, 298/298, 310/310 | pass x3 | 130/38/92, 109/21/88, 110/27/83 | none; the collector-distributor roads (`CD_*` lanes) run as ordinary lanes | none | T8 |
| `stack` | yes | accepted | pass / pass / pass | 554/554, 540/540, 539/539 | pass x3 | 301/170/131, 319/173/146, 284/152/132 | none in the gates; 2 `lane_change_target_overrun` on seed 2 only; 44 to 46 per cent of exit-bound cars take the exit | none (section 3.3) | T11 |
| `turbine` | yes | accepted | pass / pass / pass | 554/554, 540/540, 539/539 | pass x3 | same as `stack` | same as `stack`: identical counts, the only difference is the left-turn connector geometry | none (section 3.3) | T11 |
| `directional_y` | yes | accepted | pass / pass / pass | 225/225, 196/196, 210/210 | pass x3 | 103/59/44, 69/36/33, 82/41/41 | none; the left exit `xL` and the right exit `xR` miss at the same rate (section 3.3) | none (section 3.3) | T11 |

A2 holds in all 24 runs (hash of two runs equal). A3: 0 `contact` and 0 `tolerated_touch` events in all 24 runs. A5: no teleport, no non-finite state, conservation holds in all 24. A6: no violation in all 24. Through-lane mean speed over limit: 0.96 to 0.99. Loader text for every type: none, because the loader accepted every package. The test `v05 probeInterchange names the rejecting message for an unsupported closed_loop key` shows what a rejection looks like (`closed_loop.freeway: unsupported <key>`, from `native/core/world/freeway.cpp:20`).

### 3.1 What the passes mean

- The gates measure stalls, contact, conservation and lane caps. They do not measure exits taken. Exit success is 24 to 81 per cent of exit-bound cars (24 on `ddi` and `double_c`, 71 to 81 on `cloverleaf_cd`); the rest take the missed-exit continuation (a counted `missed_exit` event, not a stall). This is the v0.4 limit (final gate section 6.3, items 3 and 4), not a new one.
- `basketweave` and `cloverleaf_cd` are small runs (120 and 321 cars in 180 s of demand). `cloverleaf_cd` completes every car on every seed.
- The signalised types (`ddi`, `spui`, `double_c`) fail the 600 s drain on most seeds. The terminals are protected-phase fixed-time (F1 U2), as for the v0.4 diamond.

### 3.2 `double_c` seed 3: the one failure

Source of the numbers: a probe run (`node research/v05/interchange-probe.mjs --type double_c --seed 3`, hash `c139653db9e9`, twice) and one scratch run that kept the frames.

- Agent `f25-0` on entrance ramp lane `WB-ramp-e1` (lane limit 13.9 m/s) reaches the end of the merge zone `WB-req-e1` (source stations 50 to 180 m, the car stops at 146.6 m) and stands still from tick 804 to tick 2290 (148.7 s, wait reason `required_lane_change`). It then merges (`lane_change_start` at tick 2291) and completes its route.
- Every `lane_change_blocked` event in the stall is `target_leader` or `target_follower` with the same required gap: 124.2 m behind the target-lane follower, 1.7 m ahead of the leader. Target lane `WB-through-0` carries cars at 27.8 m/s. During the stall 37 distinct cars passed within 15 m of the stopped car (about 0.25 per second). The follower gap reached 131 to 137 m only at moments when the leader gap was 0.8 to 2.3 m (a car alongside), so the two conditions did not hold together.
- Mechanism: the entrance zone keeps the fixed 1.0 s room (124.2 m at 27.8 m/s). The v0.4 exit gap policy (V-15) is applied to exit zones only (final gate section 7, "Scope of the exit gap policy"), and the zone `WB-req-e1` has no `gap_policy`. The same family as the 67 s entrance waits of v0.4 T16 variant (a) (final gate section 2.5). It is a wait for a 124 m hole in a stream with a mean headway of about 4 s, not a deadlock.
- What this probe did not do: change the entrance gap rule, or test it. Whether giving entrance zones the existing policy by data would clear this wait is untested, and the scope is an unsigned assumption (V-15). This is the only failure mechanism found, and T5 owns `double_c`.

### 3.3 `stack`, `turbine`, `directional_y`: why no new rule was needed

Read from the built maps of the committed fixtures (`research/g12-interchanges/stack.json`, `turbine.json`, `directional_y.json`), not from the plan's expectation.

- **Two-lane ramps (`stack`, `turbine`, C-185).** Each carriageway has `ramp_lanes: 2`. The template builds the two ramp lanes as two separate lanes with separate successors: the right-turn lane `EB-ramp-x1-0` follows the deceleration lane `EB-decel-x1` into `eb_to_sb`, and the left-turn lane `EB-ramp-x1-1` is a direct successor of `EB-through-0` into `eb_to_nb`. At the entrance, `EB-ramp-e1-1` continues into the added lane `EB-add-e1`, and `EB-ramp-e1-0` merges into it through the zone `EB-req-e1` (50 to 180 m). A car never has to change lane between the two ramp lanes, so there is no required transfer inside a ramp, which is what W-06 would add. A within-ramp transfer exists nowhere in the fixtures' routes and was therefore not exercised. What the probe shows is only that these fixtures run, not that a car could change between two ramp lanes.
- **Left-side exit (`directional_y`, C-182).** The left exit `xL` is a chain of required zones that move left: `EB-req-xL-2` (lane 0 to lane 1), `EB-req-xL-1` (lane 1 to lane 2), `EB-req-xL-0` (lane 2 to the deceleration lane). The zones are lane-index data, and the C++ core does not care about the direction. In the same package the right exit `xR` on the westbound carriageway gives the same zone lengths (315, 315, 100 m) and about the same miss rate on seed 1 (exit-bound 103, of which `xL` and `xR` miss 31 and 28). Blocked reasons are `target_leader`, `target_follower` and `source_clearance` at both. The left entrance `eL` is a merge zone onto lane 2 and behaves like the right one (`req-eL` and `req-eR` have similar blocked counts).
- `stack` and `turbine` give identical counts (554 arrivals, 170 missed exits on seed 1, 540 and 173 on seed 2) because only the left-turn connector's plan shape differs, and the level of detail of the connector is not what the lane-change rules read. Their last exit zone is 410 m long (the `ramp_shift` stub of 120 m), the other six types' is 100 m.

## 4. Variants (seed 1, one run each, no repeat)

`weave`: `rec` plus `closed_loop.freeway.weave_priority: true`. `base`: no missed-exit continuation, no `required_room`, no `exit_gap_policy` (the v0.4 T10a baseline).

| type | `weave`: gates | `weave`: completed, missed exits | `base`: gates | `base`: stalls (all `required_lane_change`) | `base`: completed |
|---|---|---|---|---|---|
| `ddi` | A1 to A6 pass | 442/448, 208 (as `rec`) | **A4 fail** | 5 (EB-through-2 x2, EB-through-1, WB-through-2, WB-through-1) | 229/448 |
| `spui` | pass | 305/361, 123 (as `rec`) | **A4 fail** | 5 | 185/361 |
| `double_c` | pass | 412/419, 208 (as `rec`) | **A4 fail** | 6 | 201/419 |
| `basketweave` | pass | 120/120, 34 (as `rec`) | pass | 0 | 120/120 |
| `cloverleaf_cd` | pass | 321/321, 38 (as `rec`) | **A4 fail** | 6, incl. 3 on the `CD_*-ramp-e1` entrance lanes | 265/321 |
| `stack` | pass | 554/554, 170 (as `rec`) | **A4 fail** | 4 | 516/554 |
| `turbine` | pass | 554/554, 170 (as `rec`) | **A4 fail** | 4 | 510/554 |
| `directional_y` | pass | 225/225, 59 (as `rec`) | pass | 0 | 207/225 |

- `weave_priority` changes no event count and no completion in any of the eight types. The stream hash differs from `rec` (the scene header differs); the opposed-zone condition that makes the rule act was not found in these maps. The probe did not check the maps for opposed zones directly. `basketweave` is a weave by design, and it passes without the rule.
- `base` shows the load that `rec` carries: six types fail A4 without the missed-exit continuation and the exit rules, with the 124.2 m exit gap and no continuation (the v0.4 T10a mechanism, final gate section 2.1). `basketweave` and `directional_y` pass A4 without `rec` (their demand is small).

## 5. Gaps, rules and owners

The plan's four candidate gaps (two-lane ramp, left side, collector-distributor road, signal conflict zone) and what the probe found:

| candidate gap | probe finding | rule needed | owner |
|---|---|---|---|
| two-lane ramp transfers (C-185, W-06) | not blocking: built as separate lanes, gates pass on 3 seeds (`stack`, `turbine`); a transfer between the two ramp lanes is not requested by any fixture route | none shown to be needed; W-06 stays unbuilt | T11 |
| left-side exit and entrance (C-182, W-07) | not blocking: `directional_y` passes on 3 seeds, zone data is direction-free, the right and left exits miss at the same rate | none shown to be needed; W-07 stays unbuilt | T11 |
| collector-distributor road (W-08) | not blocking: `cloverleaf_cd` passes on 3 seeds, and the `CD_*` lanes run as ordinary lanes | none shown to be needed | T8 |
| signal conflict zone (`ddi`, `spui`, `double_c` crossovers) | not blocking for A1 to A6 (0 contacts, 0 stalls beyond exempt on 8 of 9 runs); `red_overrun` 0 to 5 per run and `downstream_queue_overrun` 3 to 5 on `double_c` are events outside A3, and the drain fails | none shown to be needed | T5 |
| entrance merge room (not in the plan's list) | `double_c` seed 3 A4 fail, section 3.2; the entrance zone keeps the fixed 1.0 s room | possibly the existing V-15 gap policy extended from exit zones to entrance zones; not tested here, an unsigned scope | T5 (open question, no task owns the rule) |

Every row has an owner. The last row is a finding without a built rule: if T5 wants `double_c` to pass A4 on seed 3, the rule choice is the controller's, and it should be logged as an unsigned rule (D1/C1 form: simplest, default off, no new constant) before T5 builds anything. No rule is claimed by C-182 or C-185 on this evidence.

## 6. Limits of this probe

- Seeds 1 to 3 and the committed fixture demand only, one demand level, 600 s. The `weave` and `base` variants are seed 1 only. No heavy-vehicle-dominated or higher-demand run was made; the gates are not evidence about higher demand.
- A pass of A1 to A6 does not say that a left exit or a two-lane ramp is modelled the way a rule would model it. It says that the fixtures as built run on the C++ core without a stall, contact or cap violation.
- The failure mechanism of `double_c` seed 3 (section 3.2) was read from one scratch run with frames kept; that script is not committed (it prints a lane-gap trace for one agent id and tick range of this one run).
- Exit success (24 to 81 per cent) is the v0.4 figure family and is not investigated here.
- The 14 SUMO semantic differences of v0.4 section 4 are not revisited; SUMO was not run.
- The register's W-06 and W-07 rows keep their status (reserved, unsigned): this document is evidence that they are not needed by the gates, not a decision.

## 7. Reproduce

```
source .junction-env/activate.sh   # Node 24
export JUNCTION_CORE_CLI=<nbuild>/junction_core_cli JUNCTION_NATIVE_CORE=<nbuild>/junction_core.node
<thermal-run> 12 82 v05t2b -- node research/v05/interchange-probe.mjs --type double_c --seed 3
# --variant rec (default) | weave | base ; --out row.json keeps the full row
node --test research/v05/interchange-probe.test.mjs
```

Seed 1 stream hashes (first 12 hex, `rec`): ddi 99a359ae8132, spui 3aa8d6167b79, double_c 420bbe8bd801, basketweave 58e00f0f4d2c, cloverleaf_cd 13695e857be5, stack 3bfd4c60b016, turbine 7184671bac8f, directional_y e357b45a43f3.
