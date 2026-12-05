/** The kind of one line of a unified diff. */
export type DiffLineKind = "file" | "hunk" | "add" | "del" | "context";

/**
 * The syntax class of a piece of Go source: keywords, literals (strings and
 * numbers), comments, called functions, types, other identifiers, operators
 * and punctuation, and whitespace ("plain").
 */
export type GoToken = "keyword" | "string" | "comment" | "number" | "func" | "type" | "ident" | "punct" | "plain";

export interface Span {
  readonly text: string;
  readonly token: GoToken;
}

export interface DiffLine {
  readonly kind: DiffLineKind;
  /** "+", "-", " ", or "" for header lines. */
  readonly sign: string;
  readonly spans: readonly Span[];
}

const KEYWORDS = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for", "func", "go", "goto",
  "if", "import", "interface", "map", "package", "range", "return", "select", "struct", "switch", "type", "var",
  "nil", "true", "false", "iota",
]);

const TYPES = new Set([
  "bool", "byte", "error", "int", "int8", "int16", "int32", "int64", "uint", "uint8", "uint16", "uint32", "uint64",
  "uintptr", "string", "rune", "any",
]);

// One alternative per token class, tried left to right at each position:
// comment, string or rune, number, identifier, whitespace, one operator or
// punctuation character.
const TOKEN = /(\/\/.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"?|`[^`]*`?|'(?:[^'\\]|\\.)*'?)|(\b(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d+)?)\b)|([A-Za-z_][A-Za-z0-9_]*)|(\s+)|([^\sA-Za-z0-9_"'`])/gy;

/**
 * Whether the identifier at position i is in a type position: directly after
 * "*" or "[]" that themselves follow a space, "(", ",", "[" or the line start
 * ("(b *Bank)", "[]*txnRec"), so "a*b" stays a product; or after another
 * name that is not a keyword and a space, as in a declaration or a parameter
 * list ("id core.TxnID", "var n int"); or a result type after a function's
 * parameters.
 */
function typePosition(line: string, i: number): boolean {
  const before = line.slice(0, i);
  if (/(^|[\s(,[])(\*|\[\])+$/.test(before)) return true;
  // A function's result type, after its parameters: "func (b *Bank) open(m *core.Message) error".
  if (/^\s*func\b/.test(line) && /\)\s+\(?$/.test(before)) return true;
  const name = /(?:^|[^A-Za-z0-9_.])([A-Za-z_][A-Za-z0-9_]*)\s+$/.exec(before)?.[1];
  return name !== undefined && !KEYWORDS.has(name);
}

/**
 * The class of an identifier at position i. Builtin types, a name in a type
 * position, and the name after a package qualifier in such a place
 * ("*core.Message") are types; otherwise a name before "(" is a call.
 */
function identToken(line: string, i: number, ident: string, typeNext: boolean): GoToken {
  if (KEYWORDS.has(ident)) return "keyword";
  if (TYPES.has(ident)) return "type";
  if (line[i + ident.length] === "(") return "func";
  if (typeNext) return "type";
  return "ident";
}

/** Splits one line of Go into syntax spans. A small tokenizer for display: no parsing, no state across lines. */
export function tokenizeGo(line: string): Span[] {
  const spans: Span[] = [];
  const push = (text: string, token: GoToken) => {
    const last = spans.at(-1);
    if (last?.token === token && (token === "plain" || token === "punct")) spans[spans.length - 1] = { text: last.text + text, token };
    else spans.push({ text, token });
  };
  let i = 0;
  // Set after a package qualifier in a type position, so the qualified name is the type.
  let typeNext = false;
  while (i < line.length) {
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(line);
    if (m === null) {
      push(line[i] ?? "", "punct");
      i++;
      continue;
    }
    const [text, comment, str, num, ident, space] = m;
    let token: GoToken = "punct";
    if (comment !== undefined) token = "comment";
    else if (str !== undefined) token = "string";
    else if (num !== undefined) token = "number";
    else if (ident !== undefined) {
      const qualifier = line[i + ident.length] === "." && /^[a-z]/.test(ident);
      const want: boolean = typeNext || typePosition(line, i);
      token = qualifier && want ? "ident" : identToken(line, i, ident, want && !qualifier);
      typeNext = qualifier && want;
    } else if (space !== undefined) token = "plain";
    if (ident === undefined && text !== ".") typeNext = false;
    push(text, token);
    i += text.length;
  }
  return spans;
}

/** A hunk header, "@@ file:line signature @@", with the signature coloured as Go. */
function hunkSpans(line: string): Span[] {
  const m = /^(@@ \S+ )(.*?)( @@)$/.exec(line);
  if (m === null) return [{ text: line, token: "plain" }];
  return [{ text: m[1] ?? "", token: "plain" }, ...tokenizeGo(m[2] ?? ""), { text: m[3] ?? "", token: "plain" }];
}

/** Parses a unified diff of Go source into lines with syntax spans. */
export function parseGoDiff(diff: string): DiffLine[] {
  const lines = diff.replace(/\n$/, "").split("\n");
  return lines.map((line): DiffLine => {
    if (line.startsWith("+++ ") || line.startsWith("--- ")) return { kind: "file", sign: "", spans: [{ text: line, token: "plain" }] };
    if (line.startsWith("@@")) return { kind: "hunk", sign: "", spans: hunkSpans(line) };
    const sign = line.slice(0, 1);
    const kind: DiffLineKind = sign === "+" ? "add" : sign === "-" ? "del" : "context";
    // Tabs are shown as four spaces so that indentation stays readable in a narrow column.
    return { kind, sign: kind === "context" ? " " : sign, spans: tokenizeGo(line.slice(1).replaceAll("\t", "    ")) };
  });
}
