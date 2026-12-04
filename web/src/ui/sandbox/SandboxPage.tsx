import { useEffect, useState, type SyntheticEvent } from "react";
import { SCENARIOS, curlFor, isTerminal, type AccountSummary, type Payment, type Scenario } from "../../engine/api/sandbox.ts";
import type { SandboxError, SandboxState } from "../../engine/session/sandboxSession.ts";
import { formatPaise } from "../../engine/model/units.ts";
import { useStore } from "../hooks.ts";
import { useServices } from "../services.ts";
import { Button, Card, Chip, Select, Stat, Status, TextInput, type ChipTone } from "../components/index.ts";
import { StatusTimeline } from "./StatusTimeline.tsx";

const scenarioHelp: Record<Scenario, string> = {
  none: "A normal payment: reserve, credit, commit; ends COMPLETED.",
  beneficiary_declines: "The Credit is sent to an account that does not exist, so the beneficiary bank declines; ends REVERSED.",
  credit_timeout:
    "The Credit is held in transit until the switch's credit deadline sends CreditCancel. The cancel reaches the bank first, so the bank refuses the late Credit; ends REVERSED.",
  credit_result_lost:
    "The credit is applied but every credit reply is dropped, so the switch sends CreditCancel and the bank answers ALREADY_CREDITED; ends COMPLETED.",
};

const statusTone: Record<Payment["status"], ChipTone> = { COMPLETED: "ok", PENDING: "accent", FAILED: "warning", REVERSED: "warning" };

export function SandboxPage() {
  const svc = useServices();
  const s = useStore(svc.sandbox.state);
  const base = svc.sandbox.baseUrl;

  useEffect(() => {
    void svc.sandbox.connect();
  }, [svc.sandbox]);

  if (base === null) return <Unconfigured />;

  return (
    <div className="space-y-4">
      <Card className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">Sandbox API</h1>
          <p className="mt-1 max-w-prose text-muted">
            The same protocol code runs behind an HTTP API. Create a throwaway sandbox, send payments between its accounts,
            and pick a scenario to force a specific protocol path. Every request is shown as a curl command.
          </p>
        </div>
        <p className="text-sm" data-testid="connection">
          <ConnectionLine base={base} />
        </p>
      </Card>
      {s.connection.kind === "waking" && <Waking />}
      {s.error !== null && <ErrorCard error={s.error} />}
      {s.sandbox === null ? (
        <CreateCard state={s} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <SandboxCard state={s} />
          <PaymentForm key={s.sandbox.sandbox_id} accounts={s.accounts} busy={s.busy} />
        </div>
      )}
      {s.payment !== null && <PaymentResult payment={s.payment} polling={s.busy === "polling"} />}
      {s.calls.length > 0 && <Calls state={s} />}
    </div>
  );
}

function ConnectionLine({ base }: { readonly base: string }) {
  const sandbox = useServices().sandbox;
  const c = useStore(sandbox.state).connection;
  switch (c.kind) {
    case "idle":
    case "checking":
      return <Status tone="muted">Checking {base}</Status>;
    case "waking":
      return <Status tone="warning">Waking {base}</Status>;
    case "online":
      return <Status tone="ok">Connected to {base}</Status>;
    case "offline":
      return (
        <>
          <Status tone="violation">Unreachable</Status> <span className="text-muted">{c.message}</span>{" "}
          <Button size="sm" className="ml-1" onClick={() => void sandbox.connect()}>Retry</Button>
        </>
      );
    case "unconfigured":
      return null;
  }
}

function Waking() {
  return (
    <Card edge="warning" aria-labelledby="waking-title" data-testid="sandbox-waking">
      <h2 id="waking-title" className="text-md font-semibold"><Status tone="warning">Waking the sandbox server</Status></h2>
      <p className="mt-1 max-w-prose text-sm text-muted">
        The free-tier host stops the server when it is idle and takes up to a minute to start it again. This page checks
        again with increasing delays and continues on its own. The recorder, hunt, and bug gallery work meanwhile.
      </p>
      <ol className="mt-3 flex flex-wrap gap-2 text-xs">
        <li><Chip tone="ok" shape>Request sent</Chip></li>
        <li><Chip tone="warning" shape>Server starting</Chip></li>
        <li><Chip shape>Ready</Chip></li>
      </ol>
    </Card>
  );
}

