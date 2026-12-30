# v0.12 public demo · Visitor plan

The first screen should let a visitor answer one question. How many vehicles pass the signals when one direction gets a longer green?

| Visitor | First action | What to inspect next |
| --- | --- | --- |
| Curious visitor | Watch the intersection and pause or scrub it. | Identify a stopped queue, scooters and pedestrians. |
| Traffic engineer | Change the north–south green and run the C++ model. | Compare signal crossings and stopped vehicles against the previous run. Hold demand and the vehicle mix fixed when studying timing. |
| Developer or researcher | Open a run in Studio or inspect a recorded example. | Check the seed, time window, measurement definitions, benchmark scripts and build instructions. |

## Page order

1. Lead with the running intersection. Keep the model version and the difference between a recorded baseline and a fresh browser run visible. On phones, show the view before the controls.
2. Put the signal split first. Offer demand and motorcycle share as secondary controls. Keep a single fixed seed and a fixed cycle length. Run only on request. Keep the last successful result visible during loading or failure.
3. Show the previous and current runs together. Explain the units and limits. A single synthetic run cannot establish which design is best on a real road.
4. Link directly to three distinct Studio scenarios. Keep the rest of the replay library in Studio. Provide an English interface with a Traditional Chinese guide and site.
5. End with reproducible benchmarks, research limits and local setup. Preserve incoming links to the previous demo and installation sections.

## Retirement and verification

Retire the standalone JavaScript demo, the old tutorial clips and the CARLA export checks from Pages. Preserve the underlying research files. Keep the sandbox separate in Studio for workflows outside the browser C++ example.

Before publishing, compare browser and native results for the same inputs, test changing one parameter and resetting, check mobile controls and keyboard operation, and verify that a missing WebAssembly runtime still leaves a usable baseline and Studio links.

## Reproduce the published demo

Use the public repository, Node.js 24, the native CLI from the build guide and Emscripten 4.0.15. The worker starts a fresh copy of the CLI for each run. The inputs contain 36 combinations of four signal splits, three demand levels and three motorcycle shares. Only the initial 22 / 18 second recording is precomputed. The controls select model inputs. They do not compile visitor code.

The compiler option for narrowing preserves v0.12's existing boolean-to-double conversions in the world model. Review those aggregate initializers before updating the engine.

```sh
export W="$(mktemp -d)"
export EMSCRIPTEN_ROOT="$(dirname "$(realpath "$(command -v emcc)")")"
export JUNCTION_CORE_CLI="$PWD/build/junction_core_cli"
emcmake cmake -S native/core -B "$W/build" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CXX_FLAGS="-fexceptions" \
  -DCMAKE_CXX_FLAGS_RELEASE="-Wno-error=c++11-narrowing -O2 -DNDEBUG" \
  -DCMAKE_EXE_LINKER_FLAGS="-sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=worker -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=536870912 -sSTACK_SIZE=4194304 -sEXPORTED_RUNTIME_METHODS=FS,callMain -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 -fexceptions"
cmake --build "$W/build" --target junction_core_cli -j1
VERIFY_ALL=1 node scripts/build-web-core.mjs "$W/build" "$W/core" > "$W/native.log"
node scripts/build-pages.mjs --out "$W/site" --web-core "$W/core" --generate-replays
node --test scripts/build-pages.test.mjs
NATIVE_RESULTS="$W/native.log" node scripts/pages-site-smoke.mjs --site "$W/site" --shots "$W/shots"
```

Publish only the generated site folder. Serve it over HTTPS with JavaScript module and WebAssembly MIME types. The Studio links require the recording library. For an existing library, use `--replays <directory>` in place of `--generate-replays`.
