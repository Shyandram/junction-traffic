# Survey of mechanical realism: crashes, riders and pedestrians (G6, G7, G8, G9)

Written 2026-12-05. Investigation only: no code was changed and nothing was run.

**Baseline.** The local `main` ref is stale (2026-11-26). This survey reads `origin/main` (8c1cb20, 2026-12-05). `physics/`, `native/core/` and `library/data/` are identical between the working-tree HEAD (46e3160) and `origin/main`: the last commit to touch `physics/` or `native/core/` is c436797 (2026-11-25). File:line references therefore hold for both. Sandbox line numbers are from `origin/main:studio/sandbox/engine.js`, because the working-tree copy differs. The G32 phase-A findings below are on the unmerged branch `g32-phase-a`.

Tags: **[sourced]** means the value has a citation or a fit to measured data; **[assumed]** means a code literal with no source, as the code comments themselves admit; **[legacy]** means a library snapshot value with no source.

---

## 1. Current state

### 1.1 The production collision pipeline still uses an instantaneous impulse

Four separate code paths resolve impacts. All four use a single instantaneous impulse; none integrates a contact force over time.

| Path | Where | Contact law | Used by |
|---|---|---|---|
| `PhysicsWorld` | `physics/world.js:98` (constructor: e = 0.2, μ = 0.3, 10 ms substep); impulse call at `:374-377`; simultaneous-contact group solve (projected Gauss–Seidel, 200 iterations) at `:570-626`; overlap correction with an inelastic impulse at `:681-698` | Continuous sweep to time of impact, then a point impulse with restitution and Coulomb friction (`physics/rigid.js:371-421`; C++ in `native/core/contact.cpp:101-119`) | Corridor physics takeovers, pile-ups, structure, faults, crush calibration |
| `TrafficPhysics.impact` | `physics/traffic.js:20` (e = 0.15, μ = 0.35), `:73-100` | One impulse when an overlap is found (discrete, no time of impact) | Sandbox vehicle and object contacts |
| Sandbox fallback | `engine.js:2784-2790` | Normal-only impulse, hard-coded 1.15 = 1 + e; pedestrians are set to `collided`, speed 0, height 0.45 m | Sandbox pedestrian contacts, and every contact when physics is off |
| `ImpactWorld` | `research/impact-world.mjs`, `research/impact-impulse.mjs` | Planar impulse, then a synthetic surface drag | Corridor planar pedestrian impact, median intrusion |

**Correction to the G8 text.** "碰撞用瞬時衝量" (collisions use an instantaneous impulse) is still true for every pipeline the simulator uses. The goal text does not mention that a finite-duration model already exists:

- `physics/compliant-contact.js` (C++ `sample_compliant_contact`, `contact.cpp:207-224`) is a linear loading spring with a restitution-defined unloading spring.
- It is isolated: one contact, no friction, frozen normal and moment arms, and no contact discovery or recontact (`compliant-contact.js:25-27`).
- Its only user is `research/engine-field-nhtsa-rear.mjs`.
- On NHTSA 8550, fitting the pulse duration gives k = 102.1 kN/m; fitting the central length loss gives 882.1 kN/m. On the 8551 and 8552 holdouts:
  - the duration fit predicts 1.43–1.45 m of residual crush against the measured 0.29–0.41 m;
  - the crush fit predicts 42–43 ms against the measured 101–134 ms.

  Source: `docs/engine-field-validation-results.md:744-762`.
- Its peaks also miss: the duration fit peaks at 8.0–8.7 g and the crush fit at 23–25 g, against 10.1–16.2 g measured.
- So "a single stiffness cannot match both" is demonstrated, not hypothetical. One caveat: the crush target was the *residual* centre-line shortening. Dynamic crush was not measured, and residual crush is smaller than dynamic crush by the elastic rebound, so part of the conflict comes from comparing different quantities.

### 1.2 Contact model (G8, G9)

- **Geometry.** Oriented boxes, which become unions of convex pieces after crush (`physics/structure.js:1-12`), with height intervals. There is no front profile: the bumper, bonnet and the override of a truck over a car are not modelled. The library marks `front-geometry-contact` as `planned` (`library/data/models.js:176-190`).
- **Restitution and friction.** These are caller arguments, not vehicle properties, and the defaults are inconsistent:
  - `PhysicsWorld`: e = 0.2, μ = 0.3.
  - `TrafficPhysics`: e = 0.15, μ = 0.35.
  - Rear-impact research: e = 0.15, μ = 0.
  - Median intrusion: e = 0.15, μ = 0.25.

  All are **[assumed]**, except e = 0.15, which was checked against three ESV Δv cases (below).
- **Mass and inertia.**
  - Yaw inertia is a uniform box, m(L² + W²)/12 (`physics/vehicle.js:60`; `research/impact-world.mjs:16` uses the same formula). The library holds `inertia_yaw_kgm2` derived from Heydinger for the car variants (`library/data/variants/car.js:96`), but `library-presets.js` deliberately does not map it (comment after `FIELDS`).
  - Mass and inertia do not change with crush (`structure.js:12`).
- **Validated so far:**
  - Numerics: energy and momentum ledger residuals of about 1e-10 J, analytic two-car head-on, substep 10 / 5 / 2.5 ms convergence, insertion-order invariance (`docs/vehicle-deformation-validation.md`, `research/impact-numerics.mjs`, `research/impact-balance.mjs`).
  - Field: Δv only.
    - Three ESV-285 car-to-car rear impacts (OW3759 for development; CR01001 and CR01002 as holdouts): all within max(1 km/h, 10%), but only if the two cars are assumed to have equal mass.
    - NHTSA 8550 (development), 8551 and 8552 (holdouts): all four holdout channels pass Δv at e = 0.15.
  - Not validated: pulse shape, peak g, rotation after offset impacts, post-impact trajectory, multi-vehicle runs.

### 1.3 Crush and stiffness (G7, G8)

- **Model.** Campbell zones (`physics/damage.js`):
  - E/w = A·C + B·C²/2 + G, evaluated once on each zone's cumulative energy.
  - Energy is split between the two bodies by 1/B, like springs in series (`:59-64`).
  - Contact width is clamped to 0.3–1.8 m (`:58`).
  - Per-station deposition across each face (`structure.js:18`, 0.2 m spacing).
- **Sourced values.** Only `car.sedan` front A = 77,139 N/m and B = 1,084,956 N/m² are calibrated, from 11 NCAP full-width rigid-barrier tests (`physics/crush-calibration.mjs:22-35`, `physics/crush-fit.mjs`). The fit uses leave-one-out (log-RMS 0.148 against 0.192 for the legacy values). There is no held-out partition: all 11 tests are used.
  - The fit assumes the `PhysicsWorld` restitution e = 0.2 (`crush-fit.mjs:23`). The sandbox path dissipates with e = 0.15, so the energy convention the fit assumes is not the one the sandbox uses.
  - b0 = 2.24 m/s is **[assumed]** (`crush-calibration.mjs:35`).
  - The engine sedan (1,275 kg, 716 kg per metre of width) lies outside the tested fleet (826–1,585 kg/m). The library calls it an extrapolation.
