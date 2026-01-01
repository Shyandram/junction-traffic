const MAX_SOURCE_LENGTH = 32 * 1024 * 1024;
const MAX_DEPTH = 128;
const MAX_ELEMENTS = 500_000;
const MAX_ATTRIBUTES = 128;

// XML 1.0 NameStartChar / NameChar, with namespaces preserved as literal names.
const NAME_START = ":A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D" +
  "\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF" +
  "\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}";
const NAME = new RegExp("[" + NAME_START + "][" + NAME_START + "0-9.\\u00B7\\u0300-\\u036F\\u203F-\\u2040-]*", "uy");
const INVALID_CHAR = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const XML_DECLARATION = /^<\?xml[ \t\n]+version[ \t\n]*=[ \t\n]*(?:"1\.0"|'1\.0')(?:[ \t\n]+encoding[ \t\n]*=[ \t\n]*(?:"[Uu][Tt][Ff]-8"|'[Uu][Tt][Ff]-8'))?(?:[ \t\n]+standalone[ \t\n]*=[ \t\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\n]*\?>/;
const ENTITIES = new Map([["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"]]);

function isSpace(char) {
  return char === " " || char === "\n" || char === "\t";
}

function validCodePoint(code) {
  return code === 9 || code === 10 || code === 13 ||
    (code >= 0x20 && code <= 0xD7FF) || (code >= 0xE000 && code <= 0xFFFD) ||
    (code >= 0x10000 && code <= 0x10FFFF);
}

/**
 * Read a bounded XML 1.0 map tree from decoded UTF-8 text.
 * Element names are verbatim. Text is direct character data, excluding children.
 */
export function parseMapXml(source) {
  if (typeof source !== "string") throw new TypeError("Expected XML source text as a string");
  if (source.length > MAX_SOURCE_LENGTH) throw new RangeError("Map XML source exceeds the 32 Mi code-unit limit");

  const xml = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const stack = [];
  let cursor = 0;
  let root;
  let elements = 0;

  function fail(message, at = cursor) {
    let line = 1;
    let lineStart = 0;
    for (let index = xml.indexOf("\n"); index >= 0 && index < at; index = xml.indexOf("\n", index + 1)) {
      line++;
      lineStart = index + 1;
    }
    throw new SyntaxError("Invalid map XML at line " + line + ", column " + (at - lineStart + 1) + ": " + message);
  }

  function readName() {
    NAME.lastIndex = cursor;
    const match = NAME.exec(xml);
    if (!match) fail("expected an XML name");
    cursor = NAME.lastIndex;
    return match[0];
  }

  function skipSpace() {
    const start = cursor;
    while (isSpace(xml[cursor])) cursor++;
    return cursor > start;
  }

  function readTo(delimiter, message) {
    const end = xml.indexOf(delimiter, cursor);
    if (end === -1) fail(message);
    const value = xml.slice(cursor, end);
    cursor = end + delimiter.length;
    return value;
  }

  function decode(value, offset) {
    return value.replace(/&(?:(#[0-9]+|#x[0-9A-Fa-f]+|[A-Za-z]+);)?/g, (_, name, index) => {
      if (!name) fail("malformed XML entity reference", offset + index);
      if (name.startsWith("#")) {
        const hex = name.startsWith("#x");
        const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
        if (!validCodePoint(code)) fail("invalid XML character reference", offset + index);
        return String.fromCodePoint(code);
      }
      if (!ENTITIES.has(name)) fail("unsupported XML entity: " + name, offset + index);
      return ENTITIES.get(name);
    });
  }

  function openElement() {
    cursor++;
    const name = readName();
    if (stack.length >= MAX_DEPTH) fail("element nesting exceeds limit");
    if (++elements > MAX_ELEMENTS) fail("element count exceeds limit");
    const attributes = Object.create(null);
    let attributeCount = 0;
    let empty = false;
    for (;;) {
      const separated = skipSpace();
      if (xml.startsWith("/>", cursor)) {
        cursor += 2;
        empty = true;
        break;
      }
      if (xml[cursor] === ">") {
        cursor++;
        break;
      }
      if (!separated) fail("expected whitespace before an attribute or the end of a start tag");
      if (++attributeCount > MAX_ATTRIBUTES) fail("too many attributes on element " + name);
      const attribute = readName();
      if (Object.hasOwn(attributes, attribute)) fail("duplicate attribute " + attribute);
      skipSpace();
      if (xml[cursor] !== "=") fail("expected '=' after attribute " + attribute);
      cursor++;
      skipSpace();
      const quote = xml[cursor];
      if (quote !== '"' && quote !== "'") fail("expected a quoted attribute value");
      const start = ++cursor;
      const raw = readTo(quote, "unclosed attribute value");
      if (raw.includes("<")) fail("'<' is not allowed in an attribute value", start + raw.indexOf("<"));
      attributes[attribute] = decode(raw.replace(/[\t\n]/g, " "), start);
    }

    const node = { name, attributes, children: [], text: "" };
    if (stack.length) stack.at(-1).children.push(node);
    else {
      if (root) fail("expected exactly one root element");
      root = node;
    }
    if (!empty) stack.push(node);
  }

  function closeElement() {
    cursor += 2;
    const name = readName();
    skipSpace();
    if (xml[cursor] !== ">") fail("expected '>' after closing tag");
    if (!stack.length) fail("unexpected closing tag " + name);
    if (stack.at(-1).name !== name) fail("mismatched closing tag " + name + ", expected " + stack.at(-1).name);
    cursor++;
    stack.pop();
  }

  function readText() {
    const start = cursor;
    const next = xml.indexOf("<", cursor);
    cursor = next === -1 ? xml.length : next;
    const raw = xml.slice(start, cursor);
    if (!stack.length) {
      if (/[^ \t\n]/.test(raw)) fail("character data outside the root element", start);
      return;
    }
    if (raw.includes("]]>")) fail("']]>' is not allowed in character data", start + raw.indexOf("]]>"));
    stack.at(-1).text += decode(raw, start);
  }

  const invalid = xml.search(INVALID_CHAR);
  if (invalid !== -1) fail("forbidden XML character", invalid);
  if (/^<\?xml(?=[ \t\n?])/.test(xml)) {
    const declaration = XML_DECLARATION.exec(xml);
    if (!declaration) fail("expected an XML 1.0 declaration with UTF-8 encoding");
    cursor = declaration[0].length;
  }

  while (cursor < xml.length) {
    if (xml[cursor] !== "<") readText();
    else if (xml.startsWith("</", cursor)) closeElement();
    else if (xml.startsWith("<!--", cursor)) {
      const start = cursor;
      cursor += 4;
      const comment = readTo("-->", "unclosed XML comment");
      if (comment.includes("--") || comment.endsWith("-")) fail("invalid XML comment", start);
    } else if (xml.startsWith("<![CDATA[", cursor)) {
      if (!stack.length) fail("CDATA outside the root element");
      cursor += 9;
      stack.at(-1).text += readTo("]]>", "unclosed CDATA section");
    } else if (xml.startsWith("<?", cursor)) {
      cursor += 2;
      const target = readName();
      if (target.toLowerCase() === "xml") fail("misplaced XML declaration");
      fail("unsupported processing instruction: " + target);
    } else if (xml.startsWith("<!", cursor)) {
      fail("unsupported markup declaration. DOCTYPE and DTDs are forbidden");
    } else openElement();
  }

  if (stack.length) fail("unclosed element " + stack.at(-1).name);
  if (!root) fail("missing root element");
  return root;
}
