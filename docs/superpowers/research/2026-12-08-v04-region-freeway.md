# v0.4 Task 8: region select with a freeway, and the size limit (2026-12-08)

Plan: `docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md`, Task 8 and decision D4. Branch `v04-t8-region`, from `v04`.
D4 is provisional: the user may veto it.

## What was built

| Piece | File |
| --- | --- |
| `regionLimitFor({ engine, hasMotorway })`, `hasFreewayRoad(elements)`, `REGION_LIMIT_FREEWAY_M` | `studio/js/region-bounds.js` |
| `regionSelection(bounds, context = {})` uses `regionLimitFor`; without a context it is the old 3 km rule and message | `studio/core-args.mjs` |
| Synthetic diamond (hand-written Overpass-style JSON, no OpenStreetMap data) | `studio/fixtures/osm-diamond.json` |
| Cost script and its record | `research/v04/region-cost.mjs`, `research/v04/region-cost.json` |
| Tests | `studio/region-freeway.test.mjs` (every title starts with `v04 `) |

The fixture: an eastbound and a westbound motorway (2 lanes each, `maxspeed=100`), a secondary crossing road on a bridge over them,
and four `motorway_link` ramps (50 km/h) that make a diamond; 28 nodes, 15 ways, 2.5 km by 0.9 km.

## Import probe (fixture, bounds import, `mixed` profile, C++ core)

The fixture imported, a ramp route was found (motorway, off-ramp, crossing road, on-ramp, other carriageway) and the C++ core ran all
24 trips to completion. Two importer defects only show on a motorway region. Both were found before the fix by the failing test
(red), then fixed (green).

| # | Defect | Where (after the fix) | Fix |
| --- | --- | --- | --- |
| 1 | Route desired speed was `Math.min(13.89, ...)`: every route, including a pure motorway route, was capped at 50 km/h although the lanes carry `source_speed_mps` 27.78. | `research/site-scenario.mjs:138-141` (constant at `:23`) | A route that has a motorway or trunk lane (links included) is capped only by the lowest posted limit on its path. Other routes keep 13.89 (byte-identical). |
| 2 | Every untagged node with three arms got the synthetic "junction priority unverified" signal phases (180-tick green per arm). At a motorway diverge, merge or fork this put red lights on the motorway: the run showed 64 signal passes and 3 `red_overrun` events. | `research/site-osm.mjs:426-430` (constant at `:17`) | A node whose every arm is `motorway` or `motorway_link`, with no signal, sign or crossing tag, is not a controlled junction: no phase group, no stop line, no diagnostic. The two crossing-road terminals keep their ordinary phases. |

Checked, no defect: motorcycles are kept off motorway and motorway-link lanes (`research/site-osm.mjs:87` rule, pinned by a test; an explicit
`motorcycle=yes` admits them); route search never offers a motorcycle a route over a motorway lane; no lane changes occur in this run
because the diamond has no acceleration lane (T5/T7 cover that).

Not fixed, listed:

- A motorway or link without a `maxspeed` tag falls back to `source_speed_mps ?? 11.11` (40 km/h) in the route cap. No source gives a default
  for a freeway, so no number was chosen.
- Trunk nodes keep the old rule: a trunk can have an at-grade crossing, so it is not treated as grade-separated.
- Importer lanes carry no `speed_limit_mps`; the core is driven only by each vehicle's `desired_mps`. Setting it would change existing packages.
- The merge of an on-ramp into the motorway has no declared conflict (no acceleration lane, no yield rule). Merge behaviour is T7.

## Cost of a freeway region on the C++ core

Method (`research/v04/region-cost.mjs`): F0 template, 6 lanes in one direction as the proxy for 3 lanes in each direction
(`research/freeway-template.mjs`, Vd 100 km/h, car only), 28 veh/km/lane (spec §10, second-hand, a critical density), cars entering at 25 m/s
[assumption, fixture]. The core admits one car per lane per tick, so the population is placed one tick apart and is complete after
`fill_s`. The core ran on one core (`thermal-run 12 82`), the replay stream going to `/dev/null` (serialisation is part of the cost).
Two runs per side, 10 s and 30 s after the population is complete; the slope is the CPU seconds per simulated second, and the 20-minute
time is the longer run's own time plus the slope for the remaining seconds. The slope uses a full road; a 20-minute run only thins it
(cars leave, the entry is throttled), so the estimate is an upper bound. No 20-minute run was made.
CPU time is used because another job on the same core made wall time unreliable (wall 12 s against CPU 6 s at 26 km).

Final sweep (`research/v04/region-cost.json`, run alone on a quiet core, max Tctl 74 C):

| Side (m) | Vehicles at full population (6 lanes) | Wall s (10 s, 30 s window) | Wall per simulated s | Extrapolated 20 min (s) |
| ---: | ---: | --- | ---: | ---: |
| 2,000 | 336 | 0.096, 0.208 | 0.005 | 6.0 |
| 5,000 | 840 | 0.294, 0.612 | 0.0155 | 18.5 |
| 10,000 | 1,680 | 0.875, 1.574 | 0.035 | 41.5 |
| 15,000 | 2,520 | 1.829, 2.972 | 0.057 | 67.3 |
| 20,000 | 3,360 | 4.02, 6.025 (CPU 3.35, 5.09) | 0.087 | 102.0 |
| 25,000 | 4,200 | 5.424, 7.98 | 0.128 | 148.8 |

