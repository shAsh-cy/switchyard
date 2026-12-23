# Security review

A review of the repository as it stood at `303f28f` (tag `v1.0.0`): the
workflows, the CI scanners, the dependencies, the demo site's headers, the
sandbox API's limits, and the git history. Each area was audited read-only
first; only real gaps were changed. The threat model is
[THREAT_MODEL.md](THREAT_MODEL.md); how to report a vulnerability is in
[SECURITY.md](../SECURITY.md).

## What was checked

| Area | Check | Result |
|---|---|---|
| Workflow permissions | every workflow in `.github/workflows` sets `permissions: contents: read` at the top, and each job states its own | met before the review |
| Action pinning | every third-party action, in the workflows and in `.github/actions/setup`, is pinned to a full commit SHA with its version in a comment | met before the review |
| Untrusted triggers | no workflow uses `pull_request_target`; `deploy-demo` runs only after a successful `check` of a push to `main` in this repository, or by hand from `main` | met before the review |
| Cloudflare secrets | `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are read only by steps of the `deploy` job of `deploy-demo.yml`, the only job in that workflow; the token reaches `curl` through a header file, never a command line | met before the review |
| Go vulnerabilities | `govulncheck ./...` in `make security`, run by the `full` workflow | met before the review |
| npm vulnerabilities | `npm audit --audit-level=high` over all dependencies in `make security` | production dependencies alone were not audited at every severity; added |
| Static analysis | CodeQL for Go and TypeScript | missing; added |
| Secrets in the history | `gitleaks git --log-opts=--all` over the whole history | 887 commits, no leaks found |
| Dependency updates | open Dependabot pull requests | #2 (`golang.org/x/tools` 0.54.0) and #3 (`kin-openapi` 0.154.0) merged after their checks passed; #4 closed, see below |
| Demo site headers | `deploy/cloudflare/_headers`, and the live site's response headers | met before the review, see below |
| Request size | request bodies capped at `api.Config.MaxBodyBytes` (4 KiB) with `http.MaxBytesReader`; header size capped at 16 KiB | tested: the "huge body" case of `TestPaymentValidation` (413), `TestHTTPServerBoundsEveryPhase` |
| Timeouts | read header, read, write and idle timeouts on the HTTP server; the write timeout covers the slowest request | tested: `TestHTTPServerBoundsEveryPhase` (new), `TestTimeoutsCoverTheSlowestRequest` |
| Rate limits | per address, per key, sandbox creation, and failed authentication, each answered with 429 and `Retry-After` | tested: `TestRateLimits`, `TestFailedAuthenticationIsRateLimited`, `TestLimits` |
| Key comparison | API keys and actor message tags are compared with `hmac.Equal` | tested: `TestSecretsCompareInConstantTime` (new) fails if either check uses `==` or `bytes.Equal` on a MAC or tag |

## What changed

- `.github/workflows/codeql.yml`: CodeQL's default security queries for Go
  (autobuild) and TypeScript, on pushes to `main`, pull requests and weekly.
  The analysis job alone has `security-events: write`, to upload results.
- `make security` also runs `npm audit --omit=dev`, which fails on a
  vulnerability of any severity in a production dependency (React).
- Two tests: `TestSecretsCompareInConstantTime` (`internal/api`) and
  `TestHTTPServerBoundsEveryPhase` (`cmd/switchyard-server`).
- `.github/dependabot.yml` keeps new major versions of `eslint`,
  `@eslint/js` and `typescript` out of the grouped development update.
  Pull request #4 grouped them with minor updates and could not install:
  eslint 10 is outside the peer range of `eslint-plugin-jsx-a11y` 6.10.2
  (npm `ERESOLVE`), so every job failed at `npm ci`. Those majors need a
  deliberate upgrade.

## Demo site

`deploy/cloudflare/_headers` is copied into the build by
`scripts/prepare-pages.sh`. The live site
(<https://switchyard-2td.pages.dev>) answers with:

- `Content-Security-Policy: default-src 'self'; script-src 'self'
  'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; font-src
  'self'; connect-src 'self'; worker-src 'self'; object-src 'none';
  base-uri 'self'; form-action 'self'; frame-ancestors 'none';
  upgrade-insecure-requests`. WebAssembly and workers are allowed from the
  site itself; nothing is loaded from another origin. When the build is
  given a sandbox API URL, that origin is added to `connect-src` only.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy:
  strict-origin-when-cross-origin`, `X-Frame-Options: DENY`,
  `Strict-Transport-Security`, `Permissions-Policy` and
  `Cross-Origin-Opener-Policy: same-origin`.

The `deploy-demo` workflow's live smoke test fails if the served headers
differ from the file.

## Accepted

- CodeQL reported three `go/incorrect-integer-conversion` warnings in
  `internal/api/pgrepo` (`int64(id)` of a `uint64` identifier). They were
  dismissed as false positives: identifiers are stored in PostgreSQL
  `bigint` columns by the same bit-preserving conversion in both
  directions, and `internal/api/repotest` stores transaction and sandbox
  IDs above the `int64` range on purpose and reads them back unchanged,
  on the in-memory and the PostgreSQL repository.
- `npm audit --audit-level=high` over development dependencies stays at
  high: a moderate advisory in a build or test tool does not reach
  visitors, and production dependencies are audited at every severity.
- The sandbox API is not hosted, so its limits are checked by tests, not
  against a deployment. Forwarded addresses behind a proxy are trusted only
  for `SWITCHYARD_TRUSTED_PROXY_HOPS` hops; a hosted proxy's behaviour has
  not been observed (docs/STATUS.md).
- The history was not rewritten. Nothing was found that would need it.
