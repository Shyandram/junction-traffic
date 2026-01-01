// Liveness stress for the flagger (G19 Task 4 ruling): the tuning seeds at 1500/600 veh/h for 900 s, with the T1 gates
// (regress/director-t1.mjs).
import test from "node:test";
import { t1Set } from "./regress/director-t1.mjs";

test("stress 1500/600 veh/h, 900 s", t => {
  t.diagnostic(JSON.stringify(t1Set("stress1500_600", "pre-g27")));
});
