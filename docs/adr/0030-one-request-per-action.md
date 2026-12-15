# 0030 One request per action, and no simulator fetch after load

Status: accepted; implemented in the web app
(`web/src/engine/api/sandbox.ts`, `web/src/engine/session/sandboxSession.ts`,
`web/src/engine/sim/fixtureEngine.ts`, `web/src/engine/sim/fallbackEngine.ts`,
`web/src/engine/sim/pageFixtures.ts`, `web/vite.config.ts`,
`web/src/engine/session/huntSession.ts`, `web/src/engine/session/howSession.ts`,
`web/src/ui/sandbox/`, `web/src/ui/hunt/`, `web/src/ui/how/`).

## Context

Sending one payment from the sandbox page made up to 31 requests: the
POST, up to 24 long-poll GETs of the payment until it was terminal, and
one GET per account (six) to refresh the balances. Refreshing the
balances made six. A free-tier host counts and rate-limits every one, the
curl panel listed them all, and none of the follow-ups had been asked for.

The simulator pages fetched bundled traces on first use: a story picked
from the strip, a hunt over the bundled seeds while WebAssembly loads,
and the three stories the How it works legend draws, each waited on the
network after the page had loaded.

Timers lived in components: the hunt page's handoff countdown, the
sandbox page's Retry-After countdown and waking counter.

## Decision

### The sandbox makes one request per action

| Action | Requests |
|---|---|
| Send a payment | one `POST /v1/payments?wait=10s` |
| Check status | one `GET /v1/payments/{id}?wait=10s` |
| Refresh the balances | one `GET /v1/accounts` |
| Create a sandbox | one `POST /v1/sandboxes` |

The POST waits as long as the API allows (10 s, the maximum of the
`wait` parameter), so most payments come back terminal in that one
request. A payment still PENDING is shown so, with a Check status button;
the page never asks again on its own. Health checks while a host wakes
the server are the one exception: they are retried with backoff
(`SandboxSession.connect`) because no answer is possible until the
server runs, and they carry no state.

Balances are not read after a payment. `GET /v1/accounts` returns every
account of the sandbox in one answer, the object `GET /v1/accounts/{id}`
returns without its entries, so a refresh is one request whatever the
number of accounts. A payment's answer does not carry the balances, and
reading them in the same action would make sending two requests, so the
accounts card says that its balances were read before the payment and
Refresh reads them again. The action stays one request, and the reader
sees which numbers are current.

The switch reports COMPLETED once the payee bank has posted the credit
(ADR 0024), so an answer can be COMPLETED while the switch's trail of
states ends at CREDIT_POSTED, before the payer bank's commit comes back.
The page says so in one line beside Check status (`trailBehind` in
`engine/model/sandboxView.ts`) rather than polling until the trail ends.

### Every bundled trace is loaded once, at startup

`FixtureSimEngine` loads every bundled story, in parallel, on the first
request for any of them, and keeps the bytes; `FallbackSimEngine.start`,
which `main.tsx` calls once the first trace is on screen, does the same
when the first run came from the simulator. The five traces are about
37 KB. After that, a story switch, a hunt over the bundled seeds, and the
legend make no request. The code of views loaded on demand is unchanged:
a view's chunk is fetched when the view is first opened, by design.

### The first story's trace comes with the page

`index.html` carries the trace of the first bundled story, the run the
recorder opens on at `/`, as a data block in base64
(`<script type="application/octet-stream" data-story="clean">`, written
by a plugin in `web/vite.config.ts`). `PageFixtureSource`
(`web/src/engine/sim/pageFixtures.ts`) serves it to `FixtureSimEngine`
without a request, so `main.tsx` decodes the run before React first
renders, and the page's first frame holds the story strip, the yard and
its steps. The yard takes its size in a layout effect, before that frame
is painted, so nothing under it moves. The other four stories are
fetched as before; the first one is not fetched. A data block is never executed,
so the script policy (`script-src 'self'`) does not apply to it.

The reason is the phone order of ADR 0025. On a phone the largest text
on the first screen is the first entry of the step list. When the page
painted a loading card first and the run a fetch later, Lighthouse's
mobile largest contentful paint was that later frame, and its simulated
value counts every request made before it: the 180 KB script, the five
traces, the fonts. It was 2.8 s against a first contentful paint of
0.8 s. With the run in the first frame both are about 0.76 s. Only a
text painted in the first frame escapes that count, so a page that
paints its header first and its steps a frame later cannot reach it.

The first frame now also waits for the run's decode and models (12 to
20 ms in headless Chromium) and its render and layout, which before came
a frame later, after a fetch. Measured in Playwright's Chromium at
412 x 823, load average about 12, medians of six loads each: without
throttling the run reaches the screen at 372 ms instead of 434 ms, and
the header and story strip at 372 ms instead of 270 ms; with 4x CPU
slowdown and a 150 ms, 1.6 Mbps network the run comes at 2.3 s instead
of 2.6 s, and the header at 2.3 s instead of 1.9 s. The first screen is
whole sooner; its first paint is later.

The trace adds about 4.3 KB of base64 to the page (3.2 KB of bytes). It
is not in the script bundle, whose 180 KB budget has no room for it.

### Timers live in sessions

`HuntSession` runs the handoff timer and publishes the pending handoff
and the lanes with those of the report before. `SandboxSession`
publishes the seconds left of a Retry-After wait and the seconds a
waking server has taken, counted on its clock, which ticks only while
one of them runs. `HowSession` loads the How it works page's stories for
the transition links and the legend. Components read stores; none starts
a timer or reads the wall clock.

## Consequences

- The curl panel lists exactly the requests the reader caused.
- A slow scenario shows PENDING after 10 s instead of a spinner; Check
  status is one more request each time it is pressed.
- The balances shown after a payment are stale until Refresh; the page
  says so beside them.
- `GET /v1/accounts` must exist on the server (`api/openapi.yaml`).
- About 37 KB more is fetched at startup, all of it in parallel and after
  the first trace is drawn when the first run is linked.
- The page is about 4.3 KB larger, and one request smaller: the first
  story's trace comes in base64 inside it instead of as a file. Re-recording
  the first story's fixture changes the page.
