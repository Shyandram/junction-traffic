// Engine source scanner for the C-MZ1 inventories (spec docs/superpowers/specs/2026-12-02-g27-1b-merge-zone-arbitration-design.md, 4.2 "End point held_rest"
// condition 3 and "Dependency closure"; A16 (i) 5 and 6). Pure source analysis: it reads the engine's JavaScript and never runs it. No engine behaviour change.
//
// engineModules(): the engine is corridor-world.mjs and every module it imports, transitively (static `import ... from` / `export ... from` with a relative
// specifier). The set is taken from the imports, never from a hand list. Dynamic `import()` in an engine module makes the scan throw (it could load code the scan
// does not see).
//
// tokenize(): a small JavaScript tokenizer (identifiers, #private names, numbers, punctuators; strings, template literals with ${} expressions scanned, regular
// expression literals, comments). scopes(): every token gets its enclosing scope chain; named scopes are classes, function declarations, methods (class and object
// literal), and arrow or function expressions bound to a name (`const f = (...) =>`, `f: function`, `f = x => {`). Anonymous callbacks belong to their parent's name.
import { readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), ".."));
export const ENGINE_ENTRY = "research/corridor-world.mjs";

const sourceCache = new Map();
/** Test seam: registers the text of a (virtual) file before it is read; the scan then never touches the disk for it. */
export function registerSource(file, text) { sourceCache.set(file, text); parsedCache.delete(file); }
export function readSource(file) {
  if (!sourceCache.has(file)) sourceCache.set(file, readFileSync(join(REPO_ROOT, file), "utf8"));
  return sourceCache.get(file);
}

/** Every module of the engine's step: the entry and its static relative imports, transitively; sorted repo-relative paths. */
export function engineModules(entry = ENGINE_ENTRY) {
  const seen = new Set(), stack = [entry];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const tokens = tokenize(readSource(file));
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (token.type === "id" && token.value === "import" && tokens[index + 1]?.value === "(") throw new Error(`dynamic import in engine module ${file}: the scan cannot follow it`);
      if (token.type !== "id" || (token.value !== "import" && token.value !== "export") || tokens[index - 1]?.value === ".") continue;
      // `import "x"`, `import ... from "x"`, `export ... from "x"`
      let at = index + 1;
      if (tokens[at]?.type === "str") { if (/^\./.test(tokens[at].value)) stack.push(resolveSpecifier(file, tokens[at].value)); continue; }
      let depth = 0;
      for (; at < tokens.length; at++) {
        const value = tokens[at].value;
        if (value === "{") depth++; else if (value === "}") depth--;
        if (depth === 0 && (value === ";" || (tokens[at].type === "id" && value === "from"))) break;
        if (depth === 0 && tokens[at].type === "id" && /^(const|let|var|function|class|async|default)$/.test(value) && at === index + 1) { at = -1; break; }
      }
      if (at < 0 || tokens[at]?.value !== "from") continue;
      const spec = tokens[at + 1];
      if (spec?.type === "str" && /^\./.test(spec.value)) stack.push(resolveSpecifier(file, spec.value));
    }
  }
  return [...seen].sort();
}
const resolveSpecifier = (from, spec) => relative(REPO_ROOT, normalize(join(REPO_ROOT, dirname(from), spec)));

// --- tokenizer --------------------------------------------------------------------------------------------------------------------------------------------------------
const PUNCTUATORS = [">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--",
  "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>"];
const KEYWORDS_BEFORE_EXPRESSION = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const isIdStart = ch => /[A-Za-z_$]/.test(ch) || ch > "\u007f";
const isIdPart = ch => /[A-Za-z0-9_$]/.test(ch) || ch > "\u007f";

