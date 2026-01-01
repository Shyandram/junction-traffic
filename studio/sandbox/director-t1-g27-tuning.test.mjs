// G27 1b (g27-1b) twins of the T1 tuning sets in directors.test.mjs, under behaviourLegacy "off" (fixtures/director-t1-contacts.json
// "g27-1b" block). A separate file so the twins run beside the originals, not after them.
import test from "node:test";
import { t1Set } from "./regress/director-t1.mjs";

test("T1 tuning seeds: never both sides go, no contacts between directions, both sides keep moving (g27-1b)", t => {
  t.diagnostic(JSON.stringify(t1Set("tuning", "off")));
});
test("T1 tuning seeds without distraction (g27-1b)", t => {
  t.diagnostic(JSON.stringify(t1Set("tuningCalm", "off")));
});
