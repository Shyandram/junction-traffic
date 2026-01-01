// The tick-dependency inventory's sites (A16 (i) 5): every tick-read site of the engine's step (corridor-tick-sites.mjs), keyed
// file::scope::expression, grouped by the rule (corridor-tick-inventory.mjs TICK_RULES) that gives its class and inertness predicate. The lint
// (corridor-tick-inventory.test.mjs) fails on a scanned site missing here and on a key here whose site no longer exists. A new site is added by hand to the
// rule whose predicate covers it (or to a new rule); never by regenerating the whole list.
// The site list itself is data: corridor-tick-inventory-sites.json (its keys name engine files, including behaviour-library modules, whose paths the behaviour boundary
// scan counts as imports in a source file; a .json file is not scanned). Edit that file by hand, as above.
import { readFileSync } from "node:fs";

export const TICK_SITE_RULES = Object.freeze(JSON.parse(readFileSync(new URL("./corridor-tick-inventory-sites.json", import.meta.url), "utf8")));
