// junction-bench v1 suite (G32 v0.3 Task 10a; plan docs/superpowers/plans/2026-12-07-v03-av-interaction-cpp.md). The ten v0 templates
// unchanged plus the 25 matrix templates (Task 9a: the 18 "A" cells, interaction switch off; Task 9b: the 7 "B" cells, lateral-only except N2), versioned 1.0.0. The
// v0 module (../index.mjs, version 0.1.0) is not touched; this module only composes it. The matrix cells are C++-only
// (`backends: ["cpp"]`): the v1 bench runs every template on the C++ backend.
import { TEMPLATES as V0_TEMPLATES, SPLITS, splitsSha256 } from "../index.mjs";
import { createHash } from "node:crypto";

import { canonicalJson } from "../../../studio/lab/provenance.mjs";
import { buildFromTemplate } from "../template.mjs";
import { INTERACTION_GROUPS, buildCell, interactionBlock } from "./matrix.mjs";
import { template as e1 } from "./scenarios/e1-ego-cut-in.mjs";
import { template as e2 } from "./scenarios/e2-ego-nudge.mjs";
import { template as e3 } from "./scenarios/e3-ego-hard-brake.mjs";
import { template as e4 } from "./scenarios/e4-ego-stall.mjs";
import { template as e5 } from "./scenarios/e5-ego-crash.mjs";
import { template as e6 } from "./scenarios/e6-ego-debris.mjs";
import { template as l1 } from "./scenarios/l1-lead-cut-out.mjs";
import { template as l2 } from "./scenarios/l2-lead-nudge.mjs";
import { template as l3 } from "./scenarios/l3-lead-hard-brake.mjs";
import { template as l4 } from "./scenarios/l4-lead-stall.mjs";
import { template as l5 } from "./scenarios/l5-lead-struck.mjs";
import { template as l6 } from "./scenarios/l6-lead-debris.mjs";
import { template as n2 } from "./scenarios/n2-oncoming-nudge.mjs";
import { template as n5 } from "./scenarios/n5-head-on.mjs";
import { template as p5 } from "./scenarios/p5-pedestrian-unavoidable.mjs";
import { template as p7 } from "./scenarios/p7-pedestrian-enters.mjs";
import { template as r2 } from "./scenarios/r2-rear-nudge.mjs";
import { template as r4 } from "./scenarios/r4-rear-stall.mjs";
import { template as r5 } from "./scenarios/r5-rear-ended.mjs";
import { template as s1 } from "./scenarios/s1-side-cut-in.mjs";
import { template as s2 } from "./scenarios/s2-side-nudge.mjs";
import { template as s3 } from "./scenarios/s3-side-hard-brake.mjs";
import { template as s4 } from "./scenarios/s4-side-stall.mjs";
import { template as s5 } from "./scenarios/s5-side-struck.mjs";
import { template as s6 } from "./scenarios/s6-side-debris.mjs";

export { SPLITS, splitsSha256 };
export const SUITE_VERSION = "1.0.0";
// The interaction switch state the suite runs against by default (plan section 4): absent, so the OFF group. The matrix cells also
// build an ON group (`buildScenario(id, seed, { interaction: "on" })`, Task 9c); a v0 template runs ON with the same block and no cell check.
export const INTERACTION_SWITCH = "off";
export { INTERACTION_GROUPS };

// Matrix cells in the plan's table order (rows ego, lead, side, rear, oncoming, pedestrian; columns cut, nudge, brake, stall, crash, debris).
export const MATRIX_TEMPLATES = Object.freeze([e1, e2, e3, e4, e5, e6, l1, l2, l3, l4, l5, l6, s1, s2, s3, s4, s5, s6, r2, r4, r5, n2, n5, p5, p7]);
export const TEMPLATES = new Map([...V0_TEMPLATES.values(), ...MATRIX_TEMPLATES].map(template => [template.id, template]));
export const isMatrixCell = id => MATRIX_TEMPLATES.some(template => template.id === id);

export function listScenarios() {
  return [...TEMPLATES.values()].map(({ id, family, title, sources, cell = null }) => ({ id, family, title, sources: [...sources], cell }));
}

export function buildScenario(id, seed, { interaction = "off" } = {}) {
  const template = TEMPLATES.get(id);
  if (!template) throw new Error(`Unknown v1 scenario: ${id}`);
  if (!INTERACTION_GROUPS.includes(interaction)) throw new Error(`Unknown interaction group: ${interaction}`);
  if (!template.fixedSeed) {
    const build = buildFromTemplate(template, seed);
    if (interaction === "off") return build;
    // A v0 template has no hand-written ON fixture: the same demand-driven scenario runs with the full interaction block (lateral off, nothing
    // sends a lateral command; the master seed is the trait seed), so the sweep shows what the switch does to ordinary traffic.
    const block = interactionBlock({ id, roles: {}, on: { flags: { lateral: false } } }, seed);
    build.scenario.manifest.closed_loop.interaction = block;
    build.interaction = "on";
    build.interactionBlock = structuredClone(block);
    build.scenarioSha256 = createHash("sha256").update(canonicalJson({ scenario: build.scenario, schedule: [...build.schedule] })).digest("hex");
    return build;
  }
  return buildCell(template, seed, { interaction });
}