function ErrorCard({ error }: { readonly error: SandboxError }) {
  const soft = error.kind === "rate-limited" || error.kind === "busy";
  return (
    <Card as="div" edge={soft ? "warning" : "violation"} role="alert" data-testid="sandbox-error" data-kind={error.kind}>
      <p className="flex flex-wrap items-center gap-2">
        <Status tone={soft ? "warning" : "violation"}>{error.title}</Status>
        {error.status !== null && <Chip><span className="num">HTTP {error.status}</span></Chip>}
        {error.code !== null && <Chip><span className="num">{error.code}</span></Chip>}
      </p>
      <p className="mt-1 text-sm">{error.detail}</p>
      {error.retryAfter !== null && (
        <p className="mt-1 text-sm text-muted" data-testid="retry-after">
          The server asks to wait {error.retryAfter} {error.retryAfter === 1 ? "second" : "seconds"} before trying again.
        </p>
      )}
    </Card>
  );
}

function CreateCard({ state }: { readonly state: SandboxState }) {
  const svc = useServices();
  return (
    <Card className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center" data-testid="sandbox-create">
      <div>
        <h2 className="text-md font-semibold">Create a sandbox</h2>
        <p className="mt-1 max-w-prose text-sm text-muted">
          A sandbox is a tenant of its own with seeded accounts in two banks, an API key that is shown once, and an
          expiry. Nothing is shared with other sandboxes, and all money is fake.
        </p>
      </div>
      <Button
        variant="primary"
        icon="sandbox"
        disabled={state.busy !== null || state.connection.kind === "checking"}
        onClick={() => void svc.sandbox.createSandbox()}
        data-testid="create-sandbox"
      >
        {state.busy === "creating" ? "Creating" : "Create a sandbox"}
      </Button>
    </Card>
  );
}

