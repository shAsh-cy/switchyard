import { useState } from "react";
import { invariantName } from "../../engine/model/describe.ts";
import {
  ACTORS,
  actorOf,
  byInvariant,
  firedCounts,
  formatMs,
  matches,
  tableInvariants,
  undetected,
  mutationNotes,
  reasonParts,
  undetectedReason,
  type Actor,
  type GalleryFilter,
} from "../../engine/model/mutationFacets.ts";
import { mutationTable, type MutationRow, type MutationTable } from "../../engine/model/mutationTable.ts";
import { isMutationName } from "../../engine/sim/params.ts";
import { defaultUrlState, formatUrlState } from "../../engine/url/urlState.ts";
import { useServices } from "../services.ts";
import { Button, Card, Chip, Select, Stat, Status } from "../components/index.ts";
import { DiffView } from "./DiffView.tsx";
import { REPO } from "../how/links.ts";

/** An undetected mutation's explanation, with each "ADR nnnn" linked to the decision records. */
function Reason({ text }: { readonly text: string }) {
  return (
    <>
      {reasonParts(text).map((p, i) =>
        p.adr === undefined ? (
          <span key={i}>{p.text}</span>
        ) : (
          <a key={i} className="text-accent underline-offset-2 hover:underline" href={`${REPO}/tree/main/docs/adr`} data-adr={p.adr}>
            {p.text}
          </a>
        ),
      )}
    </>
  );
}

/** The columns of the table, shared by its header and its rows. */
const COLUMNS = "md:grid-cols-[minmax(0,1fr)_9rem_minmax(0,12rem)_5.5rem_6rem_9.5rem] xl:grid-cols-[minmax(0,1fr)_11rem_minmax(0,14rem)_6rem_6.5rem_10rem]";

/** The name of an invariant code: "I3" is "I3 atomicity". */
const codeName = (code: string) => invariantName(Number(code.slice(1)));

