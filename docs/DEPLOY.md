# Deploying the sandbox

The public sandbox has three parts, each on a free tier:

| Part | Host | Source |
|---|---|---|
| Web app (static files and `sim.wasm`) | Cloudflare Pages | `web/dist` |
| Sandbox API (`switchyard-server`) | Render free web service | `deploy/Dockerfile`, `deploy/render.yaml` |
| PostgreSQL | Neon free plan | `SWITCHYARD_DATABASE_URL` |

All money in the sandbox is fake. Free tiers suit a demonstration, not
production use; Render says so explicitly for its free instances.

Vendor limits, prices, and behaviour below were read from the vendor pages
listed under [Sources](#sources), on the date given there. They change;
check those pages again before relying on a number.

The sandbox goes up in this order, because each step needs a value from
the one before:

1. Neon (section 1): create the database and note its connection string.
2. Render (section 2): create the service from the Blueprint with that
   string and the Pages origin, and note the service URL.
3. GitHub (section 3, [Sandbox API](#sandbox-api-sandbox_api_url)): set
   the repository variable `SANDBOX_API_URL` to the service URL and run
   deploy-demo, which rebuilds the site against it.

The web app on Cloudflare Pages (section 3) already exists; its origin is
`https://switchyard-2td.pages.dev` (Cloudflare added the suffix because
`switchyard.pages.dev` was taken).

## 1. Database: Neon

1. Sign in at <https://console.neon.tech> and create a project:
   - Postgres version: 16, the version the tests and `compose.yaml` run
     against. Neon supports 14 to 19 and defaults to 18 for new projects.
   - Cloud provider AWS, region Asia Pacific (Singapore),
     `aws-ap-southeast-1`, the region of the Render service
     (`region: singapore` in `deploy/render.yaml`).
2. On the project dashboard, choose **Connect**. In the dialog keep the
   default branch, database, and role (the role that owns the database),
   and turn **Connection pooling** off. The pooled string has `-pooler` in
   its host name; the server keeps its own connection pool and needs the
   direct one. Copy the string. It has the form

   ```text
   postgresql://<role>:<password>@<endpoint>.ap-southeast-1.aws.neon.tech/<db>?sslmode=require&channel_binding=require
   ```

3. Change `sslmode=require` to `sslmode=verify-full`, and keep
   `channel_binding=require`. `require` encrypts the connection but accepts
   any server certificate, so anyone who can intercept the traffic between
   Render and Neon could pose as the database. `verify-full` also checks
   that the certificate chains to a trusted root and names the host in the
   string; Neon recommends it. The server's PostgreSQL driver (pgx 5.13.0)
   accepts both parameters and, with no `sslrootcert`, checks against the
   system roots, which the distroless image ships. Neon's chain ends at
   ISRG Root X2, cross-signed by ISRG Root X1.
4. Optional, from your machine: `psql` checks `verify-full` against
   `~/.postgresql/root.crt` unless told otherwise, so add
   `&sslrootcert=system` (libpq 16 or later) for this check only:

   ```sh
   psql '<string>&sslrootcert=system' -c 'select version()'
   ```

5. This is the schema owner's string. Keep it in a password manager, never
   in the repository. It goes into Render in step 2.5; after the first
   deploy an application role replaces it for everything but migrations
   (step 2.8).

Free plan limits that apply:

| Limit | Free plan |
|---|---|
| Storage | 1 GB per project, 20 GB across all projects |
| Compute | 100 CU-hours per project per month; autoscales up to 2 CU (8 GB RAM) |
| Scale to zero | after 5 minutes without activity; cannot be turned off |
| Egress | 5 GB per project per month |
| Branches | 10 per project |
| Point-in-time history | 6 hours (1 GB limit) |

After a scale-to-zero the compute starts again on the next connection;
Neon states this takes a few hundred milliseconds. Render's health check
calls `/readyz`, which pings the database at most once a second, so while
the Render service is awake the Neon compute stays awake too. Render's
service sleeps after 15 minutes without traffic, and Neon's compute 5
minutes after that.

First paid step: the Launch plan, pay as you go with no monthly minimum:
$0.106 per CU-hour, $0.35 per GB-month of storage.

## 2. API server: Render

The server reads these variables (`cmd/switchyard-server/config.go`):
`SWITCHYARD_ADDR`, `SWITCHYARD_DATABASE_URL`,
`SWITCHYARD_MIGRATE_DATABASE_URL`, `SWITCHYARD_KEY_PEPPER`,
`SWITCHYARD_LINK_KEY`, `SWITCHYARD_WEB_ORIGIN`,
`SWITCHYARD_TRUSTED_PROXY_HOPS`, `SWITCHYARD_STAGE_TIMING` (load tests
only; unset on Render), and `SWITCHYARD_RETENTION` (see Retention and reset
below). `deploy/render.yaml` sets every one but the last two, so the
deployed server keeps the actors' records for ever.

1. Generate the two keys locally, once, and keep them in a password manager:

   ```sh
   openssl rand -hex 32   # SWITCHYARD_KEY_PEPPER
   openssl rand -hex 32   # SWITCHYARD_LINK_KEY
   ```

   Changing the pepper later invalidates every issued API key.
2. Sign in at <https://dashboard.render.com>, choose **New > Blueprint**,
   and connect the GitHub repository (grant Render access to it if asked).
3. Branch `main`. Set **Blueprint Path** to `deploy/render.yaml` (the
   default is `render.yaml` at the root).
4. Render shows what the Blueprint creates: one web service,
   `switchyard-server`, runtime Docker, plan Free, region Singapore. What
   the file sets:
   - `dockerContext: .` and `dockerfilePath: ./deploy/Dockerfile`, both
     relative to the repository root;
   - `healthCheckPath: /readyz` (see Health check below);
   - `autoDeployTrigger: checksPass`: a commit on `main` deploys only after
     its CI checks pass;
   - `buildFilter`: only changes to `go.mod`, `go.sum`, `api/`, `cmd/`,
     `internal/`, and the deploy files rebuild the image, so commits to
     docs or the web app spend no build minutes;
   - `PORT=10000` and `SWITCHYARD_ADDR=:10000`: Render sends public
     traffic to `PORT` (10000 is its default) and the server listens on
     `SWITCHYARD_ADDR`;
   - `SWITCHYARD_TRUSTED_PROXY_HOPS=1` (step 2.9).
5. Render prompts once for the variables marked `sync: false`:

   | Variable | Value |
   |---|---|
   | `SWITCHYARD_MIGRATE_DATABASE_URL` | the owner's Neon string from step 1.3; used only to apply migrations at start |
   | `SWITCHYARD_DATABASE_URL` | the same owner string for the first deploy; step 2.8 replaces it |
   | `SWITCHYARD_KEY_PEPPER` | the first value from step 2.1 |
   | `SWITCHYARD_LINK_KEY` | the second value from step 2.1 |
   | `SWITCHYARD_WEB_ORIGIN` | `https://switchyard-2td.pages.dev` |

   `SWITCHYARD_WEB_ORIGIN` is compared byte for byte with the browser's
   `Origin` header: scheme and host, no path, no trailing slash. It is the
   address the deploy-demo run prints in its "live site" notice, not
   `https://<project name>.pages.dev`. The server allows that one origin,
   so Pages preview addresses (`<hash>.switchyard-2td.pages.dev`) and a
   custom domain are refused until this value names them.

   Render reads `sync: false` values only when the Blueprint is created;
   later syncs ignore them. Change them afterwards on the service's
   **Environment** page, with **Save and deploy**.
6. Choose **Deploy Blueprint**. The first build compiles the server in
   Docker and takes a few minutes. When the service shows **Live**, copy
   its URL from the top of the service page:
   `https://switchyard-server.onrender.com`, or that name with a suffix
   Render adds when it is taken. This is `SANDBOX_API_URL` in step 3.
7. Check it, with the URL from step 2.6:

   ```sh
   api=https://switchyard-server.onrender.com
   curl -sS "$api/healthz"     # {"status":"ok"}
   curl -sS "$api/readyz"      # {"status":"ok"}: database reached, actors recovered
   curl -sS -o /dev/null -D - -H 'Origin: https://switchyard-2td.pages.dev' "$api/healthz" |
     grep -i '^access-control-allow-origin'
   # access-control-allow-origin: https://switchyard-2td.pages.dev
   ```

   No `access-control-allow-origin` line means `SWITCHYARD_WEB_ORIGIN`
   does not match; fix it as in step 2.5. A first request after 15 idle
   minutes waits about a minute while Render starts the service.
8. Replace the owner's string with an application role, as described
   under [Database roles](#database-roles): create `switchyard_app` and
   run `deploy/app-role.sql` in Neon's SQL editor, take the Neon string
   for that role (step 1.2 with the role `switchyard_app`, then step 1.3),
   and set it as `SWITCHYARD_DATABASE_URL` on the **Environment** page
   with **Save and deploy**. Keep `SWITCHYARD_MIGRATE_DATABASE_URL` as the
   owner. Repeat step 2.7.
9. Check the client address the rate limits see. With
   `SWITCHYARD_TRUSTED_PROXY_HOPS=1` the per-client rate limits and the
   per-client sandbox cap key each request by the rightmost
   `X-Forwarded-For` entry (an IPv4 address, or the /64 of an IPv6
   address) instead of the connection's address, which on Render is
   always the load balancer. This relies on the service being reachable
   only through Render's load balancer, which Render's documentation
   states, and on that load balancer appending the address it accepted
   the connection from, which the Render pages under [Sources](#sources)
   do not describe. Once one address has reached the sandbox cap (HTTP
   429, `sandbox_limit`), a second address on another network must still
   be able to create one. Put a CDN or another proxy in front and the
   value must become the number of proxies. Unset or 0, the header is
   ignored: correct for a server reached directly, and on Render it puts
   every client in one bucket.

Health check. Render calls `healthCheckPath` every few seconds; a 2xx or
3xx answer within 5 seconds is healthy. A new deploy gets traffic only
once its checks pass (Render gives up after 15 minutes and keeps the old
one). A running instance stops getting traffic after 15 seconds of failed
checks and is restarted after 60 seconds. `/readyz` answers 200 only once
the database answers and every actor has recovered, so a deploy never
serves before recovery; Render recommends a check that reaches the
database. The cost: a database outage longer than a minute restarts the
service, which recovers on its own once the database is back. `/healthz`
(the process is up, no I/O) is the liveness probe for anything that must
not depend on the database.

The image (`deploy/Dockerfile`) is a static binary on a distroless nonroot
base: no shell, UID 65532, nothing written to disk. It has no Docker
`HEALTHCHECK`, as there is no shell or HTTP client in it to run one;
probe `/healthz` and `/readyz` over HTTP. Render passes every environment
variable, secrets included, to the Docker build as a build argument; the
Dockerfile declares no `ARG`, so none of them reaches a build step or the
image. To build and run it locally:

```sh
docker build -f deploy/Dockerfile -t switchyard-server .
docker run --rm --read-only -p 8080:8080 --env-file .env switchyard-server
```

or, with a local PostgreSQL, through the `server` profile of `compose.yaml`
(it reads `SWITCHYARD_KEY_PEPPER` and `SWITCHYARD_LINK_KEY` from the
environment):

```sh
docker compose --profile server up -d --build
```

`scripts/docker-smoke.sh` does that with throwaway keys, makes one payment
per scenario, and runs `switchyard-server audit` in the container. The
`docker` workflow runs it (see [CI workflows](#ci-workflows)).

Free web service limits that apply:

| Limit | Free plan |
|---|---|
| Size | 0.1 CPU, 512 MB RAM, one instance, no scaling |
| Sleep | spins down after 15 minutes without inbound traffic (HTTP requests, WebSocket messages) |
| Cold start | about one minute to spin back up; Render shows connecting browsers a loading page meanwhile and does not document what other requests get |
| Instance hours | 750 per workspace per calendar month; spun-down time does not count; when used up, free services are suspended until the next month |
| Bandwidth and build minutes | count against the workspace's monthly included amounts; without a payment method, going over suspends the service (bandwidth) or disables builds (build minutes) for the rest of the month |
| Disk | local changes are lost on redeploy, restart, or spin-down; no persistent disk |
| Other | Render may restart the service at any time |

The web app is built for the cold start. Its sandbox view checks
`/healthz` and, while the server starts, shows "Waking the sandbox server"
with the seconds waited and the number of the check under way, retrying
with delays of 2, 4, 8, then 15 seconds for up to 75 seconds, each check
abandoned after 20 seconds without an answer. A refused connection, a
gateway error (502, 503, or 504 without the API's problem details), and an
answer that is not the API's JSON all count as "not up yet". Only these
health checks are retried. Every button sends one request, and the
buttons wait until the server answers. A payment request that gets no
answer (the server was stopped while the page was open) is reported, the
page checks the server again, and sending the same payment again reuses
its `Idempotency-Key`, so the server returns the payment it may already
have made instead of making a second one
(`web/src/engine/session/sandboxSession.ts`).

First paid step: the smallest paid instance (Render lists it as
`0.5c-512mb`, less than 1 CPU, 512 MB RAM) at $7 per month, on the Hobby
workspace plan, which is $0 per month plus compute. It does not spin down.

## 3. Web app: Cloudflare Pages

The site is uploaded as built files (Direct Upload). The Pages build image
would need Go to build `sim.wasm`, so the build runs locally or in CI.
Cloudflare does not allow a Direct Upload project to switch to Git
integration later. Cloudflare also offers static assets on Workers, which
reads the same `_headers` file; Pages Direct Upload is still documented and
supported, so the setup below stays on Pages.

### Automatic deployment (deploy-demo workflow)

`.github/workflows/deploy-demo.yml` deploys the demo: the web app with the
in-browser simulator, and the sandbox view against the API named by the
repository variable `SANDBOX_API_URL` when it is set. It runs when the
`check` workflow completes successfully for a push to `main` in this
repository, and can be started by hand from `main` (**Actions >
deploy-demo > Run workflow**). It checks out the exact commit `check` ran
on, runs `make wasm`, `npm ci`, `npm run build` with `VITE_API_URL` set to
`SANDBOX_API_URL` (empty when unset) and the size budgets, writes
`web/dist/_headers` with `./scripts/prepare-pages.sh` and
`SWITCHYARD_API_ORIGIN` set to that origin (`none` when unset, so
`connect-src` is `'self'` only), and uploads `web/dist` with
`npx wrangler@4.173.0 pages deploy --branch main`.

After the upload it checks the site as visitors get it, at
the project's subdomain, which it reads from the Pages API because
Cloudflare adds a suffix when `<name>.pages.dev` is taken: it waits until the site serves the new build,
then runs `web/e2e/live.spec.ts` (`npx playwright test -c
playwright.live.config.ts` with `LIVE_URL`, and `LIVE_API_ORIGIN` set to
the same origin or `none`), which checks the headers and
Content-Security-Policy of `deploy/cloudflare/_headers` with that origin
in `connect-src`, that the `.wasm`
module is served compressed as `application/wasm` with immutable caching
and that the simulator loads it, the first playing frame, and that a deep
link to the caught-bug story opens its freeze-frame. With
`SANDBOX_API_URL` set, it then calls `<SANDBOX_API_URL>/healthz` with the
live site as `Origin`, for up to 3 minutes to let a sleeping Render
service start, and fails unless the answer allows that origin
(`Access-Control-Allow-Origin`), which catches a `SWITCHYARD_WEB_ORIGIN`
that does not match the site's address. Last, it runs
Lighthouse against the live URL (`LH_URL`, performance floor 80 as in
`quality`) and uploads the report as the `lighthouse-live` artifact.

Set these under **Settings > Secrets and variables > Actions**:

| Kind | Name | Value |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | an API token with the single permission **Account > Cloudflare Pages > Edit**, limited to the account below |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | the account ID (dashboard, **Workers & Pages**, right-hand column) |
| Variable | `CLOUDFLARE_PROJECT_NAME` | the Pages project name: lowercase letters, digits, and dashes; the site is `https://<name>.pages.dev`, or that name with a suffix Cloudflare adds when it is taken |
| Variable | `SANDBOX_API_URL` | optional: the sandbox API's origin (below) |

Create the token under **My Profile > API Tokens > Create Token > Create
Custom Token**: Permissions **Account**, **Cloudflare Pages**, **Edit**;
Account Resources: the one account. That permission covers looking the
project up, creating it, and deploying to it.

If any of the first three is missing, the workflow ends successfully with a
notice naming what to set, and deploys nothing. If the project does not
exist yet, the workflow creates it with production branch `main`
(`wrangler pages project create`), so no manual step is needed before the
first deploy.

### Sandbox API (`SANDBOX_API_URL`)

Without the variable the site has no sandbox API: the sandbox view says
the API is not hosted on this demo, and `connect-src` is `'self'` only. To connect
it to the server from section 2:

1. Under **Settings > Secrets and variables > Actions > Variables**,
   choose **New repository variable**, name `SANDBOX_API_URL`, value the
   Render service URL from step 2.6, for example
   `https://switchyard-server.onrender.com`. It must be an `https` origin
   in lowercase: scheme, host, and an optional port, no path (a trailing
   slash is dropped). Anything else fails the run with an error naming
   the variable. It is a variable, not a secret: the URL is public in the
   built site anyway.
2. Run **Actions > deploy-demo > Run workflow** on `main` (or push to
   `main`). The run prints the origin in a "sandbox API" notice, builds
   with it, checks that the bundle contains it, and writes it into
   `connect-src`.
3. The step "sandbox API allows the live site" must pass. If it fails
   with "does not allow", set `SWITCHYARD_WEB_ORIGIN` on Render to the
   "live site" address the run printed (step 2.5), with **Save and
   deploy**, and run the workflow again.
4. Open `https://switchyard-2td.pages.dev/?view=sandbox`. After an idle
   period it shows "Waking the sandbox server" for up to about a minute,
   then "Connected to" the API; create a sandbox and send a payment.

To go back to the demo without the API, delete the variable and run the
workflow again.

The manual steps below do the same by hand.

### Manual deployment

1. Build the WebAssembly simulator and the web app:

   ```sh
   make wasm
   cd web && npm ci && npm run build && cd ..
   ```

2. Write the security headers into the build output, with the API origin
   from step 2 allowed in `connect-src`:

   ```sh
   SWITCHYARD_API_ORIGIN=https://<service>.onrender.com ./scripts/prepare-pages.sh
   ```

   This fills `deploy/cloudflare/_headers` into `web/dist/_headers`
   (`SWITCHYARD_API_ORIGIN=none` for a site without the API):
   Content-Security-Policy (`default-src 'self'`, `script-src 'self'
   'wasm-unsafe-eval'`, no inline script, `connect-src 'self'` plus the API
   origin, `frame-ancestors 'none'`), HSTS, `X-Content-Type-Options`,
   `Referrer-Policy`, `Permissions-Policy`, immutable caching for the
   content-hashed files in `/assets/` (the WASM module and its loader
   included), and revalidation for `/` and `index.html`.
3. Create the project once and deploy. Wrangler was at 4.173.0 when this was
   written, the version the workflow pins:

   ```sh
   npx wrangler@4.173.0 login
   npx wrangler@4.173.0 pages project create <name> --production-branch main
   npx wrangler@4.173.0 pages deploy web/dist --project-name <name> --branch main
   ```

   Dashboard drag-and-drop also works, up to 1,000 files of at most 25 MiB.
4. Open the site, check the response headers in the browser's network panel,
   and confirm the console shows no CSP violations. Check also that the
   `.wasm` file under `/assets/` is served as `application/wasm` (the
   browser's streaming compilation needs it) and compressed: Cloudflare's
   compression documentation lists `application/wasm` among the types it
   compresses.
5. If the Pages origin differs from what Render has in
   `SWITCHYARD_WEB_ORIGIN`, update it there; the server's CORS policy allows
   only that origin.

Free plan limits that apply:

| Limit | Free plan |
|---|---|
| Builds | 500 per month, one at a time, 20 minute timeout (Git builds only; Direct Upload does not build) |
| Files | 20,000 per site, at most 25 MiB each (`sim.wasm` must stay below this) |
| Static requests | free and unlimited |
| `_headers` | at most 100 rules, 2,000 characters per line |
| Custom domains | 100 per project |

Static sites do not sleep and have no cold start.

First paid step: Workers Paid, a minimum of $5 per month per account. It
raises the limits of Pages Functions, which this site does not use. The
pages listed below do not say whether it changes the Pages build quota.

## CI workflows

The workflows in `.github/workflows` run on GitHub-hosted runners. Every
action is pinned by full commit SHA with its version in a comment;
Dependabot proposes updates. Each workflow grants `contents: read` only.

| Workflow | Trigger | What it runs |
|---|---|---|
| `check` | every branch push and pull request | `make check` and shellcheck on ubuntu-24.04; job `determinism (<os>)` runs the determinism and golden tests (`go test -run 'Determinism\|Golden'` over `./cmd/...`, `./internal/sim/...`, `./internal/trace/...`, with and without `-tags mutation`) on ubuntu-latest (amd64) and windows-latest (amd64) |
| `determinism-macos` | push to `main`, nightly, by hand | the same determinism and golden tests on macos-latest (arm64), apart from `check`: hosted macOS runners are often unavailable, and a job that gets none must not fail the gate or hold back `deploy-demo` |
| `quality` | every push and pull request | `make coverage`; `make lighthouse` with the performance budget lowered to a gross-regression floor (below) |
| `full` | push to `main`, by hand | `make full`, then `scripts/bench-gross.sh`; uploads the benchmarks and the reduced mutation table |
| `docker` | every push and pull request | `scripts/docker-smoke.sh`: image build, compose with PostgreSQL, one payment per scenario, audit |
| `nightly` | 01:17 UTC daily, by hand | `scripts/soak.sh` for 3 hours; by hand with a duration, a first seed, and injected bugs (`mutations`, for example `M09`) |
| `deploy-demo` | `check` succeeded on `main`, by hand | Cloudflare Pages deployment (section 3) |

Shared setup is the composite action `.github/actions/setup`: Go 1.27.5,
Node.js 26.14.0, the pinned Go tools (`make tools`, cached in
`~/.cache/switchyard/bin`), and `npm ci`, each optional.

PostgreSQL: `quality` and `full` set `REQUIRE_PG=1` and no database URL,
so `scripts/with-postgres.sh` starts a fresh digest-pinned container with
the runner's Docker for each target, as on a developer machine.

Machine-dependent numbers: on a shared runner they are published as
artifacts and fail the job only on a gross regression.

- Benchmarks: `make full` rewrites `docs/BENCHMARKS.md` on the runner.
  `scripts/bench-gross.sh` compares it with the committed file and fails
  when simulator seeds per second per core, or `BenchmarkEventLoop` ns/op,
  is more than `BENCH_GROSS_FACTOR` (4) times worse. The local gate is
  unchanged.
- Lighthouse: the `quality` workflow sets `LH_MIN_PERFORMANCE=80` against
  the local budget of 95, because the performance score scales with the
  runner's CPU; accessibility keeps 95.

Line endings: `.gitattributes` marks `testdata/**` as `-text`, so Git for
Windows does not convert the golden files to CRLF on checkout; the
determinism job also fails if it finds a CR in `testdata`.

### What has run

All of the following ran on GitHub-hosted runners on 2026-12-10,
before the v0.1.0 tag, unless stated:

- `check`, including `determinism (<os>)` on ubuntu-latest, macos-latest
  (arm64) and windows-latest: passed; the three platforms agree on every
  golden hash.
- `full` (`make full` with PostgreSQL in Docker), `quality` (coverage and
  Lighthouse: performance 100, accessibility 100 in all five runs) and
  `docker` (image build, compose, one payment per scenario: none
  COMPLETED, beneficiary_declines REVERSED, credit_timeout REVERSED,
  credit_result_lost COMPLETED, plus an insufficient-funds payment FAILED;
  `switchyard-server audit` passed): passed.
- `nightly` by hand: 60 s on the production build, no violation; 60 s with
  `mutations=M09`, which found I1 at seed 20261210000000, failed the job as
  intended, and uploaded the seed, the replay log and the trace.
- `deploy-demo`: ran and ended with its notice, because the Cloudflare
  secrets and variable were not set. The live checks above have not run
  against a deployment yet.

The sandbox API (sections 1 and 2) has not been deployed; the Docker image
it uses is exercised by the `docker` workflow.

Nightly soak: the job fails whenever the search finds a failing seed,
including with an injected bug, and always uploads the search log and, if
there is one, the seed, the replay log, and the trace.

## Database roles

The server connects with two roles. The schema owner (Neon's default role)
applies migrations at start through `SWITCHYARD_MIGRATE_DATABASE_URL`;
everything else runs as `switchyard_app` through `SWITCHYARD_DATABASE_URL`.
`switchyard_app` owns no table, so it cannot drop the trigger that keeps
`storage_journal` append-only, and it holds only SELECT and INSERT on that
table. If `SWITCHYARD_MIGRATE_DATABASE_URL` is unset, the server migrates
with `SWITCHYARD_DATABASE_URL`, which must then be the owner, and the
journal is protected against bugs but not against the server's own
credentials.

To set it up, deploy once with both variables set to the owner's string,
so the tables exist. Then, in Neon's SQL editor as the owner:

```sql
CREATE ROLE switchyard_app LOGIN PASSWORD '<a long random password>';
```

followed by the contents of `deploy/app-role.sql`. Then change
`SWITCHYARD_DATABASE_URL` to the `switchyard_app` string and redeploy. Run
`deploy/app-role.sql` again after an upgrade whose migrations add tables
or sequences. `cmd/switchyard-server/roles_pg_test.go` runs the server and
the audit with exactly these privileges and checks that the role cannot
change the journal or drop a table.

## Retention and reset

The cleanup task deletes expired sandboxes from the API's tables. The
actors' state is loaded into memory on every start, and what of it is
pruned depends on `SWITCHYARD_RETENTION`
(`docs/adr/0023-prune-settled-records.md`):

- Unset or `0`, the default and what `deploy/render.yaml` deploys: nothing
  is pruned. Bank accounts, ledgers, journals, inboxes, and the PSP's and
  switch's payment records grow by at most 5 sandboxes, 30 accounts, and
  5,000 payments per client address per 24 hours, without a total bound
  (see docs/THREAT_MODEL.md, Retention of actor state).
- A Go duration of at least `1h`, for example `168h`: each actor deletes a
  settled payment's records (the PSP's idempotency record, the switch's
  record, the bank's transaction and inbox records) once no message about
  the payment has arrived for that long. Accounts, balances, and the
  ledger journal are still never pruned. After the window the PSP no
  longer knows the payment's `Idempotency-Key`, and a request with it
  starts a new payment, so choose a window longer than any client retries.

Watch the Neon storage figure and the service's memory and start-up time.
When either nears its limit, set a retention window or reset: create a new
Neon database (or branch from an empty one), set `SWITCHYARD_DATABASE_URL`
to it, and redeploy. Every sandbox and API key is lost by a reset, which is
acceptable for fake money.

## Sources

Sections 1 and 2 (Neon and Render), checked on 2026-12-14:

- Render free instances: <https://render.com/docs/free>
- Render pricing: <https://render.com/pricing>
- Render Blueprint specification: <https://render.com/docs/blueprint-spec>
- Render health checks: <https://render.com/docs/health-checks>
- Render web services, port and load balancer: <https://render.com/docs/web-services>
- Render Docker deploys, build arguments: <https://render.com/docs/docker>
- Render environment variables: <https://render.com/docs/configure-environment-variables>
- Neon plans and Free plan limits: <https://neon.com/docs/introduction/plans>
- Neon connection strings, pooled and direct: <https://neon.com/docs/connect/connect-from-any-app>
- Neon `sslmode` and `channel_binding`: <https://neon.com/docs/connect/connect-securely>
- Neon scale to zero: <https://neon.com/docs/introduction/scale-to-zero>
- Neon Postgres versions: <https://neon.com/docs/postgresql/postgres-version-policy>
- pgx 5.13.0 `channel_binding` and `sslrootcert` handling: `pgconn/config.go` in the module cache

Section 3 (Cloudflare), checked on 2026-12-02, except where noted:

- Cloudflare Pages limits: <https://developers.cloudflare.com/pages/platform/limits/>
- Cloudflare Pages headers: <https://developers.cloudflare.com/pages/configuration/headers/>
- Cloudflare Pages Direct Upload: <https://developers.cloudflare.com/pages/get-started/direct-upload/>
- Cloudflare Workers pricing: <https://developers.cloudflare.com/workers/platform/pricing/>
- Cloudflare Pages Direct Upload in CI, token permission (checked
  2026-12-10): <https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/>
- Wrangler Pages commands (checked 2026-12-10): <https://developers.cloudflare.com/workers/wrangler/commands/pages/>
- Cloudflare compression content types (checked 2026-12-10): <https://developers.cloudflare.com/speed/optimization/content/compression/>
- Migrating from Pages to Workers static assets (checked 2026-12-10): <https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/>
