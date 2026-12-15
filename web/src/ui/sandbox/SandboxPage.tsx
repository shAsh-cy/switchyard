import { useEffect, useState, type SyntheticEvent } from "react";
import { LONG_POLL_WAIT, SCENARIOS, curlDisplay, isScenario, isTerminal, type AccountSummary, type Payment, type Scenario } from "../../engine/api/sandbox.ts";
import { formatSeconds, formatUntil, formatUtc } from "../../engine/model/dates.ts";
import {
  EXAMPLE_PAYMENT,
  EXAMPLE_REQUEST,
  LOCAL_STEPS,
  accountLabel,
  accountOption,
  amountError,
  curlLog,
  defaultPayee,
  formatAmountField,
  parseAmount,
  paymentJson,
  scenarioNames,
  sentence,
  trailBehind,
  type CurlEntry,
} from "../../engine/model/sandboxView.ts";
import { isSoftError, kindOf, type Connection, type SandboxError, type SandboxState } from "../../engine/session/sandboxSession.ts";
import { formatPaise } from "../../engine/model/units.ts";
import { useStore } from "../hooks.ts";
import { useServices } from "../services.ts";
import { AppLink, Button, Card, Chip, Lamp, Nameplate, Select, Stat, Status, TextButton, TextInput, type Aspect, type ChipTone } from "../components/index.ts";
import { PaymentSequence } from "./PaymentSequence.tsx";

const scenarioHelp: Record<Scenario, string> = {
  none: "A normal payment: reserve, credit, commit; ends COMPLETED.",
  beneficiary_declines: "The Credit is sent to an account that does not exist, so the payee bank declines; ends REVERSED.",
  credit_timeout:
    "The Credit is held in transit until the switch's credit deadline sends CreditCancel. The cancel reaches the bank first, so the bank refuses the late Credit; ends REVERSED.",
  credit_result_lost:
    "The credit is applied but every credit reply is dropped, so the switch sends CreditCancel and the bank answers ALREADY_CREDITED; ends COMPLETED.",
};

/** One second, in ms. */
const SECOND_MS = 1000;

/** A payment's status as the yard signals it: clear completed, caution pending, danger failed, reversed money put back. */
const statusAspect: Record<Payment["status"], Aspect> = { COMPLETED: "clear", PENDING: "caution", FAILED: "danger", REVERSED: "reversed" };

export function SandboxPage() {
  const svc = useServices();
  const s = useStore(svc.sandbox.state);
  const base = svc.sandbox.baseUrl;
  const seconds = useStore(svc.sandbox.seconds);
  const wait = seconds.retryWait;

  useEffect(() => {
    void svc.sandbox.connect();
  }, [svc.sandbox]);

  if (base === null) return <Unconfigured />;

  return (
    <div className="space-y-4">
      <Card className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
        <div className="min-w-0">
          <Nameplate as="h1" size="lg">Sandbox API</Nameplate>
          <p className="mt-1 max-w-prose text-muted">
            The same protocol code runs behind an HTTP API. Create a throwaway sandbox, send payments between its accounts,
            and pick a scenario to force a specific protocol path. Every request is shown as a curl command.
          </p>
        </div>
        <p className="text-sm" data-testid="connection">
          <ConnectionLine base={base} />
        </p>
      </Card>
      {s.connection.kind === "waking" && <Waking connection={s.connection} />}
      {s.error !== null && <ErrorCard error={s.error} />}
      {s.sandbox === null ? (
        <CreateCard state={s} wait={wait} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <SandboxCard state={s} wait={wait} now={seconds.now} />
          <PaymentForm key={s.sandbox.sandbox_id} accounts={s.accounts} busy={s.busy} online={s.connection.kind === "online"} latest={s.payment} />
        </div>
      )}
      {s.payment !== null && <PaymentResult payment={s.payment} accounts={s.accounts} busy={s.busy} />}
      {/* Health checks are not listed, so the panel waits for the first sandbox call rather than standing empty. */}
      {curlLog(s.calls).length > 0 && <Calls state={s} />}
    </div>
  );
}

