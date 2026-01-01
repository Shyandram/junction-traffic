// The tick-read site finder for the tick-dependency inventory lint (spec 2026-12-02 C-MZ1 rev 5.6, 4.2 condition 3; A16 (i) 5). Pure source analysis over the
// engine modules (engine-source-scan.mjs: corridor-world.mjs and its transitive static imports). No engine behaviour change.
//
// DETECTION RULE (conservative; the inventory and its lint are corridor-tick-inventory.mjs / corridor-tick-inventory.test.mjs):
//  T1. Names. Every identifier, #private name or property name that contains "tick" (any case) is a tick name: this.#tick, tick, motion.tick, request.tick,
//      until_tick, readyTick, ticks, ... plus the acknowledged carrier names (TICK_CARRIERS: names that hold a tick-derived value without "tick" in them).
//      A name the scan cannot tell apart from the tick is treated as the tick.
//  T2. Derived values (taint, to a fixpoint over all engine modules). An expression DERIVES a tick value when it holds at least one site token and nothing but
//      arithmetic on it (identifiers, member chains, literals, operators, parentheses, member indexing, calls of Math/Number/... and of tick-returning engine
//      functions). Object and array literals, functions, `new` and other calls stop the derivation: the site inside them is itself inventoried, and its entry's
//      predicate covers everything built from it (the covering argument).
//      - a binding or assignment (`const|let|var NAME =`, `NAME =`, `NAME op=`, a destructuring pattern) of a derived value makes the bound names tick locals of
//        the enclosing function (every block of it: conservative for block scoping);
//      - a renaming pattern `{ tickname: local }` makes `local` a tick local;
//      - a call passing a derived value as argument i makes parameter i of the callee a tick local. The callee is resolved to the definitions visible at the
//        call site only: same-file functions and imported functions for a bare call, the enclosing class's methods for this.m(...) / this.#m(...), the class's
//        constructor for `new C(...)`, and the acknowledged edges (TICK_EDGES: "file::path" by position, "file::path(name)" for a named local, "none: reason")
//        for any other member call;
//      - a function whose `return` expression or arrow expression body derives a tick value is tick-returning; a call to it derives one;
//      - an acknowledged cut (TICK_CUTS) stops one local from becoming a tick local; each cut states the rule whose predicate covers what follows.
//  T3. Sites. A site is every token that is a tick name (T1) or a bare identifier that is a tick local of its function, except object-literal key positions
//      (`{ tick: ...`, `, tick: ...`), names declared by `function NAME`, and import/export specifier lists.
//  T4. What the scan cannot follow is reported, never ignored: (a) `unresolved`: a call passing a derived value to a member callee that is neither an engine
//      definition reachable as above, nor an acknowledged edge, nor a known non-engine method (BUILTIN_CALLEES with no engine definition of that name);
//      (b) `stores`: a derived value stored under a property name that is not a tick name (an object key or a member assignment). The inventory acknowledges each
//      store (TICK_STORES: carrier, state, schedule, duration or output) and the lint fails on an unacknowledged or stale one. A stored value is persisted
//      state (the held_rest probe compares it) or a value whose readers are sites through a carrier name.
//
// Site key: `${file}::${scope path}::${expression}`, where the scope path is the named enclosing scopes (class, function, method, named arrow) joined by "." and the
// expression is the site's member chain with up to 4 tokens of context on each side inside the same statement, with `@n` appended for the n-th (n >= 2) equal
// expression in the same scope. Line numbers are reported but are never part of the key.
import { boundNames, engineModules, parameters, parse } from "./engine-source-scan.mjs";

