import type { Inspection, InvariantStanding } from "../../engine/state/inspection.ts";
import { Status, TextButton, type Tone } from "../components/index.ts";

export interface InvariantsTabProps {
  /** The checker after the event shown (RecorderSession.inspection). */
  readonly ledger: Inspection;
  /** Moves the playhead to a violation. */
  readonly onSeek: (seq: number) => void;
}

const STANDING: Readonly<Record<Exclude<InvariantStanding, "violated">, [Tone, string]>> = {
  "at quiescence": ["muted", "checked at quiescence"],
  "not reached": ["muted", "not reached: run stopped"],
  holds: ["ok", "holds"],
};

export function InvariantsTab({ ledger, onSeek }: InvariantsTabProps) {
  return (
    <div>
      <p className="mb-2 text-xs text-muted">
        I1 to I6 are checked after every event. I7 to I9 are checked at quiescence, after the heal phase.
      </p>
      <ul className="space-y-2">
        {ledger.invariants.map((r) => {
          const seq = r.seq;
          const [tone, text] = r.standing === "violated" ? ["violation" as const, ""] : STANDING[r.standing];
          return (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
              <span>{r.name}</span>
              <span className="text-sm" data-testid={`inv-I${String(r.id)}`}>
                {seq === null ? (
                  <Status tone={tone}>{text}</Status>
                ) : (
                  <TextButton
                    onClick={() => {
                      onSeek(seq);
                    }}
                  >
                    <Status tone="violation">violated at event {seq}</Status>
                  </TextButton>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
