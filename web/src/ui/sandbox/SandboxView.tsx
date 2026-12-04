import { useEffect, useMemo, useState, type SyntheticEvent } from "react";
import { SCENARIOS, curlFor, type Payment, type Scenario } from "../../engine/api/sandbox.ts";
import { transitionsTrace } from "../../engine/api/transitionsTrace.ts";
import { TracePlaybackController, animationFrameScheduler } from "../../engine/playback/controller.ts";
import { Store } from "../../engine/session/store.ts";
import { TraceIndex } from "../../engine/state/traceIndex.ts";
import { TimelineModel } from "../../engine/timeline/model.ts";
import { BinaryTraceDecoder } from "../../engine/trace/decoder.ts";
import { formatPaise } from "../../engine/model/units.ts";
import { useStore } from "../hooks.ts";
import { useServices } from "../services.ts";
import { Button, Card, Chip, Select, Status, TextInput } from "../components/index.ts";
import { Timeline } from "../recorder/Timeline.tsx";

const scenarioHelp: Record<Scenario, string> = {
  none: "A normal payment.",
  beneficiary_declines: "The Credit is sent to an account that does not exist, so the beneficiary bank declines; ends REVERSED.",
  credit_timeout:
    "The Credit is held in transit until the switch's credit deadline sends CreditCancel. The cancel reaches the bank first, so the bank refuses the late Credit; ends REVERSED.",
  credit_result_lost:
    "The credit is applied but every credit reply is dropped, so the switch sends CreditCancel and the bank answers ALREADY_CREDITED; ends COMPLETED.",
};