export function BugGalleryPage({ table = mutationTable }: { readonly table?: MutationTable }) {
  const [filter, setFilter] = useState<GalleryFilter>({ actor: null, invariant: null });
  const t = table;
  const shown = t.mutations.filter((m) => matches(m, filter));
  const missed = t.mutations.filter((m) => undetected(t, m));
  const detected = t.mutations.length - missed.length;
  const actors = ACTORS.filter((a) => t.mutations.some((m) => actorOf(m) === a));
  const invariants = tableInvariants(t);

  return (
    <div className="space-y-4">
      <Card className="space-y-4">
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold">Bug gallery</h1>
            <p className="mt-1 max-w-prose text-muted">
              Each mutation is a deliberate bug compiled into the simulator with the <code className="num">mutation</code> build
              tag. A search runs seeds until an invariant breaks; the table below is what the checkers caught.
            </p>
          </div>
          {t.measured && (
            <dl className="grid grid-cols-3 gap-x-6 gap-y-2" data-testid="gallery-summary">
              <Stat label="Mutations" value={t.mutations.length} />
              <Stat label="Detected" value={`${String(detected)} of ${String(t.mutations.length)}`} />
              <Stat label="Searches each" value={t.searches} />
            </dl>
          )}
        </div>
        <p className="text-sm" data-testid="table-status">
          {t.measured ? (
            <>
              <Status tone="ok">Measured</Status>{" "}
              <span className="text-muted">
                {t.generated_at ?? ""} at commit <span className="num">{(t.commit ?? "unknown").slice(0, 12)}</span>, {t.searches}{" "}
                searches per mutation, up to {t.max_seeds.toLocaleString("en-US")} seeds each. Command:{" "}
                <code className="num">{t.command ?? ""}</code>
              </span>
            </>
          ) : (
            <>
              <Status tone="muted">Not yet measured</Status>{" "}
              <span className="text-muted">The mutation table has not been generated yet, so no detection numbers are shown.</span>
            </>
          )}
        </p>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3" role="group" aria-label="Filters">
          <div>
            <p className="ui-label" id="actor-filter">Actor</p>
            <div className="flex flex-wrap gap-2" role="group" aria-labelledby="actor-filter">
              <Button size="sm" aria-pressed={filter.actor === null} onClick={() => { setFilter({ ...filter, actor: null }); }}>All</Button>
              {actors.map((a) => (
                <Button key={a} size="sm" aria-pressed={filter.actor === a} onClick={() => { setFilter({ ...filter, actor: filter.actor === a ? null : a }); }} data-testid={`actor-${a}`}>
                  {a} <span className="num text-muted">{t.mutations.filter((m) => actorOf(m) === a).length}</span>
                </Button>
              ))}
            </div>
          </div>
          <Select
            id="invariant-filter"
            label="Invariant"
            value={filter.invariant ?? ""}
            onChange={(e) => { setFilter({ ...filter, invariant: e.target.value === "" ? null : e.target.value }); }}
          >
            <option value="">All invariants</option>
            {invariants.map((c) => <option key={c} value={c}>{codeName(c)}</option>)}
          </Select>
          <p className="text-sm text-muted" data-testid="gallery-count" aria-live="polite">
            Showing {shown.length} of {t.mutations.length}
          </p>
        </div>
      </Card>

      {missed.length > 0 && (
        <Card edge="violation" aria-labelledby="missed-title" data-testid="undetected">
          <h2 id="missed-title" className="flex flex-wrap items-center gap-2 text-md font-semibold">
            <Status tone="violation">{missed.length === 1 ? "1 mutation went undetected" : `${String(missed.length)} mutations went undetected`}</Status>
          </h2>
          <ul className="mt-2 space-y-2">
            {missed.map((m) => (
              <li key={m.id} className="max-w-prose">
                <span className="num font-semibold">{m.id}</span> <span className="font-semibold">{m.title}.</span>{" "}
                <span className="text-muted" data-testid={`reason-${m.id}`}><Reason text={undetectedReason(t, m)} /></span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card pad="none">
        <div
          aria-hidden="true"
          className={`ui-label hidden gap-4 border-b border-border px-4 pt-3 pb-2 md:grid ${COLUMNS}`}
        >
          <span>Bug</span>
          <span>Detected</span>
          <span>Invariants fired</span>
          <span className="text-right">Median seeds</span>
          <span className="text-right">Median time</span>
          <span />
        </div>
        {shown.length === 0 ? (
          <p className="p-4 text-muted" data-testid="gallery-empty">No mutation matches these filters.</p>
        ) : (
          <ul>
            {shown.map((m) => <BugRow key={m.id} row={m} table={t} />)}
          </ul>
        )}
      </Card>
    </div>
  );
}

function DetectionBar({ row, measured }: { readonly row: MutationRow; readonly measured: boolean }) {
  if (!measured) return <span className="text-sm text-muted">not yet measured</span>;
  const frac = row.searches === 0 ? 0 : row.detected / row.searches;
  const tone = frac === 1 ? "ok" : frac === 0 ? "violation" : "warning";
  return (
    <span className="flex items-center gap-2" data-testid={`detection-${row.id}`}>
      <span
        className="relative h-2 w-full max-w-[7rem] min-w-[3rem] overflow-hidden rounded-full bg-surface-3"
        role="img"
        aria-label={`detected in ${String(row.detected)} of ${String(row.searches)} searches`}
        style={frac === 0 ? { outline: "1px solid var(--violation)" } : undefined}
      >
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${String(frac * 100)}%`, background: `var(--${tone})` }} />
      </span>
      <span className="num text-sm whitespace-nowrap" style={frac === 0 ? { color: "var(--violation)" } : undefined}>
        {row.detected} of {row.searches}
      </span>
    </span>
  );
}

function BugRow({ row, table }: { readonly row: MutationRow; readonly table: MutationTable }) {
  const { nav } = useServices();
  const [open, setOpen] = useState(false);
  const missed = undetected(table, row);
  const fired = firedCounts(row);
  const actor: Actor = actorOf(row);
  const panel = `bug-detail-${row.id}`;
  const example = row.example_seed === null ? null : BigInt(row.example_seed);
  const mutation = isMutationName(row.id) ? row.id : null;
  const exampleRoute = example === null || mutation === null
    ? null
    : { ...defaultUrlState, view: "recorder" as const, seed: example, profile: "swarm" as const, mutations: [mutation] };

  return (
    <li
      className="border-b border-border last:border-0"
      data-testid={`bug-${row.id}`}
      data-undetected={missed ? "true" : undefined}
      style={missed ? { boxShadow: "inset 4px 0 0 var(--violation)", background: "var(--violation-bg)" } : undefined}
    >
      <div className={`grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-3 md:items-center ${COLUMNS}`}>
        <div className="col-span-2 min-w-0 md:col-span-1">
          <h2 className="flex flex-wrap items-center gap-2 font-semibold">
            <span className="num">{row.id}</span>
            <span>{row.title}</span>
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
            <Chip>{actor}</Chip>
            <span data-testid={`expected-${row.id}`}>
              Should break <span className="num">{row.expected.join(", ")}</span>
            </span>
            {missed && <Chip tone="violation" shape>Not detected</Chip>}
          </p>
        </div>
        <div>
          <span className="ui-label md:sr-only">Detected</span>
          <DetectionBar row={row} measured={table.measured} />
        </div>
        <div data-testid={`caught-${row.id}`}>
          <span className="ui-label md:sr-only">Invariants fired</span>
          {!table.measured ? (
            <span className="text-sm text-muted">not yet measured</span>
          ) : fired.length === 0 ? (
            <span className="text-sm" style={{ color: "var(--violation)" }}>none</span>
          ) : (
            <span className="flex flex-wrap gap-1">
              {fired.map((f) => (
                <Chip key={f.code} tone={f.expected ? "accent" : "muted"} title={`${codeName(f.code)} fired first in ${String(f.count)} of ${String(row.searches)} searches${f.expected ? "" : "; not one of the expected invariants"}`}>
                  <span className="num">{f.code} x{f.count}</span>
                </Chip>
              ))}
            </span>
          )}
        </div>
        <div className="flex items-baseline justify-between gap-2 md:block md:text-right">
          <span className="ui-label md:sr-only">Median seeds</span>
          <span className="num text-sm" data-testid={`seeds-${row.id}`}>{!table.measured ? "-" : (row.median_seeds ?? "none")}</span>
        </div>
        <div className="flex items-baseline justify-between gap-2 md:block md:text-right">
          <span className="ui-label md:sr-only">Median time</span>
          <span className="num text-sm" data-testid={`time-${row.id}`}>{!table.measured ? "-" : row.median_ms === null ? "none" : formatMs(row.median_ms)}</span>
        </div>
        <div className="col-span-2 flex flex-wrap gap-2 md:col-span-1 md:justify-end">
          <Button size="sm" icon={open ? "chevron-up" : "chevron-down"} aria-expanded={open} aria-controls={panel} onClick={() => { setOpen(!open); }} data-testid={`toggle-${row.id}`}>
            {open ? "Less" : "Diff"}
          </Button>
          <Button
            size="sm"
            icon="hunt"
            disabled={mutation === null}
            onClick={() => {
              if (mutation !== null) nav.go({ view: "hunt", mutations: [mutation], seed: null, profile: null, at: null, txn: null });
            }}
            aria-label={`Hunt ${row.id}`}
          >
            Hunt
          </Button>
        </div>
      </div>
      {open && (
        <div id={panel} className="grid gap-4 px-4 pb-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]" data-testid={`detail-${row.id}`}>
          <div className="space-y-2 text-sm">
            <p className="text-muted">{row.description}</p>
            {missed && <p data-testid={`detail-reason-${row.id}`}><Status tone="violation">Why it was missed</Status> <span className="text-muted"><Reason text={undetectedReason(table, row)} /></span></p>}
            {!missed && mutationNotes(row) !== null && (
              <p data-testid={`detail-notes-${row.id}`}><Status tone="muted">How it shows</Status> <span className="text-muted"><Reason text={mutationNotes(row) ?? ""} /></span></p>
            )}
            <p className="text-muted">
              Expected: {[...row.expected].sort(byInvariant).map(codeName).join(", ")}.
            </p>
            {exampleRoute !== null && example !== null && (
              <p>
                <a
                  href={formatUrlState(exampleRoute) || "?"}
                  onClick={(e) => {
                    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
                    e.preventDefault();
                    nav.go(exampleRoute);
                  }}
                >
                  Replay example seed <span className="num">{example.toString()}</span>
                </a>
              </p>
            )}
          </div>
          {row.diff !== "" ? <DiffView diff={row.diff} label={`Code diff of ${row.id}`} /> : <p className="text-sm text-muted">No diff recorded.</p>}
        </div>
      )}
    </li>
  );
}
