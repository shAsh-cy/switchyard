# Deploying the sandbox

The public sandbox has three parts, each on a free tier:

| Part | Host | Source |
|---|---|---|
| Web app (static files and `sim.wasm`) | Cloudflare Pages | `web/dist` |
| Sandbox API (`switchyard-server`) | Render free web service | `deploy/Dockerfile`, `deploy/render.yaml` |
| PostgreSQL | Neon free plan | `SWITCHYARD_DATABASE_URL` |

All money in the sandbox is fake. Free tiers suit a demonstration, not
production use; Render says so explicitly for its free instances.

Vendor limits and prices below were read from the vendor pages listed under
[Sources](#sources) on 2026-12-02. They change; check those pages again
before relying on a number.

## 1. Database: Neon

1. Create a Neon account and a project. Pick the AWS Asia Pacific
   (Singapore) region, `aws-ap-southeast-1`, so the database sits in the same
   region as the Render service (`region: singapore` in `deploy/render.yaml`).
   PostgreSQL 16 matches the version the tests run against.
2. In the project dashboard, open **Connect** and copy the connection string
   for the default branch. Use the direct (not pooled) string: the server
   keeps its own connection pool. It has the form
   `postgresql://<user>:<password>@<endpoint>.<region>.aws.neon.tech/<db>?sslmode=require`.
   Change `sslmode=require` to `sslmode=verify-full`. `require` encrypts
   the connection but accepts any server certificate, so anyone who can
   intercept the traffic between Render and Neon could pose as the
   database and read every query and its results. `verify-full` also
   checks that the certificate chains to a trusted root and names the host
   in the string. The server image is distroless, which ships the system
   CA bundle that the check uses.
3. This string connects as the schema owner. After the first deploy, an
   application role replaces it for everything but migrations (see
   [Database roles](#database-roles)).
4. Keep the strings out of the repository. They go into Render in step
   2.4.

Free plan limits that apply:

| Limit | Free plan |
|---|---|
| Storage | 1 GB per project, 20 GB across all projects |
| Compute | 100 CU-hours per project per month; autoscales up to 2 CU (8 GB RAM) |
| Scale to zero | after 5 minutes without activity; cannot be turned off |
| Egress | 5 GB per project per month |
| Branches | 10 per project |
| Point-in-time history | 6 hours (1 GB limit) |

After a scale-to-zero, the first connection waits for the compute to start,
so the first request after an idle period is slower.

First paid step: the Launch plan, pay as you go with no monthly minimum:
$0.106 per CU-hour, $0.35 per GB-month of storage, 500 GB egress per project
included. Neon's own example of an intermittently used database (140
CU-hours and 1 GB) comes to about $15 per month.

## 2. API server: Render

1. Generate the two keys locally, once, and keep them in a password manager:

   ```sh
   openssl rand -hex 32   # SWITCHYARD_KEY_PEPPER
   openssl rand -hex 32   # SWITCHYARD_LINK_KEY
   ```

   Changing the pepper later invalidates every issued API key.
2. In the Render dashboard choose **New > Blueprint**, connect the GitHub
   repository, and set the Blueprint path to `deploy/render.yaml` (the
   default is `render.yaml` at the root).
3. Render reads the service definition: Docker runtime, free plan,
   Singapore, health check `/healthz`, deploys only after the commit's CI
   checks pass (`autoDeployTrigger: checksPass`).
4. Render prompts once for the variables marked `sync: false`:
   - `SWITCHYARD_MIGRATE_DATABASE_URL`: the owner's Neon string from step
     1.2, used only to apply migrations at start;
   - `SWITCHYARD_DATABASE_URL`: the same owner string for the first
     deploy, replaced by the application role's string afterwards (see
     [Database roles](#database-roles));
   - `SWITCHYARD_KEY_PEPPER`, `SWITCHYARD_LINK_KEY`: the values from step 2.1;
   - `SWITCHYARD_WEB_ORIGIN`: the Pages origin from step 3, for example
     `https://switchyard-2td.pages.dev`. Cloudflare adds a suffix when
     `<project>.pages.dev` is taken, so use the address the deploy-demo run
     prints (its "live site" notice), not the project name.
5. The Blueprint sets `SWITCHYARD_TRUSTED_PROXY_HOPS=1`. The per-client
   rate limits and the per-client sandbox cap then key each request by the
   rightmost `X-Forwarded-For` entry (an IPv4 address, or the /64 of an
   IPv6 address) instead of the connection's address, which on Render is
   always the load balancer. This relies on the service being reachable
   only through Render's load balancer, which Render's documentation
   states, and on that load balancer appending the address it accepted
   the connection from, which the Render pages under [Sources](#sources)
   do not describe. Check it after the first deploy: once one address has
   reached the sandbox cap (HTTP 429, `sandbox_limit`), a second address
   on another network must still be able to create one. Put a CDN
   or another proxy in front and the value must become the number of
   proxies. Unset or 0, the header is ignored: correct for a server
   reached directly, and on Render it puts every client in one bucket.
6. Apply. When the deploy is live, check
   `curl https://<service>.onrender.com/healthz` and `/readyz`.

The image (`deploy/Dockerfile`) is a static binary on a distroless nonroot
base: no shell, UID 65532, nothing written to disk. It has no Docker
`HEALTHCHECK`, as there is no shell or HTTP client in it to run one;
probe `/healthz` and `/readyz` over HTTP. To build and run it locally:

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
| Sleep | spins down after 15 minutes without inbound traffic |
| Cold start | about one minute to spin back up; the browser sees a loading page meanwhile |
| Instance hours | 750 per workspace per calendar month; when used up, free services are suspended until the next month |
| Bandwidth and build minutes | count against the workspace's monthly included amounts; without a payment method, going over suspends the service (bandwidth) or disables builds (build minutes) for the rest of the month |
| Disk | local changes are lost on redeploy, restart, or spin-down; no persistent disk |
| Other | no shell access, no one-off jobs; Render may restart the service at any time |

Because of the cold start, the web app should show a waiting state rather
than an error while the API wakes up.

First paid step: the smallest paid instance (Render lists it as
`0.5c-512mb`, less than 1 CPU, 512 MB RAM) at $7 per month, on the Hobby workspace plan, which
is $0 per month plus compute. It does not spin down.

## 3. Web app: Cloudflare Pages

The site is uploaded as built files (Direct Upload). The Pages build image
would need Go to build `sim.wasm`, so the build runs locally or in CI.
Cloudflare does not allow a Direct Upload project to switch to Git
integration later. Cloudflare also offers static assets on Workers, which
reads the same `_headers` file; Pages Direct Upload is still documented and
supported, so the setup below stays on Pages.

### Automatic deployment (deploy-demo workflow)

`.github/workflows/deploy-demo.yml` deploys the demo: the web app with the
in-browser simulator and no sandbox API. It runs when the `check`
workflow completes successfully for a push to `main` in this repository,
and can be started by hand from `main` (**Actions > deploy-demo > Run
workflow**). It checks out the exact commit `check` ran on, runs
`make wasm`, `npm ci`, `npm run build` (without `VITE_API_URL`) and the
size budgets, writes `web/dist/_headers` with
`SWITCHYARD_API_ORIGIN=none ./scripts/prepare-pages.sh` (so `connect-src`
is `'self'` only), and uploads `web/dist` with
`npx wrangler@4.173.0 pages deploy --branch main`.

After the upload it checks the site as visitors get it, at
the project's subdomain, which it reads from the Pages API because
Cloudflare adds a suffix when `<name>.pages.dev` is taken: it waits until the site serves the new build,
then runs `web/e2e/live.spec.ts` (`npx playwright test -c
playwright.live.config.ts` with `LIVE_URL`), which checks the headers and
Content-Security-Policy of `deploy/cloudflare/_headers`, that the `.wasm`
module is served compressed as `application/wasm` with immutable caching
and that the simulator loads it, the first playing frame, and that a deep
link to the caught-bug story opens its freeze-frame. Last, it runs
Lighthouse against the live URL (`LH_URL`, performance floor 80 as in
`quality`) and uploads the report as the `lighthouse-live` artifact.

Set these under **Settings > Secrets and variables > Actions**:

| Kind | Name | Value |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | an API token with the single permission **Account > Cloudflare Pages > Edit**, limited to the account below |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | the account ID (dashboard, **Workers & Pages**, right-hand column) |
| Variable | `CLOUDFLARE_PROJECT_NAME` | the Pages project name: lowercase letters, digits, and dashes; the site is `https://<name>.pages.dev`, or that name with a suffix Cloudflare adds when it is taken |

Create the token under **My Profile > API Tokens > Create Token > Create
Custom Token**: Permissions **Account**, **Cloudflare Pages**, **Edit**;
Account Resources: the one account. That permission covers looking the
project up, creating it, and deploying to it.

If any of the three is missing, the workflow ends successfully with a
notice naming what to set, and deploys nothing. If the project does not
exist yet, the workflow creates it with production branch `main`
(`wrangler pages project create`), so no manual step is needed before the
first deploy.

To deploy with the sandbox API instead, follow the manual steps below with
the API origin.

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
| `check` | every push and pull request | `make check` and shellcheck on ubuntu-24.04; job `determinism (<os>)` runs the determinism and golden tests (`go test -run 'Determinism\|Golden'` over `./cmd/...`, `./internal/sim/...`, `./internal/trace/...`, with and without `-tags mutation`) on ubuntu-latest (amd64), macos-latest (arm64), and windows-latest (amd64) |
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

All of the following ran on GitHub-hosted runners on 2026-12-10, at
commit `181e73e` unless stated:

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

The cleanup task deletes expired sandboxes from the API's tables, but the
actors' state (bank accounts, ledgers, journals, inboxes, and the PSP's and
switch's payment records) is never pruned and is loaded into memory on
every start. It grows by at most 5 sandboxes, 30 accounts, and 5,000
payments per client address per 24 hours, and without a total bound (see
docs/THREAT_MODEL.md, Retention of actor state). Watch the Neon storage
figure and the service's memory and start-up time. When either nears its
limit, reset: create a new Neon database (or branch from an empty one),
set `SWITCHYARD_DATABASE_URL` to it, and redeploy. Every sandbox and API
key is lost by a reset, which is acceptable for fake money.

## Sources

Checked on 2026-12-02, except where noted:

- Render free instances: <https://render.com/docs/free>
- Render pricing: <https://render.com/pricing>
- Render Blueprint specification: <https://render.com/docs/blueprint-spec>
- Neon pricing and plan limits: <https://neon.com/pricing>
- Cloudflare Pages limits: <https://developers.cloudflare.com/pages/platform/limits/>
- Cloudflare Pages headers: <https://developers.cloudflare.com/pages/configuration/headers/>
- Cloudflare Pages Direct Upload: <https://developers.cloudflare.com/pages/get-started/direct-upload/>
- Cloudflare Workers pricing: <https://developers.cloudflare.com/workers/platform/pricing/>
- Cloudflare Pages Direct Upload in CI, token permission (checked
  2026-12-10): <https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/>
- Wrangler Pages commands (checked 2026-12-10): <https://developers.cloudflare.com/workers/wrangler/commands/pages/>
- Cloudflare compression content types (checked 2026-12-10): <https://developers.cloudflare.com/speed/optimization/content/compression/>
- Migrating from Pages to Workers static assets (checked 2026-12-10): <https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/>
