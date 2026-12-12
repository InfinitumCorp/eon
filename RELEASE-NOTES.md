# Release notes: E(O)N™ MIL backend

Branch `feat/eon-mil-backend-12h` (pull request #7, not merged). Backend only: the Cloudflare Worker in `src/`, the `supabase/` schema and the signed hash-chain exercise ledger. A simulation with synthetic placeholders. It is not for operational use.

Status and open items are in [docs/PROGRESS.md](docs/PROGRESS.md), under "Ship checklist".

## Unreleased (3 Dec 2026)

### Added

- Idempotent POSTs. `Idempotency-Key` (8 to 64 letters, digits, `.`, `_`, `-`) on a POST replays the first answer (`idempotent-replayed: true`) instead of running the action twice, so a field device that lost an answer can retry safely. The same key with a different body is a 422. Scoped to the signed-in person and the route; answers kept 10 minutes, up to 500; server failures are never kept. `GET /api/eon/version` publishes the contract. Tests in `http.test.ts`.
- `GET /api/eon/report?role=teamlead&format=md` downloads the after-action report as a Markdown document (summary table, emitters, links, lessons) for exercise control. Pipes and line breaks in cells are escaped; a missing measure reads n/a. `format` must be json or md (400 otherwise). Tests in `report-markdown.test.ts` and `http.test.ts`.
- `GET /api/eon/ledger/head?role=teamlead` returns the chain length, head hash, public key and verify status without entries, for cheap sync checks by monitors. 503 when the chain does not verify. Tests in `http.test.ts`.
- `GET /api/eon/ledger` pages. `?since=n&limit=m` (limit 1 to 500) returns entries from entry n with a `page` block (`nextSince`, `complete`). The whole chain is still verified and the head and public key are still reported on every page. Without either parameter the answer is unchanged. Malformed values answer 400 naming the field. Tests in `http.test.ts`.
- `GET /api/eon/metrics` returns operational counts for monitoring: exercise tick, clock state, ledger length, alerts (total and open), engagements by status, units and quarantined units. Counts only: no positions, detections, names or ledger text. Any signed-in reader may call it. Tests in `http.test.ts`.
- Every answer carries `x-request-id`. A well-formed client id (8–64 characters of letters, digits, `.`, `_`, `-`) is echoed so a caller can trace its request; anything else gets a fresh UUID. Server errors and 429s write one structured log line with that id and the status (no headers, bodies or sign-in data). Tests in `request-id.test.ts`.
- An unexpected failure answers a fixed `500` with the request id and no internal detail; the detail stays in the Worker log.

- `GET /api/eon/version` describes the HTTP contract: the API version (`1`), the schema id, every route the router serves for GET and POST (generated from the same sets, so the list cannot drift), the POST body limit, the retired paths (`/health` → `/api/eon/health`) and the ledger algorithm. Every `/api/*` answer carries `x-eon-api-version`. Tests check that each listed route is served.

- Strict Labyrinth typecheck runs in CI, and a test keeps its file list complete.

- Request limits on every `/api/*` route: 600 requests a minute per client address (before any token is checked), 240 reads and 60 writes a minute per signed-in person. Past a limit the answer is 429 with `Retry-After`.
- The Labyrinth relay is capped per person as well as per address.
- Security headers on every answer: a strict `content-security-policy` on API answers, `x-frame-options: DENY`, `x-content-type-options: nosniff`, `cross-origin-resource-policy: same-origin`, `referrer-policy: no-referrer`.
- Optional stable ledger signing key from the `EON_LEDGER_SEED` secret.
- Run archive is idempotent: each finished run carries a `run_key` (migration `20261203120000`, to apply with the other eon migrations), so a retried write cannot add a duplicate. Timeouts, network errors, 429 and 5xx retry up to three tries.
- Team-lead grant audit table (`eon.team_lead_grants`) and the `recordGrant` / `recordRevoke` helpers. No route calls them yet.
- `HEAD` answers the same status as `GET` on read routes, with no body, so uptime probes see the real answer.
- Route-level HTTP tests for the 400, 403, 404, 405, 409, 413 and 429 answers.

### Changed

- Page shells (`/`, `/wrist`, `/assurance`): scripts are allowed by SHA-256 hash of each inline script block, not `'unsafe-inline'`. Styles keep `'unsafe-inline'` for the console's run-time bar widths.
- Known path with the wrong method: 405 with an `Allow` header. Unknown path: 404.
- **Breaking for probes:** the bare `/health` route is removed. Use `/api/eon/health` (or `HEAD /api/eon/health`). Any path outside `/api/` answers 404 before any limit or token check.
- A POST body is capped at 8 KB (413 above that). The Labyrinth relay accepts up to 2 MiB; the Assurance normalizer up to 1 MiB.
- Labyrinth relay: a malformed body is a 400, not a 502. The relay forwards only the nine commands the thin client sends.
- Unexpected server errors answer a fixed message with status 500. The detail goes to the Worker log only.
- Outbound calls (Cumulus ID keys, Access keys, Supabase) time out and refuse redirects.
- Cumulus ID tokens must be access tokens (`typ: Bearer`). ID and refresh tokens are refused.
- Ledger verification runs in parallel batches with the same first-failure answer.
- Continuous integration no longer runs on a schedule. The manual deploy workflow is started from the Actions tab only.

### Security

- Sign-in is Cumulus ID only. Every `/api/eon/*` and `/api/assurance/*` request needs a verified Cumulus ID access token. A Cloudflare deployment with no realm configured answers 503 and never falls back to an open sign-in.
- A team lead needs a verified email that is in `TEAM_LEADS` or the Supabase roster. An unverified email is an operator.
- The client cannot name itself: `x-eon-person`, `x-eon-clearance` and `Authorization` are stripped before the Durable Object sees the request.
- Ledger signatures cover a domain-separation prefix; entries have exactly the known fields; timestamps have one shape; the verifier can pin a public key.
- `npm audit`: 0 vulnerabilities (`ws` override for the dev-only wrangler chain).

### Verified

- `npm run typecheck`, `npm run lint`, `npm run build` and `npm test` (193 tests) pass locally.
- A fresh clone of the branch with `npm ci` passes the same four gates (re-run on 6047245).
- CI on pull request #7 passes every step.

### Not in this release

- No deploy. No merge. No production secrets are set by this branch.
- Labyrinth still sits behind the legacy Cloudflare Access check as well as the repository bearer (decision pending).
- The console page's CSP still allows inline script (front-end change, out of scope).
- The front-end Cumulus ID sign-in screens for the console and wrist display are in code since commits 2397c77 and 68f9ffd (PKCE through the Worker, bearer on every call). The Assurance™ page keeps its documented review flow. A realm-configured deployment should exercise both flows in a browser before merge.
- ODIN°™ and other products are not part of this release.

### Needs William before deploy

1. Merge approval for pull request #7.
2. `CUMULUS_ID_AUDIENCE`: this product's client id in the Cumulus ID realm (`wrangler.toml`).
3. A Cloudflare Rate Limiting rule on `/api/*`, as a second layer to the per-isolate limits.
4. `EON_LEDGER_SEED` (generated and set by a person), if a stable public key is wanted.
5. Apply `supabase/migrations/20261203120000_eon_exercise_run_key.sql` (run key for the run archive) with the other eon migrations, once approved.
5. `SUPABASE_SERVICE_ROLE_KEY` and the `eon` migrations, if the shared archive and roster are wanted.
