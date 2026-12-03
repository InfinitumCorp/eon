/**
 * Cumulus ID sign-in for the E(O)N™ MIL backend. Cumulus ID is the only
 * sign-in for this product: the Worker requires a Cumulus ID access token on
 * every API request and verifies it itself (ES256 against the realm's published
 * keys, issuer, audience and expiry). No other identity provider is used.
 *
 * The realm is Keycloak at id.cumuluscloud.app. Its discovery document
 * advertises ES256 for ID tokens; access tokens are checked the same way here.
 */

export interface CumulusIdConfig {
  /** Realm issuer, e.g. https://id.cumuluscloud.app/realms/cumulus */
  issuer: string;
  /** Client or audience this product accepts, set by `wrangler vars` (not a secret). */
  audience: string;
}

export interface CumulusJwk {
  kty: string;
  crv?: string;
  x?: string;
  y?: string;
  kid?: string;
  alg?: string;
  use?: string;
}

export type JwksFetcher = (url: string) => Promise<{ keys: CumulusJwk[] }>;

export type CumulusIdResult =
  | { ok: true; subject: string; email: string | null; emailVerified: boolean }
  | { ok: false; error: string };

/** Key fetches give up after this long, so a stalled realm cannot hold every sign-in open. */
export const OUTBOUND_TIMEOUT_MS = 5000;
const JWKS_TTL_MS = 10 * 60 * 1000;
/**
 * A forced refetch (for an unknown kid) happens at most once in this window.
 * Without it, a stream of tokens naming made-up kids would make the Worker
 * call the realm's key endpoint on every request.
 */
const FORCE_MIN_INTERVAL_MS = 30 * 1000;
const MAX_TOKEN_BYTES = 8 * 1024;
const CLOCK_SKEW_S = 60;

let cache: { url: string; at: number; keys: CumulusJwk[]; forcedAt: number } | null = null;

/** Tests only: forget cached realm keys. */
export function resetCumulusIdCache(): void {
  cache = null;
  pendingFetch = null;
}