/** Tokens { type: "id" | "num" | "str" | "regex" | "punc", value, line, start, end }. Template literal text is a "str" token; its ${} expressions are tokenized. */
export function tokenize(source) {
  const tokens = [];
  let index = 0, line = 1;
  const braces = []; // "{" for a block/object, "${" for a template expression
  const push = (type, value, start) => tokens.push({ type, value, line: lineAt(start), start, end: index });
  const lineStarts = [0];
  for (let at = 0; at < source.length; at++) if (source[at] === "\n") lineStarts.push(at + 1);
  const lineAt = offset => { let lo = 0, hi = lineStarts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= offset) lo = mid; else hi = mid - 1; } return lo + 1; };
  const regexAllowed = () => {
    const last = tokens.at(-1);
    if (!last) return true;
    if (last.type === "num" || last.type === "str" || last.type === "regex") return false;
    if (last.type === "id") return KEYWORDS_BEFORE_EXPRESSION.has(last.value);
    return ![")", "]", "}"].includes(last.value);
  };
  const template = start => {
    // index is just after the opening backtick (or after the closing } of a ${} expression)
    let text = "";
    while (index < source.length) {
      const ch = source[index];
      if (ch === "\\") { text += source.slice(index, index + 2); index += 2; continue; }
      if (ch === "`") { index++; push("str", text, start); return; }
      if (ch === "$" && source[index + 1] === "{") { index += 2; push("str", text, start); braces.push("${"); return; }
      text += ch; index++;
    }
    throw new Error("unterminated template literal");
  };
  while (index < source.length) {
    const ch = source[index], start = index;
    if (ch === "\n" || ch === " " || ch === "\t" || ch === "\r") { index++; continue; }
    if (ch === "/" && source[index + 1] === "/") { while (index < source.length && source[index] !== "\n") index++; continue; }
    if (ch === "/" && source[index + 1] === "*") { const end = source.indexOf("*/", index + 2); if (end < 0) throw new Error("unterminated comment"); index = end + 2; continue; }
    if (ch === "#" && index === 0 && source[1] === "!") { while (index < source.length && source[index] !== "\n") index++; continue; }
    if (ch === "\"" || ch === "'") {
      index++;
      let text = "";
      while (index < source.length && source[index] !== ch) { if (source[index] === "\\") { text += source.slice(index, index + 2); index += 2; } else text += source[index++]; }
      index++;
      push("str", text, start);
      continue;
    }
    if (ch === "`") { index++; template(start); continue; }
    if (ch === "}" && braces.at(-1) === "${") { braces.pop(); index++; template(start); continue; }
    if (isIdStart(ch) || (ch === "#" && isIdStart(source[index + 1] ?? ""))) {
      index++;
      while (index < source.length && isIdPart(source[index])) index++;
      push("id", source.slice(start, index), start);
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(source[index + 1] ?? ""))) {
      index++;
      while (index < source.length && /[0-9A-Za-z_.]/.test(source[index])) { if ((source[index] === "e" || source[index] === "E") && /[+-]/.test(source[index + 1])) index++; index++; }
      push("num", source.slice(start, index), start);
      continue;
    }
    if (ch === "/" && regexAllowed()) {
      index++;
      let inClass = false;
      while (index < source.length) {
        const c = source[index];
        if (c === "\\") { index += 2; continue; }
        if (c === "[") inClass = true; else if (c === "]") inClass = false; else if (c === "/" && !inClass) break; else if (c === "\n") throw new Error(`unterminated regex at line ${lineAt(start)}`);
        index++;
      }
      index++;
      while (index < source.length && isIdPart(source[index])) index++;
      push("regex", source.slice(start, index), start);
      continue;
    }
    const punctuator = PUNCTUATORS.find(p => source.startsWith(p, index)) ?? ch;
    if (punctuator === "?." && /[0-9]/.test(source[index + 2] ?? "")) { index++; push("punc", "?", start); continue; }
    index += punctuator.length;
    if (punctuator === "{") braces.push("{");
    if (punctuator === "}") braces.pop();
    push("punc", punctuator, start);
  }
  void line;
  return tokens;
}

