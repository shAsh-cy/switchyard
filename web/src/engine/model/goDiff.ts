/** The kind of one line of a unified diff. */
export type DiffLineKind = "file" | "hunk" | "add" | "del" | "context";

/** The syntax class of a piece of Go source. */
export type GoToken = "keyword" | "string" | "comment" | "number" | "func" | "type" | "plain";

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

// One alternative per token class, tried left to right at each position.
const TOKEN = /(\/\/.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"?|`[^`]*`?|'(?:[^'\\]|\\.)*'?)|(\b(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d+)?)\b)|([A-Za-z_][A-Za-z0-9_]*)/gy;

/** Splits one line of Go into syntax spans. A small tokenizer for display: no parsing, no state across lines. */
export function tokenizeGo(line: string): Span[] {
  const spans: Span[] = [];
  let plain = "";
  const flush = () => {
    if (plain !== "") spans.push({ text: plain, token: "plain" });
    plain = "";
  };
  let i = 0;
  while (i < line.length) {
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(line);
    if (m === null) {
      plain += line[i] ?? "";
      i++;
      continue;
    }
    const [text, comment, str, num, ident] = m;
    let token: GoToken = "plain";
    if (comment !== undefined) token = "comment";
    else if (str !== undefined) token = "string";
    else if (num !== undefined) token = "number";
    else if (ident !== undefined) {
      if (KEYWORDS.has(ident)) token = "keyword";
      else if (TYPES.has(ident)) token = "type";
      else if (line[i + ident.length] === "(") token = "func";
    }
    if (token === "plain") plain += text;
    else {
      flush();
      spans.push({ text, token });
    }
    i += text.length;
  }
  flush();
  return spans;
}

/** Parses a unified diff of Go source into lines with syntax spans. */
export function parseGoDiff(diff: string): DiffLine[] {
  const lines = diff.replace(/\n$/, "").split("\n");
  return lines.map((line): DiffLine => {
    if (line.startsWith("+++ ") || line.startsWith("--- ")) return { kind: "file", sign: "", spans: [{ text: line, token: "plain" }] };
    if (line.startsWith("@@")) return { kind: "hunk", sign: "", spans: [{ text: line, token: "plain" }] };
    const sign = line.slice(0, 1);
    const kind: DiffLineKind = sign === "+" ? "add" : sign === "-" ? "del" : "context";
    // Tabs are shown as four spaces so that indentation stays readable in a narrow column.
    return { kind, sign: kind === "context" ? " " : sign, spans: tokenizeGo(line.slice(1).replaceAll("\t", "    ")) };
  });
}
