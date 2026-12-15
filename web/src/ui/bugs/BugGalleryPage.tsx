import { useState } from "react";
import { invariantName } from "../../engine/model/describe.ts";
import {
  ACTORS,
  actorOf,
  byInvariant,
  equivalentAdr,
  equivalentText,
  firedCounts,
  formatMs,
  matches,
  tableInvariants,
  undetected,
  mutationNotes,
  neverFired,
  reasonParts,
  undetectedReason,
  type Actor,
  type FiredCount,
  type GalleryFilter,
} from "../../engine/model/mutationFacets.ts";
import { MEASURED_PROFILE, mutationTable, type MutationRow, type MutationTable } from "../../engine/model/mutationTable.ts";
import { isMutationName } from "../../engine/sim/params.ts";
import { defaultUrlState } from "../../engine/url/urlState.ts";
import { useServices } from "../services.ts";
import { HUNT_UNAVAILABLE, useStore } from "../hooks.ts";
import { AppLink, Button, Card, Chip, Lamp, Nameplate, Select, Stat, Status, type Aspect } from "../components/index.ts";
import { formatUtcDay } from "../../engine/model/dates.ts";
import { NeverFiredChip, NotDetectedChip, firedText } from "./ChipKey.tsx";
import { TableGuide } from "./TableGuide.tsx";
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

/** Invariant codes in monospace, separated by proportional commas so the list keeps even spacing. */
function Codes({ codes }: { readonly codes: readonly string[] }) {
  return (
    <>
      {[...codes].sort(byInvariant).map((c, i) => (
        <span key={c}>
          {i > 0 && ", "}
          <span className="num">{c}</span>
        </span>
      ))}
    </>
  );
}

/** The columns of the table, shared by its header and its rows. */
const COLUMNS = "md:grid-cols-[minmax(0,1fr)_9rem_minmax(0,12rem)_5.5rem_6rem_9.5rem] xl:grid-cols-[minmax(0,1fr)_11rem_minmax(0,14rem)_6rem_6.5rem_11.5rem]";

/** The name of an invariant code: "I3" is "I3 atomicity". */
const codeName = (code: string) => invariantName(Number(code.slice(1)));