// --- scopes -----------------------------------------------------------------------------------------------------------------------------------------------------------
const BLOCK_KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "with", "function"]);
const matchingOpen = (tokens, close) => {
  const open = { ")": "(", "]": "[", "}": "{" }[tokens[close].value];
  for (let index = close, depth = 0; index >= 0; index--) {
    if (tokens[index].value === tokens[close].value) depth++;
    else if (tokens[index].value === open && --depth === 0) return index;
  }
  return -1;
};
const matchingClose = (tokens, open) => {
  const close = { "(": ")", "[": "]", "{": "}" }[tokens[open].value];
  for (let index = open, depth = 0; index < tokens.length; index++) {
    if (tokens[index].value === tokens[open].value) depth++;
    else if (tokens[index].value === close && --depth === 0) return index;
  }
  return -1;
};
/** The name an expression starting at token `at` is bound to: `const NAME =`, `NAME =`, `NAME:` (object key), `.NAME =`; else null. */
function boundName(tokens, at) {
  let index = at - 1;
  if (tokens[index]?.value === "async") index--;
  if (tokens[index]?.value === "=" && tokens[index - 1]?.type === "id") return tokens[index - 1].value;
  if (tokens[index]?.value === ":" && tokens[index - 1]?.type === "id" && [",", "{"].includes(tokens[index - 2]?.value)) return tokens[index - 1].value;
  return null;
}
/**
 * The scope structure of a token list: for each token its innermost scope index; scopes [{ kind: "class" | "function" | "block", name, parent, open, close,
 * params: [start, end] | null }]. A function scope with no name (an anonymous callback) has name null.
 */
export function scopes(tokens) {
  const list = [{ kind: "module", name: null, parent: -1, open: -1, close: tokens.length, params: null }];
  const of = new Int32Array(tokens.length);
  const stack = [0];
  // arrow functions with an expression body: [startToken, endToken] ranges pushed as function scopes too (for parameters and locals of the callback)
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    while (list[stack.at(-1)].close < index) stack.pop();
    if (token.value === "=>") {
      // parameters: `x =>` or `(...) =>`
      let paramsStart, paramsEnd;
      if (tokens[index - 1].value === ")") { paramsEnd = index - 1; paramsStart = matchingOpen(tokens, paramsEnd); }
      else { paramsStart = index - 1; paramsEnd = index - 1; }
      const nameAt = tokens[paramsStart - 1]?.value === "async" ? paramsStart - 1 : paramsStart;
      const name = boundName(tokens, nameAt);
      let close;
      if (tokens[index + 1].value === "{") close = matchingClose(tokens, index + 1);
      else {
        // expression body: up to the first unbalanced ) ] } or a depth-0 , or ;
        close = index + 1;
        for (let depth = 0; close < tokens.length; close++) {
          const value = tokens[close].value;
          if (tokens[close].type !== "punc") continue;
          if (value === "(" || value === "[" || value === "{") depth++;
          else if (value === ")" || value === "]" || value === "}") { if (depth === 0) break; depth--; }
          else if ((value === "," || value === ";") && depth === 0) break;
        }
        close--;
      }
      list.push({ kind: "function", name, parent: stack.at(-1), open: paramsStart, close, params: [paramsStart, paramsEnd] });
      // tokens of the parameters already have their scope; re-assign them
      for (let at = paramsStart; at < index; at++) of[at] = list.length - 1;
      stack.push(list.length - 1);
      of[index] = list.length - 1;
      continue;
    }
    if (token.value === "{" && token.type === "punc") {
      const prev = tokens[index - 1];
      let scope = null;
      if (prev?.value === ")") {
        const open = matchingOpen(tokens, index - 1), before = tokens[open - 1];
        if (before?.type === "id" && before.value === "function") scope = { kind: "function", name: boundName(tokens, tokens[open - 2]?.value === "async" ? open - 2 : open - 1), params: [open, index - 1] };
        else if (before?.value === "*" && tokens[open - 2]?.value === "function") scope = { kind: "function", name: boundName(tokens, open - 2), params: [open, index - 1] };
        else if (before?.type === "id" && !BLOCK_KEYWORDS.has(before.value)) {
          const prior = tokens[open - 2];
          if (prior?.value === "function" || (prior?.value === "*" && tokens[open - 3]?.value === "function")) scope = { kind: "function", name: before.value, params: [open, index - 1] };
          else scope = { kind: "function", name: before.value, params: [open, index - 1], method: true };
        }
      } else if (prev?.type === "id" || prev?.value === "]") {
        // class NAME {, class NAME extends X {, class {
        for (let at = index - 1; at >= Math.max(0, index - 6); at--) if (tokens[at].value === "class" && tokens[at].type === "id") {
          scope = { kind: "class", name: tokens[at + 1]?.type === "id" && tokens[at + 1].value !== "extends" ? tokens[at + 1].value : boundName(tokens, at), params: null };
          break;
        }
      }
      const close = matchingClose(tokens, index);
      list.push({ ...(scope ?? { kind: "block", name: null, params: null }), parent: stack.at(-1), open: index, close });
      if (scope?.params) for (let at = scope.params[0]; at < index; at++) of[at] = list.length - 1;
      stack.push(list.length - 1);
    }
    of[index] = stack.at(-1);
  }
  return { list, of };
}
/** The named-scope path of a scope index: class and function names from the module down, anonymous functions and blocks skipped, joined by ".". */
export function scopePath(list, scope) {
  const names = [];
  for (let at = scope; at >= 0; at = list[at].parent) if (list[at].name && list[at].kind !== "block") names.push(list[at].name);
  return names.reverse().join(".") || "<module>";
}

