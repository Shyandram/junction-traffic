# Junction traffic simulator

A research simulator for mixed traffic, built around Taiwanese road conditions: cars, motorcycles, pedestrians and
cyclists. A C++ core handles car following, signals, lane changes, merging and crash physics; a browser-based Studio is
used to build scenes, watch 3D replays and run experiments.

[Website and browser demo](https://shyandram.github.io/junction-traffic/en.html) · [中文](README.md) · [Build instructions](BUILDING.en.md)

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

## Synthetic driving examples

Run from the repository root with Python 3.10+ and Node 24. This example uses the Python standard library and a 10 m/s speed cap. The simulator handles following and stopping. Omit the scenario option to run all nine examples. Each prints the seed, scenario hash, step count and end reason. These are development cases, separate from the full evaluation.

```sh
python3 port/python/examples/public_exam.py --list
python3 port/python/examples/public_exam.py --scenario weather/crosswalk-fog
python3 port/python/examples/public_exam.py --seed 1
```

[Python API](port/README.md) · [Asset credits](studio/assets/meshes/CREDITS.md) · [Street](studio/assets/street/CREDITS.md) · [Textures](studio/assets/textures/CREDITS.md)

## Traffic and driving benchmarks

| Question | Entry point | What to compare |
| --- | --- | --- |
| How do vehicles follow, choose lanes and merge? | [Following](research/traffic-following-benchmark.mjs) · [Lane choice](research/traffic-lane-choice-benchmark.mjs) · [Merge gaps](research/traffic-merge-gap-benchmark.mjs) | Fix demand and seed, then vary one setting. Record units and observation windows for gaps, travel time or throughput. |
| Does the driving client work? | [Nine synthetic examples](port/README.md) | Check control inputs and termination reasons. Reaching the goal alone says little about lane keeping. |
| How do two planners differ? | [Comparison tools](port/benchmark/README.md) | Pair runs with matching versions, scenarios, seeds and metrics. Report failures and timeouts separately. |

**Suite compatibility** — The historical v0.5 test manifest includes `freeway/exit-queued`, which needs Ankeng field data omitted from this package. Keep the nine examples separate from historical scores and rankings. A complete public benchmark is still pending.

[Benchmark guide on the website](https://shyandram.github.io/junction-traffic/en.html#benchmarks) · [Example runner](port/python/examples/public_exam.py)

## Studio in the browser (website)

The [website](https://shyandram.github.io/junction-traffic/studio/) has a static Studio that needs no install. The
JavaScript sandbox runs live in the browser (the early engine, frozen, so its results differ from the C++ core), and 15
C++ replays recorded with v0.11 open in 3D with the timeline, camera modes and the crash mechanics charts. The recordings
cannot be re-run with other parameters; adjustable runs, the builder, the map box and experiments need Studio running
locally as above. An even earlier [simple demo](https://shyandram.github.io/junction-traffic/demo/) is kept on the site.

## Status and limits

- Since v0.11, Studio lets you select a map region directly from a search result and restore the previous selection.
  The catalogue includes 12 road networks and two Taichung pins. Pedestrian models, street objects and surface textures are included.
- Studio selects an original vehicle body by class, region and length. Sedans, SUVs, buses, lorries and two-wheelers can share the road with local emergency vehicles. The mix is a display setting. See [models, dimensions and checks](docs/studio/fleet.md) (in Chinese).
- The public build uses the built-in collision shapes. Third-party vehicle meshes and measured profiles are excluded, so crash details can differ from the development build. The roof of a box lorry can be 2.40 m above the profile used for pedestrian contact.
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
- The UK Department for Transport's 2025 traffic data is available under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
  Outside Great Britain, Junction uses British weekday time shares as estimates.
  See [NOTICE](NOTICE) for road class estimates and how Taipei and Tokyo signal timings were processed.
- [Pedestrians](studio/assets/meshes/CREDITS.md) are adapted from Microsoft Rocketbox (MIT).
  [Street objects](studio/assets/street/CREDITS.md) and [textures](studio/assets/textures/CREDITS.md) have separate credits.
- Third-party code includes [yyjson](native/core/third_party/yyjson/LICENSE) (MIT) and V8 math functions.
  See the [V8 licence](native/map/third_party/v8/LICENSE.v8) and [fdlibm notice](native/map/third_party/v8/LICENSE.fdlibm).
