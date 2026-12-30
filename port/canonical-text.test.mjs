import assert from "node:assert/strict";
import test from "node:test";

import { canonicalJson } from "../studio/lab/provenance.mjs";
import { canonicalText } from "./canonical-text.mjs";

test("the text is canonicalJson's for whatever JSON.parse gives", () => {
  for (const json of ['{"b":1,"a":{"d":[],"c":{}},"10":1,"9":2,"":null}', "[1,-0,0.1,1e21,1e-7,5e-324,1.7976931348623157e308,-3]",
    '{"é":"\\u2028\\"\\\\\\n","__proto__":{"b":2,"a":1},"toString":true,"\\ud800":"\\udc00"}', '[[{"b":[null,false]}],"x",{"a":[{}]}]', '"text"', "0", "null"]) {
    const value = JSON.parse(json);
    assert.equal(canonicalText(value), canonicalJson(value), json);
  }
});