export const TICK_NAME = /tick/i;
/** Non-engine callees (JavaScript built-ins and host methods): no definition to follow; their arguments are transparent (T2). */
export const BUILTIN_CALLEES = new Set(["push", "set", "get", "has", "add", "delete", "map", "filter", "some", "every", "find", "findIndex", "findLast", "findLastIndex",
  "forEach", "reduce", "sort", "toSorted", "includes", "indexOf", "slice", "concat", "join", "keys", "values", "entries", "from", "of", "assign", "freeze", "stringify",
  "parse", "isInteger", "isSafeInteger", "isFinite", "isNaN", "max", "min", "floor", "ceil", "round", "trunc", "abs", "sign", "hypot", "sqrt", "exp", "expm1", "log",
  "log1p", "pow", "fill", "splice", "unshift", "flat", "flatMap", "startsWith", "endsWith", "padStart", "padEnd", "toFixed", "String", "Number", "Boolean", "BigInt",
  "Array", "Set", "Map", "WeakMap", "Error", "TypeError", "RangeError", "structuredClone", "at", "fromEntries", "hasOwn", "test", "replace", "match", "split",
  "toString", "localeCompare", "isArray", "fround", "atan2", "sin", "cos", "tan", "update", "digest", "createHash", "getOwnPropertyNames", "defineProperty", "is",
  "push", "pop", "shift", "reverse", "toReversed", "with", "clear", "values", "trim", "repeat", "toLowerCase", "toUpperCase", "charCodeAt", "codePointAt", "readFileSync",
  "resolve", "dirname", "normalize", "join", "createRequire", "getBuiltinModule", "inspect", "subarray", "readUInt32BE", "readBigUInt64BE", "writeUInt32BE",
  "fromCharCode", "BigUint64Array", "Uint32Array", "Float64Array", "Int32Array", "Uint8Array", "DataView", "getUint32", "setUint32", "getFloat64", "setFloat64",
  "log2", "cbrt", "acos", "asin", "atan", "sinh", "cosh", "tanh", "random", "now", "isPrototypeOf", "call", "apply", "bind", "then", "catch", "Symbol", "Object",
  "Promise", "keyFor", "sqrt1_2", "clz32", "imul", "hasOwnProperty", "propertyIsEnumerable", "valueOf", "freeze", "isFrozen", "seal", "lastIndexOf", "reduceRight",
  "toSpliced", "copyWithin", "group", "groupBy", "encode", "decode", "toJSON", "normalize", "substring", "substr", "charAt", "matchAll", "search", "trimStart", "trimEnd"]);
const NOT_CALLEES = new Set(["if", "for", "while", "switch", "catch", "function", "return", "typeof", "await", "yield", "with", "in", "of", "new", "delete", "void",
  "else", "do", "case", "throw", "super", "import"]);
const ASSIGNMENT = new Set(["=", "+=", "-=", "*=", "/=", "%=", "**=", "??=", "||=", "&&=", "|=", "&=", "^=", "<<=", ">>=", ">>>="]);
const LITERALS = /^(null|undefined|true|false|Infinity|NaN|this|arguments)$/;
const OPENERS = new Set(["(", "[", "{"]), CLOSERS = new Set([")", "]", "}"]);

/** The end (inclusive) of the expression starting at `from`: the token before the first depth-0 "," or ";", or an unbalanced closer. */
function expressionEnd(tokens, from) {
  let index = from;
  for (let depth = 0; index < tokens.length; index++) {
    const { value, type } = tokens[index];
    if (type !== "punc") continue;
    if (OPENERS.has(value)) depth++;
    else if (CLOSERS.has(value)) { if (depth === 0) break; depth--; }
    else if (depth === 0 && (value === "," || value === ";")) break;
  }
  return index - 1;
}
const isKeyPosition = (tokens, index) => tokens[index + 1]?.value === ":" && ["{", ","].includes(tokens[index - 1]?.value) && tokens[index - 1]?.type === "punc";
const isProperty = (tokens, index) => tokens[index - 1]?.value === "." || tokens[index - 1]?.value === "?.";