- **[legacy] / [assumed] values:** every other zone and class:
  - car rear and sides; van, bus, truck, motorcycle;
  - bicycles reuse the motorcycle object;
  - heavy and articulated vehicles reuse truck;
  - every maximum crush depth (0.9 m and so on) and every rear or side coefficient.

  These are listed at `library/data/legacy.js:48-58`. Campbell itself is a frontal-barrier model, so applying it to the sides, the rear and offset impacts is an extrapolation (the library says so in `models.js` `campbell-zones`).
- **Other [assumed] thresholds:**
  - Disabled flags: front crush over 15%, rear over 45%, sides over 40%, or Δv over 8.5 m/s (`damage.js:89-90`).
  - Severity bands at 2.8, 7 and 11 m/s Δv (`damage.js:41`).
  - The sandbox's own severity bands use relative speed: below 1.5 m/s is a touch, below 5 m/s minor (`engine.js:2759`).
  - Tyre deflation from wheel crush starts at 5 cm and is flat at 20 cm (`world.js:40-43`).
  - Wheel part masses (`world.js:31`) and loose-wheel μ of 0.03 rolling and 0.6 sliding (`:33-35`).
- **Artefact.** A pedestrian body takes its 1/B energy share using the **car** coefficient table: `STIFFNESS[physicsType("pedestrian")] ?? STIFFNESS.car` (`damage.js:51-56`). How much energy the vehicle front absorbs in a pedestrian contact is therefore an artefact of that table (`docs/vehicle-deformation-validation.md`, pedestrian row: 1,984 J and 14.4 mm).

### 1.4 Tyres and brakes (G7, and G32 layer 1)

- **Model.** `physics/vehicle.js`: a two-axle planar body (single-track with lean for two-wheelers). Per wheel:
  - linear cornering stiffness times slip angle, clipped by a friction ellipse that falls from peak to sliding friction;
  - slip-angle relaxation length 0.45 m (`:26`);
  - front roll-transfer share 0.55 (`:15`);
  - load transfer, ABS, a regulated-ABS mode, drag and crosswind.
  - There is no Pacejka-type curve and no load sensitivity.
- **[assumed] constants:**
  - Brake capacity is `mass·g·1.15` for **every** class (`vehicle.js:164`).
  - ABS efficiency is 0.92 (`:216`, `:236`), and so is the traffic layer's `maxBrake = 0.92·μ·g` (`physics/traffic.js:62`).
  - Detached-corner μ = 0.5 (`:16`).
  - Tyre pressure 230 kPa.
- **Sourced vehicle fields** (batch 1, `physics/library-presets.js`): dimensions, mass, CG, cornering stiffness, power and so on for car, van, bus and truck. Two-wheelers take only length, width and wheelbase, because the engine's mass includes the rider.
- **Validated:**
  - `physics/check.mjs`: 22 plausibility bands, such as dry stopping between ideal and 1.25 × ideal, a skid-pad limit of 0.75–1.05 g, and the step-steer gain within 15% of linear theory.
  - NHTSA DOT HS 808 874 stopping distances (`research/engine-field-braking.mjs`): the regulated-ABS mode reaches the observed wet range of 47–71 m.
  - `physics/wheel-brake.test.mjs`.
- **G32 layer 1 findings** (unmerged branch `g32-phase-a`, `research/g32/results/layer1-*.json`; handed to G7 and G8 in `docs/realism-goals.md`). None of these is fixed yet:
  - the bus parameters steer almost neutrally;
  - the tyres have no load sensitivity;
  - when both axles slide, the yaw moment is zero;
  - the rear lateral force drops off a cliff past its peak;
  - an open-loop ISO 3888 lane change at 80 km/h is infeasible;
  - heavy-vehicle MFDD is 8.4 m/s², which is implausible. It follows from the shared 1.15·g brake capacity. The G7 note reports a measured tractor-semitrailer at about 0.44–0.54 g and says heavy vehicles are limited by brake torque, not by friction.
- **G7 note** (`library/notes/g7-braking-friction-turning.md`, 531 lines; notes only, `library/data/` untouched):
  - braking-capability rows per class with reading levels;
  - 0.92 has no direct source;
  - no Taiwan field μ;
  - turning-radius definitions.

### 1.5 Rollover

- `physics/rollover.js` and `native/core/rollover.cpp` model a 3D box rigid body with quaternion orientation, ground-contact iterations, friction 0.45 and restitution 0.1 (`rollover.js:115`). There is no suspension, no tyres and no roof crush.
- Its only user is `research/corridor-median-intrusion.mjs`. That script trips the vehicle with **scripted** impulses (`:62`, `:152`) and friction 0.12. Rollover is never triggered by the physics itself.
- There is no static-stability-factor check and no validation. A target would be NHTSA's static stability factor (SSF) and FMVSS 208 dolly-rollover data. Not done.

### 1.6 Ragdoll, riders and pedestrians (G6, G9)

- **Pedestrian ragdoll** (`physics/ragdoll.js`):
  - A five-point, four-segment position-based-dynamics body, planar in the vehicle's travel plane.
  - Anthropometry from Winter, 50th percentile **[sourced, textbook]** (`:13-19`). Joint limits are **[assumed]** (`:30-34`).
  - Five generic front silhouettes (`FRONT_PROFILES`, `:40-46`), "in the ranges used by test procedures". These are not per vehicle: the library has the front-geometry fields but every one is `unavailable`.
  - Ground μ 0.6 and vehicle μ 0.3 (`:55`); brake 7 m/s² by default (`:113`).
  - A kinematic vehicle: the vehicle is not slowed by the pedestrian.
- **Ragdoll validation** (`physics/ragdoll-check.mjs`, 31 checks). The checks are bands, not data:
  - projection efficiency η between 0.7 and 0.95, with throw distance inside the Searle bounds at μ = 0.6 for 20–60 km/h;
  - head WAD for a car at 40 km/h between 1.7 and 2.2 m (the Euro NCAP zone);
  - energy, determinism and settling.

  No measured throw-distance cases are scored.
- **Where the ragdoll runs.** Only in `physics/impact-effects-package.mjs` and `research/corridor-pedestrian-impact-demo.mjs`.
  - The sandbox does not use it: pedestrians stop and lie down (`engine.js:2784-2810`).
  - The corridor planar pedestrian impact uses an equivalent rigid body with a synthetic 2.5 m/s² drag (`docs/vehicle-deformation-validation.md`, planar pedestrian section).
