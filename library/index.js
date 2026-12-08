// Validated and compiled once at load; a bad data file fails here, not later in a run.
import { compileLibrary } from "./compile.js";
import { DATA } from "./data/index.js";

export const LIBRARY = compileLibrary(DATA);
export { DATA };
