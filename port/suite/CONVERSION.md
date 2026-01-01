# Scenario conversion (AV port P1, Task 1)

This file records which spec §6.1 sources (F1–F8 and the synthetic F11) run as `synchronous-v1` scenarios with `closed_loop.external_flow: true` and an injected ego. The code is `port/suite/conversion-probe.mjs`, and `port/suite/conversion-probe.test.mjs` checks this table against it.

## Method

- **Converter.** `CONVERTERS[sourceId]()` calls the source's own exported builder. It sets `external_flow: true` and `boundary_exchange: "synchronous-v1"`, empties `scenario.arrivals` and returns `{ scenario, script, ego, sourceDemand }`.
  - `script` holds the source's per-tick non-demand actions (`physics`, `emergency_signals`, `speed_caps`) plus its scripted actors as boundary `arrivals`.
  - `ego` is a boundary arrival with id `ego` and type `car`.
  - `sourceDemand` holds the stripped vehicle demand: the rows themselves, per-entrance counts, the tick window, class counts and shares, and a rate over the scenario duration. It also records `origin` (file:line) and `citation`.
- **Scripted actors.** A scripted actor is an arrival that the scenario itself depends on: physics rows, emergency signals, responder roles, or a named experiment role. Each converter lists its scripted actors by id, and the test checks that the script refers to no stripped agent.
- **Kept as scenario content.** Map features, scheduled pedestrians, roadside stops, closures, signal plans and faults all stay in the scenario.
- **Probe (`ok`, ruling P2).** The probe resets a `CorridorWorld` with the converted scenario. It then calls `stepWithTrafficPolicy(action, () => [])` once per tick, injecting the ego at tick 1, plus the script. `ok` is true when a `spawn` event for `ego` appears within 600 ticks.
- **Source replay (diagnostic; it does not decide `ok`).** `probeSourceReplay` sends the source's original arrivals through boundary `arrivals` up to the last source arrival tick. It records the first core rejection. This shows which options the core rejects under external demand (spec §6.1).
- **Numbers.** Every rate and share below is derived from hand-placed source arrivals. They are leads for Task 3's seeded demand, not measured rates. Every source here is synthetic and gives no citation for its demand (`synthetic, none`). The A05 geometry cites its OpenStreetMap snapshot (`research/fixtures/place-a05/sources.json`).

Result: 21 of the 22 probed sources convert. Five more rows are listed but not probed.

## Sources

