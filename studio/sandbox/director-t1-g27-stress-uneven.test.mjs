// G27 1b (g27-1b) twin of director-t1-stress-uneven.test.mjs under behaviourLegacy "off" (fixtures/director-t1-contacts.json "g27-1b"
// block). A separate file so the twin runs beside the original, not after it.
import test from "node:test";
import { t1Set } from "./regress/director-t1.mjs";

test("stress 1500/600 veh/h, 900 s (g27-1b)", t => {
  t.diagnostic(JSON.stringify(t1Set("stress1500_600", "off")));
});
