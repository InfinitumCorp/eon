# E(O)N™ MIL backend: build progress

Branch `feat/eon-mil-backend-12h`. Backends only: the Worker in `src/`, the
`supabase/` schema and the signed hash-chain exercise ledger. This is a
simulation with synthetic placeholders. No real threat library, no real signal
modelling or generation. No merge and no deploy has been made; William approves both.

## Gates (run before every commit)

| Command | What it checks |
|---|---|
| `npm run typecheck` | `tsc` over `src/`, `scripts/`, `handoff/`, `integrations/` (strict) |
| `npm run lint` | Secret scan of tracked files, no `.env` or key files tracked, MIL rule (no analytics, ads, tag managers or other identity providers), no tabs or trailing spaces in TypeScript, no secret-like names in `wrangler.toml` |
| `npm run build` | Typecheck, then a Worker bundle with `wrangler deploy --dry-run` (nothing uploaded) |
| `npm test` | 118 tests: exercise, HTTP contract (route-level 400/403/404/409), ledger, Cumulus ID sign-in, Access verifier, clock, geo, Supabase, Labyrinth, handoff record |

CI (`.github/workflows/test.yml`) runs `npm ci`, then typecheck, lint, build and test. Superseded runs are cancelled. The runner stays `${{ vars.CI_RUNNER || 'ubuntu-latest' }}` (free for public repos).

## Done in this branch

1. **Build gates.** Fixed six baseline type errors (geo parser narrowing, Buffer bodies in tests, a fake storage missing alarm methods, a `Headers` iterable typing gap). Added `tsconfig.json`, `typecheck`, `lint`, `build`. Added `wrangler` as a dev dependency for the dry-run bundle.
2. **Cumulus ID sign-in (`src/lib/eon/cumulus-id.ts`).** Every `/api/eon/*` and `/api/assurance/*` request needs a Cumulus ID access token. The Worker verifies it: ES256 only, against the realm's keys at `https://id.cumuluscloud.app/realms/cumulus` (fetched and cached, one refetch for an unknown key id), with issuer, audience, expiry, not-before and issued-at checked, and a one-minute clock skew. `alg: none`, HS256 and RS256 are refused. A deployment on Cloudflare with no realm configured returns 503 and never falls back to an open or Access-only sign-in.
3. **Team lead by verified email only.** A team lead needs a verified email that is in `TEAM_LEADS` (or the Supabase roster). An unverified email is named `cid:<subject>` and is an operator.
4. **Client cannot name itself.** `x-eon-person`, `x-eon-clearance` and `Authorization` are stripped before the Durable Object sees the request.
5. **Pages and Labyrinth.** Page shells (`/`, `/wrist`, `/assurance`) hold no exercise data and stay public. The Labyrinth relay keeps its own Cumulus ID repository bearer and the legacy Access check.
6. **Ledger hardening (`src/lib/eon/ledger.ts`).**
   - Signatures cover `E(O)N-LEDGER-V1` + newline + the SHA-256 hash (domain separation). Signatures made for the bare hash are refused.
   - Entries must have exactly the known fields with the right types. An extra field breaks the chain at that entry.
   - Canonical JSON refuses NaN, Infinity, bigints, functions and undefined array slots.
   - `append()` refuses at write time anything verification would later refuse.
   - `verifyExport` returns a failed result, not a throw, for an unusable key.
7. **`GET /api/eon/me`.** Returns the verified viewer, clearance and `teamLead` flag, so the console can show who is signed in. Added to the handoff record.
8. **Tests.** Cumulus ID verifier (9), Worker sign-in (7 incl. `/me`), ledger hardening (7), shared Cumulus ID test realm (`src/lib/eon/cid-test-realm.ts`). Access-based Worker tests were replaced by Cumulus ID ones; the Access verifier unit tests are kept.
9. **Docs.** README sign-in section and Cloudflare section rewritten for Cumulus ID. Ledger algorithm string in `/api/eon/ledger` updated.

## Open items (need a person)

- **`CUMULUS_ID_AUDIENCE` is not set.** It is this product's client id in the Cumulus ID realm and is not in the repo. Until it is set, the deployed Worker answers 503. Set it as a `wrangler.toml` var (not a secret) once issued.
- **Retire the Access check.** `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` now guard only the Labyrinth relay. Retire them after Labyrinth moves to Cumulus ID.
- **Front-end sign-in.** The console needs a Cumulus ID sign-in screen and to send the bearer token on its API calls. The brief covers backends only, so this is not done here.
- **Supabase.** The `eon` schema migrations are not applied to the project yet, and the service-role key is not set as a Worker secret. A new migration (`20261203000000_eon_team_lead_grants.sql`) adds `eon.team_lead_grants`, an audit record of which Cumulus ID subject granted each team lead. The Worker does not write to it yet.
- **Merge and deploy.** The branch is pushed to `origin/feat/eon-mil-backend-12h`. Pull request review, merge and deploy wait for William.

## Done in the 12-hour session (3 Dec 2026)

- **Migration for team-lead grants.** `eon.team_lead_grants` (audit, RLS on, service role only). `src/lib/eon/migrations.test.ts` checks statically that every eon table has RLS and that no migration grants anon or authenticated anything.
- **Route-level HTTP tests (`src/lib/eon/http.test.ts`).** 14 tests cover the 400, 403, 404 and 409 statuses in `http.ts`, team-lead-only routes refused to operator sign-ins, and the person header.

- **Labyrinth relay fails closed.** On a Cloudflare deployment with no Access check configured (`ACCESS_TEAM_DOMAIN`/`ACCESS_AUD` unset), `/api/labyrinth` answers 503 instead of passing the request through. Test in `worker-auth.test.ts`.
- **Team-lead grant audit writes (`src/lib/eon/supabase.ts`).** `EonDb.recordGrant` writes an `eon.team_lead_grants` row with the granting Cumulus ID subject; `EonDb.recordRevoke` marks the open grant for an email as revoked. Inputs are validated before any request. No route calls them yet (see the queue for the decision on how grants are made).

- **Body handling on POST.** A JSON `null`, array, number or string body now answers 400 instead of 500. Bodies over 8 KB (`MAX_BODY_BYTES`, checked on the declared length and on the bytes read) answer 413 before parsing. Malformed JSON reads as empty and answers 400.
- **Route tests for the rest of the contract.** `health`, `feed/odin`, `me`, `quarantine` and `clock` now have route-level tests (`src/lib/eon/http.test.ts`), including the operator 403 on quarantine.

- **Forced key refetch is rate-limited (`src/lib/eon/cumulus-id.ts`).** A token naming an unknown key id refetches the realm keys at most once in 30 seconds, so made-up kids cannot make the Worker call Keycloak on every request. Test in `cumulus-id.test.ts`.
- **Health reflects the ledger.** `GET /api/eon/health` answers 503 when the signed ledger fails verification (still 200 when it verifies). Test in `http.test.ts`.

## Next

- Route-level tests for every documented error status (400/403/409/404) in `http.ts`.
- Supabase: wire `recordGrant` / `recordRevoke` into a team-lead add/revoke route once William decides how grants are made.
- Geo routing: keep it off; no change this session.
