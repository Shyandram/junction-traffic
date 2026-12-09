import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const here = fileURLToPath(new URL("./", import.meta.url));

// Scanner: one pass over the source. It returns the code with comments removed and with the bodies of strings, templates and
// regex literals blanked (the delimiters stay), plus a map from the position of each string's opening quote to its text.
// Code inside a template's ${...} is kept as code. Positions in `code` equal positions in the source.
const REGEX_AFTER_WORD = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

function scan(source) {
  const n = source.length;
  const strings = new Map();
  const stack = []; // "brace" or "template", one entry per open { or ${
  let code = "";
  let i = 0;
  let last = ""; // last significant token: a word, a number, "str" for a literal, or a punctuation character
  let memberName = false; // the last word was a property name (it followed a "."), so it is not a keyword
  const blank = text => text.replace(/[^\n]/g, " ");
  const regexAllowed = () => {
    if (last === "") return true;
    if (last === ")" || last === "]" || last === "str" || last === "++" || last === "--") return false;
    if (/^[\w$]/.test(last)) return REGEX_AFTER_WORD.has(last) && !memberName;
    return true; // after an operator, "(", "{", "}", ",", ";" and so on a "/" starts a regex
  };
  // Reads template text from i up to the closing backtick or the next ${; returns the new index.
  const templateText = from => {
    let j = from;
    while (j < n) {
      if (source[j] === "\\") { code += blank(source.slice(j, j + 2)); j += 2; }
      else if (source[j] === "`") { code += "`"; last = "str"; return j + 1; }
      else if (source[j] === "$" && source[j + 1] === "{") { code += "${"; stack.push("template"); last = "{"; return j + 2; }
      else { code += blank(source[j]); j++; }
    }
    return j;
  };
  while (i < n) {
    const c = source[i];
    const d = source[i + 1];
    if (c === "/" && d === "/") {
      let j = i;
      while (j < n && source[j] !== "\n") j++;
      code += blank(source.slice(i, j));
      i = j;
    } else if (c === "/" && d === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      code += blank(source.slice(i, stop));
      i = stop;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && source[j] !== c && source[j] !== "\n") j += source[j] === "\\" ? 2 : 1;
      strings.set(code.length, source.slice(i + 1, j));
      code += c + blank(source.slice(i + 1, j)) + (source[j] === c ? c : "");
      i = j + 1;
      last = "str";
    } else if (c === "`") {
      code += "`";
      i = templateText(i + 1);
    } else if (c === "}" && stack.length > 0 && stack[stack.length - 1] === "template") {
      stack.pop();
      code += "}";
      i = templateText(i + 1);
    } else if (c === "/" && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      while (j < n && (source[j] !== "/" || inClass) && source[j] !== "\n") {
        if (source[j] === "\\") j++;
        else if (source[j] === "[") inClass = true;
        else if (source[j] === "]") inClass = false;
        j++;
      }
      let k = j + 1;
      while (k < n && /[a-z]/.test(source[k])) k++;
      code += "/" + blank(source.slice(i + 1, j)) + source.slice(j, k);
      i = k;
      last = "str";
    } else if (/[\w$]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(source[j])) j++;
      memberName = last === ".";
      last = source.slice(i, j);
      code += last;
      i = j;
    } else {
      code += c;
      if (c === "{") stack.push("brace");
      else if (c === "}") stack.pop();
      if (!/\s/.test(c)) last = (c === "+" || c === "-") && last === c ? c + c : c;
      i++;
    }
  }
  return { code, strings };
}