function ConnectionLine({ base }: { readonly base: string }) {
  const sandbox = useServices().sandbox;
  const c = useStore(sandbox.state).connection;
  switch (c.kind) {
    case "idle":
    case "checking":
      return <Lamp aspect="dark">Checking {base}</Lamp>;
    case "waking":
      return <Lamp aspect="caution">Waking {base}</Lamp>;
    case "online":
      return <Lamp aspect="clear">Connected to {base}</Lamp>;
    case "offline":
      return (
        <>
          <Lamp aspect="danger">Unreachable</Lamp> <span className="text-muted">{c.message}</span>{" "}
          <Button size="sm" className="ml-1" onClick={() => void sandbox.connect()}>Retry</Button>
        </>
      );
    case "unconfigured":
      return null;
  }
}

/**
 * The server is starting. The steps carry the status shapes the page uses
 * elsewhere: a circle for done, the triangle of the heading for the step under
 * way; the step still to come has no shape, as it has no status yet. Beside
 * them, what the page will do once the server answers, and how long it has
 * waited of the time it keeps checking.
 */
function Waking({ connection }: { readonly connection: Extract<Connection, { kind: "waking" }> }) {
  const limit = Math.round(connection.windowMs / SECOND_MS);
  const elapsed = useStore(useServices().sandbox.seconds).waking;
  return (
    <Card edge="warning" aria-labelledby="waking-title" data-testid="sandbox-waking">
      <div className="min-w-0">
        <h2 id="waking-title" className="text-md font-semibold"><Lamp aspect="caution">Waking the sandbox server</Lamp></h2>
        <p className="mt-1 max-w-prose text-sm text-muted">
          The free-tier host stops the server when it is idle and takes up to a minute to start it again. This page checks
          again with increasing delays and continues on its own. The recorder, hunt, and bug gallery work meanwhile.
        </p>
        <ol className="mt-3 flex flex-wrap gap-2 text-xs" aria-label="Progress">
          <li><Chip tone="ok" shape>Request sent</Chip></li>
          <li aria-current="step"><Chip tone="warning" shape>Server starting</Chip></li>
          <li><Chip>Ready</Chip></li>
        </ol>
        <p className="mt-2 text-sm text-muted" data-testid="waking-progress">
          <span className="num">{elapsed}</span> s of up to <span className="num">{limit}</span> s, health check{" "}
          <span className="num">{connection.attempt}</span>.
        </p>
      </div>
      {/* What comes next is said once, by the create card below. */}
    </Card>
  );
}

/** What a connected sandbox offers, so a page without one says what is coming rather than standing empty. */
function SandboxPreview({ title, className = "" }: { readonly title: string; readonly className?: string }) {
  return (
    <div className={`max-w-prose min-w-0 ${className}`} data-testid="sandbox-preview">
      <Nameplate as="h2">{title}</Nameplate>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-muted">
        <li>creates a throwaway sandbox: a tenant with two seeded accounts in each of three banks and an API key shown once;</li>
        <li>
          sends a payment between two accounts, with a scenario that forces a protocol path (
          {SCENARIOS.filter((x) => x !== "none").map((x) => scenarioNames[x]).join(", ")});
        </li>
        <li>draws the payment&apos;s switch states with the recorder&apos;s chips and arrows;</li>
        <li>shows every request it made as a curl command you can copy.</li>
      </ul>
    </div>
  );
}

function ErrorCard({ error }: { readonly error: SandboxError }) {
  const soft = isSoftError(error.kind);
  return (
    <Card as="div" edge={soft ? "warning" : "violation"} role="alert" data-testid="sandbox-error" data-kind={error.kind}>
      <p className="flex flex-wrap items-center gap-2">
        <Status tone={soft ? "warning" : "violation"}>{error.title}</Status>
        {error.status !== null && <Chip><span className="num">HTTP {error.status}</span></Chip>}
        {error.code !== null && <Chip><span className="num">{error.code}</span></Chip>}
      </p>
      {error.kind === "validation" ? (
        // The form says what to change under its field; the banner keeps the response as the server sent it.
        <p className="mt-1 text-sm" data-testid="sandbox-error-detail">
          <span className="text-muted">The server&apos;s detail: </span>
          <span className="num">&quot;{error.detail}&quot;</span>
        </p>
      ) : (
        <p className="mt-1 text-sm">{sentence(error.detail)}</p>
      )}
      {error.retryAfter !== null && (
        <p className="mt-1 text-sm text-muted" data-testid="retry-after">
          The server asks to wait {error.retryAfter < 60 ? "" : `${formatSeconds(error.retryAfter)} (`}
          {error.retryAfter} {error.retryAfter === 1 ? "second" : "seconds"}{error.retryAfter < 60 ? "" : ")"} before trying again.
        </p>
      )}
    </Card>
  );
}