- **Rider (G6)** (`studio/sandbox/rider.js`), sandbox only:
  - Four outcomes (stayed, fell with the bike, thrown over, thrown aside), with weights chosen by speed band, impact side and other-party kind (`:32-45`).
  - Launch ranges: thrown-over horizontal speed 0.65–0.9 × bike speed and vertical 2.2–4.5 m/s (`:60-85`).
  - Landing keeps 0.7 of the horizontal speed (`:99`). Rider sliding μ is 0.65 and bike μ 0.45 (`:12-13`).
  - All of these are **[assumed]**; the file header says so (`:5-6`). The library model `rider-separation` cites Hurt 1981, but no number is taken from it.
  - The physics side only *accepts* separated-rider poses (`docs/superpowers/plans/2026-11-22-separated-riders.md`); it has no rider trajectory solver.
  - Motorcycle crush is legacy, and bicycles share it.
- **Library people data:** anthropometry, Taiwan walking speeds, rider stature and mass, and helmet mass are sourced (two-wheeler batch).

### 1.7 Structures, poles and guardrails (G7, G8)

- Every roadside object is a static, rigid, unbreakable box with infinite mass that takes no crush energy (`library/data/models.js` `rigid-fixed-object`; `structure-check.mjs:130-144` puts the poles there as 0.3 m boxes). The car absorbs all the energy, so a pole strike behaves like a rigid-wall strike over a narrow width.
- Library:
  - `pole.*` has all 24 fields `unavailable` (`library/data/variants/pole.js:1-30`). Only the MASH 3-60/61/62 criteria and the TxDOT base-height rules are in notes.
  - `barrier.w_beam` has sourced values from MwRSF TRP-03-272-13 (MGS, test 3-11): dynamic deflection 1.016 m, working width 1.367 m, height 0.787 m.
  - `barrier.new_jersey` has values from TRP-03-177-06.
  - The engine reads none of them.
- `breakaway-pole`, `barrier-deflection` and `articulated-multibody` are `planned` with draft equations (`models.js:128-143`, `481-515`). Articulated vehicles run on the rigid-truck preset as a single rigid outline (R7, `vehicle.js` `PHYSICS_TYPE`).

### 1.8 Weather and friction

- `physics/weather.js` provides surface-state μ and road-class factors from the legacy table (`library/data/legacy.js:89-107`: dry 1.0 / 0.8, damp 0.88 / 0.72, wet 0.72 / 0.56, ice 0.14 / 0.09 and so on). All are **[legacy]**.
- The Gallaway-type water film (`weather.js` `waterFilmDepth`, **[assumed]** fit coefficients) and Horne hydroplaning (6.36·√p, **[sourced, textbook]**, but the thin-film raise is **[assumed]**).
- Visibility (Koschmieder) has its own validation doc (`docs/weather-visibility-validation.md`).
- Per the G7 note, the only general-road wet value is one VTI figure of 0.65–0.70. Proving-ground wet values (0.85–0.88) exceed the engine's 0.72 and must not be used as road values.
- G31 notes that `weather.js` still uses fractional `Math.pow`.

### 1.9 Per-goal status, with corrections

| Goal | Text in `realism-goals.md` | What the code shows | Correction |
|---|---|---|---|
| G6 | `rider.js` weights and ranges are uncalibrated | True. The sandbox-only heuristic has 4 outcomes and roughly 20 weights and ranges, all [assumed]. The physics side has no rider solver; it only accepts external poses. | Add: there are two disjoint rider paths (the sandbox heuristic and the physics feed). The ragdoll is not used for riders. |
| G7 | 76% of 785 fields are missing; 1 of 66 articulated fields sourced; 1 of 64 bicycle; 85 friction fields; 28 weather values legacy; 24 pole fields | `library/data` is unchanged since 2026-11-25, so the statistic still stands (not recomputed). The G7 braking, friction and turning note exists but is not in `library/data`. | Add the G32 findings: no load sensitivity, the both-axles-sliding yaw issue, and heavy-vehicle MFDD of 8.4 m/s² from the shared 1.15·g brake. Add that the library's Heydinger inertia exists but is not wired in. |
| G8 | All models planned; instantaneous impulse; one stiffness cannot match both pulse and crush | True. Add that `compliant-contact.js` (isolated, frictionless) already demonstrated the conflict (102 against 882 kN/m), and that a half-sine post-process reconstructs the acceleration history (holdout RMSE 1.84–2.71 g) without changing the trajectory. | Reword: "a finite-duration prototype exists only as an isolated research model; the world still uses impulses". |
| G9 | Only three NHTSA cases, Δv within threshold given equal masses | Out of date. Field assets are: 3 ESV-285 Δv cases (equal-mass assumption), 3 NHTSA VEHDB raw-pulse cases 8550–8552, 12 NCAP frontal barrier crush tests (11 used in the fit), and 1 NHTSA braking study. Pedestrians have only band checks. There are no motorcycle, barrier or pole cases. None of these is in the experiment-runner catalog (`studio/catalog.mjs` has only "剛體撞擊案例" (rigid-body impact case) and the pedestrian replay package). | Rewrite the status line to list these assets and say "no runner integration". |

---

## 2. Existing validation assets

| Asset | Location | Data | What it checks | Partition | Run by |
|---|---|---|---|---|---|
| NCAP frontal crush, 12 tests (15623 … 11485) | `physics/crush-calibration.mjs:22-34` (values inline, read from the VEHDB API 2026-11-22) | Test weight, speed, width, C1–C6, pre/post length | Six-point average crush, model against measured; Campbell A and B per test | No holdout. The 11 car tests feed the fit and leave-one-out; the Ford Transit is shown only | Manual: `node physics/crush-calibration.mjs`, `node physics/crush-fit.mjs` |
| Crush-fit test | `physics/crush-fit.test.mjs` | — | Leave-one-out no worse than legacy; library value equals the fit | — | Test suite |
| ESV-285 rear impacts (OW3759, CR01001, CR01002) | `research/engine-field-rear-impact.mjs` (values inline) | Mass, speed, Δv, pulse durations of 93 and 116 ms | Δv within max(1 km/h, 10%) | OW3759 development; the others holdout (already spent) | Manual |
| NHTSA VEHDB 8550 / 8551 / 8552 (Cadillac DeVille into a stationary Jeep Grand Cherokee, 381 mm offset) | Metadata in `research/fixtures/engine-field-validation/sources.json` (`nhtsa-rear-8550` development; `8551`, `8552` holdout); raw EV5 zips, API JSON and the TRC report in `.junction-env/data/physics-validation/nhtsa-rear/` (not read) | 80 μs CG longitudinal channels | Δv; central 90% pulse duration; 5 ms acceleration bins; compliant-contact duration-fit against crush-fit | Holdouts already used to score | Manual: `node research/engine-field-nhtsa-rear.mjs <data>` |
| NHTSA DOT HS 808 874 braking | `research/engine-field-braking.mjs`; source row `nhtsa-abs-stopping-screen` (development); PDF in `.junction-env/data/physics-validation/` | 100 km/h dry and wet stopping distances | Stopping distance against the figure 3.1 ranges | Development | Manual |
| `physics/check.mjs` | — | — | 22 bands for braking, skid pad, step steer, post-crash slide, performance | — | Manual; not in the suite |
| `physics/structure-check.mjs` | — | — | 35 checks: dents, poles, second contact, outline reconstruction | — | Manual |
| `physics/faults-check.mjs` | — | — | 22 checks: brake and steer faults, tyre deflation | — | Manual |
| `physics/ragdoll-check.mjs` | — | — | 31 checks: Searle bounds, WAD band, numerics, smoke | — | Manual |
| Numerics | `research/impact-numerics(.test).mjs`, `research/impact-balance.mjs`, `research/impact-world.test.mjs`, `research/impact-contact.test.mjs`, `research/impact-compliant.test.mjs`, `physics/wheel-brake.test.mjs`, `physics/weather.test.mjs`, `physics/falling-object.test.mjs` | — | Convergence, conservation, determinism, JS/C++ parity | — | Test suite |
| G32 layer 1 (unmerged) | `physics/g32-layer1.mjs`, `research/g32/layer1.lock.json` | Linear single-track reference; locked tolerances | ISO 4138 and 7401 methods (analytic), ISO 3888 (recorded only), FMVSS 126, tyre burst | Locked before results (lock A) | Test suite on that branch |