const ALLOWED_MATH = "sqrt|log|exp|abs|floor|SQRT1_2";
const FORBIDDEN_TOKENS = [["dynamic import", /\bimport\s*\(/], ["require", /\brequire\s*\(/], ["async", /\basync\b/], ["await", /\bawait\b/],
  ["Promise", /\bPromise\b/], ["**", /\*\*/], ["Date", /\bDate\b/], ["performance", /\bperformance\b/], ["crypto", /\bcrypto\b/],
  ["fetch", /\bfetch\b/], ["globalThis", /\bglobalThis\b/], ["eval", /\beval\b/], ["Function constructor", /\bFunction\b/],
  // TextEncoder is the only host global the library may use (plan Global Constraints)
  ["host global", /\b(?:setTimeout|setInterval|queueMicrotask|Intl|window|self|document|DataView|SharedArrayBuffer|Atomics)\b|\bimport\s*\.\s*meta\b/]];

// Every rule violation in one source text. Import and node: checks read the code with string bodies removed, so a string that
// quotes engine source cannot trigger them; a specifier is read back from the string at the position the code points to.
function problemsOf(source) {
  const { code, strings } = scan(source);
  const out = [];
  const specifiers = [];
  // every string that follows `from` or a bare `import` is a module specifier, whatever precedes it (string-named imports included)
  for (const m of code.matchAll(/\b(?:from|import)\s*["']/g)) specifiers.push(strings.get(m.index + m[0].length - 1));
  for (const spec of specifiers) {
    if (spec === undefined) out.push("import: unreadable specifier");
    else if (spec.startsWith("node:")) out.push(`node: import ${spec}`);
    else if (!(/^\.\/[\w-]+\.js$/.test(spec) || spec === "../data/index.js" || spec === "../schema.js")) out.push(`import ${spec}`);
  }
  for (const [label, pattern] of FORBIDDEN_TOKENS) if (pattern.test(code)) out.push(label);
  // every mention of Math must be an allowed member access: this catches Math.pow, Math["pow"], const { pow } = Math and Math aliases
  for (const m of code.matchAll(new RegExp(`\\bMath\\b(?!\\s*\\.\\s*(?:${ALLOWED_MATH})\\b)`, "g"))) out.push(`Math use at ${m.index}`);
  return out;
}

// The engine files that may import the library (phase 1b plan R3). Later tasks append to this list.
const ENGINE_IMPORTERS = [
  "research/corridor-trait-draw.mjs",
  "research/corridor-driver-profiles.mjs",
  "research/corridor-queue-start.mjs",
  "research/corridor-red-behavior.mjs",
  "research/corridor-stop-controls.mjs",
  "research/corridor-lane-change.mjs",
  "research/corridor-stop-setback.mjs",
  "research/corridor-capability.mjs",
  "research/corridor-world.mjs",
  "studio/sandbox/engine.js",
  "studio/sandbox/profiles.js",
];

// Files that name the folder only as a test glob for the suite runner and import nothing from it. An import from the
// folder in one of them is still an offence (checked below).
const GLOB_ONLY = ["research/g32/neutrality.mjs"];
const importsBehaviour = source => /\b(?:from|import)\s*\(?\s*["'`][^"'`]*library\/behaviour/.test(source);

test("engines import library/behaviour only through index.js, from the allowlist", () => {
  const listed = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "--", "research", "studio", "physics", "native", "cosim", "port", "parity"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").filter(Boolean);
  const offenders = [];
  const skipped = [];
  const importers = [];
  for (const file of listed) {
    if (!/\.(?:js|mjs|cjs|html|cpp|h|py)$/.test(file)) continue;
    if (/(^|\/)(fixtures|data)\//.test(file)) { skipped.push(file); continue; } // data directories are never read
    // v0.9: the C++ core names the folder in the comments of its ports, and research/v09 holds the vector tools that read library internals to produce
    // golden vectors. Neither is an engine that draws behaviour (T2 and T10 files; this test was already failing on them at the v09 branch).
    if (/^native\/core\//.test(file)) continue;
    if (/^research\/v09\/(?:behaviour-vectors|behaviour-quantities|engine-stream-vectors)\.mjs$|^research\/v09\/[^/]+\.test\.mjs$/.test(file)) continue; // controller 2026-12-09: only the named vector tools and tests; v0.9 fitting code stays checked
    const path = join(root, file);
    if (!existsSync(path) || !statSync(path).isFile()) continue;
    const source = readFileSync(path, "utf8");
    const mentions = source.match(/library\/behaviour/g)?.length ?? 0;
    if (mentions === 0) continue;
    if (GLOB_ONLY.includes(file) && !importsBehaviour(source)) continue;
    // every mention must be the specifier of an import of the index, and the file must be on the allowlist
    const indexImports = source.match(/\bfrom\s*"(?:\.\.\/)+library\/behaviour\/index\.js"/g)?.length ?? 0;
    if (!ENGINE_IMPORTERS.includes(file) || indexImports !== mentions) offenders.push(file);
    else importers.push(file);
  }
  assert.deepEqual(offenders, []);
  // The allowlist names real engine files (some import the index only from later tasks), so a misspelt entry cannot
  // silently allow nothing (review M3); every importer found is one of them.
  assert.ok(ENGINE_IMPORTERS.every(file => existsSync(join(root, file))), "every allowlisted importer exists");
  assert.ok(importers.length > 0 && importers.every(file => ENGINE_IMPORTERS.includes(file)));
  assert.deepEqual(skipped, []); // the data-directory skip must hide no engine source file
});

test("the scanner catches every bypass it was built for", () => {
  const caught = (source, expected) => assert.ok(problemsOf(source).some(p => p.startsWith(expected)), `${expected} in: ${source}`);
  caught("const x = `${Math.pow(2, 3)}`;", "Math use");
  caught("const x = `a${ `b${Math.pow(2, 3)}` }c`;", "Math use");
  caught("const { pow } = Math;", "Math use");
  caught("const M = Math; M.pow(2, 3);", "Math use");
  caught('Math["pow"](2, 3);', "Math use");
  caught("Math.max(1, 2);", "Math use");
  caught("let i = 0; const y = i++ / Math.pow(2, 3) / 4;", "Math use"); // a division after ++, not a regex hiding the call
  caught("const y = (a) / Math.pow(2, 3) / 2;", "Math use"); // a division after )
  caught("const y = a[0] / Math.pow(2, 3) / 2;", "Math use"); // a division after ]
  caught("const r = /[\"'/]/; Math.pow(2, 3);", "Math use"); // a regex with quotes and a slash in a class does not swallow code
  caught("function f() { return /[\"']/.test(s) && Math.pow(2, 3); }", "Math use"); // a regex with quotes after return is a regex, so the quote does not open a string
  caught("const a = 1 /* Math.floor */ ; Math.pow(2, 3);", "Math use");
  caught('import x from "node:fs";', "node: import");
  caught("import x from 'node:fs';", "node: import");
  caught('import "node:fs";', "node: import");
  caught('export * from "../research/x.js";', "import ../research/x.js");
  caught('import { a } from "./sub/a.js";', "import ./sub/a.js");
  caught('const m = await import("./a.js");', "dynamic import");
  caught("const y = 2 ** 3;", "**");
  caught("const t = `${Date.now()}`;", "Date");
  caught("globalThis.Math.pow(2, 3);", "globalThis");
  caught("eval('1');", "eval");
  caught("async function f() { await 1; }", "async");
  caught('import { "default" as fs } from "node:fs";', "node: import"); // ES2022 string-named import
  caught('export { x as "y" } from "node:fs";', "node: import");
  caught('export { "a" as b } from "../research/x.js";', "import ../research/x.js");
  caught("const y = o.of / Math.pow(2, 3) / 2;", "Math use"); // a keyword-like property name followed by a division
  caught("const y = o.in / Math.pow(2, 3) / 2;", "Math use");
  for (const name of ["setTimeout(f, 1)", "setInterval(f, 1)", "queueMicrotask(f)", "new Intl.NumberFormat()", "window.x", "self.x", "document.x",
    "new DataView(b)", "new SharedArrayBuffer(8)", "Atomics.add(a, 0, 1)", "import.meta.url"]) caught(`const x = ${name};`, "host global");
});

test("the scanner accepts allowed code and does not read inside strings, comments or regexes", () => {
  const clean = source => assert.deepEqual(problemsOf(source), [], source);
  clean('import { "default" as d } from "./d.js"; const a = Array.from("abc"); const t = new TextEncoder();');
  clean("let x = typeof /a/; const y = (x) ? /b/.test(s) : Math.sqrt(2);"); // a regex after typeof and after ?
  clean('import { a } from "./a.js";\nimport b from "../data/index.js";\nexport { c } from "./c.js";\nexport * from "../schema.js";');
  clean("const y = Math.sqrt(2) + Math.log(2) + Math.exp(1) + Math.abs(-1) + Math.floor(1.5) + Math.SQRT1_2;");
  clean("const y = Math\n  .floor(x) / 2 / Math.abs(z);");
  clean("let i = 0; const y = i++ / 2 / Math.sqrt(4); const z = (i) / 2; const w = a[0] / 2;");
  // quoted engine source is data: none of it counts as code
  clean('const needle = \'import x from "node:fs"; Math.pow(2, 3); require("x"); async await Date performance\';');
  clean('const needle = "bMax: type === \\"motorcycle\\" ? 7.0 : 8.0; // Math.max(a, b) ** 2";');
  clean("const needle = `from \"node:fs\" ${1} Math.pow`;");
  clean("const note = `the engine uses Math.max(bMax, b) ${Math.floor(1.5)} and Date`;");
  clean('const url = "http://example.com/x"; const y = Math.sqrt(2);'); // // inside a string is not a comment
  clean("function f() { return /Math.pow|import x from \"node:fs\"/.test(s); }"); // text inside a regex after return is not code
  clean("const r = /import x from \"node:fs\"|Math.pow/; const y = Math.sqrt(2);");
  clean("// import x from 'node:fs'; Math.pow(2, 3); async\n/* require('x') ** 2 Date.now() */ const y = 1;");
  // the specifier is read from the string the code points at, so a quoted import line next to a real one does not matter
  assert.deepEqual(problemsOf('const s = "import q from \\"node:fs\\""; import { a } from "./a.js";'), []);
});

test("library code is synchronous, node-free and uses only the allowed Math", () => {
  const problems = [];
  const files = readdirSync(here).filter(name => name.endsWith(".js"));
  assert.ok(files.length > 0);
  for (const name of files) for (const problem of problemsOf(readFileSync(join(here, name), "utf8"))) problems.push(`${name}: ${problem}`);
  assert.deepEqual(problems, []);
});

test("no library file outside library/behaviour references it", () => {
  const offenders = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (path !== join(root, "library", "behaviour")) walk(path); }
      else if (entry.name.endsWith(".js") && /behaviour\//.test(readFileSync(path, "utf8"))) offenders.push(path.slice(root.length));
    }
  };
  walk(join(root, "library"));
  assert.deepEqual(offenders, []);
});

test("no test imports the golden generator", () => {
  const offenders = readdirSync(here).filter(name => name.endsWith(".test.mjs") && name !== "boundary.test.mjs" &&
    /golden-generate/.test(readFileSync(join(here, name), "utf8")));
  assert.deepEqual(offenders, []);
});

test("the library folder has at least an index", () => {
  assert.ok(existsSync(new URL("./index.js", import.meta.url)));
});
