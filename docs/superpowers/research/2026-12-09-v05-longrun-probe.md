# v0.5 long-distance probe of the C++ core (Task 2a)

Plan: `docs/superpowers/plans/2026-12-08-v05-long-distance-benchmark.md`, Task 2a. Branch `v05-t2a-longprobe` from `v05` at `0f123b5`. Measurement only: no `native/` change, no parameter tuned, no value chosen after a run. The probe is `research/v05/longrun-probe.mjs` (lock-step driver `research/v05/core-driver.mjs`, runner `research/v05/longrun-probe-run.sh`, tests `research/v05/longrun-probe.test.mjs`).

## Questions and stop rule (written before the first run)

1. What is the full-load microscopic cost at 10, 50 and 100 km, 3 lanes one way, at 28 veh/km/lane and 25 m/s entry speed (K-30, the `research/v04/region-cost.json` fixture, not chosen)? Is full microscopic 100 km already cheap enough that the window is optional, or is the window required?
2. Mid-run, on the synchronous boundary (`--stdin-actions`): (a) when an arrival's position is already occupied, is it queued, deferred or rejected, and what is the error text if rejected? (b) Is a frame's `s_m` the car's front or its centre (known `entry_front_s_m` and `length_m`)?
3. Does one 500 km straight freeway (500,000 m, 3 lanes) load? Load time, RSS, station error at both ends (reported `s_m` against the expected station)?
4. Frame size in bytes per tick, and the JS parse cost, with a window of about 100 cars.
5. Does the core child's own RSS (`VmHWM`) grow with simulated time: full microscopic, 20 km, the Q1 load, fixed-rhythm frames, cars leave at the road end, 1,000, 2,000 and 4,000 simulated seconds?

Fixtures (register K-30 to K-32, fixed before any run): 28 veh/km/lane, 25 m/s entry speed, lengths 10, 50, 100 km and 500 km (5e5 m), 3 lanes, 20 km for Q5.

Stop rule: Q3 fails if the 500 km map does not load, or its load time or RSS is 10 times the 100 km value or more, or a station error exceeds 0.01 m; or Q2 (a) shows a mid-run arrival on an occupied position rejected with no workable alternative. Then T6 and T7 `/500km` stop, the controller is told, and the conditional task T2c (segmented map, each segment at most 100 km) opens. Only Q2 (b) differing from expectation does not stop anything; T6's spacing formula records the reference point.

Run conditions for every number below: one core (`taskset` core 12 through `thermal-run 12 82 v05t2a`), nice 19, Tctl below 70 C at start, Node v24.22.3, the integration build `junction_core_cli` (sha256 `b40cffc3...`, `.worktrees/v05/.verification/v05/nbuild`, not rebuilt), frames read in lock step, nothing else heavy running.

Raw per-case records: `research/v05/longrun-probe-results/*.json` (one file per run; `q1-*-repeat.json` are second measurements). A second process from another agent shared core 12 during some runs (the `ps` check after the runs showed it); it inflates wall time and, a little, CPU time through cache sharing. The tables give CPU seconds (user plus system of the core child, GNU `time`), as `research/v04/region-cost.mjs` does, and list wall time only where the core was quiet. Peak Tctl in all runs: 68 C.

## Outcome

- **Stop rule: not triggered.** The 500 km map loads (4 to 12 ms, 6.6 MiB), station error is 0 m at both ends and along a full 500 km trip, and a mid-run arrival on an occupied position is queued, not rejected. T2c (segmented map) does not open. T6 and T7 `/500km` may proceed.
- **The window is still required.** Full microscopic 100 km costs about 15 to 28 minutes of CPU for one 4,000 s trip at the fixture load; 50 km is about 6 minutes; 500 km is not a full-microscopic job.
- **Three core behaviours T6 must design around** (Q2, not stops): the core queues an occupied-position arrival and then enters it at 0 m/s; a second arrival on the same lane in the same tick is queued one tick and also enters at 0 m/s; and the core applies no time-headway check at entry, only physical room and a stopping-speed cap.
- `s_m` is the car's centre, not its front (Q2 b).

