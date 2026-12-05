import { useMemo } from "react";
import { parseGoDiff, type DiffLineKind, type GoToken } from "../../engine/model/goDiff.ts";

/**
 * Syntax colours. The diff borrows the lane accents, which meet 4.5:1 on the
 * diff's backgrounds in both themes (syntax.test.ts); comments are muted.
 */
export const SYNTAX: Readonly<Record<Exclude<GoToken, "plain">, string>> = {
  keyword: "--lane-switch",
  string: "--lane-bank1",
  number: "--lane-bank-extra",
  func: "--lane-psp",
  type: "--lane-bank2",
  comment: "--text-muted",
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
      <pre className="overflow-x-auto rounded-sm border border-border bg-bg py-2 text-xs leading-5" data-testid="diff">
        {lines.map((l, i) => (
          // File and hunk headers wrap, so their function name is never cut; code lines scroll.
          <span
            key={i}
            className={l.kind === "file" || l.kind === "hunk" ? "block pr-3 whitespace-pre-wrap [overflow-wrap:anywhere]" : "block min-w-max pr-3"}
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
                <span key={j} data-token={s.token} style={{ color: `var(${SYNTAX[s.token]})`, fontStyle: s.token === "comment" ? "italic" : undefined }}>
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
