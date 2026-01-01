// T1 on the held-out seeds without distraction (G19 Task 4 ruling; gates in regress/director-t1.mjs).
import test from "node:test";
import { t1Set } from "./regress/director-t1.mjs";

test("T1 held-out seeds without distraction", t => {
  t.diagnostic(JSON.stringify(t1Set("heldoutCalm", "pre-g27")));
});