## Q1. Full-load microscopic cost, 3 lanes one way, 28 veh/km/lane, 25 m/s (K-30)

Method: the `research/v04/region-cost.mjs` population (`costArrivals`: one car per 35.71 m per lane, front-most first one tick apart, then the feed) written as package arrivals, `junction_core_cli` stdout to `/dev/null`, two horizons at fill + 10 s and fill + 30 s (the region-cost rule, not chosen), marginal cost from the two CPU times. Same fixture as `region-cost.json`, which has 6 lanes; 3 lanes here, so the 10 km marginal cost 0.016 to 0.017 s/s is about half of region-cost's 0.035 at 6 lanes.

| Length | Cars at fill | `fill_s` | Horizons (s) | CPU s at each horizon (run 1; repeat) | Marginal CPU s per sim s (run 1; repeat) | Mean CPU s per sim s over the longer horizon | Peak RSS of the core (MiB) |
| ---: | ---: | ---: | --- | --- | --- | ---: | ---: |
| 10 km | 840 | 28 | 38, 58 | 0.41, 0.75; 0.41, 0.73 | 0.0170; 0.0160 | 0.013 | 18.1 |
| 50 km | 4,200 | 140 | 150, 170 | 11.43, 14.81; 10.89, 14.81 | 0.169; 0.196 | 0.087 | 63.9 |
| 100 km | 8,400 | 280 | 290, 310 | 61.57, 68.00; 59.16 (repeat of 290 s, quiet core) | 0.322 (the 290 s run shared the core); 0.442 (paired with the quiet repeat) | 0.219 | 136.4 |

Quiet-core wall time of the 100 km runs: 69.4 s (290 s horizon) and 81.1 s (310 s), within 20% of CPU time. The 10 km repeat pair ran on a quiet core: 0.43 s and 0.75 s wall.

Superlinear: 10 to 50 km (5 times the length) costs about 10 times per sim second; 50 to 100 km costs about 2 times.

Is full microscopic 100 km cheap enough? A 100 km trip at 25 m/s is 4,000 simulated seconds. Extrapolated CPU time (the 310 s CPU time plus the marginal cost times the remaining 3,690 s): 0.32 gives 1,254 s, 0.44 gives 1,699 s; the lowest estimate (the mean rate 0.219 over the whole trip) is 877 s. The plan's bar is about 10 minutes (600 s). Every estimate is above it: **no, 100 km is not cheap enough, and the window is required**, not only for the "no upper limit" and the 20 test seeds. Cost scales with the full road population, so 500 km (42,000 cars at this density) is outside what full microscopic can do. The 50 km trip (2,000 s) is 0.17 to 0.20 x 2,000 = 340 to 390 s CPU plus the fill, near 6 to 7 minutes: the window is not needed for time below about 50 km, only for distance beyond it.

Caveat on the load: the fixture feed does not hold 28 veh/km/lane on a long run. In the Q5 run (20 km) the population falls from 1,680 at fill to 906 cars (15 veh/km/lane) once cars leave. The marginal costs above are for the full starting population, as `region-cost.json`; at 100 km cars do not start leaving until about 4,000 s after the front cars, so the trip stays near the full load.

## Q2. Mid-run arrivals on the synchronous boundary (`--stdin-actions`, `boundary_exchange: "synchronous-v1"`)

Fixture: a 2 km, 3 lane road, empty at start; the first arrival goes in on line 10 (tick 10), so every later arrival is mid-run, cars of 5 m length unless stated, `desired_mps` 25. A reply to `target_tick` N carries `observation.tick` N-1 (the first reply is tick 0), and an arrival sent on line N is first seen as an agent in the reply to line N+1 (observation tick N). Cases in `research/v05/longrun-probe.mjs` `ENTRY_CASES`; records in `q2-entry.json`, `q2-entry-speed.json`.

### (a) Occupied position: queued and delayed, not rejected, not an error

