import type { ViolationExplanation } from "../../engine/model/explain.ts";
import { Button, Card, Shape } from "../components/index.ts";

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
    <Card edge="violation" aria-labelledby="violation-title" data-testid="violation-card">
      <h2 id="violation-title" className="flex items-start gap-2 text-md font-semibold">
        <span className="mt-1.5"><Shape tone="violation" size={12} /></span>
        <span>{text.headline}</span>
      </h2>
      <p className="mt-1 text-muted">Stopped at event <span className="num text-text">{seq}</span>. {text.detail}</p>
      <p className="mt-1 text-sm"><span className="font-semibold">Rule: </span>{text.rule}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="primary" icon="step-back" onClick={onCause} data-testid="step-to-cause">Step back to cause</Button>
        <Button icon="jump-start" onClick={onReplay}>Replay</Button>
        <Button icon="copy" onClick={onCopy}>{copied ? "Link copied" : "Copy link"}</Button>
      </div>
    </Card>
  );
}
