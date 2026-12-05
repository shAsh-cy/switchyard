import { EventKind, InvariantID } from "../../gen/constants.ts";
import type { LoadedRun } from "../../engine/session/recorderSession.ts";
import type { ReplayState } from "../../engine/state/replay.ts";
import { invariantName } from "../../engine/model/describe.ts";
import { Status, TextButton } from "../components/index.ts";

export interface InvariantsTabProps {
  readonly run: LoadedRun;
  readonly state: ReplayState;
}

const ALL = Object.values(InvariantID).filter((v) => v !== 0);
const QUIESCENCE = new Set<number>([InvariantID.InvI7, InvariantID.InvI8, InvariantID.InvI9]);

export function InvariantsTab({ run, state }: InvariantsTabProps) {
  const d = run.decoder;
  const atEnd = state.seq === d.length && d.length > 0 && d.kind(d.length) === EventKind.EvEnd;
  return (
    <div>
      <p className="mb-2 text-xs text-muted">
        I1 to I6 are checked after every event. I7 to I9 are checked at quiescence, after the heal phase.
      </p>
      <ul className="space-y-2">
        {ALL.map((id) => {
          const v = state.violations.find((x) => x.invariant === id);
          let status: React.ReactNode;
          if (v !== undefined) {
            status = (
              <TextButton
                onClick={() => {
                  run.controller.seek(v.seq);
                }}
              >
                <Status tone="violation">violated at event {v.seq}</Status>
              </TextButton>
            );
          } else if (QUIESCENCE.has(id) && !(atEnd && state.violations.length === 0)) {
            status = <Status tone="muted">{state.violations.length > 0 ? "not reached: run stopped" : "checked at quiescence"}</Status>;
          } else {
            status = <Status tone="ok">holds</Status>;
          }
          return (
            <li key={id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
              <span>{invariantName(id)}</span>
              <span className="text-sm" data-testid={`inv-I${id}`}>{status}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
