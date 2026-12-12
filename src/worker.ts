import { pageContentSecurityPolicy } from "./lib/eon/csp.ts";
import { geoRoutingFromEnv } from "./lib/eon/geo-routing.ts";
import { ledgerSeedFromBase64 } from "./lib/eon/ledger.ts";
import { proxyLabyrinthRequest } from "./labyrinth/index.ts";
import { handleAssuranceRequest } from "./assurance/http.ts";
import { ASSURANCE_HTML } from "./assurance/page.ts";
import { CONSOLE_HTML } from "./console.ts";
import { WRIST_HTML } from "./wrist.ts";
import { type DurableStorageLike, DurableStore, Exercise, MemoryStore, SealedStore, type Scheduler } from "./lib/eon/exercise.ts";
import { type AccessConfig, type CertFetcher, verifyAccessJwt } from "./lib/eon/access.ts";
import { type CumulusIdConfig, cumulusIdConfigOf, type JwksFetcher, verifyCumulusIdToken } from "./lib/eon/cumulus-id.ts";
import { API_VERSION, CLEARANCE_HEADER, handleEonRequest, PERSON_HEADER } from "./lib/eon/http.ts";
import { FixedWindowLimiter } from "./lib/eon/rate-limit.ts";
import { EXERCISE } from "./lib/eon/scenario.ts";
import { BadSigninRequest, exchangeCode, signinConfigFor } from "./lib/eon/signin.ts";
import { inf512Master, MemoryRecordStorage } from "./lib/eon/inf512.ts";
import { EonDb, type Fetcher, supabaseConfig, TeamLeadCache } from "./lib/eon/supabase.ts";

interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

