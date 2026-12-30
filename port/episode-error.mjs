// What every kind of episode shares: the error of the protocol, and when the driven car counts as blocked.
// Plan Global Constraints: protocol, version_mismatch and engine_error are fatal. episode_ended (ruling P5) is not.
const FATAL_CODES = new Set(["protocol", "version_mismatch", "engine_error"]);
export class EpisodeError extends Error {
  constructor(code, message, { fatal = FATAL_CODES.has(code), cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "EpisodeError";
    this.code = code;
    this.fatal = fatal;
  }
}

// Plan Task 4, plan call, assumed: below 1 m of progress over limits.egoBlockedS (180 s, spec §5.7 after the CARLA Leaderboard)
// the ego counts as blocked.
export const EGO_BLOCKED_MIN_PROGRESS_M = 1;
