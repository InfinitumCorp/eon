/**
 * The Cumulus ID sign-in bridge for the E(O)N™ MIL pages.
 *
 * The pages are public shells with no exercise data; every API request needs a
 * Cumulus ID access token in an Authorization header. A browser cannot hold the
 * realm's client secret, so the browser runs the realm's authorization-code
 * flow with PKCE: it sends the one-time code here, and this route exchanges it
 * at the realm's token endpoint. The client id travels through the config, so
 * no credential is committed or served.
 *
 * POST /api/eon/signin { code, verifier, redirectUri } ->
 *   200 { ok, accessToken (short TTL), expiresIn, tokenType }
 * Errors answer the same JSON shape as the rest of the API and never echo what
 * the realm returned beyond its own error code (a short token like invalid_grant).
 */

import type { Fetcher } from "./supabase.ts";

/** The token exchange gives up after this long, like every other outbound call. */
export const SIGNIN_TIMEOUT_MS = 5000;
/** The realm's code must be a printable token of bounded length, not free text. */
export const MAX_CODE_CHARS = 1024;
/** PKCE verifier: 43 to 128 characters of unreserved characters (RFC 7636). */
export const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export interface SigninConfig {
  /** Realm issuer, e.g. https://id.cumuluscloud.app/realms/cumulus */
  issuer: string;
  /** This product's client id in the realm (public, first-party native-app style). */
  audience: string;
}

export interface ExchangeInput {
  code?: unknown;
  verifier?: unknown;
  redirectUri?: unknown;
}

export interface TokenGrant {
  accessToken: string;
  /** Seconds the access token lives, as the realm stated; 0 when unstated. */
  expiresIn: number;
  refreshToken: string | null;
  idToken: string | null;
}

export class BadSigninRequest extends Error {}

/** Accept only https and http (local dev) redirect URIs of bounded length. */
export function checkRedirectUri(uri: unknown): string {
  if (typeof uri !== "string" || !uri || uri.length > 512) throw new BadSigninRequest("redirectUri is required.");
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new BadSigninRequest("redirectUri must be a URL.");
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password) {
    throw new BadSigninRequest("redirectUri must be an http(s) URL without embedded credentials.");
  }
  return parsed.toString();
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || !value || value.length > MAX_CODE_CHARS) {
    throw new BadSigninRequest(`${field} is required.`);
  }
  return value;
}

/** Fields the realm may add that we do not pass on. */
const TOKEN_KEYS = ["access_token", "expires_in", "refresh_token", "id_token", "token_type", "scope"] as const;

export async function exchangeCode(
  input: ExchangeInput,
  cfg: SigninConfig,
  fetchToken: Fetcher = defaultTokenFetch,
): Promise<TokenGrant> {
  const code = text(input.code, "code");
  const verifier = text(input.verifier, "verifier");
  if (!VERIFIER.test(verifier)) throw new BadSigninRequest("verifier must be 43 to 128 PKCE verifier characters.");
  const redirectUri = checkRedirectUri(input.redirectUri);

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: cfg.audience,
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  });
  const where = `POST ${new URL(cfg.issuer).host}/token`;
  let res: Response;
  try {
    // Bounded like every other outbound call: no redirects followed, a timeout
    // set here so any injected fetcher is held to it too.
    res = await fetchToken(`${cfg.issuer}/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(SIGNIN_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`Cumulus ID sign-in did not answer (${error instanceof Error ? error.name : "error"}).`);
  }
  if (!res.ok) {
    // Pass on only the realm's short error code, never its body, so nothing internal is echoed.
    let reason = "sign-in failed";
    try {
      const j = (await res.json()) as { error?: unknown };
      if (typeof j.error === "string" && j.error.length <= 64) reason = j.error;
    } catch {
      // keep the generic reason
    }
    throw new Error(reason);
  }
  let grant: Record<string, unknown>;
  try {
    grant = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new Error("Cumulus ID sign-in returned an unreadable answer.");
  }
  const allowed = new Set<string>(TOKEN_KEYS);
  for (const key of Object.keys(grant)) {
    if (!allowed.has(key)) delete grant[key];
  }
  const accessToken = typeof grant.access_token === "string" ? grant.access_token : "";
  if (!accessToken || accessToken.length > 8192) throw new Error("Cumulus ID sign-in returned no usable token.");
  const expiresIn = typeof grant.expires_in === "number" && Number.isFinite(grant.expires_in) ? Math.max(0, Math.min(Math.floor(grant.expires_in), 86_400)) : 0;
  const refreshToken = typeof grant.refresh_token === "string" && grant.refresh_token.length <= 8192 ? grant.refresh_token : null;
  const idToken = typeof grant.id_token === "string" && grant.id_token.length <= 8192 ? grant.id_token : null;
  return { accessToken, expiresIn, refreshToken, idToken };
}

async function defaultTokenFetch(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, init);
}

/** What GET /api/eon/signin returns: everything a page needs to start the realm's PKCE flow itself. */
export function signinConfigFor(cfg: SigninConfig | null): {
  enabled: boolean;
  issuer?: string;
  clientId?: string;
  authorizationEndpoint?: string;
  scope?: string;
  responseMode?: string;
} {
  if (!cfg) return { enabled: false };
  return {
    enabled: true,
    issuer: cfg.issuer,
    clientId: cfg.audience,
    authorizationEndpoint: `${cfg.issuer}/protocol/openid-connect/auth`,
    scope: "openid",
    responseMode: "query",
  };
}
