// The junction-av-v1 protocol in one process: the message dispatcher (port/messages.mjs) with every scenario it can be asked for.
// port/server.mjs uses the two parts by themselves, so that a drive at a real place loads no scenario and none of their field data.
import { initialState as startState, placeEpisode } from "./messages.mjs";
import { scenarioEpisode } from "./scenario-episode.mjs";

export * from "./messages.mjs";
export const initialState = ({ createEpisode = options => (options.place === undefined ? scenarioEpisode : placeEpisode)(options), ...rest }) =>
  startState({ createEpisode, ...rest });
