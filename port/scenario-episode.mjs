// The episode of a reset that names a scenario of a suite. Loading this loads every scenario, and the field data some are made from.
import { Episode } from "./episode.mjs";
import { HybridEpisode } from "./hybrid-episode.mjs";
import { LongEpisode } from "./long/long-episode.mjs";
import { nativeCliPath } from "./native-backend.mjs";
import { isLongScenario } from "./suite/long-corridor.mjs";
import { isLongFreeway } from "./suite/long-freeway/index.mjs";

export function scenarioEpisode(options) {
  if (isLongFreeway(options.scenarioId)) return new LongEpisode(options); // v0.5 Task 6: 1.2.0 long-distance freeway, C++ only
  if (!isLongScenario(options.scenarioId)) return new Episode(options);
  if (nativeCliPath(options) !== null) throw new Error("The C++ backend does not serve the hybrid long scenarios");
  return new HybridEpisode(options);
}
