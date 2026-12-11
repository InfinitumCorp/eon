# Security: inf512-v1 encryption in E(O)N™ MIL

**There is no "AES-512".** inf512-v1 means *512-bit key material*: a 512-bit master key,
AES-256-GCM (Worker/browser runtime), and SHA-512-based HKDF. The reference implementation is
vendored unmodified at [`third_party/inf512-v1/`](third_party/UPSTREAM.md)
(InfinitumCorp/infinitum-crypto @ `6d7b775`); the envelope bytes are frozen and pinned by
[`third_party/inf512-v1/vectors/inf512-v1.json`](third_party/inf512-v1/vectors/inf512-v1.json).

## What is covered

| Data at rest | Where it lives | Protection |
|---|---|---|
| Exercise action log (every sweep, EMCON change, engagement, order, clock tick) | Durable Object SQLite storage (`a:<seq>` keys) | AES-256-GCM per entry, inf512-v1 envelope alg 1 |

- **Master key**: `INF512_MASTER_KEY`, exactly 64 bytes as 128 hex chars or base64.
  Set with `wrangler secret put INF512_MASTER_KEY` (local runs: environment variable).
  One key per deployment; generate out-of-band with `crypto.getRandomValues` (64 bytes) or
  `randomMaster()` from the vendored library. **Never commit a key.**
- **Subkeys**: HKDF-SHA-512(master, salt, info, 32). The 32-byte salt is fresh random per
  entry, so every log entry gets its own subkey; a 96-bit random nonce is drawn per envelope.
  For ~2^32 entries per subkey bound this is safe (each entry has its own subkey anyway).
- **Record binding**: the info string is `inf512-v1|eon|action-log|<seq>`. The sequence number
  comes from the storage key, so an envelope copied to another slot, removed, or reordered
  fails authentication on replay (tested: swap two records → load rejects).
- **AAD** binds the 8-byte INF5 header plus the info string.

## How migration works

Entries written before inf512-v1 are plain `Action` JSON objects under the same storage keys.
On the first read after a master key appears, `SealedActionStore.load()` opens them as-is,
re-seals each one in place, and returns the actions unchanged — replay behavior is identical.
A legacy log therefore migrates lazily on first load. Plain data that begins with a valid
8-byte INF5 header would be treated as already-sealed; action JSON never does, but keep the
caveat in mind if the store format changes. Entries written while no key is configured stay
plaintext until a key appears and the log is next loaded.

## What happens without a master key

Behaviour is unchanged: the log is written plaintext, with exactly **one** console warning
per process ("INF512_MASTER_KEY is not set; the action log is stored unencrypted.").
A malformed configured value (wrong length/format) fails loudly instead of silently storing.
If a sealed log exists but no key is configured at read time, loading fails rather than
silently dropping history.

## Rotation

Re-seal by resetting: end the run (team lead Reset archives it), set the new key, start a
new run. Per-entry salts mean old envelopes remain readable only under the old key; there is
no in-place re-wrap path today (the archive in Supabase holds metadata only — timings, tick
count, ledger head — never picture data).

## WebCrypto / Node parity

The integration uses the vendored `web.ts` (WebCrypto) path, which produces byte-identical
GCM envelopes to `node.ts`; tests assert this against the frozen vectors, plus Node-only
XTS+HMAC vector checks for contract coverage.

## What is deliberately NOT covered

- **Transport**: TLS via Cloudflare is assumed; nothing here encrypts traffic. Ledger exports
  (`GET /api/eon/ledger`) are intentionally self-verifying plaintext with Ed25519 signatures —
  their value is public verifiability, not confidentiality.
- **Searchable fields / metadata**: entry count, sizes and timing of log writes are visible in
  DO metrics; the info strings and envelope headers are not secret.
- **Ledger contents**: the signed hash chain is designed to be checked offline by third
  parties (`scripts/verify-ledger.ts`) and stays plaintext by design.
- **Supabase archive rows** (`eon.team_leads`, `eon.exercise_runs`): emails and run metadata,
  protected by the project's RLS/service-key model, not by inf512-v1.
- **Settings files** (`data/settings.json`): a boolean toggle, no secrets.
- **Keys in a compromised process**, memory dumps, or screenshots; key storage inside Cloudflare
  secrets is Cloudflare's threat model, not this module's.
- **XTS at rest**: eon's runtime is Workers/browser — XTS is not faked there. If a Node-side
  file/volume/local-DB surface appears, use the vendored `node.ts` XTS+HMAC (>= 16 byte inputs).

Not FIPS validated. "AES-512" does not exist; say inf512-v1 (512-bit key material).

## Tests

`src/lib/eon/inf512.test.ts` covers: known-answer vectors (frozen GCM + XTS + HKDF, both
implementations), round-trip through the real `Exercise` → `SealedStore` → storage path,
single-byte tamper refusal (body and tag), wrong key, wrong info string, cross-slot record
binding, legacy plaintext migration on load, missing-key fallback (plaintext + one warning),
sealed-log-without-key refusal, and key parsing (hex/base64/bad input).
