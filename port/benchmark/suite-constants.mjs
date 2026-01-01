// Test constants for the unchanged suites (v0.5 Task 9 Step 0). Exported from commit 29ca3b9deba6b87fb0420f9ed5609d2f58b108fe (v05 HEAD before any T9 change) with
// template_provenance_sha256 = sha256Hex(canonicalJson(template.provenance)), the expression of port/bench-v1.mjs.
// A change to any value here means a suite, its provenance or splits.json changed: bump the suite version and re-freeze instead of editing this table.
export const SUITE_COMMIT = "29ca3b9deba6b87fb0420f9ed5609d2f58b108fe";
export const SPLITS_SHA256 = "fa30f64898031ad41bff9ffbe57af896da0ca4ccad76d9482deb3899b99bc40e";
export const V1 = Object.freeze({ suite_version: "1.0.0", templates: Object.freeze({
  "arterial-filtering/mixed-queued": "9243fe4e8cd173d50a4906cc55a2274642de6246110d6d318ded9afa039f73fd",
  "arterial-filtering/straight-street": "4867ab73fb61e035a2814b237ed02e6ca416d57c68db43722e1b26e6e88d7147",
  "two-stage-left/cross-traffic": "ca75d79e1d1b5088964d2182a646fbd59193aaa7711af7f82c25fc296527bc66",
  "unsignalized/taiwan-outage": "176a9fd08936d52fac5b8dbfeedfdc2f8c28005888cf4cb7e897710fed408689",
  "unsignalized/all-way-stop": "29ccbf900df4f6ed093f370a53e76ce3d456ed35073b1649f522d5d476a81eba",
  "narrow-road/meeting": "38ae6f61f1ab732188e1b413cc316a0f6cf9c859032e3c813f6c7367f9cd1c9c",
  "pedestrian/early-red": "504ecb4bcbb8fba63c7209938ca8db8b0b8aa8a9bd233b2be2527fd3587a0a24",
  "weather/crosswalk-fog": "31cad22ca8e8296e40b56e8e68a2eceb4b6ca8585ca305918c3cac4ed6ee8537",
  "incident/bridge-staged": "50f788df6bee78c5a5673464687e477678cfdcd9ffea1978b15f2e7c3b160b8d",
  "freeway/exit-queued": "fc9a286645b88a98cb70826cf26242a02518e4e24328665bbf79551a438464dd",
  "v1/e1-ego-cut-in": "cd89bba5c81276186afc45247c33e6168064f10992c346cfe5e9627e27187577",
  "v1/e2-ego-nudge": "09f6246ce66a52bffe5a52fc4a849b8afbb5e94679698a7cef2cb252c1aac82e",
  "v1/e3-ego-hard-brake": "e064b2bfaa4c22d98dcb4067f7acbe083804d30b31c849dae1b6004b705e191a",
  "v1/e4-ego-stall": "37b95ce34f749b185ba5d62acfe86a0d44e04fb070b3bc14504a8d9cd4844527",
  "v1/e5-ego-crash": "eae1555208daa61022a6cade30c238b64fb4aa65e42567683e5ff8f678252d03",
  "v1/e6-ego-debris": "29ef08206301ad13a7d0febdc00276bf5e1dcb8a89bc98448aba03fc2c2f2369",
  "v1/l1-lead-cut-out": "fc3cc5bd5e5c79ee98915fdae225057dc4c45c7735f20599e0cad18772f63bc8",
  "v1/l2-lead-nudge": "8688bcd2a74c0d1339da4cec1c6692b52fe447ee786c8489b9a714f925c0e0fb",
  "v1/l3-lead-hard-brake": "d71a7ccceac9399f41da6b792f7fd9143e0aa7627619b12123bc57697fbd5039",
  "v1/l4-lead-stall": "572209dc81dc501c3785037ccf9c36062d8c6633f2c6ece30e2809eba3419a63",
  "v1/l5-lead-struck": "3a2ef4850bc564a60a605eb45e2096e20dd54049321a19fd44b333b83bc2e7e3",
  "v1/l6-lead-debris": "2120c90d06112eee71e3ea6965f1be25c10e20efd7f8d87c00852a63d96a596b",
  "v1/s1-side-cut-in": "432fabfac0fc637af00a8356e194aacc036f4f774324e3a028efc6eef75d0c45",
  "v1/s2-side-nudge": "a8360183810c9b84b71e4ba4f5456d743a9429a871b19d6bbd05dc3db69f7bc1",
  "v1/s3-side-hard-brake": "bfb8a49b9e731a9cafe26bc77bbd66cd186a7150433163f6479fc3dcae9ed5e4",
  "v1/s4-side-stall": "7164b1b218cb331659852d0ebab3a267ce2407acc125bc08f8f0be00d465b2fa",
  "v1/s5-side-struck": "e5ad7f2af83e14d0be5280b2c5c1a2f7fdda246ebf2e4d8a67518a2c26f0c140",
  "v1/s6-side-debris": "0b0ead19354794ab56bb0dc9d52a4bb6f27c4dc61a272403aa4ef4f561b1c848",
  "v1/r2-rear-nudge": "0c3be8d194c26e4cbfc346ffec16ef50c345849a88da90002c732714eee426a6",
  "v1/r4-rear-stall": "6ed994e5737a1694d41c5bb56960541709f2239b72816ad4eb58c5da4cb4ef8f",
  "v1/r5-rear-ended": "6ecb693d305177591ca3fea1d8b8dc7b05c9e48d8769d24f3a9cec8114e0ef28",
  "v1/n2-oncoming-nudge": "11d5655511586dfc64c1ce3f8788533dfb4c70b7bd86ae42bae2ed7cc02de02e",
  "v1/n5-head-on": "f3857276614da88af1e522fc927e981992e288e8106f29c9fb77caaa4c5e2842",
  "v1/p5-pedestrian-unavoidable": "7d6c882580feb121859fba1a4a094b6fc471a623f0376dd00a8a96915ff8f9b4",
  "v1/p7-pedestrian-enters": "4d422795153d5962fab556ab0ba002e63f890fc79235f5236f1117b4d5281372"
}) });
export const FREEWAY = Object.freeze({ suite_version: "1.1.0", templates: Object.freeze({
  "freeway/f1-merge-cut-in": "90013722373c2077111216fffb88c88573b0593b3275b20db0a9075e20fa509c",
  "freeway/f2-exit-weave": "d38ea33b73f6777c9d751f1b697f28f6723984d597a84c5deea27b983ae4c99f",
  "freeway/f3-lane-drop": "92e5cf5ae2591656b13323d40810c3ef71d2b6c8c5d8b4bd11b77eb5f4a4edf4"
}) });