| Case | Status the boundary returns (`boundary.requested[].status`) | First frame as agent (observation tick) | Entry speed seen |
| --- | --- | --- | --- |
| A free position (baseline) | A `entered` | 10 | 0 (asked 0) |
| B same lane, same tick, same position as A | B `queued` | B at tick 35 (A at 10) | 0 |
| B same lane, same tick, a different, free position (400 vs A at 500) | B `queued` | B at tick 11, one tick after A | 0 |
| Same, both asked 25 m/s | A `entered`, B `queued` | A 10 at 25 m/s, B 11 at **0 m/s** | A 25, B 0 |
| B on tick 14 on A's position, A still near its start | B `queued`; `pending.car` becomes 1 | B at tick 35 | 0 |
| B on tick 14, front at 498 (overlapping A) | B `queued` | B at tick 31, at its own requested `s_m` (495.5) | 0 |
| B on tick 14, front 490, 25 m/s, A's rear 5.2 m ahead | B `entered` (no wait) | 14 | **5.25 m/s** (asked 25) |
| B on tick 14, other lane, same position | B `entered` | 14 | 0 |
| B on tick 14, same id as A | none: the core exits with code 1 | no frame; line 15 | stderr text: `Duplicate external arrival ID: A` |
| Free arrival, asked 25 m/s (control) | `entered` | 10 | 25 |
| Same-position arrival queued behind A, asked 25 m/s | B `queued` | 35 | **0** |

Reading: the core queues an arrival whose footprint is occupied and enters it later at the position it asked for, once the car ahead has cleared (the observed gap to the car ahead at entry was 2.54 m and 2.80 m in the two overlap cases). It reports the wait as `queued` on the request and as `pending` in the observation. A queued arrival enters at 0 m/s whatever speed it asked (the core takes the requested speed only on the tick of the request: `native/core/world/world.cpp:1086-1087`, `speed = ... current_tick == req.tick ? requested : 0.0`). Only one car is admitted per lane per tick; the second is queued one tick. On the tick of the request, when a car is within stopping range ahead, the entry speed is capped to a speed that can stop in the room (25 to 5.25 m/s here), and no time headway is checked. An id that was already used ends the run (no queue, a fatal error): ids must be unique over the whole run, as T3 already says for `retire`.

**Consequence for the stop rule:** not triggered (mid-run arrivals are queued, not rejected). **Consequence for T6:** a deferral done by the core produces a standing car at the window edge, which is wrong for a ghost that should arrive at speed. T6 should hold the arrival back itself (no arrival to an occupied or same-lane-same-tick position) and treat any `queued` status on a ghost as `deferred_admissions` and as a flag, not as a normal entry.

### (b) `s_m` is the car's centre

Arrival `entry_front_s_m` 500 on an empty lane, first frame after entry:

| Car length | `s_m` in the frame | 500 - length/2 | Reference |
| ---: | ---: | ---: | --- |
| 5 | 497.5 | 497.5 | centre |
| 8 | 496 | 496 | centre |
| 12 | 494 | 494 | centre |
| 4.63 (default `car`, `length_m` omitted) | 497.685 | 497.685 | centre |

`position_m[0]` equals `s_m` on the straight road. T6's entry spacing and the window boundary tests use the centre: front = `s_m` + `length_m`/2, rear = `s_m` - `length_m`/2.

## Q3. One 500 km map

Single straight freeway, 3 lanes, lane length 500,000 m (two centreline vertices per lane), empty, `--stdin-actions`. Load time is from spawn to the scene record. Three probe cars per run enter on tick 2 (`entry_front_s_m` 5 m, mid-map plus 0.123456789 m, 10 m before the end, speed 0); reported `s_m` is read in the frame the car first appears in.

| Length | Loaded | Load time (ms) | Core RSS at load / peak (MiB) | Station error, near start / mid / near end (m) | Distance of 3 cars over 100 ticks at 25 m/s, spread across the map (m) |
| ---: | --- | ---: | --- | --- | ---: |
| 10 km | yes | 7.0 | 6.3 / 6.6 | 0 / 0 / 0 | 0 |
| 50 km | yes | 3.9 | 6.2 / 6.7 | 0 / 0 / 0 | 0 |
| 100 km | yes | 6.2 | 6.2 / 6.6 | 0 / 0 / 0 | 0 |
| **500 km** | **yes** | **12.4** | **6.3 / 6.6** | **0 / 0 / 0** | **0** (each 250 m) |

