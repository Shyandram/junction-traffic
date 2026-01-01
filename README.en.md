# Junction traffic simulator

Junction is a research simulator for mixed traffic: cars, motorcycles, pedestrians and cyclists on signalised and
unsignalised junctions, corridors and freeways, with a vehicle and rider physics layer for crashes. The behaviour rules
(car following, signals, lane change, merge, collision) live in a C++ core. Node.js scripts, a local web server and a 3D
Studio sit on top of it as the interface.

The project was developed in Traditional Chinese. Most design documents under `docs/` are in Chinese; this README and
`BUILDING.en.md` are the English entry points.

## Status

- Research code. Nothing here is a calibrated or validated model of any real road, and no result should be quoted as one.
  Where a rule has a literature source it is cited in the documents; where it does not, it is marked as an assumption.
- Rows that could not be checked because a free source was not readable are marked `unavailable` in the reports. They are
  neither passes nor failures.
- Development stops at version 0.7 (pedestrians, riders and collisions). Open items and what was deferred are listed in
  `docs/superpowers/research/` (the `deferred` and `final-gate` documents of v0.7, when present in this snapshot).
- Completion of the version 0.7 goals is partial, and stated that way on purpose:
  - Pedestrian crowd and driver yielding (G16): partial. A 2D crowd model and a deterministic gap-acceptance rule exist,
    both off by default. No pedestrian trajectory data validates them. The 2026-11-24 junction lock-up was not
    reproduced on the C++ core.
  - Crash validation bench (G9): partial. 8 rows pass, 3 fail (the SUV pedestrian throw-distance rows, outside the band)
    and 8 are `unavailable`. The motorcycle rows are scenario cells with structural checks, not validation. Guardrail and
    pole rows are `unavailable`.
  - Detailed crash modelling (G8): deferred. Nothing was added.
  - Rider fall-outcome weights (G6): provenance only. No free source was found for any weight, and none was changed.

## Licence

- Source code: Apache License 2.0, see `LICENSE` and `NOTICE`.
- Data files keep the licence of their source and are not relicensed. OpenStreetMap extracts are
  (c) OpenStreetMap contributors under ODbL 1.0. Taiwan Freeway Bureau detector data is under the Open Government Data
  License 1.0. See `NOTICE`.
- Third-party code: yyjson (MIT), in `native/core/third_party/yyjson/`, with its own `LICENSE`.

## What this snapshot leaves out

- **No static or offline web page.** The browser Studio needs the local server below. The JavaScript sandbox is frozen
  and kept only for reference.
- **Reserved field data.** Holdout data sets and the files derived from NGSIM and AMIT-SI are not part of this snapshot.
  Tests that need data under `research/fixtures/` skip when the directory or file is missing. Only small synthetic and
  OpenStreetMap-derived fixtures are included.
- Internal planning notes, status boards and agent instructions.

## Run it

Requirements: Node.js 24 (see `.node-version`). The 3D view needs a browser with WebGL 2.

```sh
node studio/server.mjs            # http://127.0.0.1:4400/   (--port <n> picks another port)
```

The server listens on the loopback address only. It serves Studio, starts the core entry points listed in
`studio/catalog.mjs`, and keeps run logs in `studio/runs/`.

Most core cases need the native core. Build it first (`BUILDING.en.md`), then point the server at it:

```sh
export JUNCTION_CORE_CLI="$PWD/build/junction_core_cli"      # command-line core
export JUNCTION_NATIVE_CORE="$PWD/build/junction_core.node"  # Node addon
node studio/server.mjs
```

## Build the native core

```sh
cmake -S native/core -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j1
```

This produces `build/junction_core_cli` and `build/junction_core.node`. Details, toolchain and test commands are in
`BUILDING.en.md`. The build steps follow `native/core/CMakeLists.txt` but have not been run on a clean machine from this
snapshot.

## Repository map

| Path | Content |
| --- | --- |
| `native/core/` | C++ core: traffic, signals, lane change, merge, contact, crash physics, rider and ragdoll |
| `studio/` | local server, browser Studio, session and experiment lab |
| `physics/` | vehicle and body physics checks and the validation bench |
| `library/` | parameter library with the status and source of each value |
| `research/`, `parity/`, `port/`, `cosim/` | scenario runners, comparisons, the agent-port interface and the SUMO bridge |
| `docs/` | design, validation and research notes (mostly Chinese) |

## Known limits

- The C++ core is the reference for behaviour; the JavaScript engine is frozen and is not kept in step.
- The suites are large. The native test files are named `research/corridor-native-*.test.mjs`; they skip when
  `JUNCTION_CORE_CLI` is not set.
- A clean-room build of this snapshot has not been verified yet.
- `node physics/bench/run.mjs --key-cases` exits with 1 on purpose while the three SUV throw-distance rows are out of
  band. They are reported as failures, not hidden.
- A known multi-vehicle lock-up remains: after a vehicle overruns a conflict or a red signal and two vehicles are
  disabled in the junction centre, nothing removes the wrecks and the junction stays blocked (13 of 36 long runs).
- Gap acceptance for pedestrians has no effect on the all-signalised sandbox junction; it only acts on crossings
  without a signal. Save and restore of a sandbox session works only within one server process.
- At the time of writing, several tests pin hashes of generated packages. After the multi-lane default `touch_separation` was added to the
  sandbox exporter, four of those pins (multi-lane packages only) have to be refreshed; see the v0.7 `final-gate`
  document.
