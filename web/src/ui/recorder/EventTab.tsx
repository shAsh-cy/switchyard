import type { LoadedRun, RecorderSession } from "../../engine/session/recorderSession.ts";
import { describeEvent } from "../../engine/model/describe.ts";
import { eventFields } from "../../engine/model/eventFields.ts";
import { Checkbox, TextButton } from "../components/index.ts";

export interface EventTabProps {
  readonly session: RecorderSession;
  readonly run: LoadedRun;
  readonly seq: number;
  readonly chainOn: boolean;
}

export function EventTab({ session, run, seq, chainOn }: EventTabProps) {
  if (seq < 1) {
    return <p className="text-muted">Before the first event. Step forward or click an event on the timeline.</p>;
  }
  const d = run.decoder;
  const chain = run.index.causalChain(seq).reverse();
  return (
    <div className="space-y-3">
      <p className="font-semibold">{describeEvent(d, seq)}</p>
      <dl className="num grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs" data-testid="event-fields">
        {eventFields(d, seq, run.model.endNs).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="break-all">{v}</dd>
          </div>
        ))}
      </dl>
      <div>
        <div className="mb-1 flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Causal chain ({chain.length} events)</h3>
          <span className="text-xs">
            <Checkbox
              label="Highlight on timeline"
              checked={chainOn}
              onChange={(e) => {
                session.setFocus(seq);
                session.showChain(e.target.checked);
              }}
            />
          </span>
        </div>
        <ol className="num space-y-0.5 text-xs">
          {chain.map((s) => (
            <li key={s} className={s === seq ? "font-semibold" : ""}>
              <TextButton
                onClick={() => {
                  run.controller.seek(s);
                  session.setFocus(s);
                }}
              >
                event {s}
              </TextButton>{" "}
              {describeEvent(d, s)}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