/** A parsed engine file: tokens, scopes, and the function definitions by name (for call resolution). */
const parsedCache = new Map();
export function parse(file) {
  if (!parsedCache.has(file)) {
    const tokens = tokenize(readSource(file));
    const { list, of } = scopes(tokens);
    parsedCache.set(file, { file, tokens, scopes: list, of });
  }
  return parsedCache.get(file);
}

/** The names a binding pattern (tokens [start, end]) binds: identifiers not followed by ":" (keys) and not after "=" defaults (until the next , or closing). */
export function boundNames(tokens, start, end) {
  const names = [];
  for (let index = start; index <= end; index++) {
    const token = tokens[index];
    if (token.type !== "id") continue;
    if (tokens[index + 1]?.value === ":") continue; // key of a renaming pattern
    const prev = tokens[index - 1]?.value;
    if (prev === "." || prev === "?.") continue;
    // skip default-value expressions: an identifier after "=" up to the next depth-0 "," belongs to a default
    let inDefault = false;
    for (let back = index - 1, depth = 0; back >= start; back--) {
      const value = tokens[back].value;
      if (value === ")" || value === "]" || value === "}") depth++;
      else if (value === "(" || value === "[" || value === "{") { if (depth === 0) break; depth--; }
      else if (depth === 0 && value === ",") break;
      else if (depth === 0 && value === "=") { inDefault = true; break; }
    }
    if (!inDefault && !/^(null|undefined|true|false|Infinity|NaN|this)$/.test(token.value)) names.push(token.value);
  }
  return names;
}
/** The parameter list of a function scope split into positional parameters: [{ names: [...], rest }]. */
export function parameters(tokens, scope) {
  if (!scope.params) return [];
  let [start, end] = scope.params;
  if (tokens[start].value === "(") { start++; end--; }
  const params = [];
  let from = start;
  for (let index = start, depth = 0; index <= end + 1; index++) {
    const value = tokens[index]?.value;
    if (index <= end && (value === "(" || value === "[" || value === "{")) depth++;
    else if (index <= end && (value === ")" || value === "]" || value === "}")) depth--;
    else if (index === end + 1 || (depth === 0 && value === ",")) {
      if (from <= index - 1) params.push({ names: boundNames(tokens, from, index - 1), rest: tokens[from].value === "..." });
      from = index + 1;
    }
  }
  return params;
}