function SandboxCard({ state }: { readonly state: SandboxState }) {
  const svc = useServices();
  const [copied, setCopied] = useState(false);
  const sb = state.sandbox;
  if (sb === null) return null;
  return (
    <Card aria-labelledby="sandbox-title" className="min-w-0" data-testid="sandbox-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="sandbox-title" className="text-md font-semibold">Sandbox <span className="num">{sb.sandbox_id}</span></h2>
        <Button size="sm" disabled={state.busy !== null} onClick={() => void svc.sandbox.createSandbox()} data-testid="new-sandbox">New sandbox</Button>
      </div>
      <p className="mt-1 text-sm text-muted">Expires {new Date(sb.expires_at).toLocaleString("en-GB", { timeZone: "UTC" })} UTC.</p>
      <div className="mt-3">
        <p className="ui-label">API key, shown once</p>
        <div className="flex min-w-0 items-center gap-2">
          <code className="num min-w-0 flex-1 truncate rounded-sm border border-border bg-bg px-2 py-1 text-xs" data-testid="api-key">{sb.api_key}</code>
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
            <th scope="col" className="hidden py-1 font-semibold sm:table-cell">Label</th>
            <th scope="col" className="py-1 text-right font-semibold">Available (INR)</th>
          </tr>
        </thead>
        <tbody>
          {state.accounts.map((a) => (
            <tr key={a.id} className="border-t border-border">
              <td className="num max-w-[9rem] truncate py-1 sm:max-w-none" title={a.id}>{a.id}</td>
              <td className="py-1">{a.bank}</td>
              <td className="hidden py-1 sm:table-cell">{a.label}</td>
              <td className="num py-1 text-right">{formatPaise(BigInt(a.available))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function PaymentForm({ accounts, busy }: { readonly accounts: readonly AccountSummary[]; readonly busy: SandboxState["busy"] }) {
  const svc = useServices();
  const [payer, setPayer] = useState(accounts[0]?.id ?? "");
  const [payee, setPayee] = useState(accounts[1]?.id ?? "");
  const [amount, setAmount] = useState("500.00");
  const [scenario, setScenario] = useState<Scenario>("none");
  const paise = /^\d{1,9}(\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : null;
  const payerAccount = accounts.find((a) => a.id === payer);

  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (paise === null || paise < 1) return;
    void svc.sandbox.sendPayment({ payer, payee, amount: paise, scenario });
  };

  const accountOptions = accounts.map((a) => (
    <option key={a.id} value={a.id}>{a.bank} {a.label} ({formatPaise(BigInt(a.available))})</option>
  ));

  return (
    <Card aria-labelledby="pay-title" className="min-w-0">
      <h2 id="pay-title" className="text-md font-semibold">Send a payment</h2>
      <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={submit} data-testid="payment-form">
        <Select id="pay-payer" label="Payer" className="min-w-0" value={payer} onChange={(e) => { setPayer(e.target.value); }}>{accountOptions}</Select>
        <Select id="pay-payee" label="Payee" className="min-w-0" value={payee} onChange={(e) => { setPayee(e.target.value); }}>{accountOptions}</Select>
        <TextInput
          id="pay-amount"
          label="Amount (INR)"
          mono
          inputMode="decimal"
          value={amount}
          onChange={(e) => { setAmount(e.target.value); }}
          aria-describedby="amount-help"
          aria-invalid={paise === null || paise < 1}
        />
        <Select id="pay-scenario" label="Scenario" className="min-w-0" value={scenario} onChange={(e) => { setScenario(e.target.value as Scenario); }} aria-describedby="scenario-help">
          {SCENARIOS.map((x) => <option key={x} value={x}>{x}</option>)}
        </Select>
        <p id="scenario-help" className="text-sm text-muted sm:col-span-2">{scenarioHelp[scenario]}</p>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          <Button type="submit" variant="primary" disabled={paise === null || paise < 1 || busy !== null} data-testid="send-payment">
            {busy === "paying" || busy === "polling" ? "Sending" : "Send"}
          </Button>
          <Button
            disabled={payerAccount === undefined}
            onClick={() => {
              if (payerAccount === undefined) return;
              // One rupee more than the payer has, so the remitter bank declines the reserve.
              setAmount(formatPaise(BigInt(payerAccount.available) + 100n).replaceAll(",", ""));
              setScenario("none");
            }}
            data-testid="overdraw"
          >
            Use more than the payer has
          </Button>
        </div>
        <p id="amount-help" className="text-sm text-muted sm:col-span-2">
          Insufficient funds is not a scenario: send more than the payer&apos;s available balance and the payment ends FAILED.
        </p>
      </form>
    </Card>
  );
}

function PaymentResult({ payment, polling }: { readonly payment: Payment; readonly polling: boolean }) {
  return (
    <Card aria-labelledby="payment-title" className="space-y-4" data-testid="payment-result" data-status={payment.status}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="payment-title" className="text-md font-semibold">Payment <span className="num">{payment.id}</span></h2>
        <Chip tone={statusTone[payment.status]} shape={payment.status !== "PENDING"}>{payment.status}</Chip>
        {polling && <span className="text-sm text-muted">waiting for a terminal status (long poll)</span>}
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <Stat label="Amount" value={formatPaise(BigInt(payment.amount))} unit="INR" />
        <Stat label="Scenario" value={<span className="text-base">{payment.scenario ?? "none"}</span>} />
        <Stat label="Payer" value={<span className="num block truncate text-sm" title={payment.payer}>{payment.payer}</span>} />
        <Stat label="Payee" value={<span className="num block truncate text-sm" title={payment.payee}>{payment.payee}</span>} />
      </dl>
      <div>
        <h3 className="ui-label">Switch states</h3>
        <StatusTimeline payment={payment} pending={!isTerminal(payment)} />
      </div>
    </Card>
  );
}

/** The curl panel shows the newest calls; the rest on request. */
const RECENT_CALLS = 4;

function Calls({ state }: { readonly state: SandboxState }) {
  const [all, setAll] = useState(false);
  const newest = state.calls.map((c, i) => ({ c, i })).reverse();
  const shown = all ? newest : newest.slice(0, RECENT_CALLS);
  return (
    <Card aria-labelledby="curl-title" data-testid="curl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="curl-title" className="text-sm font-semibold">Equivalent curl commands</h2>
          <p className="text-xs text-muted">Set SWITCHYARD_API_KEY to the sandbox key first. Newest first.</p>
        </div>
        {newest.length > RECENT_CALLS && (
          <Button size="sm" aria-expanded={all} onClick={() => { setAll(!all); }}>
            {all ? "Show the newest" : `Show all ${String(newest.length)}`}
          </Button>
        )}
      </div>
      <ol className="mt-2 space-y-2">
        {shown.map(({ c, i }) => (
          <li key={i}>
            <pre className="overflow-x-auto rounded-sm border border-border bg-bg p-2 text-xs">{curlFor(c)}</pre>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Unconfigured() {
  return (
    <Card className="space-y-2" data-testid="sandbox-unconfigured">
      <h1 className="text-lg font-semibold">Sandbox API</h1>
      <p className="max-w-prose text-muted">
        This build has no sandbox server configured. Build the web app with <code className="num">VITE_API_URL</code> set to
        the server&apos;s base URL, or run the server locally:
      </p>
      <pre className="overflow-x-auto rounded-sm border border-border bg-bg p-3 text-xs">{`# from the repository root
make dev

# or, by hand: copy .env.example to .env, fill in the keys, then
set -a; . ./.env; set +a
go run ./cmd/switchyard-server
VITE_API_URL=http://localhost:8080 npm --prefix web run dev`}</pre>
      <p className="text-sm text-muted">
        The server needs SWITCHYARD_KEY_PEPPER and SWITCHYARD_LINK_KEY, or the -dev flag to generate them for one
        process. SWITCHYARD_WEB_ORIGIN must name this app&apos;s origin for the browser to call it. Without
        SWITCHYARD_DATABASE_URL it keeps state in memory, lost when it exits; SWITCHYARD_ADDR defaults to :8080 (see
        .env.example). The recorder, hunt, and bug gallery work without the server.
      </p>
    </Card>
  );
}
