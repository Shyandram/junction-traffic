// T1 on the held-out seeds (G19 Task 4 ruling; gates in regress/director-t1.mjs).
import test from "node:test";
import { t1Set } from "./regress/director-t1.mjs";

test("T1 held-out seeds", t => {
  t.diagnostic(JSON.stringify(t1Set("heldout", "pre-g27")));
});