function CreateCard({ state, wait }: { readonly state: SandboxState; readonly wait: number }) {
  const svc = useServices();
  const ready = state.connection.kind === "online";
  const call = svc.sandbox.createCall;
  return (
    <Card className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center" data-testid="sandbox-create">
      <div className="min-w-0">
        <Nameplate as="h2">Create a sandbox</Nameplate>
        <p className="mt-1 max-w-prose text-sm text-muted">
          A sandbox is a tenant of its own with two seeded accounts in each of three banks, an API key that is shown once,
          and an expiry. Each payment moves money between two of the banks, a payer bank and a payee bank, as in the
          recorder. Nothing is shared with other sandboxes, and all money is fake.
        </p>
        {call !== null && (
          <>
            <p className="mt-3 text-sm text-muted">It sends this request, which needs no key:</p>
            <pre className="mt-1 overflow-x-auto rounded-sm border border-border bg-bg p-2 text-xs whitespace-pre" data-testid="create-curl">{curlDisplay(call)}</pre>
          </>
        )}
      </div>
      <Button
        variant="primary"
        icon="sandbox"
        disabled={state.busy !== null || !ready || wait > 0}
        onClick={() => void svc.sandbox.createSandbox()}
        data-testid="create-sandbox"
      >
        {state.busy === "creating" ? "Creating" : !ready ? "Waiting for the server" : wait > 0 ? `Create a sandbox in ${String(wait)} s` : "Create a sandbox"}
      </Button>
    </Card>
  );
}

