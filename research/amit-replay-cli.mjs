import { parseArgs } from "node:util";

import { measureAmitFiltering } from "./amit-filtering.mjs";
import { loadAmitReplay, measureAmitApproach } from "./amit-replay.mjs";
import { measureReplay } from "./replay-metrics.mjs";
import { ReplayWorld } from "./replay.mjs";
import { streamWorld } from "./world-stream.mjs";

const usage = "Usage: node research/amit-replay-cli.mjs <AMIT-SI file prefix> [--release ID] [--stream | --approach A --toward x,y [--exit CO] | --filtering-strip metres]";

function readDirection(value) {
  const components = value?.split(",").map(part => part.trim());
  if (components?.length !== 2 || components.some(part => part === "" || !Number.isFinite(Number(part)))) {
    throw new Error("Expected --toward x,y in image-local x-right/y-up coordinates");
  }
  return components.map(Number);
}

try {
  const { positionals, values, tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
    help: { type: "boolean" }, release: { type: "string" }, stream: { type: "boolean" },
    approach: { type: "string" }, toward: { type: "string" }, exit: { type: "string" }, "filtering-strip": { type: "string" },
  } });
  if (values.help && tokens.length === 1) console.log(usage);
  else {
    const options = tokens.filter(token => token.kind === "option").map(token => token.name);
    const hasApproach = values.approach !== undefined;
    const hasFilters = hasApproach || values.toward !== undefined || values.exit !== undefined;
    const strip = values["filtering-strip"] === undefined ? null : Number(values["filtering-strip"]);
    if (values.help || positionals.length !== 1 || new Set(options).size !== options.length ||
        (hasFilters && (values.stream || !hasApproach || values.toward === undefined)) ||
        (strip !== null && (hasFilters || values.stream || !Number.isFinite(strip) || strip <= 0))) throw new Error(usage);
    const direction = hasApproach ? readDirection(values.toward) : null;
    const scenario = await loadAmitReplay(positionals[0], { release: values.release });
    for (const item of scenario.diagnostics) console.error(JSON.stringify(item));
    if (values.stream) await streamWorld(new ReplayWorld(), scenario);
    else if (strip !== null) console.log(JSON.stringify(await measureAmitFiltering(scenario, strip), null, 2));
    else if (hasApproach) console.log(JSON.stringify(await measureAmitApproach(scenario, {
      approach: values.approach, exit: values.exit, inward_direction_xy: direction,
    }), null, 2));
    else console.log(JSON.stringify({ ...(await measureReplay(scenario)), source_profile: scenario.profile }, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