interface AlarmStorage {
  setAlarm(scheduledTimeMs: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

interface Env {
  /** Central Cumulus ID Labyrinth endpoint. Never an exercise feed/product token. */
  LBRNTH_ENDPOINT?: string;
  /** Durable Object holding the one shared exercise. Absent in local Node runs. */
  EXERCISE?: DurableObjectNamespaceLike;
  /** Cloudflare Access team domain, e.g. small-band-b1e1.cloudflareaccess.com. With ACCESS_AUD, turns on token checks. */
  ACCESS_TEAM_DOMAIN?: string;
  /** Audience tag of the Access application in front of this Worker. */
  ACCESS_AUD?: string;
  /**
   * Comma-separated emails cleared as team lead. With Access on, everyone else
   * who signs in is an operator; an empty list means no one is team lead.
   */
  TEAM_LEADS?: string;
  /** Shared Infinitum Corp Supabase project URL. With the key below, adds the eon.team_leads roster and the run archive. */
  SUPABASE_URL?: string;
  /** Service-role key, a Worker secret (wrangler secret put). Never sent to the browser. */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /**
   * Cumulus ID realm issuer, e.g. https://id.cumuluscloud.app/realms/cumulus.
   * Sign-in for this product. Required on Cloudflare; the Worker refuses to serve data without it.
   */
  CUMULUS_ID_ISSUER?: string;
  /** Audience (client id) of this product in the Cumulus ID realm. Not a secret. */
  CUMULUS_ID_AUDIENCE?: string;
  /**
   * Optional base64 seed (32 bytes, a Worker secret) for the ledger signing key. Set it and the
   * public key stays the same across restarts, so a pinned key keeps verifying. Unset, each
   * running instance gets a new key.
   */
  EON_LEDGER_SEED?: string;
  /** Tests only: where to get Access signing keys. */
  ACCESS_CERTS?: CertFetcher;
  /** Tests only: where to get Cumulus ID realm keys. */
  CUMULUS_ID_KEYS?: JwksFetcher;
  /** Tests only: how to reach Supabase. */
  SUPABASE_FETCH?: Fetcher;
  /**
   * Cyber geo routing (v2fly geoip / geosite). Explicit true/on/yes/1 enables it.
   * Unset or false leaves the exercise unchanged.
   */
  INFINITUM_GEO_ENABLED?: string;
  /**
   * inf512-v1 master key for the action log at rest: 64 bytes as 128 hex chars
   * or base64. `wrangler secret put INF512_MASTER_KEY`. Unset stores the log
   * unencrypted with one warning; a malformed value fails the request that
   * touches storage.
   */
  INF512_MASTER_KEY?: string;
}

function eonDb(env: Env): EonDb | null {
  const cfg = supabaseConfig(env);
  return cfg ? new EonDb(cfg, env.SUPABASE_FETCH) : null;
}

let leadCache = new TeamLeadCache();

/** Requests per minute, per client address, before any sign-in is checked. */
const ADDRESS_PER_MINUTE = 600;
/** Reads per minute, per signed-in person. The console polls every five seconds and a wrist display every three, so this leaves room for several tabs. */
const PERSON_READS_PER_MINUTE = 240;
/** Writes (POST) per minute, per signed-in person. */
const PERSON_WRITES_PER_MINUTE = 60;

/** The signin route's body is three short fields; 4 KB is generous and still bounded. */
const MAX_SIGNIN_BODY_BYTES = 4 * 1024;

let addressLimit = new FixedWindowLimiter(ADDRESS_PER_MINUTE, 60_000);
let readLimit = new FixedWindowLimiter(PERSON_READS_PER_MINUTE, 60_000);
let writeLimit = new FixedWindowLimiter(PERSON_WRITES_PER_MINUTE, 60_000);

/** Tests only: forget the cached team-lead roster and the request counts. */
export function resetTeamLeadCache(): void {
  leadCache = new TeamLeadCache();
  addressLimit = new FixedWindowLimiter(ADDRESS_PER_MINUTE, 60_000);
  readLimit = new FixedWindowLimiter(PERSON_READS_PER_MINUTE, 60_000);
  writeLimit = new FixedWindowLimiter(PERSON_WRITES_PER_MINUTE, 60_000);
}

/** The client's address as Cloudflare reports it. Local runs have no such header and share one key. */
function clientAddress(request: Request): string {
  return request.headers.get("cf-connecting-ip")?.trim().slice(0, 64) || "local";
}

function limited(retryAfterSec: number): Response {
  return Response.json(
    { ok: false, error: "Too many requests. Wait a moment and try again." },
    { status: 429, headers: { "cache-control": "no-store", "retry-after": String(retryAfterSec) } },
  );
}

/** Read or write limit for a signed-in person, by method. */
function personGate(person: string, method: string): { ok: true } | { ok: false; retryAfterSec: number } {
  const decision = (method === "GET" || method === "HEAD" ? readLimit : writeLimit).take(person);
  return decision.ok ? { ok: true } : decision;
}

/**
 * Headers every API and page answer carries. Anything the route already set wins,
 * so a page keeps the CSP it sets; an API answer loads nothing and cannot be framed.
 */
function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  const defaults: Record<string, string> = {
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    "x-frame-options": "DENY",
  };
  for (const [name, value] of Object.entries(defaults)) if (!headers.has(name)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function accessConfig(env: Env): AccessConfig | null {
  return env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD ? { teamDomain: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD } : null;
}

/** Team lead if TEAM_LEADS or the eon.team_leads roster in Supabase names the person. */
async function clearanceOf(person: string | null, env: Env): Promise<"teamlead" | "operator"> {
  if (!person) return "operator";
  const email = person.toLowerCase();
  const leads = (env.TEAM_LEADS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (leads.includes(email)) return "teamlead";
  const db = eonDb(env);
  if (db && (await leadCache.get(db)).includes(email)) return "teamlead";
  return "operator";
}

type Who = { ok: true; person: string | null } | { ok: false; status: number; error: string };

/**
 * Who is making this request.
 *
 * - "cid" (the E(O)N™ API): Cumulus ID is the only sign-in. On Cloudflare a
 *   valid Cumulus ID access token is required, and without a configured realm
 *   the Worker refuses to serve (fail closed). Locally, no one is named.
 * - "access" (the Labyrinth relay only, which keeps its existing Access check):
 *   the Cloudflare Access JWT must verify when Access is configured.
 *
 * A person is named by a verified email, or by `cid:<subject>` when the realm
 * has not verified the email. Only a verified email can match TEAM_LEADS.
 */
async function identify(request: Request, env: Env, scope: "cid" | "access"): Promise<Who> {
  if (scope === "cid") {
    const cid = cumulusIdConfigOf(env);
    if (cid) return identifyCumulusId(request, cid, env.CUMULUS_ID_KEYS);
    // Cloudflare deployments have the Durable Object binding; they must not fall back to open or Access-only sign-in.
    if (env.EXERCISE) return { ok: false, status: 503, error: "Cumulus ID sign-in is not configured for this deployment." };
    return { ok: true, person: null };
  }
  const cfg = accessConfig(env);
  // A Cloudflare deployment with the Access check missing must not open the Labyrinth relay: fail closed, as the API does.
  if (!cfg) {
    if (env.EXERCISE) return { ok: false, status: 503, error: "The Access check is not configured for this deployment." };
    return { ok: true, person: null };
  }
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return { ok: false, status: 403, error: "Sign in through Cloudflare Access." };
  try {
    const r = await verifyAccessJwt(token, cfg, env.ACCESS_CERTS);
    return r.ok ? { ok: true, person: r.email } : { ok: false, status: 403, error: r.error };
  } catch {
    return { ok: false, status: 403, error: "Could not check the Access sign-in. Try again." };
  }
}

async function identifyCumulusId(request: Request, cfg: CumulusIdConfig, keys?: JwksFetcher): Promise<Who> {
  const m = /^Bearer ([A-Za-z0-9._-]{1,8192})$/.exec(request.headers.get("authorization") ?? "");
  if (!m) return { ok: false, status: 401, error: "Sign in with Cumulus ID." };
  try {
    const r = await verifyCumulusIdToken(m[1], cfg, keys);
    if (!r.ok) return { ok: false, status: 401, error: r.error };
    return { ok: true, person: r.emailVerified && r.email ? r.email : `cid:${r.subject}` };
  } catch {
    return { ok: false, status: 503, error: "Could not check the Cumulus ID sign-in. Try again." };
  }
}

const PREFIX = "/api/eon";

const PAGES: Record<string, string> = { "/": CONSOLE_HTML, "/wrist": WRIST_HTML, "/assurance": ASSURANCE_HTML };

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/** Page CSP, computed once per page from its own script blocks (scripts by hash, no unsafe-inline for scripts). */
const pageCspByPath = new Map<string, Promise<string>>();

function pageCsp(path: string, html: string): Promise<string> {
  let csp = pageCspByPath.get(path);
  if (!csp) {
    csp = pageContentSecurityPolicy(html);
    pageCspByPath.set(path, csp);
  }
  return csp;
}

/** The exercise path under /api/eon, or null for any other path. The only exercise route is /api/eon/*. */
function splatOf(url: URL): string | null {
  if (url.pathname === PREFIX || url.pathname.startsWith(`${PREFIX}/`)) return url.pathname.slice(PREFIX.length).replace(/^\//, "");
  return null;
}

/**
 * Durable Object for Exercise QUIETFIELD. Every request for the exercise lands
 * here, so every viewer sees the same picture. The action log lives in this
 * object's storage and is replayed whenever the object starts.
 */
export class EonExercise {
  private readonly exercise: Exercise;

  constructor(state: { storage: DurableStorageLike & AlarmStorage }, env: Env = {}) {
    // The live clock is a Durable Object alarm: it survives restarts and deploys.
    const scheduler: Scheduler = {
      set: (atMs) => state.storage.setAlarm(atMs),
      clear: () => state.storage.deleteAlarm(),
    };
    // inf512-v1 at rest: seal the action log when a master key is configured.
    // Inside a real DO there is no EXERCISE binding, so this warns once if the
    // log will stay plaintext; tests that inject a fake env can silence it by
    // setting INF512_MASTER_KEY or leaving the default (no warn) path.
    const store = new SealedStore(state.storage, inf512Master(env));
    const ledgerSeed = env.EON_LEDGER_SEED ? ledgerSeedFromBase64(env.EON_LEDGER_SEED) : undefined;
    this.exercise = new Exercise(store, 7, scheduler, geoRoutingFromEnv(env.INFINITUM_GEO_ENABLED), ledgerSeed);
    const db = eonDb(env);
    if (db) this.exercise.archive = (run) => db.archiveRun(run);
  }

  async alarm(): Promise<void> {
    await this.exercise.tick();
  }

  fetch(request: Request): Promise<Response> {
    const splat = splatOf(new URL(request.url)) ?? "";
    return handleEonRequest(request, splat, this.exercise);
  }
}

/** Local Node runs have no Durable Objects; they keep the log in memory and tick on a timer. */
let local: Exercise | null = null;

function localExercise(geoFlag: string | undefined, masterKey?: Uint8Array<ArrayBuffer>): Exercise {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const store = masterKey ? new SealedStore(new MemoryRecordStorage(), masterKey) : new MemoryStore();
  const exercise: Exercise = new Exercise(store, 7, {
    async set(atMs) {
      clearTimeout(timer);
      timer = setTimeout(() => void exercise.tick(), Math.max(0, atMs - Date.now()));
      // Do not hold a Node process open just for the clock.
      (timer as { unref?: () => void }).unref?.();
    },
    async clear() {
      clearTimeout(timer);
    },
  }, geoRoutingFromEnv(geoFlag));
  return exercise;
}

/**
 * Cloudflare Worker entry for the E(O)N™ MIL exercise.
 * Serves the console at /, the wrist display at /wrist and the API at /api/eon/*.
 */
export default {
  async fetch(request: Request, env: Env = {}): Promise<Response> {
    const started = Date.now();
    const id = requestIdOf(request);
    const path = new URL(request.url).pathname;
    let response: Response;
    try {
      response = withSecurityHeaders(await route(request, env));
    } catch (error) {
      // An unexpected failure is logged with its request id and answered with a fixed message: no stack, no detail.
      console.error(JSON.stringify({ level: "error", msg: "unhandled", id, method: request.method, path, error: error instanceof Error ? error.name : "unknown" }));
      response = withSecurityHeaders(Response.json({ ok: false, error: "The exercise backend failed." }, { status: 500, headers: { "cache-control": "no-store" } }));
    }
    const headers = new Headers(response.headers);
    // The id ties a client's report to one line in the Worker log. It never carries a sign-in or a body.
    headers.set("x-request-id", id);
    if (path.startsWith("/api/")) headers.set("x-eon-api-version", API_VERSION);
    logRequest(id, request.method, path, response.status, Date.now() - started);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
};

/** Request ids a client may send: short, printable, no spaces. Anything else gets a fresh id. */
const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** The id to answer with: the client's own when it is well formed, so a caller can trace its request, else a new one. */
export function requestIdOf(request: Request): string {
  const incoming = request.headers.get("x-request-id")?.trim() ?? "";
  return REQUEST_ID.test(incoming) ? incoming : crypto.randomUUID();
}

/**
 * One structured line per answer that matters: server errors (error) and refused floods (warn).
 * Ordinary answers are not logged, so the log holds signal, not every poll from the console.
 */
function logRequest(id: string, method: string, path: string, status: number, ms: number): void {
  if (status < 500 && status !== 429) return;
  const line = JSON.stringify({ level: status >= 500 ? "error" : "warn", msg: "request", id, method, path, status, ms });
  if (status >= 500) console.error(line);
  else console.warn(line);
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  // The page shells hold no exercise data. Every data route below needs a sign-in.
  // HEAD gets the same headers with no body, so a monitor probing a public page is not answered 401.
  const page = request.method === "GET" || request.method === "HEAD" ? PAGES[url.pathname] : undefined;
  if (page) {
    const headers = { ...PAGE_HEADERS, "content-security-policy": await pageCsp(url.pathname, page) };
    return new Response(request.method === "HEAD" ? null : page, { headers });
  }
  // The browser asks for a favicon on every page; there is none, so answer 204 rather than a 404 in the console.
  if (url.pathname === "/favicon.ico" && (request.method === "GET" || request.method === "HEAD")) {
    return new Response(null, { status: 204, headers: { "cache-control": "public, max-age=86400" } });
  }
  // Anything outside /api/ is not a route: answer 404 before any token is checked, so an unknown path costs no signature work.
  if (!url.pathname.startsWith("/api/")) {
    return new Response("Not found.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  // Every API request is counted per client address before any token is checked, so a flood cannot make the Worker verify tokens without end.
  const address = addressLimit.take(clientAddress(request));
  if (!address.ok) return limited(address.retryAfterSec);
  // The sign-in bridge is answered before the token check: it is how a client gets its first token.
  if (url.pathname === "/api/eon/signin") {
    if (request.method === "POST") return handleSignin(request, env);
    if (request.method === "GET" || request.method === "HEAD") {
      const body = request.method === "HEAD" ? null : JSON.stringify({ ok: true, signin: signinConfigOf(env) });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
    return methodNotAllowedResponse("POST");
  }
  if (url.pathname === "/api/labyrinth") {
    // The Labyrinth relay keeps its own Cumulus ID repository bearer; only the Access check stays in front of it.
    const access = await identify(request, env, "access");
    if (!access.ok) return denied(access);
    if (access.person) {
      const gate = personGate(access.person, request.method);
      if (!gate.ok) return limited(gate.retryAfterSec);
    }
    return proxyLabyrinthRequest(request, env.LBRNTH_ENDPOINT, "eon");
  }
  const who = await identify(request, env, "cid");
  if (!who.ok) return deniedWithSignin(who, env);
  if (who.person) {
    const gate = personGate(who.person, request.method);
    if (!gate.ok) return limited(gate.retryAfterSec);
  }
  if (url.pathname.startsWith("/api/assurance/")) return handleAssuranceRequest(request);
  const splat = splatOf(url);
  if (splat !== null) {
    // Only the Worker names the person; never pass on a copy the client sent.
    const headers = new Headers(request.headers);
    headers.delete(PERSON_HEADER);
    headers.delete(CLEARANCE_HEADER);
    headers.delete("authorization");
    if (who.person) headers.set(PERSON_HEADER, who.person);
    // The role a person may take comes from TEAM_LEADS (and the roster), never from the request.
    if (who.person) headers.set(CLEARANCE_HEADER, await clearanceOf(who.person, env));
    const inner = new Request(request, { headers });
    if (env.EXERCISE) return env.EXERCISE.get(env.EXERCISE.idFromName(EXERCISE)).fetch(inner);
    if (!local) {
      // Local Node runs keep the log in memory and warn once if it will stay plaintext.
      local = localExercise(env.INFINITUM_GEO_ENABLED, inf512Master(env) ?? undefined);
      const db = eonDb(env);
      if (db) local.archive = (run) => db.archiveRun(run);
    }
    return handleEonRequest(inner, splat, local);
  }
  return new Response("Not found.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
}

function denied(w: { ok: false; status: number; error: string }): Response {
  return Response.json({ ok: false, error: w.error }, { status: w.status, headers: { "cache-control": "no-store" } });
}

/** A fixed 405 with an Allow header, for the few routes the Worker answers itself. */
function methodNotAllowedResponse(allow: "POST"): Response {
  return Response.json({ ok: false, error: "Method not allowed." }, { status: 405, headers: { "cache-control": "no-store", allow } });
}

/**
 * The sign-in a refused client is sent to. Cumulus ID is the only sign-in, so
 * the 401/503 answers name the realm and carry the flow's endpoints (all public
 * configuration). With no realm configured there is nothing to name.
 */
async function deniedWithSignin(w: { ok: false; status: number; error: string }, env: Env): Promise<Response> {
  const body: Record<string, unknown> = { ok: false, error: w.error, signin: signinConfigOf(env) };
  return Response.json(body, { status: w.status, headers: { "cache-control": "no-store" } });
}

/** Public sign-in configuration for the pages, from the same env the API verifies with. */
function signinConfigOf(env: Env) {
  const cid = cumulusIdConfigOf(env);
  return signinConfigFor(cid ? { issuer: cid.issuer, audience: cid.audience } : null);
}

/**
 * POST /api/eon/signin: the browser's PKCE authorization code is exchanged at
 * the realm's token endpoint. The browser never sees a client secret because
 * the public PKCE client has none to hold.
 */
async function handleSignin(request: Request, env: Env): Promise<Response> {
  const cid = cumulusIdConfigOf(env);
  if (!cid) {
    return deniedWithSignin({ ok: false, status: 503, error: "Cumulus ID sign-in is not configured for this deployment." }, env);
  }
  let parsed: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_SIGNIN_BODY_BYTES) throw new BadSigninRequest("Request body is too large.");
    parsed = text ? JSON.parse(text) : null;
  } catch {
    return Response.json({ ok: false, error: "Send a JSON object." }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return Response.json({ ok: false, error: "Send a JSON object." }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  const b = parsed as Record<string, unknown>;
  try {
    const grant = await exchangeCode(
      { code: typeof b.code === "string" ? b.code : undefined, verifier: typeof b.verifier === "string" ? b.verifier : undefined, redirectUri: typeof b.redirectUri === "string" ? b.redirectUri : undefined },
      { issuer: cid.issuer, audience: cid.audience },
    );
    // Tokens travel once to the signing-in page. Nothing about them is logged or stored.
    return Response.json(
      { ok: true, accessToken: grant.accessToken, expiresIn: grant.expiresIn, refreshToken: grant.refreshToken, idToken: grant.idToken },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof BadSigninRequest) {
      return Response.json({ ok: false, error: error.message }, { status: 400, headers: { "cache-control": "no-store" } });
    }
    return Response.json({ ok: false, error: error instanceof Error ? error.message : "sign-in failed" }, { status: 502, headers: { "cache-control": "no-store" } });
  }
}