| Family | Source file | Converted | Variant probed | What blocked it | Chosen v0 id |
| --- | --- | --- | --- | --- | --- |
| F1 | `research/corridor-mixed-junction.mjs` | yes | `queued-filtering` | Nothing. The source demand also replays through the boundary. `receiving-seed` is kept: it is the car that makes the downstream queue (line 36). | `arterial-filtering/mixed-queued` |
| F1 | `research/corridor-filtering-experiment.mjs` | yes | `enabled` | Nothing. The 1.7 m/s `slow-car` is stripped like the rest of the demand: kept, it would pin the car ego on the one car lane, and no L0 action could act. | `arterial-filtering/straight-street` |
| F1 | `research/fixtures/place-a05` | yes | approximate site, seed 42, 12 trips | Nothing. Not chosen because the approximate A05 import has 0 lanes with `filtering`, so F1's mechanism is absent. The spec's example id `arterial-filtering/a05-peak` first needs filtering geometry on that import. | — |
| F2 | `research/corridor-waiting-area-demo.mjs` | yes | `double` | Nothing. The waiting area and its approach are motorcycle-only, so the ego car is the cross-street car (`crossing-car`, line 49) passing the two-stage turners. | `two-stage-left/cross-traffic` |
| F2 | `research/corridor-waiting-contention-demo.mjs` | no | `transfer enabled` | Core rejection: `Invalid explicit boundary route edge or restriction: ego`. Every lane is motorcycle-only, so no car route exists. | — |
| F2 | `research/corridor-waiting-transfer-demo.mjs` | yes | `transfer` | Nothing. The ego is cross traffic, as in the waiting-area demo; the source demand is one rider. | — |
| F3 | `research/corridor-taiwan-junction-demo.mjs` | yes | `outage` | Nothing. The ego mirrors `minor-competing`, the minor-road car that yields under Article 102. | `unsignalized/taiwan-outage` |
| F3 | `research/corridor-signal-fault-demo.mjs` | yes | `dark` | Nothing. Not chosen: it has the same geometry and demand as the Taiwan junction (both start from the flashing demo's rows, `corridor-flashing-demo.mjs:84`), and the second F3 slot takes the all-way STOP. | — |
| F3 | `research/corridor-flashing-demo.mjs` | yes | `flashing` | Nothing. Not chosen, for the same reason as the signal-fault demo. | — |
| F3 | `research/corridor-all-way-demo.mjs` | yes | `staggered` | Nothing. | `unsignalized/all-way-stop` |
| F4 | `research/corridor-narrow-road-demo.mjs` | yes | `meeting` | Nothing. | `narrow-road/meeting` |
| F4 | `research/corridor-roadside-demo.mjs` | yes | `legal-avoidance` | Nothing for the probe. Source replay is rejected at tick 1 with `Expected boundary arrivals with a finite entry_front_s_m and supported fields`, because the source arrivals carry `destination_group_id`, which `research/corridor-boundary.mjs:12` does not accept. An ego routed `approach-right → outlet-left` is rejected with `No route or usable required transfer window for ego: approach-right -> outlet-left`. The ego therefore keeps the right outlet, and the marked bypass cannot serve an external ego until the boundary accepts `destination_group_id` (a core change). | — |
| F4 | `research/corridor-passing-bay-demo.mjs` | yes | `clear` | Nothing. | — |
| F5 | `research/corridor-red-pedestrian-demo.mjs` | yes | `early-red` | Nothing. The 2 scheduled pedestrians stay in the scenario. | `pedestrian/early-red` |
| F5 | `research/corridor-permissive-green-demo.mjs` | yes | `permissive` | Nothing. | — |
| F5 | `research/corridor-right-turn-on-red-demo.mjs` | yes | `california-circular` | Nothing. The 1 scheduled pedestrian stays. | — |
| F5 | `research/corridor-rail-crossing-demo.mjs` | yes | `baseline` | Nothing. | — |
| F6 | `research/corridor-emergency-demo.mjs` | yes | `ordinary` | Nothing. The ambulance `medic` is kept as a scripted actor. F6 has no v0 slot (spec §6.1). | — |
| F6 | `research/corridor-emergency-junction.mjs` | no | — | Not a scenario: the module exports only the planner `planEmergencyJunctions` (line 2). | — |
| F7 | `research/corridor-weather-experiment.mjs` | yes | `fog` | Nothing. The 12 scheduled pedestrians and the fog volumes stay. | `weather/crosswalk-fog` |
| F7 | `research/corridor-driver-visibility-demo.mjs` | no | — | Not probed: the scenario is built inside the module-private `run()` (line 34). Converting it needs an exported builder. | — |
| F8 | `research/corridor-pileup-response.mjs` | yes | 5 vehicles, `clear-access` | Nothing for the probe (spawn at tick 2). The stripped rows are `next`, `deck` and `follower` (`corridor-pileup-demo.mjs:26-27`) and `second-follower` (`corridor-pileup-response.mjs:79`). With the ego injected at tick 1 and the replay run on, a later scripted physics input is rejected with `Unknown, settled or duplicate vehicle in external physics input`: the ego on `ground` delays a wreck's entry. With the ego entering at tick 6 (the follower's tick) the replay runs to the end. Not chosen because it needs an ego entry floor. | — |
| F8 | `research/corridor-incident-recovery-demo.mjs` | yes | `staged` | Nothing. The incident is `physics.road_incidents` in the script and refers to no agent. | `incident/bridge-staged` |
| F8 | `research/corridor-towing-demo.mjs` | no | — | Not probed: the scenario is built inside the module-private `run()` (line 11). The towing variant's physics is also computed from live frames, so it has no static script. | — |
| F11 | `research/corridor-freeway-exit-demo.mjs` | yes | `queued` | Nothing. The source's own `ego` arrival (line 31) becomes the stripped demand row that the injected ego mirrors. | `freeway/exit-queued` |
| F11 | `research/corridor-freeway-shoulder-demo.mjs` | no | — | Not probed: `createReplay()` is module-private (line 13). Converting it needs that export. | — |
| F11 | `research/ankeng-corridor.mjs` | no | — | Not probed: the Ankeng merge is a field-data corridor. Spec §6.1 defers the full F11 family to G12 (P8). | — |

Every v0 template ran to the end of its scenario with the ego injected at tick 1, and the ego exited. This was an exploratory full-duration run, not part of the test.

## Source demand of the v0 templates (leads for Task 3)

