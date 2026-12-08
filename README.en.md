# Junction traffic simulator

A research simulator for mixed traffic, built around Taiwanese road conditions: cars, motorcycles, pedestrians and
cyclists. A C++ core handles car following, signals, lane changes, merging and crash physics; a browser-based Studio is
used to build scenes, watch 3D replays and run experiments.

[Website and browser demo](https://shyandram.github.io/junction-traffic/) · [中文](README.md) · [Build instructions](BUILDING.en.md)

> This is research code. It is not calibrated to any real road, and its results should not be quoted as measurements.
> Rules with a literature source cite it in the documents; rules without one are marked as assumptions.

## What it does

- **Real maps**: enter coordinates or drag a box on the map to build an offline, rerunnable scene from OpenStreetMap.
- **Draw your own roads**: segments, junctions, signal timing, rounded corners, traffic demand, crashes and closures.
- **Mixed traffic**: motorcycles filtering and using two-stage turn boxes, pedestrians crossing and yielding, freeway
  merging and weaving.
- **Crashes and their effects**: vehicle-to-vehicle, vehicle-to-pedestrian and vehicle-to-rider physics, and how a
  disabled vehicle blocks traffic.
- **Lab**: sweep parameters and random seeds, with confidence intervals, charts and reproducible records.
- **SUMO comparison**: the same scene can be run in SUMO or co-simulated with it.

## Quick start

Needs Node.js 24 (see `.node-version`), CMake 3.18 or newer, a C++17 compiler and a WebGL 2 browser. There are no npm
dependencies.

```sh
node --version                                   # must be v24.x
cmake -S native/core -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j1
export JUNCTION_CORE_CLI="$PWD/build/junction_core_cli"
export JUNCTION_NATIVE_CORE="$PWD/build/junction_core.node"
node studio/server.mjs                           # open http://127.0.0.1:4400/
```

Windows, test commands and environment variables are in [BUILDING.en.md](BUILDING.en.md).

## Studio in the browser (website)

The [website](https://shyandram.github.io/junction-traffic/studio/) has a static Studio that needs no install. The
JavaScript sandbox runs live in the browser (the early engine, frozen, so its results differ from the C++ core), and 15
pre-recorded C++ core replays open in 3D with the timeline, camera modes and the crash mechanics charts. The recordings
cannot be re-run with other parameters; adjustable runs, the builder, the map box and experiments need Studio running
locally as above. An even earlier [simple demo](https://shyandram.github.io/junction-traffic/demo/) is kept on the site.

## Status and limits

- The public version is v0.7 (pedestrians, riders and crashes). v0.8 (large-area mesoscopic and macroscopic models,
  export to CARLA) is in development.
- Items marked `unavailable` in the reports had no readable free source. They count as neither pass nor fail.
- Known problems:
  - When two disabled vehicles sit in the centre of a junction and nothing removes them, the junction stays blocked (13
    of 36 long runs).
  - Three SUV pedestrian throw-distance rows are outside the literature band.
  - The build has not yet been checked on a clean machine.
- Reserved field data (AMIT, NGSIM-derived and holdout sets) is not in the public version; tests that need it skip.

## Repository map

| Path | Content |
| --- | --- |
| `native/core/` | C++ core: traffic, signals, lane change, merge, contact, crash physics, rider and body |
| `studio/` | local server, browser Studio, experiment lab |
| `physics/` | vehicle and body physics checks and the validation bench |
| `library/` | parameter library, each value with its status and source |
| `research/`, `port/`, `parity/`, `cosim/` | scenario runners, comparisons, the agent interface, the SUMO bridge |
| `docs/` | design, validation and research notes (mostly in Chinese) |

## Licence

- Code: Apache License 2.0, see `LICENSE` and `NOTICE`.
- Data keeps the licence of its source: OpenStreetMap extracts are © OpenStreetMap contributors under ODbL 1.0; Taiwan
  Freeway Bureau data is under the Open Government Data License 1.0.
- Third-party code: yyjson (MIT), in `native/core/third_party/yyjson/`.
