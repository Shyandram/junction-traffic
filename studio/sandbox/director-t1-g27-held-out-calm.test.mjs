// G27 1b (g27-1b) twin of director-t1-held-out-calm.test.mjs under behaviourLegacy "off" (fixtures/director-t1-contacts.json "g27-1b"
// block). A separate file so the twin runs beside the original, not after it. Its known liveness failure (user decision 1,
// census-task-3.md K3-L1) is named in regress/director-t1.mjs KNOWN_LIVENESS_OFF; every other gate stays hard.
import test from "node:test";
import { t1Set } from "./regress/director-t1.mjs";

test("T1 held-out seeds without distraction (g27-1b)", t => {
  t.diagnostic(JSON.stringify(t1Set("heldoutCalm", "off")));
});