Gaps:

- The four `*check.mjs` scripts (110 checks) are not run by the test suite.
- None of the physics validations is in the experiment catalog or writes `--result-json`.
- There is no data ledger for physics validation like the G15 and G32 ledgers. Holdouts are marked per row in `sources.json`, but nothing locks tolerances before results are seen.

---

## 3. External data per G9 test family

The URLs were found by a web pass on 2026-12-05 (9 fetches, 19 searches, public pages only). `highways.dot.gov` and `www-nrd.nhtsa.dot.gov` returned HTTP 403 to automated fetches, so those URLs are from search results and not verified. Items marked (unverified) are from memory or a search snippet. No bulk data was downloaded.

### 3.1 Car-to-car and car-to-barrier: NHTSA

- **VEHDB API:**
  - Swagger UI: https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/swagger-ui/index.html
  - Spec: https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/v3/api-docs
  - It has 22 GET endpoints under `/api/v1/vehicle-database-test-results/`:
    - `/by-search`: test type and configuration are free text; also impact angle, offset, closing speed, model year;
    - `/by-search-barrier`: rigid or deformable, shape, angle; probably the route to pole tests (unverified);
    - `/get-instrumentation-info/{testNo}`, `/get-barrier-info/{testNo}`, `/get-intrusion-info/{vehNo}/{testNo}`, `/metadata/{testNo}`.
  - There is no enum for vehicle-into-vehicle, side MDB, oblique pole or small overlap. Calibrate the free-text strings on known test numbers first.
- **Time histories.** EV5 zips at `https://nrd-static.nhtsa.dot.gov/compress/ev/vehdb/v00000/vXXXXX/vNNNNN.zip`, already used for 8550–8552. The channel and axis coding is in Test Reference Guide Vol. I (Vehicle, v5): https://www.nhtsa.gov/file-downloads/download?p=nhtsa/downloads/NRD/Research/pre-2026/Volume%20I%20-%20Vehicle%20-%20Version%205%20(Revision).pdf
- **What to pull per family:**
  - **Frontal NCAP rigid barrier:** CG acceleration *and* the load-cell barrier channels. Force against displacement (from double-integrated CG acceleration) gives a nonlinear loading curve per vehicle, which addresses the single-stiffness problem in 1.1 directly. That NCAP frontal tests carry load-cell wall channels is my recollection; confirm it per test through `get-instrumentation-info`.
  - **Side: FMVSS 214 MDB and the 75° oblique pole:** side A and B and pole-strike pulses.
  - **Rear: FMVSS 301 moving barrier:** rear A and B.
  - **Vehicle-to-vehicle research tests** (like 8550): two-body Δv, rotation, pulses.
- **Bulk metadata export** (field list only; do not bulk-download): https://catalog.data.gov/dataset/vehicle-crash-test-database-zipped-ascii-export
- **Field crash data:** NASS-CDS (to 2015) and CISS (2016 on) have case-level total Δv with the C1–C6 crush profile, suitable for real-world crush and Δv distributions (G27 principle 2, "physical parameters are distributions").
  - CISS: https://www.nhtsa.gov/crash-data-systems/crash-investigation-sampling-system. The 2024 data were posted 2025-12-19, with SAS and CSV zip names swapped (change log).
  - NASS-CDS manual example: https://static.nhtsa.gov/nhtsa/downloads/NASS/2009/Manuals/CDSAUM09.pdf
- **Licence:** US federal works, marked "public" on data.gov, effectively public domain. No registration.
- **Scoreable metrics:** Δv per body; central 90% pulse duration; peak and binned acceleration; residual crush profile C1–C6; post-impact yaw rate and rest position (from film or reports, where present).

### 3.2 Car-to-pedestrian: throw and wrap-around distance

- **Paywalled SAE papers:**
  - Searle & Searle 1983 (831622)
  - Wood 1991 (910814)
  - Happer et al. 2000 (2000-01-0846)
  - Han & Brach 2001 (2001-01-0898)
  - Toor & Araszewski 2003 (2003-01-0883)

  The Simms & Wood book (Springer) is paywalled (unverified). Whether to buy any of them is a user decision (D5).
- **Open access:**
  - Review of empirical throw models (Searle, Wood/Simms, Limpert): https://hrcak.srce.hr/file/349227
  - SWOV summary of Evans & Smith, a regression with 95% bounds: https://swov.nl/en/publicatie/vehicle-speed-calculation-pedestrian-throw-distance
  - Promet 2020 model: https://doaj.org/article/28b637e5caf94a23a0be23ebdd71b4a0
  - arXiv generalisation of Searle: https://arxiv.org/vc/arxiv/papers/0803/0803.2402v1.pdf
  - NHTSA ESV 2001 pedestrian impacts: https://www.nhtsa.gov/sites/nhtsa.dot.gov/files/pedestrianimpacts2001esv.pdf.pdf
- **Case data:** PCDS (1994–98, NHTSA). The public SAS file has impact speed, head-contact location and WAD:
  - Data: https://catalog.data.gov/dataset/the-pedestrian-crash-data-study-pcds-sas-file
  - Coding manual: https://static.nhtsa.gov/nhtsa/downloads/Ped/96PedMan.pdf

  This is the best open per-case set for WAD and stature against speed. The vehicle fleet is from the 1990s.
- **WAD distributions:**
  - IRCOBI 2015 on GIDAS: https://iit.comillas.edu/documentacion/congreso/IIT-15-199A/Pedestrian%20fatal%20head%20injury%20risk%20as%20a%20function%20of%20the%20wrap%20around%20distance%20(wad)%20and%20the%20front%20geometry%20of%20the%20vehicle.pdf
  - BASt/Kiuchi comparison (snippet: GIDAS WAD about 2.06 m for pedestrians, 2.19 m for cyclists): https://opus4.hbz-nrw.de/opus45-bast/files/1376/34_Kiuchi_Comparative_study_of_VRU_head_impact_locations.pdf
  - Frontiers 2021, 57 reconstructions: https://www.frontiersin.org/articles/10.3389/fbioe.2021.768994/pdf
