/**
 * The Cumulus ID sign-in a browser page runs itself.
 *
 * The pages are public shells. The first time one of them is answered 401 it
 * has no token, so it starts the realm's authorization-code flow with PKCE:
 * a random verifier, its SHA-256 challenge, a random state kept in the tab and
 * an implicit form POST back to the realm's authorization endpoint. The realm
 * returns the code to the page, whose script sends it to POST /api/eon/signin
 * to be exchanged. Nothing here needs a client secret, so nothing is served.
 *
 * This module has no DOM: the page passes in its own location, crypto, history
 * and token store, so every rule below is testable outside a browser.
 */

interface StoreLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SigninPlanDeps {
  /** The URL the realm must send the code back to: the page itself, without the flow's own query. */
  redirectUri: string;
  store: StoreLike;
  /** Random bytes for the verifier and the state. */
  random?: (bytes: number) => Uint8Array;
  /** SHA-256, for the PKCE challenge. */
  digest?: (bytes: Uint8Array) => Promise<Uint8Array>;
}

/** The realm answered the page with a code: what the exchange needs. */
export interface SigninCallback {
  code: string;
  verifier: string;
  redirectUri: string;
}

/** The grant POST /api/eon/signin answers with. */
export interface SigninGrant {
  accessToken: string;
  expiresIn: number;
}

const VERIFIER_KEY = "eon.pkce.verifier";
const STATE_KEY = "eon.pkce.state";
const ACCESS_KEY = "eon.cid.access";
const ACCESS_AT_KEY = "eon.cid.at";
const ACCESS_TTL_KEY = "eon.cid.ttl";
/** Longest code or state a realm may send back before it is ignored. */
const MAX_ECHO_CHARS = 512;
/** A verifier far older than this was abandoned; the flow restarts instead of waiting for a code that will never come. */
const MAX_PENDING_MS = 15 * 60 * 1000;

const base64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const defaultRandom = (bytes: number): Uint8Array => crypto.getRandomValues(new Uint8Array(bytes));

const defaultDigest = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));

/**
 * Remember an access token and the moment it stops counting. The realm states
 * its lifetime; 30 s is taken off so a token is never sent on its last legs.
 */
export function keepToken(store: StoreLike, grant: SigninGrant, now = Date.now()): void {
  const ttl = Number.isFinite(grant.expiresIn) && grant.expiresIn > 0 ? grant.expiresIn : 60;
  store.setItem(ACCESS_KEY, grant.accessToken);
  store.setItem(ACCESS_AT_KEY, String(now));
  store.setItem(ACCESS_TTL_KEY, String(Math.max(0, ttl - 30)));
}

/** The remembered token while it counts, else null. A token of unknown age is not trusted. */
export function liveToken(store: StoreLike, now = Date.now()): string | null {
  const token = store.getItem(ACCESS_KEY);
  if (!token) return null;
  const at = Number(store.getItem(ACCESS_AT_KEY));
  const ttl = Number(store.getItem(ACCESS_TTL_KEY));
  if (!Number.isFinite(at) || !Number.isFinite(ttl)) return null;
  if (now >= at + ttl * 1000) {
    forgetToken(store);
    return null;
  }
  return token;
}

export function forgetToken(store: StoreLike): void {
  store.removeItem(ACCESS_KEY);
  store.removeItem(ACCESS_AT_KEY);
  store.removeItem(ACCESS_TTL_KEY);
}

/**
 * Prepare a sign-in: a new verifier and state are kept in the tab and the form
 * the page must POST to the realm is returned. An unexpired pending verifier is
 * reused, so a reload mid-flow does not strand the code the realm is about to
 * send; once it has aged out a fresh one is made.
 */
export async function prepareSignin(
  flow: { authorizationEndpoint: string; clientId: string; scope?: string },
  deps: SigninPlanDeps,
  now = Date.now(),
): Promise<{ action: string; fields: Record<string, string> }> {
  let verifier = deps.store.getItem(VERIFIER_KEY);
  let madeAt = Number(deps.store.getItem(`${VERIFIER_KEY}.at`));
  if (!verifier || !Number.isFinite(madeAt) || now - madeAt > MAX_PENDING_MS) {
    verifier = base64Url((deps.random ?? defaultRandom)(32));
    madeAt = now;
    deps.store.setItem(VERIFIER_KEY, verifier);
    deps.store.setItem(`${VERIFIER_KEY}.at`, String(madeAt));
    deps.store.setItem(STATE_KEY, base64Url((deps.random ?? defaultRandom)(16)));
  }
  const state = deps.store.getItem(STATE_KEY) ?? "";
  const challenge = base64Url(await (deps.digest ?? defaultDigest)(new TextEncoder().encode(verifier)));
  return {
    action: flow.authorizationEndpoint,
    fields: {
      client_id: flow.clientId,
      redirect_uri: deps.redirectUri,
      response_type: "code",
      scope: flow.scope ?? "openid",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    },
  };
}

/**
 * Read the realm's return: the code (with the state that must match the one
 * this tab kept) and the cleanup of the flow's query. Returns null when the
 * address carries no code, or when it cannot be trusted, so a page without one
 * signs in normally instead of looping.
 */
export function readCallback(url: string, store: StoreLike): SigninCallback | null {
  const parsed = new URL(url);
  const code = parsed.searchParams.get("code") ?? "";
  const state = parsed.searchParams.get("state") ?? "";
  const verifier = store.getItem(VERIFIER_KEY);
  if (!code || code.length > MAX_ECHO_CHARS || !verifier || state !== store.getItem(STATE_KEY)) return null;
  // The exchange echoes the address that was registered; BOTH sides checked it
  // at the realm. Extra params the realm appended (session_state, iss) stay.
  const search = new URLSearchParams(parsed.searchParams);
  search.delete("code");
  search.delete("state");
  const rest = search.toString();
  const redirectUri = parsed.origin + parsed.pathname + (rest ? `?${rest}` : "");
  store.removeItem(VERIFIER_KEY);
  store.removeItem(`${VERIFIER_KEY}.at`);
  store.removeItem(STATE_KEY);
  return { code, verifier, redirectUri };
}
