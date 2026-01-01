import assert from "node:assert/strict";
import test from "node:test";

import { parseMapXml } from "./map-xml.mjs";

test("reads an XML document from UTF-8 text while preserving case, order, entities and direct text", () => {
  const root = parseMapXml("\uFEFF<?xml version='1.0' encoding=\"UTF-8\"?>" +
    "\r\n<!-- source -->\r<OpenDRIVE Name = 'M&amp;M &quot;bridge&quot; &apos;east&apos;' note='\tA\r\nB&#x9;C'>" +
    "before&#x1F6E3;&#33;<geoReference><![CDATA[+proj=tmerc & <local>\r\nnext]]></geoReference>" +
    "<道路 ns:Length='2'/><!-- ignoring this -->after&lt;end&gt;</OpenDRIVE><!-- done -->\n");

  assert.equal(root.name, "OpenDRIVE");
  assert.deepEqual({ ...root.attributes }, { Name: "M&M \"bridge\" 'east'", note: " A B\tC" });
  assert.deepEqual(root.children.map(({ name }) => name), ["geoReference", "道路"]);
  assert.equal(root.children[0].text, "+proj=tmerc & <local>\nnext");
  assert.equal(root.children[1].attributes["ns:Length"], "2");
  assert.equal(root.text, "before🛣!after<end>");
});

test("keeps attributes named like JavaScript properties as literal entries", () => {
  const { attributes } = parseMapXml("<osm __proto__='a' constructor='b' toString='c'/>");
  assert.equal(Object.getPrototypeOf(attributes), null);
  assert.deepEqual({ ...attributes }, { ["__proto__"]: "a", constructor: "b", toString: "c" });
});

test("rejects misplaced or malformed document structure, with location", () => {
  const malformed = [
    ["<a>\n<b></a>", /line 2.*mismatch/i],
    ["<a>\n<b/>", /line 2.*unclosed/i],
    ["</a>", /unexpected.*clos/i],
    ["<a/><b/>", /root/i],
    ["<a/>junk", /outside.*root/i],
    ["&#32;<a/>", /outside.*root/i],
    ["<a x='1'x='2'/>", /whitespace/i],
    ["<a x='1' x='2'/>", /duplicate.*attribute/i],
    ["<a x=y/>", /quoted/i],
    ["<a x='y/>", /unclosed.*attribute/i],
    ["<a x='<'/>", /attribute/i],
    ["< a/>", /name/i],
    ["<a/ >", /name|whitespace|start/i],
    ["<a></a/>", /clos/i],
    ["<a><!--a--b--></a>", /comment/i],
    ["<a><!--a---></a>", /comment/i],
    ["<a>]]></a>", /character data/i],
    ["<![CDATA[x]]><a/>", /cdata.*root/i],
    [" <!--a--> ", /root/i],
    ["<a><b></a></b>", /mismatch/i],
  ];

  for (const [input, reason] of malformed) assert.throws(() => parseMapXml(input), reason, input);
});

test("rejects unsupported processing, external entities and invalid XML characters", () => {
  const unsafe = [
    ["<!DOCTYPE osm SYSTEM 'osm.dtd'><osm/>", /doctype|dtd/i],
    ["<!DOCTYPE a [<!ENTITY x 'replacement'>]><a>&x;</a>", /doctype|dtd/i],
    ["<a><?xml-stylesheet href='map.xsl'?></a>", /processing instruction/i],
    ["<a>&custom;</a>", /entity/i],
    ["<a>&amp</a>", /entity|reference/i],
    ["<a>&#xD800;</a>", /character reference/i],
    ["<a>&#0;</a>", /character reference/i],
    ["<a>&#x110000;</a>", /character reference/i],
    ["<a>\u0000</a>", /character/i],
    ["<a>\ud800</a>", /character/i],
    ["<a>\ufffe</a>", /character/i],
    [" <?xml version='1.0'?><a/>", /declaration/i],
    ["<?xml encoding='UTF-8' version='1.0'?><a/>", /declaration/i],
    ["<?xml version='1.1'?><a/>", /declaration/i],
    ["<?xml version='1.0' encoding='UTF-16'?><a/>", /encoding|declaration/i],
  ];

  for (const [input, reason] of unsafe) assert.throws(() => parseMapXml(input), reason, input);
});

test("bounds nesting and attributes before building an oversized tree", () => {
  const nested = "<a>".repeat(128) + "<b/>" + "</a>".repeat(128);
  const wide = "<a " + Array.from({ length: 129 }, (_, index) => "attr" + index + "='x'").join(" ") + "/>";

  assert.throws(() => parseMapXml(nested), /depth|nesting/i);
  assert.throws(() => parseMapXml(wide), /too many attributes/i);
  assert.throws(() => parseMapXml(null), /string|text/i);
});
