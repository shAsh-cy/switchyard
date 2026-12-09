import { useMemo } from "react";
import { parseGoDiff, type DiffLineKind, type GoToken } from "../../engine/model/goDiff.ts";

/**
 * Syntax colours, one per token class: keywords (also bold), called
 * functions, types, literals, plain identifiers in the text colour, comments
 * (also italic) and punctuation muted. Each meets 4.5:1 on the diff's
 * backgrounds in both themes (syntax.test.ts).
 */
export const SYNTAX: Readonly<Record<Exclude<GoToken, "plain">, string>> = {
  keyword: "--syn-keyword",
  func: "--syn-func",
  type: "--syn-type",
  string: "--syn-literal",
  number: "--syn-literal",
  ident: "--text",
  comment: "--text-muted",
  punct: "--text-muted",
};

const SYNTAX_STYLE: Readonly<Partial<Record<GoToken, { fontWeight?: number; fontStyle?: string }>>> = {
  keyword: { fontWeight: 600 },
  comment: { fontStyle: "italic" },
};

/** Line backgrounds: added lines on the ok background, removed lines on the violation background. */
export const LINE_BG: Readonly<Record<DiffLineKind, string>> = {
  file: "--bg",
  hunk: "--surface-2",
  add: "--ok-bg",
  del: "--violation-bg",
  context: "--bg",
};

const SIGN_COLOR: Readonly<Record<DiffLineKind, string>> = {
  file: "--text-muted",
  hunk: "--text-muted",
  add: "--ok",
  del: "--violation",
  context: "--text-muted",
};

/** A Go diff with syntax colour; + lines are the code with the mutation on, - lines with it off. */
export function DiffView({ diff, label }: { readonly diff: string; readonly label: string }) {
  const lines = useMemo(() => parseGoDiff(diff), [diff]);
  return (
    <figure className="min-w-0">
      <figcaption className="sr-only">{label}</figcaption>
      <pre className="overflow-x-auto rounded-sm border border-border bg-bg py-2 text-xs leading-5 max-sm:[tab-size:4]" data-testid="diff">
        {lines.map((l, i) => (
          // File and hunk headers wrap, so their function name is never cut, with a hanging indent so a
          // wrapped line starts after the gutter. Code lines scroll on a wider screen; on a phone they wrap too, each
          // continuation indented 16 px past the gutter, so a line is never cut at the screen's edge (design review 11,
          // K8).
          <span
            key={i}
            className={l.kind === "file" || l.kind === "hunk" ? "block pr-3 pl-6 -indent-6 whitespace-pre-wrap [overflow-wrap:anywhere]" : "block pr-3 max-sm:pl-10 max-sm:-indent-10 max-sm:whitespace-pre-wrap max-sm:[overflow-wrap:anywhere] sm:min-w-max"}
            style={{ background: `var(${LINE_BG[l.kind]})` }}
            data-kind={l.kind}
          >
            <span className="inline-block w-6 text-center select-none" style={{ color: `var(${SIGN_COLOR[l.kind]})` }} aria-hidden={l.kind === "context"}>
              {l.sign === " " ? "" : l.sign}
            </span>
            {l.spans.map((s, j) =>
              s.token === "plain" ? (
                <span key={j} className={l.kind === "file" || l.kind === "hunk" ? "text-muted" : undefined}>{s.text}</span>
              ) : (
                <span key={j} data-token={s.token} style={{ color: `var(${SYNTAX[s.token]})`, ...SYNTAX_STYLE[s.token] }}>
                  {s.text}
                </span>
              ),
            )}
          </span>
        ))}
      </pre>
    </figure>
  );
}