export function SandboxView() {
  const svc = useServices();
  const s = useStore(svc.sandbox.state);
  const base = svc.sandbox.baseUrl;

  useEffect(() => {
    void svc.sandbox.connect();
  }, [svc.sandbox]);

  if (base === null) return <Unconfigured />;

  return (
    <div className="space-y-4">
      <Card>
        <h1 className="text-lg font-semibold">Sandbox API</h1>
        <p className="mt-1 max-w-prose text-muted">
          The same protocol code runs behind an HTTP API. The server stores state in PostgreSQL when it has a database URL
          and in memory otherwise. Create a throwaway sandbox, send payments
          between its accounts, and pick a scenario to force a specific protocol path. Every action shows its curl command.
        </p>
        <p className="mt-2 text-sm" data-testid="connection">
          <ConnectionLine base={base} />
        </p>
      </Card>
      {s.error !== null && (
        <Card as="div" pad="sm" edge="violation" className="text-sm" role="alert"><Status tone="violation">Request failed</Status> <span className="text-muted">{s.error}</span></Card>
      )}
      {s.sandbox === null ? (
        <Card>
          <Button
            variant="primary"
            disabled={s.busy !== null || s.connection.kind === "checking"}
            onClick={() => void svc.sandbox.createSandbox()}
          >
            {s.busy === "creating" ? "Creating" : "Create a sandbox"}
          </Button>
        </Card>
      ) : (
        <>
          <Card>
            <h2 className="text-md font-semibold">Sandbox <span className="num">{s.sandbox.sandbox_id}</span></h2>
            <p className="text-sm text-muted">
              Expires {new Date(s.sandbox.expires_at).toLocaleString()}. API key (shown once, store it now):{" "}
              <code className="num break-all text-text">{s.sandbox.api_key}</code>
            </p>
            <div className="mt-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Accounts</h3>
              <Button size="sm" disabled={s.busy !== null} onClick={() => void svc.sandbox.refreshAccounts()}>Refresh</Button>
            </div>
            <table className="num mt-1 w-full text-sm">
              <thead>
                <tr className="text-left text-muted">
                  <th scope="col" className="font-semibold">Account</th>
                  <th scope="col" className="font-semibold">Bank</th>
                  <th scope="col" className="font-semibold">Label</th>
                  <th scope="col" className="text-right font-semibold">Available (INR)</th>
                </tr>
              </thead>
              <tbody>
                {s.accounts.map((a) => (
                  <tr key={a.id}>
                    <td className="break-all">{a.id}</td>
                    <td>{a.bank}</td>
                    <td>{a.label}</td>
                    <td className="text-right">{formatPaise(BigInt(a.available))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <PaymentForm />
          {s.payment !== null && <PaymentResult payment={s.payment} polling={s.busy === "polling"} />}
        </>
      )}
      {s.calls.length > 0 && (
        <Card aria-labelledby="curl-title">
          <h2 id="curl-title" className="text-sm font-semibold">Equivalent curl commands</h2>
          <p className="text-xs text-muted">Set SWITCHYARD_API_KEY to the sandbox key first.</p>
          <ol className="mt-2 space-y-2">
            {s.calls.map((c, i) => (
              <li key={i}>
                <pre className="overflow-x-auto rounded-sm border border-border bg-bg p-2 text-xs">{curlFor(c)}</pre>
              </li>
            ))}
          </ol>
        </Card>
      )}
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
      return (
        <>
          <Status tone="warning">Waking the sandbox</Status>{" "}
          <span className="text-muted">The free-tier server sleeps when idle and takes up to a minute to start. Checking again with increasing delays. The simulator views work meanwhile.</span>
        </>
      );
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

function PaymentForm() {
  const svc = useServices();
  const s = useStore(svc.sandbox.state);
  const accounts = s.accounts;
  const [payer, setPayer] = useState(accounts[0]?.id ?? "");
  const [payee, setPayee] = useState(accounts[1]?.id ?? "");
  const [amount, setAmount] = useState("500.00");
  const [scenario, setScenario] = useState<Scenario>("none");
  const paise = /^\d{1,9}(\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : null;

  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (paise === null || paise < 1) return;
    void svc.sandbox.sendPayment({ payer, payee, amount: paise, scenario });
  };

  const accountOptions = accounts.map((a) => (
    <option key={a.id} value={a.id}>{a.bank} {a.label} ({formatPaise(BigInt(a.available))})</option>
  ));

  return (
    <Card>
      <h2 className="text-md font-semibold">Send a payment</h2>
      <form className="mt-2 flex flex-wrap items-end gap-3" onSubmit={submit}>
        <Select id="pay-payer" label="Payer" value={payer} onChange={(e) => { setPayer(e.target.value); }}>{accountOptions}</Select>
        <Select id="pay-payee" label="Payee" value={payee} onChange={(e) => { setPayee(e.target.value); }}>{accountOptions}</Select>
        <TextInput id="pay-amount" label="Amount (INR)" mono className="w-32" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); }} aria-describedby="amount-help" />
        <Select id="pay-scenario" label="Scenario" value={scenario} onChange={(e) => { setScenario(e.target.value as Scenario); }} aria-describedby="scenario-help">
          {SCENARIOS.map((x) => <option key={x} value={x}>{x}</option>)}
        </Select>
        <Button type="submit" variant="primary" disabled={paise === null || paise < 1 || s.busy !== null}>
          {s.busy === "paying" || s.busy === "polling" ? "Sending" : "Send"}
        </Button>
      </form>
      <p id="scenario-help" className="mt-2 text-sm text-muted">{scenarioHelp[scenario]}</p>
      <p id="amount-help" className="text-sm text-muted">For insufficient funds, send more than the payer&apos;s available balance; the payment ends FAILED.</p>
    </Card>
  );
}

function PaymentResult({ payment, polling }: { readonly payment: Payment; readonly polling: boolean }) {
  const svc = useServices();
  const view = useMemo(() => {
    const decoder = new BinaryTraceDecoder(transitionsTrace(payment));
    const index = new TraceIndex(decoder);
    const model = new TimelineModel(decoder);
    const controller = new TracePlaybackController(index, animationFrameScheduler, { seq: decoder.length });
    return { model, index, controller, lanes: model.lanesFor(null) };
  }, [payment]);
  const stores = useMemo(() => ({ focus: new Store<number | null>(null), chain: new Store(false), zoom: new Store(48) }), []);
  useEffect(() => () => {
    view.controller.dispose();
  }, [view]);
  const tone = payment.status === "COMPLETED" ? "ok" : payment.status === "PENDING" ? "muted" : "warning";
  return (
    <Card className="space-y-2" aria-live="polite">
      <h2 className="flex flex-wrap items-center gap-2 text-md font-semibold">
        Payment <span className="num">{payment.id}</span> <Chip tone={tone} shape>{payment.status}</Chip>
        {polling && <span className="ml-2 text-sm text-muted">waiting for a terminal status (long poll)</span>}
      </h2>
      <Timeline
        model={view.model}
        index={view.index}
        controller={view.controller}
        focus={stores.focus}
        chain={stores.chain}
        zoom={stores.zoom}
        theme={svc.theme.theme}
        lanes={view.lanes}
        label={`Switch transitions of ${payment.id}: ${payment.transitions.map((t) => t.state).join(", ")}`}
        height={200}
        onPick={() => undefined}
      />
      <ol className="num text-sm">
        {payment.transitions.map((t, i) => (
          <li key={i}>
            <span className="text-muted">{new Date(t.at).toISOString().slice(11, 23)}</span> {t.state}
            {t.cause !== undefined && <span className="text-muted"> ({t.cause})</span>}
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