Extra runs (not in the record): 20 km again 108.7 and 116.4 s; 21 km 113.4 and 123.4 s; 22 km 120.2 and 129.1 s. Run-to-run spread is
about 10%. The cost grows faster than linearly above about 15 km (0.0035, 0.0039, 0.0047, 0.0059 s per simulated second per km at 12, 16,
20 and 24 km).

## The limit

**20,000 m** for the C++ engine and a region that contains a motorway or trunk. It is the largest side in the grid whose extrapolated 20-minute
run is within 120 s (102 s; 108.7 and 116.4 s on repeats). 21 km passed once and failed once, so the grid stops at 20 km. The 120 s target
is an assumption (interactive latency, decision D4). Every other region keeps 3,000 m: `regionLimitFor` returns 3,000 for the JS engine,
for a region without a motorway or trunk, and when the caller gives no context. A test keeps `REGION_LIMIT_FREEWAY_M` equal to `limit_m`
in the record, and `limit_m` equal to `limitFrom(rows)`.

What the limit does not cover: the cost of the OSM download, the import and the browser display of a 20 km region, and the cost of an
imported map (signals, junctions) as opposed to this straight corridor.

## Not done: server and panel wiring

`regionSelection` is called before the snapshot is downloaded (`studio/server.mjs:431,474,507`, `studio/core-args.mjs:56,128`) and the panel
(`studio/js/ui/region-panel.js:139`) checks the box against `REGION_LIMIT_M`. Neither knows whether the region has a motorway, so neither passes a
context and the ordinary 3 km behaviour is unchanged byte for byte. Using the raised limit needs either a motorway pre-query before the
download or a user choice in the panel; that is a UI decision left to the controller. `hasFreewayRoad(elements)` is ready for the point where
the snapshot is in hand.

## Freeway speeds follow the law (T8c)

User ruling 2026-12-08: 「高速公路照法規」. Sources, fetched from law.moj.gov.tw on 2026-12-08:

- 高速公路及快速公路交通管制規則 (K0040019, amended 2026-01-02) 第5條第1項: 「汽車行駛高速公路及快速公路，應依速限標誌指示。」 It gives no
  numeric default and no rule for ramps (匝道, 第2條第14款, part of the interchange). It has no clause that falls back to other rules for gaps.
- 道路交通安全規則 (K0040013, amended 2026-11-06) 第93條第1項第1款: on roads with no speed-limit sign or marking, 「行車時速不得超過五十公里」.
  The same 款 sets 40 km/h for the 慢車道 beside a 快慢車道分隔線 and 30 km/h on roads with no lane lines, centre lines or direction lines.

So the legal speed of a freeway or expressway lane is its posted sign, and OSM `maxspeed` stands in for the sign. With no valid `maxspeed`, the
only numeric default is §93: 50 km/h. Real national freeways are signed, so an unsigned freeway way is a data gap, and the importer reports it.

Behaviour (`research/site-osm.mjs`, `research/site-scenario.mjs`). Freeway highways are `motorway`, `motorway_link`, `trunk`, `trunk_link`
(高速公路, 快速公路 and their ramps; `trunk` is 快速公路 in Taiwan OSM practice).

- A freeway way with no valid `maxspeed` (absent, or not a plain number) gets 50/3.6 = 13.89 m/s and an approximation diagnostic
  `freeway_speed_unsigned` `{ way_id, assumed_kph: 50, basis: "道路交通安全規則第93條第1項第1款" }`. A tagged `maxspeed` is unchanged.
- An import with at least one freeway lane gives every lane `speed_limit_mps`: the sign (or the §93 default) on freeway lanes, and
  `min(13.89, source_speed_mps ?? 11.11)` on the others, which is the value ordinary routes already used.
- A route whose path has a freeway lane desires the highest lane limit on its path. Each lane's own limit then caps the vehicle there, in the
  C++ core (`posted_limits`, `native/core/world/world.cpp` `road_speed_limit`) and in the JS engine (`postedLimits`,
  `research/corridor-world.mjs`). A ramp at 60 plus a motorway at 100 now runs 100 on the motorway and 60 on the ramp; before, the whole route
  ran at 60.
- An import with no freeway lane is unchanged: no `speed_limit_mps`, same map, routes and scenario (hash test).

Not changed, and in disagreement with §93: ordinary roads keep the 13.89 m/s cap and the 11.11 m/s fallback for untagged ways. §93 gives 50 km/h
only where no sign or marking exists, and 40 or 30 km/h on some roads without a median line. This is logged separately.

Tests: `studio/region-freeway-speed.test.mjs` (the C++ test needs `JUNCTION_CORE_CLI`). The earlier T8 assertion that a ramped route desires the
lowest limit on its path in `studio/region-freeway.test.mjs` was replaced by the rule above.