export function BugGalleryPage({ table = mutationTable }: { readonly table?: MutationTable }) {
  const [filter, setFilter] = useState<GalleryFilter>({ actor: null, invariant: null });
  const [method, setMethod] = useState(false);
  const t = table;
  const shown = t.mutations.filter((m) => matches(m, filter));
  const missed = t.mutations.filter((m) => undetected(t, m));
  // The callout follows the filters, like the table under it.
  const missedShown = missed.filter((m) => matches(m, filter));
  const detected = t.mutations.length - missed.length;
  const actors = ACTORS.filter((a) => t.mutations.some((m) => actorOf(m) === a));
  const invariants = tableInvariants(t);

  return (
    <div className="space-y-4">
      <Card className="space-y-4">
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
          <div className="min-w-0">
            <Nameplate as="h1" size="lg">Bug gallery</Nameplate>
            <p className="mt-1 max-w-prose text-muted">
              Each mutation is a deliberate bug built into a test copy of the simulator. A search runs seeds until an invariant
              breaks; the table shows which check caught each bug, and how quickly.
            </p>
          </div>
          {/* Three columns at every width, each label one word on one line, so the values share a baseline on a phone too. */}
          {t.measured && (
            <dl className="grid grid-cols-[repeat(3,auto)] items-end justify-start gap-x-6 gap-y-2 [&_dd]:whitespace-nowrap [&_dt]:whitespace-nowrap" data-testid="gallery-summary">
              <Stat label="Mutations" value={t.mutations.length} />
              <Stat label="Detected" value={`${String(detected)} of ${String(t.mutations.length)}`} />
              <Stat label="Searches" value={t.searches} unit="each" />
            </dl>
          )}
        </div>
        <div className="text-sm" data-testid="table-status">
          {t.measured ? (
            <>
              <p>
                <Status tone="ok">Measured</Status>{" "}
                <span className="text-muted">
                  on <time dateTime={t.generated_at ?? ""}>{formatUtcDay(t.generated_at ?? "")}</time> at commit{" "}
                  <span className="num">{(t.commit ?? "unknown").slice(0, 12)}</span>: {t.searches} searches per mutation, up to{" "}
                  {t.max_seeds.toLocaleString("en-US")} seeds each.
                </span>{" "}
                <Button size="sm" variant="ghost" icon={method ? "chevron-up" : "chevron-down"} aria-expanded={method} aria-controls="table-method" onClick={() => { setMethod(!method); }}>
                  How this was measured
                </Button>
              </p>
              {method && (
                <p id="table-method" className="mt-2 text-muted">
                  The table is generated by this command, and docs/MUTATIONS.md is written from the same run:{" "}
                  <code className="num break-all">{t.command ?? ""}</code>
                </p>
              )}
            </>
          ) : (
            <>
              <Status tone="muted">Not yet measured</Status>{" "}
              <span className="text-muted">The mutation table has not been generated yet, so no detection numbers are shown.</span>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3" role="group" aria-label="Filters">
          <div>
            <p className="ui-label" id="actor-filter">Actor</p>
            <div className="flex flex-wrap gap-2" role="group" aria-labelledby="actor-filter">
              {/* The chosen filter is filled, so it reads as chosen at a glance; aria-pressed states it. */}
              <Button size="sm" variant={filter.actor === null ? "primary" : "secondary"} aria-pressed={filter.actor === null} onClick={() => { setFilter({ ...filter, actor: null }); }}>All</Button>
              {actors.map((a) => (
                <Button
                  key={a}
                  size="sm"
                  variant={filter.actor === a ? "primary" : "secondary"}
                  aria-pressed={filter.actor === a}
                  onClick={() => { setFilter({ ...filter, actor: filter.actor === a ? null : a }); }}
                  data-testid={`actor-${a}`}
                >
                  {a} <span className={filter.actor === a ? "num" : "num text-muted"}>{t.mutations.filter((m) => actorOf(m) === a).length}</span>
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
        {/* Collapsed at every width, so the key above the table never reads as a result. */}
        {t.measured && <TableGuide searches={t.searches} />}
      </Card>

      <MissedCallout rows={missedShown.filter((m) => equivalentAdr(m) === null)} table={t} byDesign={false} />
      <MissedCallout rows={missedShown.filter((m) => equivalentAdr(m) !== null)} table={t} byDesign />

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

function missedTitle(n: number, byDesign: boolean): string {
  const count = n === 1 ? "1 mutation" : `${String(n)} mutations`;
  if (!byDesign) return `${count} went undetected`;
  return `${count} cannot be detected by design`;
}

/** Where the note on a row's miss is: the alarm of a missed bug, or the neutral note on equivalent mutations. */
const missedAnchor = (byDesign: boolean) => (byDesign ? "by-design-title" : "missed-title");

/**
 * The note above the table on mutations no search detected, each named by a
 * link to its row with why it was missed. A missed bug is an alarm; an
 * equivalent mutation, which no invariant can detect, is noted neutrally.
 */
function MissedCallout({ rows, table, byDesign }: { readonly rows: readonly MutationRow[]; readonly table: MutationTable; readonly byDesign: boolean }) {
  if (rows.length === 0) return null;
  const id = missedAnchor(byDesign);
  return (
    <Card edge={byDesign ? undefined : "violation"} aria-labelledby={id} data-testid={byDesign ? "undetectable" : "undetected"}>
      <h2 id={id} className="text-md font-semibold">
        <Lamp aspect={byDesign ? "dark" : "danger"}>{missedTitle(rows.length, byDesign)}</Lamp>
      </h2>
      {/* The row in the table below keeps its name, chip, and bar; the callout names it by a link and says why
          it was missed, so the mutation is not shown twice. */}
      <ul className="mt-2 space-y-2">
        {rows.map((m) => (
          <li key={m.id} className="max-w-[110ch] text-sm text-muted">
            <a href={`#bug-${m.id}`} className="num font-semibold">{m.id}</a>
            <span className="text-text">: </span>
            <span data-testid={`reason-${m.id}`}><Reason text={undetectedReason(table, m)} /></span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/**
 * A row's signal: clear when every search detected the bug, caution when
 * some did, danger when none did; unlit for an equivalent mutation, which no
 * invariant can detect.
 */
function detectionAspect(row: MutationRow): Aspect {
  if (row.searches > 0 && row.detected === row.searches) return "clear";
  if (row.detected > 0) return "caution";
  return equivalentAdr(row) === null ? "danger" : "dark";
}

function DetectionBar({ row, measured }: { readonly row: MutationRow; readonly measured: boolean }) {
  if (!measured) return <span className="text-sm text-muted">not yet measured</span>;
  const frac = row.searches === 0 ? 0 : row.detected / row.searches;
  const aspect = detectionAspect(row);
  // Every row has a bar, full, partial, or empty, a lit section of track in the row's signal colour, so detection
  // reads down the column at a glance.
  return (
    <span className="flex items-center gap-2" data-testid={`detection-${row.id}`} data-bar="true" data-aspect={aspect}>
      <span
        className="relative h-2 w-full max-w-[7rem] min-w-[3rem] overflow-hidden rounded-full"
        role="img"
        aria-label={`detected in ${String(row.detected)} of ${String(row.searches)} searches`}
        style={{ background: "var(--yard-panel)", outline: `1px solid var(--yard-${aspect === "danger" ? "danger" : "track-off"})` }}
      >
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${String(frac * 100)}%`, background: `var(--yard-${aspect})` }} />
      </span>
      <span className="num text-sm whitespace-nowrap">
        {row.detected} of {row.searches}
      </span>
    </span>
  );
}

/**
 * The invariants that fired, expected ones first. An expected invariant that
 * never fired comes next as a warning chip, so a bug caught only by another
 * check does not read like the rest; the other invariants follow after
 * "also", or after "caught by" when no expected one fired.
 */
function FiredChips({ row, fired }: { readonly row: MutationRow; readonly fired: readonly FiredCount[] }) {
  const expected = fired.filter((f) => f.expected);
  const others = fired.filter((f) => !f.expected);
  const missing = neverFired(row);
  const chip = (f: FiredCount) => (
    <Chip key={f.code} tone={f.expected ? "accent" : "muted"} title={`${codeName(f.code)} fired first in ${String(f.count)} of ${String(row.searches)} searches${f.expected ? "" : "; not one of the expected invariants"}`}>
      <span className="num">{firedText(f.code, f.count)}</span>
    </Chip>
  );
  return (
    <span className="flex flex-wrap items-center gap-1">
      {expected.map(chip)}
      {missing.map((c) => (
        <span key={c} className="inline-flex" data-testid={`never-fired-${row.id}-${c}`}>
          <NeverFiredChip code={c} name={codeName(c)} />
        </span>
      ))}
      {/* "also" or "caught by" stays on one line with the first chip it introduces. */}
      {others.length > 0 && (
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span className="text-xs text-muted">{expected.length > 0 ? "also" : "caught by"}</span>
          {others.slice(0, 1).map(chip)}
        </span>
      )}
      {others.slice(1).map(chip)}
    </span>
  );
}

function BugRow({ row, table }: { readonly row: MutationRow; readonly table: MutationTable }) {
  const { nav, engine } = useServices();
  // Hunting needs the WebAssembly simulator, as the Hunt tab says.
  const huntOff = useStore(engine.status).state === "wasm-failed";
  const [open, setOpen] = useState(false);
  const missed = undetected(table, row);
  const fired = firedCounts(row);
  const equivalent = equivalentAdr(row);
  // A missed bug is an alarm; an equivalent mutation, which no invariant can detect, is not.
  const alarm = missed && equivalent === null;
  const actor: Actor = actorOf(row);
  const panel = `bug-detail-${row.id}`;
  const example = row.example_seed === null ? null : BigInt(row.example_seed);
  const mutation = isMutationName(row.id) ? row.id : null;
  const exampleRoute = example === null || mutation === null
    ? null
    : { ...defaultUrlState, view: "recorder" as const, seed: example, profile: MEASURED_PROFILE, mutations: [mutation] };

  return (
    <li
      className="border-b border-border last:border-0"
      id={`bug-${row.id}`}
      data-testid={`bug-${row.id}`}
      data-undetected={missed ? "true" : undefined}
      data-by-design={missed && !alarm ? "true" : undefined}
      style={alarm ? { boxShadow: "inset 4px 0 0 var(--violation)" } : undefined}
    >
      {/* The undetected tint covers the summary row only, so the diff's removed lines keep their contrast below it. */}
      <div className={`grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-3 md:items-center ${COLUMNS}`} style={alarm ? { background: "var(--violation-bg)" } : undefined}>
        <div className="col-span-2 min-w-0 md:col-span-1">
          <h2 className="flex items-baseline gap-2 font-semibold">
            <span className="shrink-0 self-center">
              {/* The row's signal; its words are the detection count and, for a miss, the chip under the title. */}
              {table.measured && <Lamp aspect={detectionAspect(row)} title={`detected in ${String(row.detected)} of ${String(row.searches)} searches`} />}
            </span>
            <Nameplate size="sm" className="num shrink-0">{row.id}</Nameplate>
            <span className="min-w-0">{row.title}</span>
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
            <Chip>{actor}</Chip>
            {/* An equivalent mutation changes nothing observable: saying which invariant it should break would read as a
                miss. */}
            <span data-testid={`expected-${row.id}`}>
              {equivalent === null ? <>Should break <Codes codes={row.expected} /></> : <Reason text={equivalentText(equivalent)} />}
            </span>
            {missed && <NotDetectedChip byDesign={!alarm} />}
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
            <span className="text-sm" style={{ color: alarm ? "var(--violation)" : "var(--text-muted)" }}>none</span>
          ) : (
            <FiredChips row={row} fired={fired} />
          )}
        </div>
        <div className="flex items-baseline justify-between gap-2 md:block md:text-right">
          <span className="ui-label md:sr-only">Median seeds</span>
          <span className="num text-sm" data-testid={`seeds-${row.id}`}>{!table.measured ? "-" : (row.median_seeds ?? "none")}</span>
        </div>
        <div className="flex items-baseline justify-between gap-2 md:block md:text-right">
          <span className="ui-label md:sr-only">Median time</span>
          <span className="num text-sm whitespace-nowrap" data-testid={`time-${row.id}`}>{!table.measured ? "-" : row.median_ms === null ? "none" : formatMs(row.median_ms)}</span>
        </div>
        <div className="col-span-2 flex flex-wrap gap-2 md:col-span-1 md:justify-end">
          {/* As wide as "Hide diff" in both states, so opening a diff does not move the Hunt button. */}
          <Button size="sm" className="w-24" icon={open ? "chevron-up" : "chevron-down"} aria-expanded={open} aria-controls={panel} onClick={() => { setOpen(!open); }} data-testid={`toggle-${row.id}`}>
            {open ? "Hide diff" : "Diff"}
          </Button>
          <Button
            size="sm"
            icon="hunt"
            disabled={mutation === null || huntOff}
            title={huntOff ? HUNT_UNAVAILABLE : undefined}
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
            {/* The same words as the row above, from one function, so the row and its panel never disagree. */}
            {equivalent !== null && (
              <p data-testid={`detail-equivalent-${row.id}`}><Reason text={equivalentText(equivalent)} /></p>
            )}
            {missed && (
              <p data-testid={`detail-reason-${row.id}`}>
                {equivalent === null ? (
                  <>
                    <span className="font-semibold">Why it was missed:</span>{" "}
                    <span className="text-muted">
                      see <a href={`#${missedAnchor(false)}`}>the note on undetected mutations</a> above the table.
                    </span>
                  </>
                ) : (
                  <span className="text-muted">
                    Details in <a href={`#${missedAnchor(true)}`}>the note on mutations no invariant can detect</a> above the table.
                  </span>
                )}
              </p>
            )}
            {!missed && mutationNotes(row) !== null && (
              <p data-testid={`detail-notes-${row.id}`}><span className="font-semibold">How it shows</span> <span className="text-muted"><Reason text={mutationNotes(row) ?? ""} /></span></p>
            )}
            {equivalent === null && (
              <p className="text-muted">
                Expected: {[...row.expected].sort(byInvariant).map(codeName).join(", ")}.
              </p>
            )}
            {exampleRoute !== null && example !== null && (
              <p>
                <AppLink to={exampleRoute}>
                  Replay a seed that caught it (<span className="num">{example.toString()}</span>) in the recorder
                </AppLink>
              </p>
            )}
          </div>
          {row.diff !== "" ? <DiffView diff={row.diff} label={`Code diff of ${row.id}`} /> : <p className="text-sm text-muted">No diff recorded.</p>}
        </div>
      )}
    </li>
  );
}
