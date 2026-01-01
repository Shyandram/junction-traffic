import { parseArgs } from "node:util";

import { compareAmitSingleLaneFollowing } from "./amit-calibration.mjs";
import { readJson } from "./scene-input.mjs";

const usage = "Usage: node research/amit-following-cli.mjs <recording-prefix> [more-prefixes...] --movement A:C --upstream-gates FILE --speeds-mps CAR,MOTORCYCLE --profile-source ID [--leader-headway-s SECONDS] [--adaptive-entry-audit] [--release ID]";

try {
  const { positionals, values, tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
    help: { type: "boolean" }, movement: { type: "string" }, "upstream-gates": { type: "string" },
    "speeds-mps": { type: "string" }, "profile-source": { type: "string" }, release: { type: "string" },
    "leader-headway-s": { type: "string" }, "adaptive-entry-audit": { type: "boolean" },
  } });
  if (values.help && tokens.length === 1) console.log(usage);
  else {
    const options = tokens.filter(token => token.kind === "option").map(token => token.name);
    const movement = /^([ABCD]):([ABCD])$/.exec(values.movement ?? "");
    const speedTokens = values["speeds-mps"]?.split(",");
    const headway = values["leader-headway-s"];
    if (values.help || !positionals.length || !movement || !values["upstream-gates"] || !values["profile-source"] ||
        speedTokens?.length !== 2 || speedTokens.some(token => !token.trim()) || new Set(options).size !== options.length) throw new Error(usage);
    const [car, motorcycle] = speedTokens.map(Number);
    const report = await compareAmitSingleLaneFollowing(positionals, { release: values.release,
      movement: { approach: movement[1], exit: movement[2] }, speeds: { car, motorcycle }, profileSource: values["profile-source"],
      adaptiveEntryAudit: values["adaptive-entry-audit"] === true,
      upstreamGates: await readJson(values["upstream-gates"]), ...(headway !== undefined && { leaderHeadwayS: Number(headway) }) });
    console.log(JSON.stringify(report, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