const defaultFetcher: JwksFetcher = async (url) => {
  const res = await fetch(url, { redirect: "error", headers: { accept: "application/json" }, signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Cumulus ID keys returned ${res.status}.`);
  return (await res.json()) as { keys: CumulusJwk[] };
};

/** The key fetch in progress, if any. Sign-ins that arrive while it runs wait for it instead of starting their own. */
let pendingFetch: { url: string; promise: Promise<{ keys: CumulusJwk[] }> } | null = null;

function fetchKeysOnce(url: string, fetchKeys: JwksFetcher): Promise<{ keys: CumulusJwk[] }> {
  if (pendingFetch && pendingFetch.url === url) return pendingFetch.promise;
  const promise: Promise<{ keys: CumulusJwk[] }> = fetchKeys(url).finally(() => {
    if (pendingFetch?.promise === promise) pendingFetch = null;
  });
  pendingFetch = { url, promise };
  return promise;
}

/** Realm signing keys for this issuer. Cached for ten minutes; refetched once for an unknown kid. */
async function keysFor(issuer: string, fetchKeys: JwksFetcher, now: number, force: boolean): Promise<CumulusJwk[]> {
  const url = `${issuer}/protocol/openid-connect/certs`;
  const current = cache && cache.url === url ? cache : null;
  const fresh = current !== null && now - current.at < JWKS_TTL_MS;
  if (current && fresh && !force) return current.keys;
  // A forced refetch is rate-limited: inside the window the cached keys answer, and an unknown kid is simply refused.
  if (current && fresh && force && current.forcedAt !== 0 && now - current.forcedAt < FORCE_MIN_INTERVAL_MS) return current.keys;
  const body = await fetchKeysOnce(url, fetchKeys);
  const forcedAt = force ? now : (current?.forcedAt ?? 0);
  cache = { url, at: now, keys: Array.isArray(body.keys) ? body.keys : [], forcedAt };
  return cache.keys;
}

function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("not base64url");
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlJson(s: string): Record<string, unknown> {
  const value = JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
  return value as Record<string, unknown>;
}

/** Only a well-formed, configured issuer is accepted. */
export function cumulusIdConfigOf(env: { CUMULUS_ID_ISSUER?: string; CUMULUS_ID_AUDIENCE?: string }): CumulusIdConfig | null {
  const issuer = env.CUMULUS_ID_ISSUER?.trim().replace(/\/+$/, "");
  const audience = env.CUMULUS_ID_AUDIENCE?.trim();
  if (!issuer || !audience) return null;
  if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/[A-Za-z0-9._~/-]*)?$/.test(issuer)) return null;
  if (audience.length > 256 || /\s/.test(audience)) return null;
  return { issuer, audience };
}

/** Verify a Cumulus ID access token and return the person it names. */
export async function verifyCumulusIdToken(
  token: string,
  cfg: CumulusIdConfig,
  fetchKeys: JwksFetcher = defaultFetcher,
  now = Date.now(),
): Promise<CumulusIdResult> {
  if (new TextEncoder().encode(token).byteLength > MAX_TOKEN_BYTES) return { ok: false, error: "Cumulus ID token is too large." };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, error: "Malformed Cumulus ID token." };
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = b64urlJson(parts[0]);
    claims = b64urlJson(parts[1]);
  } catch {
    return { ok: false, error: "Malformed Cumulus ID token." };
  }
  // Only ES256 is accepted. Refusing other algorithms (including none and HS256) closes algorithm-confusion attacks.
  if (header.alg !== "ES256" || typeof header.kid !== "string") return { ok: false, error: "Unexpected Cumulus ID token algorithm." };

  let jwk = (await keysFor(cfg.issuer, fetchKeys, now, false)).find((k) => k.kid === header.kid && k.kty === "EC" && k.crv === "P-256");
  if (!jwk) jwk = (await keysFor(cfg.issuer, fetchKeys, now, true)).find((k) => k.kid === header.kid && k.kty === "EC" && k.crv === "P-256");
  if (!jwk || !jwk.x || !jwk.y) return { ok: false, error: "Unknown Cumulus ID signing key." };

  const { kid: _kid, use: _use, alg: _alg, ...material } = jwk;
  const key = await crypto.subtle.importKey("jwk", { ...material, key_ops: undefined, ext: undefined } as JsonWebKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  let sig: Uint8Array<ArrayBuffer>;
  try {
    sig = b64urlBytes(parts[2]);
  } catch {
    return { ok: false, error: "Malformed Cumulus ID token." };
  }
  if (sig.length !== 64) return { ok: false, error: "Cumulus ID token signature is invalid." };
  const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, sig, signed);
  if (!valid) return { ok: false, error: "Cumulus ID token signature is invalid." };

  const seconds = now / 1000;
  if (claims.iss !== cfg.issuer) return { ok: false, error: "Cumulus ID token issuer does not match." };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const azp = claims.azp;
  if (!aud.includes(cfg.audience) && azp !== cfg.audience) return { ok: false, error: "Cumulus ID token is for another application." };
  if (typeof claims.exp !== "number" || claims.exp <= seconds - CLOCK_SKEW_S) return { ok: false, error: "Cumulus ID token has expired." };
  if (typeof claims.nbf === "number" && claims.nbf > seconds + CLOCK_SKEW_S) return { ok: false, error: "Cumulus ID token is not valid yet." };
  if (typeof claims.iat === "number" && claims.iat > seconds + CLOCK_SKEW_S) return { ok: false, error: "Cumulus ID token was issued in the future." };
  if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255) return { ok: false, error: "Cumulus ID token names no one." };
  // Keycloak marks access tokens "Bearer". An ID token ("ID"), a refresh token ("Refresh", "Offline"), or a token that
  // says nothing about its type, is not an API credential. Refusing a missing typ closes the gap a bare JWT would leave.
  if (claims.typ !== "Bearer") return { ok: false, error: "Cumulus ID token is not an access token." };

  const email = typeof claims.email === "string" && claims.email.length <= 254 ? claims.email.toLowerCase() : null;
  return { ok: true, subject: claims.sub, email, emailVerified: claims.email_verified === true };
}