- **Test-zone geometry:**
  - UN WP.29 2010/127 (WAD 1000 / 1700 / 2100 mm; already a library source): https://treaties.un.org/doc/Treaties/2012/11/20121117%2011-53%20AM/ECE-TRANS-WP29-2010-127e.pdf
  - FMVSS 228 NPRM: https://www.govinfo.gov/content/pkg/FR-2024-09-19/html/2024-20653.htm
- **No public dataset** for IHRA or CEDATD.
- **Scoreable metrics:**
  - throw distance against speed, as residuals inside regression prediction intervals;
  - head WAD over stature against speed, inside the PCDS and GIDAS distributions;
  - head-contact time.

  These are distribution comparisons, which fit the project's rule of comparing distributions with 95% intervals.

### 3.3 Car-to-motorcycle (ISO 13232) and rider kinematics

- **ISO 13232** is paywalled (Part 6 costs CHF 181: https://www.iso.org/standard/37426.html). The free preview of Part 2 (https://cdn.standards.iteh.ai/samples/37422/a9e3c5fe4b44401cab6f40e8a9431ff8/ISO-13232-2-2005.pdf) contains Table 1, the **7 required configurations**. As reconstructed from the table, each entry is (opposing-vehicle contact, motorcycle contact, relative heading) code, then car speed / motorcycle speed in m/s:
  1. 143, 9.8 / 0
  2. 114, 6.7 / 13.4
  3. 413, 6.7 / 13.4
  4. 412, 6.7 / 13.4
  5. 414, 6.7 / 13.4
  6. 225, 0 / 13.4
  7. 413, 0 / 13.4

  Contacts are at the 45° corner tangent or at ¼, ½ or ¾ of the car's length. This is enough to *build* the scenarios. The pass criteria and any measured responses are in the paywalled parts. There is **no public ISO 13232 result dataset**.
- **Full-scale motorcycle tests:**
  - ESV papers are free in principle. ESV 25-0090 (throw distance against impact speed): https://www-nrd.nhtsa.dot.gov/pdf/ESV/Proceedings/25/25ESV-000090.pdf (returned 403 to the fetcher).
  - ESV 27-0132 (two-wheeler dummy, 2 full-scale reference tests): https://index.mirasmart.com/27esv/PDFfiles/27ESV-000132.pdf
  - SAE 2008-01-0164 and 2012-01-0103 are paywalled.
  - A MADYMO study over 120 simulated crashes (simulation, not data): https://flore.unifi.it/retrieve/1e95140a-adc1-4a69-b12c-d94f150175dc/IOP_AP_preprint.pdf
- **MAIDS** (ACEM, 921 cases): the full report needs registration and must not be redistributed (https://maids-study.eu/). The methodology report is free. The case data is not public. Registering is a user decision (D5).
- **MCCS** (FHWA, 351 crashes plus 702 controls, about 2,600 variables):
  - Final report: https://www.fhwa.dot.gov/publications/research/safety/18064/18064.pdf
  - Coding manual: https://www.fhwa.dot.gov/publications/research/safety/18039/18039.pdf

  The data were historically free on request; the current download page is unconfirmed because of the 403. It is the most likely source of rider-outcome *frequencies* by crash configuration, which are what G6 needs to replace the `outcomeWeights` table.
- **Hurt 1981:**
  - Vol. I: https://rosap.ntl.bts.gov/view/dot/6450/dot_6450_DS1.pdf
  - Vol. II: https://rosap.ntl.bts.gov/view/dot/5652/dot_5652_DS1.pdf

  Aggregate statistics only, but it is already cited by the library's `rider-separation` model.
- **Taiwan:** police A1/A2 data (data.gov.tw 12197; listed in `realism-goals.md` for G6) give crash-type frequencies but no kinematics.
- **Cyclist throw:**
  - Open PC-Crash study: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC9460042/
  - ESV 25-0376 (POLAR-II on a bicycle): https://www-nrd.nhtsa.dot.gov/pdf/ESV/Proceedings/25/25ESV-000376.pdf
- **Scoreable metrics:**
  - rider throw distance against impact speed and configuration (ESV, MCCS);
  - outcome category frequencies by configuration (MCCS, or MAIDS if registered);
  - the ISO 13232 configurations as a *scenario grid*, scored against literature bands rather than ISO results.

### 3.4 Barriers and poles (MASH and NCHRP)

- **Standards:**
  - MASH 2nd edition (2016): sold by AASHTO, about US$112 per the catalogue (https://downloads.transportation.org/publications/catalogs/aashto_safety_catalog.pdf, possibly stale).
  - NCHRP Report 350: free at https://onlinepubs.trb.org/onlinepubs/nchrp/nchrp_rpt_350-a.pdf. It has the test matrix and the OIV and ORA definitions, which are close to MASH's.
  - EN 1317 and EN 12767: paywalled CEN standards; no public product results found.
- **Public test reports (free):**
  - MwRSF MGS 3-10 and 3-11: https://mwrsf.unl.edu/researchhub/files/Report282/TRP-03-272-13.pdf (also https://rosap.ntl.bts.gov/view/dot/26471/dot_26471_DS1.pdf; already a library source).
  - MGS variants with 3-11 deflection and working width: https://mwrsf.unl.edu/q&a/attachments/1d1c68856e1b49cb29446fabced8724d.pdf
  - 2025 breakaway luminaire pole report (4-bolt slip base; full-scale tests with an LS-DYNA model; MASH 3-60/61/62): https://mwrsf.unl.edu/researchhub/files/Report517/TRP-03-481-25.pdf
  - NCHRP 2024 guidelines for sign supports and luminaire poles: https://www.nationalacademies.org/read/27869/chapter/9
  - MwRSF index: mwrsf.unl.edu/researchhub. MwRSF reports typically tabulate impact speed and angle, exit speed and angle, dynamic and permanent deflection, working width, OIV, ORA and the 10 ms average accelerations.
- **FHWA eligibility letters:**
  - Index: https://highways.dot.gov/safety/RwD/reduce-crash-severity/hardware-eligibility-letters
  - Example: https://highways.dot.gov/sites/fhwa.dot.gov/files/2022-08/b334.pdf

  These are public federal documents; fetching returned 403, so their contents are not verified.
- **Scoreable metrics:**
  - Barrier: dynamic deflection, working width, exit speed and angle, vehicle redirected or not, OIV and ORA.
  - Breakaway pole: vehicle Δv or OIV (the MASH limit for breakaway supports is 5 m/s, already noted in the library), and whether the base activates.
  - Rigid pole: crush depth against the FMVSS 214 oblique-pole data from §3.1.

### 3.5 Vehicle inertia and tyres (G7 inputs)

- NHTSA measured inertia data are published as paywalled SAE papers (1999-01-1336, 2021-01-0970). No public table was found; TRID says the database was "available by contacting NHTSA".
- The library already has Heydinger-style *derived* inertia for cars.
- No public tyre property files (.tir) were looked for.

---

## 4. Prioritised plan

Revised for the user decision of 2026-12-05: engine development is C++-first. `native/core` is the source of truth, JS is ported later, and gates use native results without requiring JS = native.

### 4.0 What is in C++ today and what is only in JS

`native/core` is a library of **kernels** exported through `node_binding.cpp:1569-1611`. The orchestration (the step loop, time-of-impact scheduling, damage bookkeeping, thresholds, parameter tables) is JS, which calls the kernels when `JUNCTION_NATIVE_CORE` is set (`physics/native-core.js`). In a browser the addon is never loaded, so the browser always runs pure JS.

| Subsystem | In C++ (`native/core`) | Only in JS |
|---|---|---|
| Contact | `solve_contact_impulse` (`contact.cpp:101`, called from `rigid.js:7`), the simultaneous group solve `solveContactGroup` (`contact.cpp:~176`, from `world.js:17`), `sweep_convex` time of impact (`sweep.cpp`, `rigid.js:12`), broad phase (`broad_phase.cpp`, `world.js:19`), rigid drift (`body.cpp:76`, `world.js:18`), `sample_compliant_contact` (`contact.cpp:207`) | The `PhysicsWorld` step loop, time-of-impact ordering, resting and overlap correction, the sustained-energy ledger (`world.js`, all of it orchestration). The `createCompliantContact` wrapper (`compliant-contact.js`). `TrafficPhysics.impact` (`traffic.js:73`). `ImpactWorld` with its own impulse and contact (`research/impact-world.mjs`, `impact-impulse.mjs`, `impact-contact.mjs`), which has no native path at all. Sandbox fallback impulse (`engine.js:2784`) |
| Crush and stiffness | Per-station crush deposition and outline reconstruction (`damage.cpp:54`, `crush_outline.cpp`; from `structure.js:23-24`). Component assessment and wheel split (`components.cpp:50`, `:87`) | Campbell zone energy split by 1/B, zone crush, Δv, severity and disabled thresholds (`damage.js`, all of `applyImpactDamage`). The `STIFFNESS` table assembly (`library-presets.js`). Crush calibration and fit (`crush-calibration.mjs`, `crush-fit.mjs`) |
| Tyres and brakes | Per-wheel friction-ellipse forces (`wheel.cpp:10-51`, `solveWheelForces`). Body and suspension integration (`body.cpp:26`, `:85`). Regulated ABS mode flag. Longitudinal corridor kinematics (`longitudinal.cpp`) | Brake and drive demand (`mass·g·1.15`, `vehicle.js:164`), load transfer and roll share, slip angles and relaxation (`vehicle.js`, roughly lines 130-260), preset construction (`library-presets.js`, `vehicleSpec`). Traffic-layer limits (`traffic.js:62`) |
| Faults and loose parts | Fault effects and due-fault selection (`faults.cpp`), loose-wheel motion (`components.cpp:109`) | Fault scheduling and API (`faults.js`); wheel-crush thresholds (`world.js:40-43`) |
| Rollover | Full step (`rollover.cpp:67`, `advanceRolloverBody`) | Body construction and the scripted trips (`rollover.js`, `corridor-median-intrusion.mjs`) |
| Ragdoll and pedestrians | Nothing | All of `physics/ragdoll.js` (PBD solver, silhouettes, μ, joint limits) |
| Riders | Nothing | All of `studio/sandbox/rider.js` |
| Structures, poles, barriers | Only through the generic contact and crush kernels (a static box) | Object definitions; the planned breakaway and deflection models are not written anywhere |
| Weather and friction | Nothing (only μ values passed in as inputs) | All of `physics/weather.js` (surface state, water film, hydroplaning, visibility) |
| Validation | Nothing | Every script and check: `check`, `structure-check`, `faults-check`, `ragdoll-check`, `crush-*`, `engine-field-*`, `impact-numerics` and `impact-balance`. These are the harnesses, so they can stay JS drivers around native kernels |

In short, C++ already owns the hot numerical kernels for contact, tyres, structure and rollover. The decisions and parameters (damage bookkeeping, brake capacity, load transfer, weather, ragdoll, rider) are JS-only.

### 4.1 Principles that constrain the plan

- **Rules before fitting.** The 2026-11-26 revision lists G6 under "paused until S3" and puts "G8, G9 after S2, with physical parameters as distributions". Whether physical calibration (crush and pulse fits, G6 weights) is unpaused is not written down (**decision D1**).
- **Distributions.** Physical parameters such as stiffness, brake capacity and μ must be distributions truncated at physical limits. Validation must compare multi-seed distributions with 95% intervals, not single runs. This changes what "pass" means for G9.
- **Data discipline.** A G9 ledger with roles (parameter source / calibration / holdout), with tolerances locked before the first model output, following the G32 lock pattern. The holdouts already spent (8551, 8552, CR01001, CR01002) should be recorded as spent.
- **C++-first (2026-12-05).** New G8 models are written in `native/core` first and gated on native results. JS ports come later and are not a gate. Each step below says what moving it to C++-first involves. The old practice of JS/C++ parity on every change (G1, G26) no longer applies to new work. Existing JS-only orchestration that a new model must sit inside has to be moved to C++ first, otherwise the "source of truth" would still be JS.
- **Resource rules.** No full suites locally (CPU cooling fault). Use targeted tests through thermal-run, and full suites on 241.30.

### 4.2 Order and reasons

**Step 1. Build the G9 bench skeleton before any G8 model.** Mostly design, with light implementation.

*Why first:* G8's own completion condition is "passes the corresponding sub-project 4 test". Without a bench and a recorded baseline there is no way to show that a new model is better, and no way to choose between G8 options. This reverses the order in `docs/superpowers/specs/2026-11-24-vehicle-catalog-design.md` §4, which puts sub-project 3 before 4. That is **priority decision D2**.

Contents:

- a. **Design spec.** Test families, metrics, tolerance bases ([cited] or [assumed]), distribution comparison rules, and a data ledger with partitions. Lock it before baseline runs.
- b. **Wrap the existing validations as catalog entries** that write `--result-json`:
  - `crush-calibration` and `crush-fit`;
  - `engine-field-rear-impact`, `engine-field-nhtsa-rear` and `engine-field-braking`;
  - `ragdoll-check`, `check`, `structure-check` and `faults-check`.

  This makes "run by the experiment runner and scored" true for the families that already exist.
- c. **Baseline run** of the current models on every family that has data, so each gap is quantified.

**Step 2. Add data, in order of cost against value.** Acquisition work; no licence issue for 2a–2d.

- a. **NHTSA VEHDB frontal NCAP with load-cell barrier channels.** Gives force–crush curves and real pulses, which address the G8 contact problem directly.
- b. **NHTSA side-MDB and oblique-pole tests, and FMVSS 301 rear tests.** Feed side and rear A and B (G7) and the pole-strike family.
- c. **More vehicle-to-vehicle VEHDB tests** for the car-to-car family, with recorded masses, which removes the ESV equal-mass caveat.
- d. **PCDS** for pedestrian WAD and stature against speed, plus open throw-distance regressions (SWOV/Evans & Smith, the hrcak review) as bands.
- e. **MwRSF reports:** MGS 3-11, NJ barrier, the 2025 slip-base pole report.
- f. **Rider and motorcycle sources:** MCCS data (request) and ESV motorcycle papers. MAIDS registration, SAE papers and the MASH and ISO purchases are decision D5.

**Step 3. G7 values the bench needs, plus the G32 hand-overs.** Mostly implementation.

- G9 scoring of the *model* uses per-test inputs (mass, dimensions, speed) from the test reports, so it does not wait for G7.
- G7 is needed where a test has no per-test value: inertia, CG height, rear and side stiffness, brake capacity. G7 is also needed to carry results back to the class defaults.
- So "G7 before G9 scoring" applies only to those fields.
- Rear and side A and B come from the same NHTSA tests as the G9 cases, so the ledger must split them into calibration and validation tests.
- Specific items:
  - wire `inertia_yaw_kgm2` (Heydinger-derived) into the presets;
  - per-class brake capacity from the G7 note, replacing `mass·g·1.15` for heavy vehicles (fixes MFDD 8.4 m/s²);
  - write the G7 note's braking and μ rows into `library/data` with reading levels;
  - tyre load sensitivity and post-peak behaviour (the G32 findings). This one is a model change and belongs to G8 (decision D3c).

**Step 4. G8 models, in the order the bench baseline shows they matter.** Each needs a design spec first (design, then implementation).

1. **Finite-duration contact in the world (multi-fidelity).** When the predicted time of impact is below a threshold, switch the pair to a force-based contact with Campbell loading (F = w·(A + B·C), so stiffness rises with crush) and a separate unloading stiffness, at a sub-millisecond substep; switch back after separation. Validate on 2a and 2c. Biggest modelling choice: **D3a**.
2. **Front geometry** (bumper, BLE, WAD per variant). It feeds the ragdoll (per-vehicle silhouettes) and the future rider model, and it is needed before G6 can be mechanistic.
3. **Breakaway pole and barrier deflection.** Validate on MwRSF and NCHRP. Both are `planned` with draft equations; the barrier's single-spring k against distributed post models is **D3b**.
4. **Articulated multibody.** The largest item. It also serves G12 (freeway) and G26 (truck turning). Validation (ISO 14791 lateral stability) is weakly supported by public data.

**Step 5. G6 rider outcomes.** Design first.

- 5a, after step 2f: replace or annotate the `outcomeWeights` with MCCS (or MAIDS) frequencies by configuration, and the launch ranges with ESV throw data. Where nothing is found, mark the value `unavailable` with an explanation, which the G6 completion condition allows.
- 5b, optional, after the step 4 front-geometry model: a mechanistic rider (a ragdoll seated on the bike, contacting the car front). The choice between 5a and 5b is **D4**.

**Step 6. Rollover.** Lowest priority. Replace the scripted trips with physics-triggered trips (curb and soil trip, SSF), validated against NHTSA SSF and rollover-rating data. Only if G12 (freeway) needs it.

### 4.2a What C++-first means for each step

| Step | Change under C++-first | JS-only pieces to port or rewrite in C++ first |
|---|---|---|
| 1. G9 bench | The scoring harnesses can stay JS (Node drivers, catalog entries, `--result-json`). They must run with `JUNCTION_NATIVE_CORE` set, and the gate reads native results only | None for the harness itself. But under native mode today, a "native result" for crash Δv and crush still passes through JS orchestration (`world.js`, `damage.js`). The baseline should record which layer each number came from, so later ports can be checked against it |
| 2. Data | Unchanged; fetch scripts are tooling | None |
| 3. G7 values | Values stay in `library/`. Native receives them as inputs (the native core does not read the library; `library/README.md:40`) | The per-class brake capacity and load sensitivity live in JS (`vehicle.js:164`, load transfer). For brake capacity to be native-owned, the brake demand and load-transfer part of `VehicleBody.step` must move into a C++ step (wheel forces and body integration are already C++). Wiring the Heydinger inertia is a JS preset change only, with no port needed |
| 4.1 Finite-duration contact | Write the force-based contact, its sub-millisecond substep and the fidelity switch in C++ | The world step loop and time-of-impact scheduling (`world.js`), the sustained-energy ledger, and Campbell bookkeeping (`damage.js:applyImpactDamage`) are all JS. A compliant contact must be integrated inside the step loop and deposit crush as it goes, so a native `PhysicsWorld` step (loop, contact, damage) is a prerequisite. That is the largest port in this plan. `compliant-contact.js` is a JS wrapper around an existing C++ kernel and is superseded |
| 4.2 Front geometry | Silhouette data plus contact in C++ | The ragdoll is entirely JS (`ragdoll.js`, 503 lines). Front geometry is only useful with a pedestrian and rider solver, so the ragdoll needs a C++ rewrite, or front geometry ships first as data plus a C++ query that the JS ragdoll calls (a hybrid that the rule does not obviously allow). See D9 |
| 4.3 Pole and barrier | New C++ object types (breakaway joint, deflecting barrier) | Need the native world loop from 4.1, because they are bodies inside it. They are not written in JS, so nothing has to be ported |
| 4.4 Articulated | New C++ multibody (hitch constraint) | Needs the native vehicle step from step 3 and the native world loop from 4.1 |
| 5a G6 weights | Sourced frequencies; the code location question follows D8 | `rider.js` is JS and runs in the browser sandbox. A C++-first version needs D8 answered first |
| 5b Mechanistic rider | C++ rider body | Same as the ragdoll (4.2) |
| 6 Rollover | `rollover.cpp` already has the step; trip detection goes into C++ | Body setup and trips are JS (`rollover.js`, `corridor-median-intrusion.mjs`) and must move into C++ |
| Weather and friction (any change) | A C++ surface-state and friction module | All of `weather.js`. Needed only if friction modelling changes; passing μ in as an input works today |

The C++-first order adds two enabling ports in front of the model work:

- **P-a. Native world step**: the `world.js` loop, time-of-impact scheduling, resting and overlap correction, the ledger, and `damage.js` bookkeeping. This blocks 4.1, 4.3 and 4.4.
- **P-b. Native vehicle step**: brake and drive demand, load transfer and slip in `vehicle.js`. This blocks the step 3 brake work and 4.4.

Both are pure ports. The bench (step 1) is how to show the ports did not change any result: run the baseline before the port and the same runs after it on native.

### 4.2b What must reach the browser studio before a JS port exists

The browser sandbox runs `studio/sandbox/engine.js` in a Web Worker (`studio/js/sources/sandbox.js:51`, `sandbox-worker.js`). In the browser it gets the JS physics through `physics/traffic.js`, because `native-core.js` never loads the addon outside Node. Under C++-first, these would not reach the browser until a JS port exists:

1. **Sandbox crash physics.** `TrafficPhysics.impact`, Campbell damage, disabled and severity flags, and any G8 contact, stiffness or tyre change, plus the G7 brake-capacity change, which affects sandbox braking.
2. **Rider outcomes (G6).** `rider.js` runs live in the sandbox.
3. **Sandbox pedestrian strikes** (D6), if the ragdoll or a throw model replaces "stop and lie down".
4. **Weather and friction**, if changed; the sandbox reads `TrafficPhysics.friction`.

Not affected: corridor and research replays, the pedestrian ragdoll sidecar and the experiment runner. These are computed server-side in Node and streamed or replayed, so native results reach Studio as files.

**Decision D8 (how native results reach the browser): not decided here.** The options named in the brief are:

- a WASM build of `native/core` for the sandbox worker;
- the 4400 Studio server running the native sandbox step and streaming results.

The rule could also be scoped so that the sandbox stays JS-only for a while. Each option changes latency, offline use and build tooling.

**Decision D9.** Does C++-first also cover the pedestrian and rider solvers (`ragdoll.js`, `rider.js`), which have no C++ code today? Or may front-geometry data be consumed by the existing JS ragdoll until it is ported?

### 4.3 Design work and implementation work

| Item | Design | Implementation |
|---|---|---|
| G9 bench spec and ledger | Yes, the main design effort | Light: catalog entries, result JSON, a tolerance lock file |
| Wrapping existing validations | No | Yes |
| Data acquisition (2a–2f) | Ledger rows and partitions | Fetch scripts with sha256, as in `engine-field-nhtsa-rear` |
| G7 brake, inertia and μ values | Small (distribution form per class) | Yes, plus re-baselining affected goldens |
| Enabling ports P-a (native world step) and P-b (native vehicle step) | Small (packet layout, ownership boundary) | Yes, large; gated by bench equality before and after |
| G8 contact, front geometry, pole, barrier, articulated | Yes, one spec each | Yes, C++ only; the JS port comes later |
| G6 | Yes | Small for 5a, large for 5b |

### 4.4 Decisions the user needs to make

- **D1. Scope of the fitting halt.** Is physical calibration (crush and pulse stiffness, brake capacity, G6 weights) allowed now, or does it wait for S3 like the behaviour rules? Recommendation: allow it, because these are physics parameters with physical data, and the "distributions + ledger + holdout" rules still apply.
- **D2. Order.** Build the G9 bench and baseline *before* G8 models, reversing the catalog design's sub-project order 3 → 4? Recommendation: yes.
- **D3. Modelling choices with real trade-offs:**
  - **a. Pulse.**
    - Option (i): keep the impulse and post-process a half-sine pulse. Cheap; Δv is already right; trajectories are unchanged; no new physics.
    - Option (ii): a multi-fidelity compliant contact with Campbell loading in the world. Matches pulse and crush together, but adds small substeps, needs the P-a native world port first, and requires re-baselining every crash golden.
    - Option (iii): per-vehicle force–crush curves from load-cell barrier data. The most faithful, but needs per-variant data the library does not have.

    Also decide the crush target: residual crush or dynamic crush (dynamic is not measured in most tests).
  - **b. Barrier.** A single lateral spring (as drafted) or a distributed post-and-rail model. The single spring can match deflection but not working width and exit angle together.
  - **c. Tyres.** Add load sensitivity and a post-peak curve (Pacejka-like), which changes the G32 layer-1 baselines and every handling result; or keep the linear-plus-ellipse model and document its limits.
  - **d. Restitution.** One engine-wide e (0.15 or 0.2), or a per-pair distribution. Today the crush fit assumes 0.2 while the sandbox uses 0.15.
- **D4. G6 approach.** Literature-sourced outcome frequencies (5a), a mechanistic rider (5b), or both. 5b depends on front geometry and is several times the work.
- **D5. Licences and spending:**
  - buying MASH (about US$112), ISO 13232 parts (about CHF 181 each) and SAE papers (throw models);
  - registering for MAIDS (no redistribution);
  - requesting MCCS data from FHWA.

  Everything else in §3 is public domain or open access.
- **D6. Sandbox pedestrians.** Should the sandbox use the ragdoll (or a reduced throw model) for pedestrian strikes, or keep "stop and lie down"? This affects how car-to-pedestrian results from G9 carry over to the product.
- **D8. How native results reach the browser sandbox** (§4.2b): a WASM build, the 4400 server serving native results, or the sandbox staying JS for now.
- **D9. Scope of C++-first** for the JS-only ragdoll and rider solvers (§4.2b).
- **D7. Priority against G32.** G32 layer 1 overlaps the tyre and brake subsystem. Fold the G32 hand-overs into G7/G8 now, or wait for G32 phase A to merge?

---

## 5. Quick wins that need no user decision

1. **Correct the goal text** (`docs/realism-goals.md`, G8 and G9 rows). Doc only:
   - G9: list the existing assets (3 ESV, 3 VEHDB pulse cases, 12 NCAP crush tests, 1 braking study) and say "not in the runner";
   - G8: mention the isolated compliant prototype and its 102 against 882 kN/m result.
2. **Run the four physics check scripts (110 checks) in the test suite** through thin `node:test` wrappers, in native mode as the gate. Today they run only by hand, so regressions go unnoticed. No behaviour change. These checks are also the equality evidence for the P-a and P-b ports.
3. **Register the physics validations in `studio/catalog.mjs` with `--result-json`** (G2 format): crush calibration and fit, rear impact, the NHTSA pulse cases, braking and ragdoll-check. This is the first concrete piece of G9 and changes no results.
4. **Physics constants registry.** List every literal flagged in §1, with file:line and a [cited] or [假設] ("assumed") tag, as data only, in the same form as G27 Appendix B: rider weights, restitution and friction defaults, the 1.15·g brake, ABS 0.92, relaxation 0.45 m, roll share 0.55, b0 2.24 m/s, the disabled and severity thresholds, the wheel-crush thresholds and the ragdoll μ and joint limits.
5. **Start the G9 data ledger file.** Roles and partitions; mark 8551, 8552, CR01001 and CR01002 as spent holdouts; list the §3 sources with licence notes. Download nothing yet.
6. **Recompute the G7 statistic** ("76% of 785") from the current `DATA` and record the date, so later progress is measured against a fresh number.
7. **Document the known artefacts** in `docs/vehicle-deformation-validation.md`:
   - the pedestrian energy share uses the car stiffness table (`damage.js:51-56`);
   - the restitution convention differs between the crush fit (e = 0.2) and the sandbox (e = 0.15);
   - the Heydinger yaw inertia exists in the library but is not read.
