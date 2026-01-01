// G12 F1 Task 3. Explicit synthetic recorder, independent of the F0 CLI.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { CorridorWorld } from './corridor-world.mjs';
import { assembleInterchange, interchangeScenario } from './freeway-interchange.mjs';

const round = (value) => Math.round(value * 1e6) / 1e6;
const CLOSED_LOOP = { following: 'leader-braking-v1', leader_headway_s: 1 }; // F0 equivalence explicit tau, see G12 spec §7.3

export function runInterchange(interchange, options) {
  const scenario = interchangeScenario(interchange, options);
  const world = new CorridorWorld();
  world.reset(scenario);
  const frames = [];
  let frame;
  do {
    frame = world.step();
    frames.push({
      tick: frame.observation.tick,
      agents: frame.observation.agents.map((agent) => ({
        id: agent.id, lane_id: agent.lane_id ?? null,
        position_m: agent.position_m.map(round), speed_mps: round(Math.hypot(...agent.velocity_mps))
      })),
      events: frame.events
    });
  } while (!frame.done);
  const json = `${JSON.stringify({ scenario_id: scenario.manifest.scenario_id, frames })}\n`;
  return { json, sha256: createHash('sha256').update(json).digest('hex') };
}

async function main() {
  const { values } = parseArgs({
    options: { type: { type: 'string' }, seed: { type: 'string' }, 'duration-s': { type: 'string' },
      out: { type: 'string' }, help: { type: 'boolean' } }
  });
  const usage = 'node research/freeway-interchange-cli.mjs --type <type> --seed <n> --duration-s <s> --out <dir>';
  if (values.help) {
    console.log(usage);
    return;
  }
  const seed = Number(values.seed);
  const duration = Number(values['duration-s']);
  if (!/^[a-z][a-z0-9_]*$/.test(values.type ?? '') || !Number.isSafeInteger(seed) || seed < 0 ||
    !(Number.isFinite(duration) && duration > 0) || !values.out) throw new Error(usage);

  const source = new URL('./freeway-interchange-templates.mjs', import.meta.url);
  let templates;
  try {
    templates = await import(source);
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && error.url === source.href) {
      throw new Error(`interchange type ${values.type} is not built yet`);
    }
    throw error;
  }
  const { params, rules, demand } = templates.loadInterchangeFixture(values.type);
  const spec = templates.buildInterchangeSpec(values.type, { ...params, rules });
  const built = assembleInterchange(spec);
  const { json, sha256 } = runInterchange(built, {
    demand: { ...demand, duration_s: Math.min(duration, demand.duration_s) },
    duration_ticks: Math.ceil(duration * 10), seed, closed_loop: CLOSED_LOOP
  });
  mkdirSync(values.out, { recursive: true });
  writeFileSync(join(values.out, 'run.json'), json);
  writeFileSync(join(values.out, 'run.json.sha256'), `${sha256}  run.json\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
