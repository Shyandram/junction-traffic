// Public API of the G27 behaviour library (phase 1a, plus the phase 1b engine streams). Engines import it through this file only.
// Not exported on purpose: streamUniform (a raw uniform), realise (use drawValue) and any Bernoulli. The one raw uniform
// exported is engineUniform, which accepts engine.<engine>.* purposes only (plan R3).
export const BEHAVIOUR_LIBRARY = "g27-phase1b";

export { PURPOSES, buildPurposes } from "./purposes.js";
export { EVENT_KINDS, createStream } from "./streams.js";
export { normalCdf, ppnd16 } from "./normal.js";
export { FAMILIES } from "./families.js";
export { DIMENSIONS, DYNAMIC_FEATURES, QUANTITIES, SITUATIONS, dimensionsOf } from "./quantities.js";
export { GROUPS, LEVELS, groupOf } from "./pooling.js";
export { compileParameterSet } from "./parameter-set.js";
export { V0_PARAMETER_SET } from "./v0.js";
export { NAMED_CONSTANTS, constant } from "./constants.js";
export { RESAMPLING, decide, drawLatents, drawValue } from "./sampler.js";
export { ENGINE_PURPOSES, ENGINE_PURPOSE_RECORDS, ENGINE_STREAM_VERSION, createEngineStream, engineSequence, engineUniform } from "./engine-streams.js";
export { FRICTION_LIMIT_ZETA, FRICTION_LIMIT_ZETA_SOURCE, brakingCapability } from "./capability.js";