The 500 km load time is 2.0 times the 100 km time (the stop rule's limit is 10 times; the values are single-digit milliseconds, so the ratio is noise) and the RSS is 1.0 times. Station error is exactly 0 (the threshold is 0.01 m); `position_m[0]` agrees with `s_m` to the last digit.

Full trip: one car (front 5 m at tick 2, 25 m/s, alone) drives the whole 500 km. Its centre is on 2.5 + 25 t (t in seconds since entry) with error 0 at every 10,000th tick (0, 1,000, ..., 19,000 s), reaches `s_m` 499,997.5 (front at the road end) at tick 200,000 and is gone from tick 200,001, which is the tick the expected value gives. 200,060 frames, 2.2 s wall, 0.93 s CPU (a single car: the cost is the tick loop, about 5e-5 CPU s per sim s), core peak RSS 6.6 MiB, this process 149 MiB (one JSON parse per frame). Record: `q3-trip-500000.json`. Per-tick cost with ~111 cars on the 500 km map is in Q4.

## Q4. Frame size and JS parse cost with a ~100 car window

Window: 3 lanes x 1,300 m (the plan's 300 m behind and 1,000 m ahead) at 28 veh/km/lane = 37 cars per lane, 111 cars, filled one per lane per tick (3.7 s), then 300 ticks (30 s) of free flow at 25 m/s. Every frame is read, and its line is parsed with `JSON.parse` (including the `Buffer` to string conversion). Steady frames are the 263 with all 111 cars.

| Map | Steady frame (bytes) | Cars | Parse, mean / p95 / max (ms) | Lock-step wall per sim s | Core RSS peak (MiB) |
| ---: | ---: | ---: | --- | ---: | ---: |
| 20 km | 43,173 | 111 | 0.0836 / 0.1062 / 0.133 | 0.0115 s | 7.7 |
| 500 km | 43,157 | 111 | 0.0819 / 0.1004 / 0.1461 | 0.0075 s | 7.9 |

Regression of frame bytes on car count over all 300 frames: about 374 bytes per car plus a fixed 1.7 KB (an empty frame is 260 bytes; each agent row also carries `source_track_id`, `position_m`, `velocity_mps`, ... as seen in Q2). Frame size, parse cost and per-tick wall time do not depend on the map length. At the fixture's 10 ticks per simulated second the JS parse cost is 0.8 ms per simulated second; the lock-step wall time 7 to 12 ms per simulated second is dominated by the core and the pipe, not by the parse. Core CPU per sim second was too small for the 10 ms process clock (0.06 s over 30 s, 0.002 s/s).

## Q5. Core RSS against simulated time

20 km, 3 lanes, the Q1 full-load population and feed (1,680 cars at fill), lock-step frames read and discarded (every 500th frame parsed for the car count), cars leave at the road end (the first leave within seconds, the last of the initial population by about 800 s). One run of 40,000 ticks (4,000 s) sampled at 1,000, 2,000 and 4,000 s and every 250 s; the core is deterministic, so a 1,000 s or 2,000 s run reads what this run reads at those instants (this is an interpretation of "run 1,000, 2,000 and 4,000 simulated seconds"; the three separate runs were not made). Record: `q5-rss.json`.

| Simulated seconds | Core `VmHWM` (MiB) | Core `VmRSS` (MiB) | CPU s so far | This probe process RSS (MiB) |
| ---: | ---: | ---: | ---: | ---: |
| 250 | 31.7 | 28.5 | 8.2 | 159 |
| 1,000 | 31.7 | 26.8 | 27.2 | 162 |
| 2,000 | 31.7 | 26.8 | 47.7 | 171 |
| 4,000 | 31.7 | 28.6 | 89.3 | 182 |

`VmHWM` is 31.7 MiB from the first sample (250 s) to the last: it does not grow with simulated time. It was set during the fill and is not reached again. Current `VmRSS` is flat at 26.8 MiB until about 2,300 s and then rises by 1.8 MiB (to 28.6) by 4,000 s, still 3 MiB below the peak; the peak would only move if that drift continued for another few thousand seconds, which this probe cannot say. Cars on the road: 1,392 (50 s), 1,029 (650 s), then 906 from about 900 s to the end (15 veh/km/lane). CPU 0.0223 s per sim second on average (frames are 378 KB each, 15 GB over the run; wall 107 s). This probe's own process grew from 159 to 182 MiB over 4,000 s (garbage-collected frame buffers and the 80 retained samples), which is the Node side of T7's gate and is T6's concern, not the core's.

## Plan Step 4: is the window still needed, and `fill_s` for T6

- **The window is still required.** The plan keeps it if 100 km one-way takes about 10 minutes or less. It takes 15 to 28 minutes of CPU at the fixture load (Q1), the cost is superlinear in length, and 500 km is far outside the budget; a window of about 111 cars costs 7 to 12 ms of wall time per simulated second at any map length (Q4).
- **`fill_s` for the T6 pre-run** (the `region-cost.mjs` `fill_s` rule: the core admits one car per lane per tick, lanes in parallel): `fill_s = ( floor(window_m / spacing_m) + 1 ) / 10`, `spacing_m = 3600 x speed_mps / rate_veh_h_lane` (35.71 m at the probe density). Measured: 111 cars, 37 per lane, all present after 37 ticks, 3.7 s, for a 1,300 m window at the probe density (Q4). Computed, not run: at 1,200 veh/h/lane and 27.78 m/s, spacing 83.3 m, 16 per lane, 1.6 s; at 600 veh/h/lane, spacing 166.7 m, 8 per lane, 0.8 s. The ghost stream itself needs no pre-run beyond this window fill.
- **Probe-design notes for T6:** send at most one arrival per lane per tick; never send to an occupied position (check the previous frame, including cars that left the window edge); expect a deferral to enter at 0 m/s; frame `s_m` is the centre.

## Deviations and notes

- The plan's Step 1 (failing test first) was not followed in order: the probe and its three tests were written together and all passed at first run (`probeLongRun reports the loader error text for a rejected package`, `loads a short road and reports frame bytes and memory`, `a queued mid-run arrival on an occupied position is reported, not dropped`, plus a pure test of `windowArrivals`). The loader error test passes on the real text `Unsupported closed_loop setting in Slice 3: <key>`.
- Packages are written directly (`writeLongPackage`, the layout of `port/native-backend.mjs`), not through `writeCorridorPackage`, so no JS engine reset runs on a 500 km road; the C++ loader is the judge. Q1 uses the same package writer for both horizons.
- Q5 is one 4,000 s run sampled at 1,000 and 2,000 s, not three runs (above).
- The first Q3 run compared the station one tick after entry (0.024 m, the first tick of motion) and the first drive check used cars that were queued behind the static probes and started from rest (121.2 m in 100 ticks); both were probe-design mistakes found by reading the frames, not result-based changes. The fixtures were corrected (read at the entry frame; drive cars enter one tick later) and all four lengths were rerun. Neither first output is in the results.
- Other processes shared core 12 during some of the Q1 runs (see the note at the top); each Q1 pair was measured twice where it mattered (the 100 km pair once on a shared core and once on a quiet one), and both are shown.
- No tuning: no density, speed, length, horizon or threshold was changed after seeing a result. The only fixtures added beyond K-30 to K-32 are probe geometry choices for Q2 to Q4 (positions, car lengths, window 1,300 m, ticks), written in the probe code and in this document.
- Pins: no `native/` change (`git diff 0f123b5 -- native` is empty). `node research/g32/v1-neutrality-pin.mjs --check` prints 7 identical and `node research/v04/neutrality-pin.mjs --check` prints 14 identical, against the same integration build.