/** Analyse the engine: returns { files, sites: [{ key, file, scope, expression, line, name }], unresolved: [{ key, file, scope, callee, line }], stores, usedEdges, usedCuts, locals }. */
export function tickReadSites({ files = engineModules(), carriers = [], edges = {}, cuts: cutList = [], trace = null } = {}) {
  const cuts = new Set(cutList), usedCuts = new Set(), usedEdges = new Set();
  const parsed = files.map(parse);
  const names = new Set(carriers); // acknowledged tick-carrier names (T1 names match TICK_NAME)
  const stores = new Map(); // tick values stored under a property name that is not a tick name: key -> { file, scope, property, line }
  const locals = new Map(parsed.map(p => [p.file, new Map()])); // file -> scope index -> Set(names)
  const returners = new Set(); // "file|scope" of tick-returning functions
  const definitions = new Map(); // function name -> [{ file, scope }]
  const constructors = new Map(); // class name -> [{ file, scope }]
  const importRanges = new Map();
  for (const p of parsed) {
    p.scopes.forEach((scope, index) => {
      if (scope.kind !== "function" || !scope.name) return;
      if (!definitions.has(scope.name)) definitions.set(scope.name, []);
      definitions.get(scope.name).push({ file: p.file, scope: index });
      if (scope.name === "constructor" && p.scopes[scope.parent]?.kind === "class") {
        const cls = p.scopes[scope.parent].name;
        if (!constructors.has(cls)) constructors.set(cls, []);
        constructors.get(cls).push({ file: p.file, scope: index });
      }
    });
    const ranges = [];
    p.tokens.forEach((token, index) => {
      if (token.type !== "id" || (token.value !== "import" && token.value !== "export") || isProperty(p.tokens, index)) return;
      if (p.tokens[index + 1]?.value !== "{" && p.tokens[index + 1]?.value !== "*" && !(token.value === "import" && p.tokens[index + 1]?.type === "id")) return;
      let end = index + 1;
      while (end < p.tokens.length && p.tokens[end].value !== ";") end++;
      if (p.tokens.slice(index, end).some(t => t.value === "from")) ranges.push([index, end]);
    });
    importRanges.set(p.file, ranges);
  }
  const inImport = (p, index) => importRanges.get(p.file).some(([a, b]) => index >= a && index <= b);
  const localOf = (p, scope) => { const map = locals.get(p.file); if (!map.has(scope)) map.set(scope, new Set()); return map.get(scope); };
  const isLocal = (p, index) => {
    const map = locals.get(p.file);
    for (let scope = p.of[index]; scope >= 0; scope = p.scopes[scope].parent) if (map.get(scope)?.has(p.tokens[index].value)) return true;
    return false;
  };
  // the innermost function (or module) scope of a token: tick locals are kept per function, which covers every block of it (conservative for block scoping)
  const functionOf = (p, index) => { let scope = p.of[index]; while (scope > 0 && p.scopes[scope].kind !== "function") scope = p.scopes[scope].parent; return scope; };
  const isSite = (p, index) => {
    const token = p.tokens[index];
    if (token.type !== "id" || isKeyPosition(p.tokens, index) || p.tokens[index - 1]?.value === "function" || inImport(p, index)) return false;
    if (TICK_NAME.test(token.value) || names.has(token.value)) return true;
    return !isProperty(p.tokens, index) && isLocal(p, index);
  };
  // imports per file: local name -> { file, name } (static `import { a, b as c } from "./x"`)
  const imports = new Map();
  for (const p of parsed) {
    const map = new Map();
    for (const [from, to] of importRanges.get(p.file)) {
      const t = p.tokens;
      if (t[from].value !== "import") continue;
      const spec = t.slice(from, to + 1).find((token, at, all) => all[at - 1]?.value === "from" && token.type === "str");
      if (!spec || !/^\./.test(spec.value)) continue;
      const target = relativeTo(p.file, spec.value);
      for (let at = from + 1; at <= to; at++) {
        if (t[at].type !== "id" || t[at].value === "from" || t[at].value === "as" || t[at].value === "import") continue;
        if (t[at - 1]?.value === "as") continue;
        const local = t[at + 1]?.value === "as" ? t[at + 2].value : t[at].value;
        map.set(local, { file: target, name: t[at].value });
      }
    }
    imports.set(p.file, map);
  }
  const byFile = new Map(parsed.map(p => [p.file, p]));
  const functionsNamed = (p, name, { methods = false } = {}) => p.scopes.flatMap((scope, index) => scope.kind === "function" && scope.name === name && Boolean(scope.method) === methods ? [{ file: p.file, scope: index }] : []);
  const scopeIndex = new Map(); // "file::scopePath" -> [{ file, scope }] (function scopes)
  for (const p of parsed) p.scopes.forEach((scope, index) => {
    if (scope.kind !== "function" || !scope.name) return;
    const key = `${p.file}::${scopePathOf(p, index)}`;
    if (!scopeIndex.has(key)) scopeIndex.set(key, []);
    scopeIndex.get(key).push({ file: p.file, scope: index });
  });
  // the callee of a call whose "(" is at `open`, resolved to the definitions visible at the call site:
  //  - a bare call f(...): functions named f in the same file, or the function f exported by the module f is imported from;
  //  - this.m(...) / this.#m(...): the methods named m of the enclosing class;
  //  - new C(...): the constructor of class C (same file or imported);
  //  - any other member call x.m(...): not resolvable from the source alone; resolved only by an acknowledged edge (inventory), else reported.
  const calleeAt = (p, open) => {
    let at = open - 1;
    if (p.tokens[at]?.value === "?.") at--;
    const token = p.tokens[at];
    if (token?.type !== "id" || NOT_CALLEES.has(token.value)) return null;
    // a function or method definition's parameter list is not a call
    const scope = p.scopes[p.of[open]];
    if (scope?.params && scope.params[0] === open) return null;
    const isNew = p.tokens[at - 1]?.value === "new";
    const member = isProperty(p.tokens, at);
    const receiver = member ? p.tokens[at - 2]?.value : null;
    const transparent = !member && /^(Math|Number|String|Boolean|BigInt)$/.test(token.value) || (member && /^(Math|Number|Object|Array|JSON)$/.test(receiver));
    const site = `${p.file}::${scopeName(p, open)}::${member ? "." : ""}${token.value}`;
    const result = { name: token.value, at, site, transparent, builtin: transparent, defs: [], resolved: true };
    if (transparent) return result;
    const edge = Object.hasOwn(edges, site) ? edges[site] : undefined;
    if (edge) {
      usedEdges.add(site);
      // acknowledged targets: "file::scope.path" (parameters by position), "file::scope.path(name)" (that name becomes a tick local of the scope), "none: reason"
      const find = target => scopeIndex.get(target) ?? (() => { throw new Error(`acknowledged edge ${site} -> ${target}: no such function`); })();
      result.defs = edge.filter(target => !/^none:/.test(target) && !/\)$/.test(target)).flatMap(find);
      result.direct = edge.filter(target => !/^none:/.test(target) && /\)$/.test(target)).map(target => { const [, path, name] = /^(.*)\(([^)]*)\)$/.exec(target); return { defs: find(path), name }; });
      result.builtin = true; // nothing else to follow
      return result;
    }
    if (member && receiver === "this") {
      let cls = p.of[open];
      while (cls > 0 && p.scopes[cls].kind !== "class") cls = p.scopes[cls].parent;
      result.defs = p.scopes.flatMap((s, index) => s.kind === "function" && s.name === token.value && s.method && s.parent === cls ? [{ file: p.file, scope: index }] : []);
      result.resolved = result.defs.length > 0;
      return result;
    }
    if (member) {
      const anyEngine = parsed.some(q => q.scopes.some(s => s.kind === "function" && s.name === token.value));
      result.builtin = !anyEngine && BUILTIN_CALLEES.has(token.value);
      result.resolved = result.builtin;
      return result;
    }
    const lookup = (q, name) => isNew ? q.scopes.flatMap((s, index) => s.kind === "function" && s.name === "constructor" && q.scopes[s.parent]?.name === name ? [{ file: q.file, scope: index }] : [])
      : functionsNamed(q, name);
    result.defs = lookup(p, token.value);
    const imported = imports.get(p.file).get(token.value);
    if (!result.defs.length && imported && byFile.has(imported.file)) result.defs = lookup(byFile.get(imported.file), imported.name);
    if (!result.defs.length) { result.builtin = BUILTIN_CALLEES.has(token.value); result.resolved = result.builtin; }
    return result;
  };
  const isReturner = (defs) => defs.some(def => returners.has(`${def.file}|${def.scope}`));
  // does [from, to] carry a tick value (T2)?
  // does [from, to] DERIVE a tick value (T2): at least one site token, and nothing but arithmetic on it: identifiers and member chains, numbers, strings,
  // operators, parentheses, member indexing, calls of transparent callees (Math.*, Number, ...) and of tick-returning engine functions. Object and array literals,
  // functions, `new`, spreads and other calls stop the derivation: the site inside them is inventoried and its entry covers what the expression builds.
  const ARITHMETIC = new Set(["+", "-", "*", "/", "%", "**", "<", ">", "<=", ">=", "===", "!==", "==", "!=", "&&", "||", "??", "!", "?", ":", "(", ")", "[", "]", ".",
    "?.", "~", "&", "|", "^", "<<", ">>", ">>>"]);
  const carries = (p, from, to) => {
    let site = false;
    for (let index = from; index <= to; index++) {
      const token = p.tokens[index];
      if (token.type === "num" || token.type === "str" || token.type === "regex") continue;
      if (token.type === "id") {
        if (/^(new|function|class|await|yield|typeof|void|delete|in|instanceof|async)$/.test(token.value) && !isProperty(p.tokens, index)) {
          if (token.value === "typeof" || token.value === "in" || token.value === "instanceof") continue;
          return false;
        }
        if (isSite(p, index)) site = true;
        continue;
      }
      if (!ARITHMETIC.has(token.value)) return false;
      if (token.value === "[" && !(p.tokens[index - 1]?.type === "id" || [")", "]"].includes(p.tokens[index - 1]?.value))) return false; // array literal
      if (token.value === "(" && p.tokens[index - 1]?.type === "id" && !NOT_CALLEES.has(p.tokens[index - 1].value) || (token.value === "(" && p.tokens[index - 1]?.value === "?.")) {
        const callee = calleeAt(p, index);
        if (!callee) continue;
        if (callee.defs.length) { if (!isReturner(callee.defs)) return false; site = true; continue; }
        if (!callee.transparent && !callee.builtin) return false;
      }
    }
    return site;
  };
  const unresolved = new Map();
  for (let changed = true, rounds = 0; changed; rounds++) {
    if (rounds > 50) throw new Error("tick taint did not reach a fixpoint");
    changed = false;
    const store = (p, at, property) => {
      const key = `${p.file}::${scopeName(p, at)}::${property}`;
      if (!stores.has(key)) stores.set(key, { key, file: p.file, scope: scopeName(p, at), property, line: p.tokens[at].line });
    };
    const mark = (set, name, why) => { if (LITERALS.test(name)) return; if (cuts.has(`${why.file}::${name}`)) { usedCuts.add(`${why.file}::${name}`); return; } if (!set.has(name)) { set.add(name); changed = true; if (trace) trace.push([name, why.at]); } };
    for (const p of parsed) {
      const { tokens } = p;
      for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        if (inImport(p, index)) continue;
        // bindings and assignments
        if (token.type === "punc" && ASSIGNMENT.has(token.value)) {
          const prev = tokens[index - 1];
          const end = expressionEnd(tokens, index + 1);
          if (prev.type === "id") {
            // default values in parameter lists and destructuring patterns are not assignments of a value to prev from the scene's point of view; treat them alike
            if (isProperty(tokens, index - 1)) { if (!TICK_NAME.test(prev.value) && !names.has(prev.value) && carries(p, index + 1, end)) store(p, index - 1, prev.value); }
            else if (!TICK_NAME.test(prev.value) && carries(p, index + 1, end)) mark(localOf(p, functionOf(p, index - 1)), prev.value, { file: `${p.file}::${scopeName(p, index - 1)}`, at: `L ${p.file}:${token.line}` });
          } else if (prev.value === "}" || prev.value === "]") {
            const open = matchingOpenAny(tokens, index - 1);
            if (open < 0 || !carries(p, index + 1, end)) continue;
            for (const name of boundNames(tokens, open, index - 1)) if (!TICK_NAME.test(name)) mark(localOf(p, functionOf(p, index - 1)), name, { file: `${p.file}::${scopeName(p, index - 1)}`, at: `L ${p.file}:${token.line}` });
          }
          continue;
        }
        // object keys and renaming patterns
        if (token.type === "id" && isKeyPosition(tokens, index)) {
          const end = expressionEnd(tokens, index + 2);
          const single = end === index + 2 && tokens[index + 2].type === "id";
          if ((TICK_NAME.test(token.value) || names.has(token.value)) && single && !TICK_NAME.test(tokens[index + 2].value)) mark(localOf(p, functionOf(p, index + 2)), tokens[index + 2].value, { file: `${p.file}::${scopeName(p, index + 2)}`, at: `L ${p.file}:${token.line}` });
          if (!TICK_NAME.test(token.value) && !names.has(token.value) && carries(p, index + 2, end)) store(p, index, token.value);
          continue;
        }
        // returns
        if (token.type === "id" && token.value === "return" && !isProperty(tokens, index)) {
          const end = expressionEnd(tokens, index + 1);
          let scope = p.of[index];
          while (scope > 0 && p.scopes[scope].kind !== "function") scope = p.scopes[scope].parent;
          if (scope > 0 && carries(p, index + 1, end) && !returners.has(`${p.file}|${scope}`)) { returners.add(`${p.file}|${scope}`); changed = true; }
          continue;
        }
        if (token.value === "=>" && tokens[index + 1]?.value !== "{") {
          const scope = p.of[index];
          if (carries(p, index + 1, p.scopes[scope].close) && !returners.has(`${p.file}|${scope}`)) { returners.add(`${p.file}|${scope}`); changed = true; }
          continue;
        }
        // calls
        if (token.value === "(" && token.type === "punc") {
          const callee = calleeAt(p, index);
          if (!callee) continue;
          const close = matchingCloseParen(tokens, index);
          const args = [];
          for (let from = index + 1, at = index + 1, depth = 0; at <= close; at++) {
            const value = tokens[at].value;
            if (at < close && OPENERS.has(value) && tokens[at].type === "punc") depth++;
            else if (at < close && CLOSERS.has(value) && tokens[at].type === "punc") depth--;
            else if (at === close || (depth === 0 && value === ",")) { if (from <= at - 1) args.push([from, at - 1]); from = at + 1; }
          }
          args.forEach(([from, to], position) => {
            if (!carries(p, from, to)) return;
            if (!callee.resolved) {
              if (!unresolved.has(callee.site)) unresolved.set(callee.site, { key: callee.site, file: p.file, scope: scopeName(p, index), callee: callee.name, line: token.line });
              return;
            }
            for (const { defs, name } of callee.direct ?? []) for (const def of defs) mark(localOf(byFile.get(def.file), def.scope), name, { file: `${def.file}::${scopePathOf(byFile.get(def.file), def.scope)}`, at: `E ${callee.site}` });
            const spread = tokens[from].value === "...";
            for (const def of callee.defs) {
              const q = parsed.find(other => other.file === def.file);
              const params = parameters(q.tokens, q.scopes[def.scope]);
              const targets = spread ? params : [params[position] ?? params.find(param => param.rest)].filter(Boolean);
              for (const param of targets) for (const name of param.names) if (!TICK_NAME.test(name)) mark(localOf(q, def.scope), name, { file: `${q.file}::${scopePathOf(q, def.scope)}`, at: `P ${p.file}:${token.line} -> ${q.file}` });
            }
          });
        }
      }
    }
  }
  // sites
  const sites = [];
  for (const p of parsed) {
    const counts = new Map();
    p.tokens.forEach((token, index) => {
      if (!isSite(p, index)) return;
      const scope = scopeName(p, index);
      const expression = expressionAt(p.tokens, index);
      const base = `${p.file}::${scope}::${expression}`;
      const n = (counts.get(base) ?? 0) + 1;
      counts.set(base, n);
      sites.push({ key: n === 1 ? base : `${base}@${n}`, file: p.file, scope, expression, line: token.line, name: token.value });
    });
  }
  return { files, sites, unresolved: [...unresolved.values()], stores: [...stores.values()], usedEdges: [...usedEdges], usedCuts: [...usedCuts], locals };
}
const scopePathOf = (p, scope) => {
  const names = [];
  for (let at = scope; at >= 0; at = p.scopes[at].parent) if (p.scopes[at].name && p.scopes[at].kind !== "block") names.push(p.scopes[at].name);
  return names.reverse().join(".") || "<module>";
};
const relativeTo = (from, spec) => { const parts = from.split("/").slice(0, -1); for (const part of spec.split("/")) { if (part === "..") parts.pop(); else if (part !== ".") parts.push(part); } return parts.join("/"); };
const scopeName = (p, index) => {
  const names = [];
  for (let at = p.of[index]; at >= 0; at = p.scopes[at].parent) if (p.scopes[at].name && p.scopes[at].kind !== "block") names.push(p.scopes[at].name);
  return names.reverse().join(".") || "<module>";
};
function matchingCloseParen(tokens, open) {
  for (let index = open, depth = 0; index < tokens.length; index++) {
    if (tokens[index].type !== "punc") continue;
    if (OPENERS.has(tokens[index].value)) depth++;
    else if (CLOSERS.has(tokens[index].value) && --depth === 0) return index;
  }
  return tokens.length - 1;
}
function matchingOpenAny(tokens, close) {
  for (let index = close, depth = 0; index >= 0; index--) {
    if (tokens[index].type !== "punc") continue;
    if (CLOSERS.has(tokens[index].value)) depth++;
    else if (OPENERS.has(tokens[index].value) && --depth === 0) return index;
  }
  return -1;
}
const STOP = new Set([";", "{", "}"]);
/** The normalized expression of the site at `index`: its member chain plus up to 4 tokens of context on each side, inside the statement. */
export function expressionAt(tokens, index) {
  let start = index;
  while (start >= 2 && (tokens[start - 1].value === "." || tokens[start - 1].value === "?.") && (tokens[start - 2].type === "id" || tokens[start - 2].value === "]" || tokens[start - 2].value === ")")) {
    if (tokens[start - 2].type !== "id") break;
    start -= 2;
  }
  let end = index;
  let left = start;
  for (let n = 0; n < 4 && left > 0 && !STOP.has(tokens[left - 1].value); n++) left--;
  let right = end;
  for (let n = 0; n < 4 && right < tokens.length - 1 && !STOP.has(tokens[right + 1].value); n++) right++;
  return render(tokens.slice(left, right + 1));
}
const render = tokens => tokens.map((token, at) => {
  const text = token.type === "str" ? JSON.stringify(token.value) : token.value;
  const glue = at === 0 || token.value === "." || token.value === "?." || tokens[at - 1].value === "." || tokens[at - 1].value === "?." ? "" : " ";
  return glue + text;
}).join("");
