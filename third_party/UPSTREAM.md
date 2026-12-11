# Vendored upstream: InfinitumCorp/infinitum-crypto

- Repo: https://github.com/InfinitumCorp/infinitum-crypto
- Branch: `feat/inf512-v1`
- Commit: `6d7b775` ("Add README and SECURITY-ENCRYPTION.md")
- Vendored at: 2026-12-06, into `third_party/inf512-v1/`

## Files

| Upstream path | Vendored path | Byte-identical |
|---|---|---|
| `src/format.ts` | `third_party/inf512-v1/format.ts` | yes (`cmp`) |
| `src/node.ts` | `third_party/inf512-v1/node.ts` | yes |
| `src/web.ts` | `third_party/inf512-v1/web.ts` | yes |
| `src/index.ts` | `third_party/inf512-v1/index.ts` | yes |
| `vectors/inf512-v1.json` | `third_party/inf512-v1/vectors/inf512-v1.json` | yes (frozen envelope contract) |
| `README.md` | `third_party/inf512-v1/README.md` | yes |
| `SECURITY-ENCRYPTION.md` | `third_party/inf512-v1/SECURITY-ENCRYPTION.md` | yes |

## Local additions (not upstream)

- `format.js`, `node.js`, `web.js`, `index.js` — one-line `export * from "./<name>.ts"`
  re-export shims. The vendored sources import each other with `.js` specifiers
  (upstream compiles with `tsc` before running). eon has no build step and runs TS
  directly via `node --experimental-strip-types`, whose resolver does not rewrite
  `.js` to `.ts`; the shims keep the vendored sources byte-identical while letting
  Node resolve them. Node/Wrangler both follow the shim to the real module.

Do not edit the vendored `.ts` files or the vectors in this repo. Vectors are the
contract; regenerate them only in the upstream repo.
