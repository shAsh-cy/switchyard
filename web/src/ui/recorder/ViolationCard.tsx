import type { ViolationExplanation } from "../../engine/model/explain.ts";
import { Shape } from "../common/Status.tsx";

export interface ViolationCardProps {
  readonly seq: number;
  readonly text: ViolationExplanation;
  readonly onCause: () => void;
  readonly onReplay: () => void;
  readonly onCopy: () => void;
  readonly copied: boolean;
}

/** The freeze-frame card shown while playback is stopped on a violation. */
export function ViolationCard({ seq, text, onCause, onReplay, onCopy, copied }: ViolationCardProps) {
  return (
    <section
      className="panel border-l-4 p-3"
      style={{ borderLeftColor: "var(--bad)" }}
      aria-labelledby="violation-title"
      data-testid="violation-card"
    >
      <h2 id="violation-title" className="flex items-start gap-2 text-base font-semibold">
        <span className="mt-1"><Shape tone="bad" size={12} /></span>
        <span>{text.headline}</span>
      </h2>
      <p className="mt-1 text-dim">Stopped at event <span className="num text-text">{seq}</span>. {text.detail}</p>
      <p className="mt-1 text-sm"><span className="font-semibold">Rule: </span>{text.rule}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="btn" onClick={onCause} data-testid="step-to-cause">Step back to cause</button>
        <button type="button" className="btn" onClick={onReplay}>Replay</button>
        <button type="button" className="btn" onClick={onCopy}>{copied ? "Link copied" : "Copy link"}</button>
      </div>
    </section>
  );
}
