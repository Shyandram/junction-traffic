# Junction · Mixed traffic simulator

**English** · [繁體中文](README.zh-TW.md)　|　[Open Studio](https://shyandram.github.io/junction-traffic/studio/) · [Project website](https://shyandram.github.io/junction-traffic/) · [Build guide](BUILDING.en.md)

Junction simulates how cars, scooters, buses, cyclists and pedestrians share a road. Designed around Taiwanese traffic, it combines a C++ simulation engine with a browser-based editor and 3D replay viewer.

![Scooters alongside a queue of cars, buses and a truck in Junction Studio](docs/open-source/site/img/r7-TW-day.webp)

*v0.12 Studio · A staged street scene using the Taiwan vehicle set. The queue is fixed for visual comparison.*

## What can you study?

| Question | Try it in Studio |
| --- | --- |
| How does signal timing affect a queue? | Draw an intersection or import OpenStreetMap roads. Keep demand fixed, change one phase and compare travel times. |
| Where do road users interact? | Watch scooters filter through a queue or make two-stage turns. Inspect pedestrian crossings, lane changes and freeway merges. |
| What happens after a crash? | Step through a collision, inspect the motion of a rider or pedestrian and follow the queue behind a disabled vehicle. |
| Does a change hold across runs? | Sweep parameters and random seeds in Lab. Compare confidence intervals or run the same scene in SUMO. |

## Choose a starting point

- **[Try the v0.12 intersection](https://shyandram.github.io/junction-traffic/#demo)** · Run C++ in your browser. Change signal timing, demand or motorcycle share and compare two runs.
- **[Explore in your browser](https://shyandram.github.io/junction-traffic/studio/)** · Open a 3D replay and scrub the timeline. The English web interface includes 15 recordings from the v0.12 C++ core. The live sandbox uses an older JavaScript engine.
- **[Run Studio locally](#local-studio)** · Edit roads, change demand and run the v0.12 C++ core.
- **[Try Python](#python-examples)** · Run nine synthetic driving scenarios using the default JavaScript backend.

## Local Studio

Use Node.js 24, CMake 3.18+, a C++17 compiler and a browser with WebGL 2. No npm packages are required. Run these commands in a Unix shell.

```sh
git clone https://github.com/Shyandram/junction-traffic.git
cd junction-traffic
node --version                                   # must be v24.x
cmake -S native/core -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j1
export JUNCTION_CORE_CLI="$PWD/build/junction_core_cli"
export JUNCTION_NATIVE_CORE="$PWD/build/junction_core.node"
node studio/server.mjs                           # open http://127.0.0.1:4400/
```

Windows, test commands and environment variables are in [BUILDING.en.md](BUILDING.en.md).

## Python examples

From the repository root, use Python 3.10+ and Node.js 24. List the scenarios, run a foggy crossing, then run all nine with the same seed. The client uses the Python standard library and caps speed at 10 m/s. Junction handles following and stopping.

```sh
python3 port/python/examples/public_exam.py --list
python3 port/python/examples/public_exam.py --scenario weather/crosswalk-fog --seed 1
python3 port/python/examples/public_exam.py --seed 1
```

Record the seed, scenario hash, step count and end reason for each run. See the [Python guide](port/README.md).

## Traffic and driving benchmarks

| Question | Entry point | What to compare |
| --- | --- | --- |
| How do vehicles follow, choose lanes and merge? | [Following](research/traffic-following-benchmark.mjs) · [Lane choice](research/traffic-lane-choice-benchmark.mjs) · [Merge gaps](research/traffic-merge-gap-benchmark.mjs) | Fix demand and seed, then vary one setting. Record units and observation windows for gaps, travel time or throughput. |
| Does the driving client work? | [Nine synthetic examples](port/README.md) | Check control inputs and termination reasons. Reaching the goal alone says little about lane keeping. |
| How do two planners differ? | [Comparison tools](port/benchmark/README.md) | Pair runs with matching versions, scenarios, seeds and metrics. Report failures and timeouts separately. |

**Suite compatibility** — The historical v0.5 test manifest includes `freeway/exit-queued`, which needs Ankeng field data omitted from this package. Keep the nine examples separate from historical scores and rankings. A complete public benchmark is still pending.

[Benchmark guide on the website](https://shyandram.github.io/junction-traffic/#benchmarks) · [Example runner](port/python/examples/public_exam.py)

## v0.12 coverage and limits

Studio includes 12 road networks and two Taichung map pins. Select a region from search or restore your previous selection. Traffic demand uses available statistics or road-class estimates.

The [vehicle catalogue](docs/studio/fleet.md) covers **38 vehicle shapes** across 63 model definitions, including regional versions and rider configurations. The display mix is a visual setting. The [CARLA bridge](port/carla/README.md) plays exported poses offline with CARLA models.

**Research use.** No road has been calibrated against field measurements. Treat results as simulation outputs. The model documentation identifies sources and assumptions.

- The public build uses the built-in collision shapes. Third-party vehicle meshes and measured profiles are excluded, so crash details can differ from the development build. The roof of a box lorry can be 2.40 m above the profile used for pedestrian contact.
- Items marked `unavailable` in the reports had no readable free source. They count as neither pass nor fail.
- Known problems:
  - When two disabled vehicles sit in the centre of a junction and nothing removes them, the junction stays blocked (13
    of 36 long runs).
  - Three SUV pedestrian throw-distance rows are outside the literature band.
  - The build has not yet been checked on a clean machine.
- Reserved field data (AMIT, NGSIM-derived and holdout sets) is not in the public version; tests that need it skip.

## Repository map

[SUMO comparison](docs/sumo-cosim-and-native-core.md) · [Map selection](docs/map-site-generation.md) · [OpenDRIVE and Lanelet2](docs/map-import.md) · [Incidents](docs/disabled-vehicle-feed.md) · [Traffic research](docs/traffic-literature.md)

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
