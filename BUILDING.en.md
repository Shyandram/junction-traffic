# Building and running Junction

All paths are relative to the repository root.

## Requirements

| Tool | Version | Used for |
| --- | --- | --- |
| Node.js | 24.x (`.node-version`) | Studio server, scenario runners, tests |
| CMake | 3.18 or newer | native core |
| C and C++ compiler | C++17 (GCC, Clang or MSVC) | native core |
| A WebGL 2 browser | current | 3D Studio |
| SUMO | optional | co-simulation and comparisons only |

The addon does not need Node development headers: `native/core/node_binding.cpp` declares the few N-API entry points it
uses itself. No package manager step is needed for the Node scripts; the repository has no npm dependencies.

Check the Node version before running anything. A different major version rounds some floating-point results
differently and changes pinned outputs:

```sh
node --version        # v24.x
```

## Native core

```sh
cmake -S native/core -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j1
```

`-j1` keeps the build to one core. The build is slow and heavy on a small machine; raise it if you have room.

Outputs in `build/`:

- `junction_core_cli`: the command-line core used by the corridor and freeway runners.
- `junction_core.node`: the Node addon (N-API) used by the in-process worlds.

The compile flags (`-fno-fast-math -ffp-contract=off`, `/fp:strict` on MSVC) keep floating-point results reproducible. Do
not add fast-math options.

Tell the scripts where the binaries are:

```sh
export JUNCTION_CORE_CLI="$PWD/build/junction_core_cli"
export JUNCTION_NATIVE_CORE="$PWD/build/junction_core.node"
```

`JUNCTION_CORE_CLI` is read by the corridor runners, the Studio lab and the native tests. `JUNCTION_NATIVE_CORE` makes
the corridor CLI, Studio and `PhysicsWorld` load the addon; when it is set, a load error is reported instead of falling
back to JavaScript.

## Studio server

```sh
node studio/server.mjs                 # default port 4400, loopback only
node studio/server.mjs --port 4500     # another port
```

Open `http://127.0.0.1:4400/`. Use this server to run adjustable scenarios and experiments.

## Static preview

With Node 24, build a browser-only preview in a new directory. The default build includes the JavaScript sandbox, the how-to clips and the approved public assets. It omits pre-recorded runs. Python 3 can serve the result over loopback.

```sh
node scripts/build-pages.mjs --out build/static
python3 -m http.server 4500 --bind 127.0.0.1 --directory build/static
```

Open `http://127.0.0.1:4500/studio/`. The sandbox uses the early JavaScript engine. Replays and native runs have different requirements.

## Tests

Run targeted tests for the components you use. The browser checks need headless Chromium. Set `CHROME` to its executable path if it is outside the Playwright cache.

For the default preview, run `node scripts/pages-site-smoke.mjs --site build/static --sandbox-only` with Python 3 and Chromium installed. This checks the landing page, JavaScript sandbox and example map on loopback. It requires a build without a recording index. Omit `--sandbox-only` to also check both recordings on a build that includes them.

```sh
# native core tests: skipped when JUNCTION_CORE_CLI is unset
node --test research/corridor-native-interaction.test.mjs

# JavaScript tests sit next to the code they test
node --test studio/js/ui/map-core.test.mjs
node --test physics/*.test.mjs

# Vehicle geometry, then actual WebGL frames in a browser
node --test studio/js/render/fleet.test.mjs
node --test --test-concurrency=1 studio/js/render/sensor-camera.render.test.mjs studio/js/render/night-lamps.render.test.mjs
```

Tests that read data under `research/fixtures/` skip when the data is not present in this snapshot.

## Optional environment variables

| Variable | Meaning |
| --- | --- |
| `JUNCTION_CORE_CLI` | path of `junction_core_cli` |
| `JUNCTION_NATIVE_CORE` | path of `junction_core.node` |
| `JUNCTION_PYTHON` | Python interpreter with numpy and gymnasium, for the Python client measurements in `port/measure/` and the fit in `parity/fit/` |
| `JUNCTION_THERMAL_RUN` | wrapper that guards long runs by temperature (`research/v05/*.sh`); defaults to `thermal-run` on `PATH` |
| `JUNCTION_EXPERIMENTS_DIR` | absolute path of the Studio experiments folder |

## Scope of the checks

The [vehicle notes](docs/studio/fleet.md) cover dimensions, display assumptions and reproducible camera checks. The public snapshot can run the [nine synthetic Python examples](port/python/examples/public_exam.py) without a package install. Use Python 3.10 or newer and Node 24. These checks do not cover a fresh operating system or all supported compilers.