function SandboxCard({ state, wait, now }: { readonly state: SandboxState; readonly wait: number; readonly now: number }) {
  const svc = useServices();
  const [copied, setCopied] = useState(false);
  const sb = state.sandbox;
  if (sb === null) return null;
  return (
    <Card aria-labelledby="sandbox-title" className="min-w-0" data-testid="sandbox-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Nameplate as="h2" id="sandbox-title">Sandbox <span className="num">{sb.sandbox_id}</span></Nameplate>
        <Button size="sm" disabled={state.busy !== null || wait > 0} onClick={() => void svc.sandbox.createSandbox()} data-testid="new-sandbox">
          {wait > 0 ? `New sandbox in ${String(wait)} s` : "New sandbox"}
        </Button>
      </div>
      <p className="mt-1 text-sm text-muted" data-testid="expires">
        Expires <time dateTime={sb.expires_at}>{formatUtc(sb.expires_at)}</time> ({formatUntil(sb.expires_at, now)}).
      </p>
      <div className="mt-3">
        <p className="ui-label">API key, shown once</p>
        <div className="flex min-w-0 items-start gap-2">
          <code className="num min-w-0 flex-1 rounded-sm border border-border bg-bg px-2 py-1 text-xs break-all" data-testid="api-key">{sb.api_key}</code>
          <Button
            size="sm"
            icon="copy"
            onClick={() => {
              void svc.copy(sb.api_key).then(setCopied);
            }}
          >
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>
      <div className="mt-4 flex items-center justify-between">
        <h3 className="text-sm font-semibold">Accounts</h3>
        <Button size="sm" disabled={state.busy !== null} onClick={() => void svc.sandbox.refreshAccounts()}>Refresh</Button>
      </div>
      <table className="mt-1 w-full text-sm" data-testid="accounts">
        <thead>
          <tr className="text-left text-xs text-muted">
            <th scope="col" className="py-1 font-semibold">Account</th>
            <th scope="col" className="py-1 font-semibold">Bank</th>
            <th scope="col" className="py-1 text-right font-semibold">Available (INR)</th>
          </tr>
        </thead>
        <tbody>
          {state.accounts.map((a) => (
            <tr key={a.id} className="border-t border-border">
              <td className="py-1" title={a.id}>
                {a.label}
                <span className="num block text-xs break-all text-muted">{a.id}</span>
              </td>
              <td className="py-1 align-top">{a.bank}</td>
              <td className="num py-1 text-right align-top">{formatPaise(BigInt(a.available))}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {/* Sending a payment is one request; the balances are read again only when asked, with one more. */}
      {state.balancesBefore !== null && (
        <p className="mt-2 text-xs text-muted" data-testid="balances-before">
          Balances as read before payment <span className="num">{state.balancesBefore}</span>. Refresh reads every account again with one request.
        </p>
      )}
    </Card>
  );
}

interface PaymentFormProps {
  readonly accounts: readonly AccountSummary[];
  readonly busy: SandboxState["busy"];
  /** Whether the server answers; a payment is not sent while it is starting. */
  readonly online: boolean;
  /** The latest payment, summarised under the form so its result shows where Send was pressed. */
  readonly latest: Payment | null;
}

function PaymentForm({ accounts, busy, online, latest }: PaymentFormProps) {
  const svc = useServices();
  const [payer, setPayer] = useState(accounts[0]?.id ?? "");
  const [payee, setPayee] = useState(defaultPayee(accounts, accounts[0]?.id ?? ""));
  const [amount, setAmount] = useState("500.00");
  const [scenario, setScenario] = useState<Scenario>("none");
  const paise = parseAmount(amount);
  const invalid = amountError(paise);
  const payerAccount = accounts.find((a) => a.id === payer);
  // The payee list leaves out the payer, so the two cannot match and no error is needed;
  // choosing the payee's account as payer moves the payee to another.
  const choosePayer = (id: string) => {
    setPayer(id);
    if (id === payee) setPayee(defaultPayee(accounts, id));
  };

  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (paise === null || paise < 1 || !online) return;
    void svc.sandbox.sendPayment({ payer, payee, amount: paise, scenario });
  };

  const option = (a: (typeof accounts)[number]) => <option key={a.id} value={a.id}>{accountOption(a)}</option>;

  return (
    <Card aria-labelledby="pay-title" className="min-w-0">
      <Nameplate as="h2" id="pay-title">Send a payment</Nameplate>
      <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={submit} data-testid="payment-form">
        <Select id="pay-payer" label="Payer" className="min-w-0" value={payer} onChange={(e) => { choosePayer(e.target.value); }}>{accounts.map(option)}</Select>
        <div className="min-w-0">
          <Select
            id="pay-payee"
            label="Payee"
            value={payee}
            onChange={(e) => { setPayee(e.target.value); }}
          >
            {accounts.filter((a) => a.id !== payer).map(option)}
          </Select>
        </div>
        {/* An amount outside the API's range says so under the field, in INR as typed. */}
        <div className="min-w-0">
          <TextInput
            id="pay-amount"
            label="Amount (INR)"
            mono
            inputMode="decimal"
            value={amount}
            onChange={(e) => { setAmount(e.target.value); }}
            // Grouped as the help and the error write amounts, once the reader leaves the field.
            onBlur={() => { setAmount(formatAmountField(amount)); }}
            aria-describedby={invalid === null ? "amount-help" : "amount-error amount-help"}
            aria-invalid={invalid !== null}
          />
          {invalid !== null && (
            <p id="amount-error" className="mt-1 text-xs text-violation" data-testid="amount-error">{invalid}</p>
          )}
        </div>
        <Select id="pay-scenario" label="Scenario" className="min-w-0" value={scenario} onChange={(e) => { if (isScenario(e.target.value)) setScenario(e.target.value); }} aria-describedby="scenario-help">
          {SCENARIOS.map((x) => <option key={x} value={x}>{scenarioNames[x]} ({x})</option>)}
        </Select>
        <p id="scenario-help" className="text-sm text-muted sm:col-span-2">{scenarioHelp[scenario]}</p>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          <Button type="submit" variant="primary" disabled={paise === null || paise < 1 || busy !== null || !online} data-testid="send-payment">
            {/* The demo sends an amount the server refuses on purpose, to show its 422; the button says so. */}
            {busy === "paying" ? "Sending" : invalid === null || paise === null || paise < 1 ? "Send" : "Send anyway (the server will refuse it)"}
          </Button>
        </div>
        <p id="amount-help" className="text-sm text-muted sm:col-span-2" data-testid="amount-help">
          The API takes amounts in paise, so{" "}
          <span className="num">{paise === null || paise < 1 ? "500.00" : formatPaise(BigInt(paise))}</span> INR is sent as{" "}
          <span className="num">&quot;amount&quot;:{paise === null || paise < 1 ? "50000" : String(paise)}</span>. Insufficient funds is
          not a scenario: send more than the payer&apos;s available balance and the payment ends FAILED.{" "}
          <TextButton
            variant="link"
            disabled={payerAccount === undefined}
            onClick={() => {
              if (payerAccount === undefined) return;
              // One rupee more than the payer has, so the payer bank declines the reserve.
              setAmount(formatPaise(BigInt(payerAccount.available) + 100n));
              setScenario("none");
            }}
            data-testid="overdraw"
          >
            Set the amount above the balance
          </TextButton>
          .
        </p>
      </form>
      {latest !== null && <LatestResult payment={latest} accounts={accounts} />}
    </Card>
  );
}

const RESULT_ID = "payment-result";

/**
 * The latest payment in one line under the form: its status, amount, and
 * accounts, with a button to its full timeline further down the page.
 */
function LatestResult({ payment, accounts }: { readonly payment: Payment; readonly accounts: readonly AccountSummary[] }) {
  const name = (id: string) => {
    const a = accounts.find((x) => x.id === id);
    return a === undefined ? id : accountLabel(a);
  };
  return (
    <div className="mt-4 border-t border-border pt-3" aria-live="polite" data-testid="latest-result" data-status={payment.status}>
      <p className="ui-label">Latest result</p>
      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Lamp aspect={statusAspect[payment.status]}><span className="num font-semibold">{payment.status}</span></Lamp>
        <span><span className="num">{formatPaise(BigInt(payment.amount))}</span> INR from {name(payment.payer)} to {name(payment.payee)}</span>
        <Button
          size="sm"
          variant="ghost"
          icon="chevron-down"
          onClick={() => {
            const el = document.getElementById(RESULT_ID);
            el?.scrollIntoView({ block: "start" });
            el?.focus({ preventScroll: true });
          }}
          data-testid="show-result"
        >
          See its timeline
        </Button>
      </p>
    </div>
  );
}

function PaymentResult({ payment, accounts, busy }: { readonly payment: Payment; readonly accounts: readonly AccountSummary[]; readonly busy: SandboxState["busy"] }) {
  return (
    <Card id={RESULT_ID} tabIndex={-1} aria-labelledby="payment-title" className="scroll-mt-4 space-y-4" data-testid="payment-result" data-status={payment.status}>
      <div className="flex flex-wrap items-center gap-2">
        <Nameplate as="h2" id="payment-title">Payment <span className="num">{payment.id}</span></Nameplate>
        <Lamp aspect={statusAspect[payment.status]}><span className="num font-semibold">{payment.status}</span></Lamp>
      </div>
      <StatusNote payment={payment} busy={busy} />
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <Stat label="Amount" value={formatPaise(BigInt(payment.amount))} unit="INR" />
        <Stat
          label="Scenario"
          value={
            <span className="block font-sans text-base" data-testid="payment-scenario">
              {scenarioNames[payment.scenario ?? "none"]}
              <span className="num block text-xs font-normal text-muted">{payment.scenario ?? "none"}</span>
            </span>
          }
        />
        <Stat label="Payer" value={<AccountName id={payment.payer} accounts={accounts} />} />
        <Stat label="Payee" value={<AccountName id={payment.payee} accounts={accounts} />} />
      </dl>
      <div>
        <h3 className="text-sm font-semibold">Timeline</h3>
        <p className="mb-3 max-w-prose text-xs text-muted">
          Each row is a state change at the switch, at its time since the payment was created, with the message or timer
          that caused it. The API reports what the switch received, not the requests it sent: the request each reply
          answers is drawn faintly and marked inferred. Time runs down the page here; the recorder draws it across.
        </p>
        <PaymentSequence payment={payment} accounts={accounts} pending={!isTerminal(payment)} />
      </div>
    </Card>
  );
}

/** The server's longest wait, in seconds, as the request names it ("10s"). */
const WAIT_SECONDS = LONG_POLL_WAIT.replace(/s$/, "");

/**
 * What the answer leaves open, with the one request that asks again: a
 * payment still PENDING after the server's wait, or a decided payment whose
 * switch trail has not reached its terminal state yet (the switch reports
 * COMPLETED once the payee bank posted the credit, before the payer bank's
 * commit of the debit comes back).
 */
function StatusNote({ payment, busy }: { readonly payment: Payment; readonly busy: SandboxState["busy"] }) {
  const svc = useServices();
  const behind = trailBehind(payment);
  if (isTerminal(payment) && behind === null) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted" data-testid="status-note" data-behind={behind ?? undefined}>
      <span>
        {behind === null
          ? `Still PENDING after the server's wait of ${WAIT_SECONDS} s. The page does not ask again on its own; Check status asks once more.`
          : `${payment.status} is decided, but the switch's trail ends at ${behind}: the payer bank's commit of the debit is still on its way. Check status shows it.`}
      </span>
      <Button size="sm" disabled={busy !== null} onClick={() => void svc.sandbox.checkStatus()} data-testid="check-status">
        {busy === "checking" ? "Checking" : "Check status"}
      </Button>
    </p>
  );
}

/** An account by its label, as the payment form names it, with its id below. */
function AccountName({ id, accounts }: { readonly id: string; readonly accounts: readonly AccountSummary[] }) {
  const a = accounts.find((x) => x.id === id);
  return (
    <span className="block font-sans text-base" title={id}>
      {a === undefined ? id : accountLabel(a)}
      {a !== undefined && <span className="num block truncate text-xs font-normal text-muted">{id}</span>}
    </span>
  );
}

/**
 * A shadow at the right edge of a box that scrolls sideways, while more lies
 * to the right: a cover that scrolls with the content hides the fixed shadow
 * once the end is reached. CSS only, so it costs no script or layout reads.
 */
const SCROLL_SHADOW = [
  "linear-gradient(to left, var(--bg) 40%, transparent) right / 32px 100% no-repeat local",
  "linear-gradient(to left, color-mix(in srgb, var(--text) 28%, transparent), transparent) right / 16px 100% no-repeat scroll",
  "var(--bg)",
].join(", ");

/** The curl panel shows the newest calls; the rest on request. */
const RECENT_CALLS = 4;

function Calls({ state }: { readonly state: SandboxState }) {
  const svc = useServices();
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const log = curlLog(state.calls);
  const shown = all ? log : log.slice(0, RECENT_CALLS);
  return (
    <Card aria-labelledby="curl-title" data-testid="curl">
      <Nameplate as="h2" id="curl-title">Equivalent curl commands</Nameplate>
      <p className="mt-1 text-xs text-muted" data-testid="curl-intro">
        {state.sandbox !== null && (
          <>Set <code className="num">SWITCHYARD_API_KEY</code> to the sandbox key first. </>
        )}
        The calls of this sandbox: the latest payment first, then the rest newest first. The same call repeated in a row with
        the same answer is shown once, with its count.
      </p>
      <ol className="mt-2 space-y-2">
        {shown.map((e, i) => (
          <li
            key={i}
            className="min-w-0 space-y-1"
            data-testid="curl-entry"
            data-pinned={e.pinned ? "true" : undefined}
            data-rejected={e.rejected ? "true" : undefined}
          >
            <div className="flex flex-wrap items-center gap-2">
              <CallTags entry={e} />
              <Button
                size="sm"
                icon="copy"
                className="ml-auto"
                aria-label={`Copy command ${String(i + 1)}`}
                onClick={() => {
                  void svc.copy(e.display).then((ok) => { setCopied(ok ? e.command : null); });
                }}
              >
                {copied === e.command ? "Copied" : "Copy"}
              </Button>
            </div>
            {/* Long commands come one option per line with backslash continuations; a line still wider than the panel scrolls sideways, never breaking inside a token.
                On a phone a line wraps at its spaces instead, so the command is read without scrolling. */}
            <pre className="overflow-x-auto rounded-sm border border-border p-2 text-xs whitespace-pre max-sm:whitespace-pre-wrap" style={{ background: SCROLL_SHADOW }} data-testid="curl-command">
              {e.display}
            </pre>
          </li>
        ))}
      </ol>
      {/* Always under the list, so the button stays in one place whatever the commands' length. */}
      {log.length > RECENT_CALLS && (
        <Button size="sm" className="mt-2" aria-expanded={all} onClick={() => { setAll(!all); }} data-testid="curl-all">
          {all ? "Show the newest" : `Show all ${String(log.length)}`}
        </Button>
      )}
    </Card>
  );
}

/**
 * What a curl entry was: the latest payment or a rejected one, its HTTP
 * status, and how often it repeated. A rejection takes the tone of the error
 * banner for the same answer: warning for one to wait out, violation for a
 * refusal or no answer.
 */
function CallTags({ entry: e }: { readonly entry: CurlEntry }) {
  const tone: ChipTone = e.status !== undefined && e.status !== null && isSoftError(kindOf(e.status)) ? "warning" : "violation";
  return (
    <>
      {/* One word for a refusal wherever the entry is. */}
      {e.pinned && !e.rejected && <Chip tone="accent">latest payment</Chip>}
      {e.rejected && (e.pinned || e.status !== null) && <Chip tone={tone} shape>rejected</Chip>}
      {e.status === null && <Chip tone={tone} shape>no answer</Chip>}
      {e.status !== undefined && e.status !== null && <Chip tone={e.rejected ? tone : "muted"}><span className="num">HTTP {e.status}</span></Chip>}
      {e.count > 1 && <Chip><span className="num">{"×"}{e.count}</span></Chip>}
    </>
  );
}

/**
 * A block of code a visitor can copy: focusable, so it scrolls sideways by
 * keyboard on a narrow screen, and in body text colour on the page
 * background, the pair the contrast tests check.
 */
function CodeBlock({ label, children, testId }: { readonly label: string; readonly children: string; readonly testId: string }) {
  return (
    // A region the keyboard can reach and scroll, as the sequence diagram does when it scrolls.
    <pre
      role="region"
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      aria-label={label}
      className="overflow-x-auto rounded-sm border border-border bg-bg p-3 text-xs leading-5 text-text"
      data-testid={testId}
    >
      {children}
    </pre>
  );
}

/** The page on a build with no API URL: what the sandbox does, how to run it locally, and one request it answers. */
function Unconfigured() {
  return (
    // Two columns on a wide screen: what the page would do and how to run it, then an example of the API.
    <Card className="grid gap-x-8 gap-y-4 lg:grid-cols-2" data-testid="sandbox-unconfigured">
      <div className="min-w-0 space-y-3">
        <Nameplate as="h1" size="lg">Sandbox API</Nameplate>
        <p className="max-w-prose" data-testid="sandbox-not-hosted">
          The sandbox API is not hosted on this demo, so this page cannot send payments. Everything else runs in your
          browser: <AppLink to={{ view: "recorder" }}>watch a recorded run</AppLink>, or <AppLink to={{ view: "hunt" }}>hunt a bug</AppLink>.
        </p>
        <SandboxPreview title="With the API running, this page" />
        <div id="sandbox-setup" className="space-y-2">
          <Nameplate as="h2">Run it on your machine</Nameplate>
          <p className="max-w-prose text-sm text-muted">From the repository root, with Go and Node.js installed:</p>
          <ol className="space-y-2 text-sm" data-testid="sandbox-steps">
            {LOCAL_STEPS.map((step, i) => (
              <li key={step.command} className="min-w-0 space-y-1">
                <p className="text-muted"><span className="num">{i + 1}.</span> {step.what}</p>
                <CodeBlock label={`Command ${String(i + 1)}`} testId={`sandbox-step-${String(i + 1)}`}>{step.command}</CodeBlock>
              </li>
            ))}
          </ol>
          <p className="max-w-prose text-sm text-muted" data-testid="sandbox-make-dev">
            To keep the state in PostgreSQL instead, <code className="num">make dev</code> runs both against a throwaway
            database.
          </p>
        </div>
      </div>
      <div className="min-w-0 space-y-2" data-testid="sandbox-example">
        <Nameplate as="h2">What it does: one request</Nameplate>
        <p className="max-w-prose text-sm text-muted">
          A payment of 500.00 INR between accounts at two banks. Amounts are in paise. The API key and the account IDs come from{" "}
          <code className="num">POST /v1/sandboxes</code>, which the page calls when you create a sandbox.
        </p>
        <CodeBlock label="Example request" testId="example-request">{curlDisplay(EXAMPLE_REQUEST)}</CodeBlock>
        <p className="text-sm text-muted">
          The response, <span className="num">200 OK</span>: the payment and every switch state it passed through.
        </p>
        <CodeBlock label="Example response" testId="example-response">{paymentJson(EXAMPLE_PAYMENT)}</CodeBlock>
      </div>
    </Card>
  );
}