| v0 id | Origin | Stripped rows by entrance (classes) | Scripted actors kept | Ego mirrors |
| --- | --- | --- | --- | --- |
| `arterial-filtering/mixed-queued` | `research/corridor-mixed-junction.mjs:35` | `approach` 48 (20 car, 28 motorcycle), ticks 2–778 | `receiving-seed` | `wave-0-5` (6 m/s through car into `receiving`) |
| `arterial-filtering/straight-street` | `research/corridor-filtering-experiment.mjs:36` | `street` 3 (1 car, 2 motorcycle), ticks 1–100 | none | `street → exit`, 6 m/s (the motorcycles' speed, line 39) |
| `two-stage-left/cross-traffic` | `research/corridor-waiting-area-demo.mjs:47` | `approach` 4 (motorcycle), ticks 1–42; `cross-in` 1 (car), tick 95 | none | `crossing-car` |
| `unsignalized/taiwan-outage` | `research/corridor-flashing-demo.mjs:84` | `west` 3 (car), ticks 1–610; `south` 3 (2 car, 1 motorcycle), ticks 230–680 | none | `minor-competing` |
| `unsignalized/all-way-stop` | `research/corridor-all-way-demo.mjs:49` | 1 car on each of `north:in`, `east:in`, `south:in`, `west:in` | none | `a-north-1` |
| `narrow-road/meeting` | `research/corridor-narrow-road-demo.mjs:24` | `west-in` 1 car, `east-in` 1 car | none | `far` |
| `pedestrian/early-red` | `research/corridor-red-pedestrian-demo.mjs:24` | `west` 2 (car), ticks 175–208; `bridge` 1 (car) | none | `ground-car` |
| `weather/crosswalk-fog` | `research/corridor-weather-experiment.mjs:48` | `west` 12 (6 car, 6 motorcycle), ticks 5–1590; `bridge` 6 (car) | none | `car-0` |
| `incident/bridge-staged` | `research/corridor-incident-recovery-demo.mjs:30` | `feed` 36 (24 car, 12 motorcycle), ticks 1–876; `ground` 9 (6 car, 3 motorcycle) | none | `upper-1` |
| `freeway/exit-queued` | `research/corridor-freeway-exit-demo.mjs:31` | `inner` 1 (the source's own `ego`) | none | `ego` (inner → ramp, 25 m/s) |

`CONVERTERS[...]().sourceDemand` gives the full rows and the derived rate over the scenario duration.

## Rulings

- **Ruling: the converter returns `script` and `ego` beside `scenario` and `sourceDemand`.** Why: three F8/F6 sources keep their incident, physics and responders in per-tick actions, and the ego route has to be explicit. Cost if wrong: Task 3 reads two extra keys (an extension of ruling P1).
- **Ruling: scripted actors are named per source.** Why: an earlier automatic rule, "the id appears anywhere", matched lane ids (`next`, `deck`, `outer-through`). The test also checks that the script refers to no stripped agent. Cost if wrong: a background vehicle might be kept or a needed actor stripped; the test catches the second case.
- **Ruling: scheduled pedestrians, roadside stops and map content stay in the scenario.** Why: the spec §5.8 demand generator covers vehicle arrivals. Cost if wrong: Task 3 also has to seed pedestrians.
- **Ruling: `receiving-seed` (mixed junction) is kept although no script refers to it.** Why: it is the car that makes the downstream queue in the `queued-` cases (line 36). Cost if wrong: it departs from P2's plain stripping; if Task 3 strips it, `mixed-queued` loses its queue.
- **Ruling: `research/` is not edited.** Why: all ten v0 slots come from exported builders. The three private builders are listed as not probed. Cost if wrong: F7, F8 and F11 have fewer alternatives until a builder is exported.
- **Task 3 update: `slow-car` is restored.** The `arterial-filtering/straight-street` template (`port/suite/scenarios/arterial-filtering-straight-street.mjs`) puts the stripped `slow-car` back as a scripted actor at its source tick. Why: a free ego at the riders' 6 m/s is never anyone's slower leader, so no rider could filter past it. The converter output above is unchanged.
- **Task 3 fix round 1.** Three templates add demand or timing on top of the converter output, and the converter is unchanged:
  - `unsignalized/all-way-stop`: background cars carry their source rows' entry front and speed (18 m in, at 8 m/s).
  - `narrow-road/meeting`: a copy of `near` (id `oncoming`) enters once per seed, at an offset from the ego's entry that is seeded within the window derived from the geometry.
  - `freeway/exit-queued`: seeded mainline cars on `inner` and `middle`, at the class-S rate and speed of the Ankeng upstream VD (`research/fixtures/ankeng-vd`). They enter at that speed. The stripped `ego` row is still never replayed.
