import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NAMED_CONSTANTS, constant } from "./constants.js";

const repo = new URL("../../", import.meta.url);
const spec = readFileSync(new URL("docs/superpowers/specs/2026-11-26-g27-behaviour-rules-design.md", repo), "utf8");
const inventory = readFileSync(new URL("docs/superpowers/research/2026-11-26-g27-rule-inventory.md", repo), "utf8");

// Appendix B: the lines after the heading that start with "| ". The table is contiguous (the blank line that once detached the last two
// rows was removed in the phase 1a follow-up), so any line that starts a table again after a gap is a failure.
const lines = spec.split("\n");
const start = lines.findIndex(line => line.startsWith("## 附錄 B"));
const tableRows = [];
let ended = false;
for (const line of lines.slice(start + 1)) {
  if (line.startsWith("| ")) {
    assert.ok(!ended, "Appendix B rows must be contiguous");
    tableRows.push(line);
  } else if (tableRows.length > 0) ended = true;
}
const inventoryRow = id => inventory.split("\n").find(line => line.startsWith(`| ${id} |`)) ?? assert.fail(`inventory row ${id}`);
const COUNT = 95 + 7 + 11; // 95 constants of the 49 original rows, 7 for S-31, 11 for S-51..S-55 (S-53's formula registers none)
const cellsOf = line => line.trim().slice(1, -1).split("|").map(cell => cell.trim());
const rows = tableRows.slice(2).map(cellsOf); // drop the header and the separator

test("one registry row per Appendix B row, in order", () => {
  assert.deepEqual(NAMED_CONSTANTS.map(r => r.appendixRow), rows.map(cells => cells[0]));
  // Ruling (follow-up to batch 2): the count rises from the brief's 49 to 51. The brief counted the contiguous table; two more rows
  // (S-31 lateral motion, S-51..S-55 G26 constants) sat after a blank line, and the blank line is removed from the spec.
  assert.equal(NAMED_CONSTANTS.length, 51);
});

test("the two rows that were detached are registered with a bare D23 and a source note", () => {
  const s31 = NAMED_CONSTANTS.find(r => r.inventory.includes("S-31"));
  const g26 = NAMED_CONSTANTS.find(r => r.inventory.includes("S-51～S-55"));
  assert.deepEqual(NAMED_CONSTANTS.slice(-2), [s31, g26]);
  assert.equal(s31.decision, "D23");
  assert.match(s31.note, /G26-D23 \(b\)/);
  assert.match(s31.note, /其他車種/);
  assert.deepEqual(s31.constants.map(c => c.value), [0.47, 1.0, 0.3, 0.2, 1.1, 1.6, 1.5]); // the 其他車種 values only, in the cell's order
  assert.equal(s31.constants[1].display, "1.0");
  assert.equal(g26.decision, "D23");
  assert.match(g26.note, /清單 §2\.20/);
  assert.ok(g26.constants.length > 0 && g26.constants.every(c => /^S-5[1-5]$/.test(c.from)));
});

test("rule text and IDs are verbatim from the row", () => {
  NAMED_CONSTANTS.forEach((row, i) => {
    const [, rule, inventoryCell, decisionCell] = rows[i];
    assert.equal(row.rule, rule);
    assert.deepEqual(row.inventory, inventoryCell.split("、").map(id => id.trim()));
    // decision is the bare D code; a parenthetical in the D cell is kept in the row's note
    assert.equal(row.decision, decisionCell.split("（")[0]);
    if (decisionCell.includes("（")) assert.ok(row.note.includes(decisionCell), row.appendixRow);
  });
});

test("every constant's display appears in its row and parses to its value", () => {
  let count = 0;
  NAMED_CONSTANTS.forEach((row, i) => {
    for (const c of row.constants) {
      if (c.from === undefined) assert.ok(rows[i][1].includes(c.display), `${c.name}: "${c.display}" in "${rows[i][1]}"`);
      else {
        // the row's 現值 cell points at the inventory; the value is checked against the inventory §2.20 table row it names, not the spec
        assert.match(rows[i][1], /清單 §2\.20/);
        assert.ok(inventoryRow(c.from).includes(c.display), `${c.name}: "${c.display}" in inventory ${c.from}`);
      }
      assert.equal(Number(c.display.replace("−", "-")), c.value, c.name);
      assert.ok(Number.isFinite(c.value));
      assert.ok(c.unit === null || typeof c.unit === "string", c.name);
      count++;
    }
  });
  assert.equal(count, COUNT);
  const rowsWithoutScalar = NAMED_CONSTANTS.filter(r => r.constants.length === 0).map(r => r.appendixRow);
  for (const name of ["保留式互斥", "待轉區通道選擇的資訊", "旗手與警察的控制常數"]) assert.ok(rowsWithoutScalar.some(a => a.startsWith(name)), name);
});

test("names are unique UPPER_SNAKE with the engine prefix", () => {
  const seen = new Set();
  for (const row of NAMED_CONSTANTS) {
    const sandbox = row.inventory.every(id => id.startsWith("S-"));
    const corridor = row.inventory.every(id => id.startsWith("C-") || id.startsWith("隱含第 13 條"));
    assert.ok(sandbox || corridor, `${row.appendixRow}: mixed engines`);
    for (const c of row.constants) {
      assert.match(c.name, /^[A-Z][A-Z0-9_]*$/);
      assert.ok(c.name.startsWith(sandbox ? "SANDBOX_" : "CORRIDOR_"), c.name);
      assert.ok(!seen.has(c.name), `duplicate ${c.name}`);
      seen.add(c.name);
    }
  }
});

test("tags: friction limit is [假設], all others [選擇]; inventory IDs exist", () => {
  for (const row of NAMED_CONSTANTS) {
    assert.equal(row.tag, row.appendixRow === "摩擦極限" ? "[假設]" : "[選擇]", row.appendixRow);
    assert.ok(row.inventory.length > 0);
    for (const id of row.inventory.flatMap(id => (id === "S-51～S-55" ? ["S-51", "S-52", "S-53", "S-54", "S-55"] : [id]))) {
      const implicit = /^隱含第 (\d+) 條$/.exec(id);
      const found = implicit ? new RegExp(`^${implicit[1]}\\. 「隱含規則」`, "m").test(inventory) : inventory.includes(`| ${id} |`);
      assert.ok(found, `${row.appendixRow}: ${id}`);
    }
  }
  assert.equal(NAMED_CONSTANTS.filter(r => r.tag === "[假設]").length, 1);
});

test("constant() returns the registered value and throws on an unknown name", () => {
  const found = constant("SANDBOX_FRICTION_LIMIT_FACTOR_OF_MU_G");
  assert.deepEqual([found.value, found.tag, found.decision, found.inventory, found.unit], [0.92, "[假設]", "D12", ["S-47"], null]);
  assert.equal(constant("CORRIDOR_SINGLE_LANE_CLEARANCE").unit, "tick");
  assert.equal(constant("CORRIDOR_WEATHER_REACTION_S").value, 1.2);
  assert.equal(constant("SANDBOX_EMERGENCY_BRAKE_GAP_LOWER_M").value, -3);
  assert.throws(() => constant("NOPE"), /unknown constant "NOPE"/);
  assert.ok(Object.isFrozen(NAMED_CONSTANTS) && Object.isFrozen(NAMED_CONSTANTS[0].constants));
});
