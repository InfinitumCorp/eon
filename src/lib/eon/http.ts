import { readCappedText } from "./body.ts";
import { type Action, Exercise } from "./exercise.ts";
import { reportMarkdown } from "./report-markdown.ts";
import { EXERCISE } from "./scenario.ts";
import type { Profile, Role } from "./types.ts";

/**
 * Header the Worker sets, after verifying Cloudflare Access, to tell the
 * Durable Object who is acting. The Worker strips any copy a client sends.
 */
export const PERSON_HEADER = "x-eon-person";

/**
 * Header the Worker sets, with Cloudflare Access on, to say which role the
 * signed-in person may take. Absent in local runs, where any role goes.
 */
export const CLEARANCE_HEADER = "x-eon-clearance";

/** Largest POST body accepted. The contract's bodies are a few fields; 8 KB leaves room for a long note. */
export const MAX_BODY_BYTES = 8 * 1024;

const ROLES = new Set<Role>(["operator", "teamlead"]);
const PROFILES = new Set<Profile>(["normal", "reduced", "silent"]);

class BadRequest extends Error {}
class Forbidden extends Error {}

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function role(value: unknown): Role {
  if (typeof value !== "string" || !ROLES.has(value as Role)) throw new BadRequest("Role must be operator or teamlead.");
  return value as Role;
}

function text(value: unknown, field: string, max = 64): string {
  if (typeof value !== "string" || !value.trim()) throw new BadRequest(`${field} is required.`);
  if (value.length > max) throw new BadRequest(`${field} is too long (at most ${max} characters).`);
  return value.trim();
}

/** Optional destination for geo routing. Absent or unusable values are left off the action. */
function optionalHint(body: Record<string, unknown>): { ip?: string; domain?: string } {
  const hint: { ip?: string; domain?: string } = {};
  if (typeof body.ip === "string") {
    const ip = body.ip.trim();
    if (ip && ip.length <= 64 && !/\s/.test(ip)) hint.ip = ip;
  }
  if (typeof body.domain === "string") {
    const domain = body.domain.trim();
    if (domain && domain.length <= 253 && !/\s/.test(domain)) hint.domain = domain;
  }
  return hint;
}

/** Largest ledger page a client may ask for. */
export const MAX_LEDGER_PAGE = 500;

/**
 * Reads `since` and `limit` for GET /api/eon/ledger. Both are optional; a
 * whole number of 0 or more for `since`, 1 to MAX_LEDGER_PAGE for `limit`.
 * With either present the answer is one page (`limit` defaults to the maximum).
 */
export function ledgerPaging(params: URLSearchParams): { ok: true; window?: { since: number; limit: number } } | { ok: false; error: string } {
  const since = params.get("since");
  const limit = params.get("limit");
  if (since === null && limit === null) return { ok: true };
  let start = 0;
  if (since !== null) {
    if (!/^\d{1,9}$/.test(since)) return { ok: false, error: "since must be a whole number, 0 or more." };
    start = Number(since);
  }
  let size = MAX_LEDGER_PAGE;
  if (limit !== null) {
    if (!/^\d{1,4}$/.test(limit) || Number(limit) < 1 || Number(limit) > MAX_LEDGER_PAGE) {
      return { ok: false, error: `limit must be a whole number from 1 to ${MAX_LEDGER_PAGE}.` };
    }
    size = Number(limit);
  }
  return { ok: true, window: { since: start, limit: size } };
}

/** Header a client sends so a retried POST is not run twice. */
export const IDEMPOTENCY_HEADER = "idempotency-key";
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._-]{8,64}$/;
/** How long an answer is kept for replay, and how many answers one exercise remembers. */
export const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
export const IDEMPOTENCY_MAX = 500;

interface RememberedAnswer {
  fingerprint: string;
  status: number;
  body: unknown;
  at: number;
}

/** Answers kept per exercise instance (one Durable Object in production). Lost on eviction, by design: the ledger is the record. */
const rememberedAnswers = new WeakMap<Exercise, Map<string, RememberedAnswer>>();

function rememberedFor(exercise: Exercise): Map<string, RememberedAnswer> {
  let memo = rememberedAnswers.get(exercise);
  if (!memo) {
    memo = new Map();
    rememberedAnswers.set(exercise, memo);
  }
  const cutoff = Date.now() - IDEMPOTENCY_TTL_MS;
  for (const [key, answer] of memo) if (answer.at < cutoff) memo.delete(key);
  return memo;
}

/** Keeps the map in insertion order and drops the oldest answers past the bound. */
function remember(memo: Map<string, RememberedAnswer>, key: string, answer: RememberedAnswer): void {
  memo.delete(key);
  memo.set(key, answer);
  while (memo.size > IDEMPOTENCY_MAX) {
    const oldest = memo.keys().next().value;
    if (oldest === undefined) break;
    memo.delete(oldest);
  }
}

/** Paths answered to GET, and paths answered to POST. A known path with the other method is a 405, not a 404. */
const GET_PATHS = new Set(["", "health", "version", "metrics", "picture", "me", "feed/odin", "wrist", "report", "ledger", "ledger/head"]);
const POST_PATHS = new Set(["sweep", "emcon", "ack", "engagements", "decisions", "scan", "battery", "quarantine", "clock", "reset"]);

function methodNotAllowed(allow: "GET" | "POST"): Response {
  return Response.json({ ok: false, error: "Method not allowed." }, { status: 405, headers: { "cache-control": "no-store", allow } });
}

/**
 * Version of the HTTP contract. Bumped only when a route, field or status changes meaning.
 * The Worker sends it as `x-eon-api-version` on every API answer; `GET /api/eon/version` lists the routes.
 */
export const API_VERSION = "1";

/** Paths retired in earlier API versions, and where clients go now. Listed by `GET /api/eon/version`. */
export const RETIRED_PATHS = [{ path: "/health", retiredIn: "1", use: "/api/eon/health" }] as const;

/** Actions a client can POST. The live clock's tick is not one of them. */
type ClientAction = Exclude<Action, { op: "tick" }>;

/** Turn a POST into an action, or throw BadRequest. Returns null for an unknown path. */
function parseAction(path: string, body: Record<string, unknown>): ClientAction | null {
  const r = role(body.role);
  switch (path) {
    case "sweep":
      return { op: "sweep", role: r };
    case "emcon": {
      const profile = text(body.profile, "profile") as Profile;
      if (!PROFILES.has(profile)) throw new BadRequest("Profile must be normal, reduced or silent.");
      return { op: "emcon", role: r, unitId: text(body.unitId, "unitId"), profile };
    }
    case "ack":
      return { op: "ack", role: r, alertId: text(body.alertId, "alertId") };
    case "engagements": {
      const method = text(body.method, "method");
      if (method !== "disrupt" && method !== "handoff") throw new BadRequest("Method must be disrupt or handoff.");
      return { op: "engage", role: r, track: text(body.track, "track"), method, ...optionalHint(body) };
    }
    case "decisions": {
      const decision = text(body.decision, "decision");
      if (decision !== "approve" && decision !== "reject") throw new BadRequest("Decision must be approve or reject.");
      const note = typeof body.note === "string" ? body.note.slice(0, 280) : undefined;
      return { op: "decide", role: r, engagementId: text(body.engagementId, "engagementId"), decision, note };
    }
    case "scan": {
      const mode = text(body.mode, "mode");
      if (mode !== "wide" && mode !== "economy") throw new BadRequest("Scan must be wide or economy.");
      return { op: "scan", role: r, unitId: text(body.unitId, "unitId"), mode };
    }
    case "battery":
      return { op: "battery", role: r, unitId: text(body.unitId, "unitId") };
    case "quarantine": {
      if (typeof body.on !== "boolean") throw new BadRequest("on must be true or false.");
      return { op: "quarantine", role: r, unitId: text(body.unitId, "unitId"), on: body.on };
    }
    case "clock": {
      if (typeof body.on !== "boolean") throw new BadRequest("on must be true or false.");
      return { op: "clock", role: r, on: body.on };
    }
    case "reset":
      return { op: "reset", role: r };
    default:
      return null;
  }
}

/**
 * HTTP contract for the E(O)N™ MIL exercise backend.
 * GET  /api/eon/health
 * GET  /api/eon/picture?role=operator|teamlead
 * GET  /api/eon/me                           who the Worker verified, and the clearance it gave
 * GET  /api/eon/metrics                      operational counts (no positions, detections or ledger text)
 * GET  /api/eon/feed/odin                     read-only feed of emitter fixes for ODIN°™
 * GET  /api/eon/wrist?unit=eon-1                  one wearer's wrist display
 * GET  /api/eon/ledger?role=teamlead[&since=n&limit=m]   whole ledger, or one page of entries from n (limit 1-500)
 * GET  /api/eon/report?role=teamlead                after-action report
 * POST /api/eon/sweep       { role }
 * POST /api/eon/emcon       { role, unitId, profile }   team lead only
 * POST /api/eon/ack         { role, alertId }
 * POST /api/eon/engagements { role, track, method: disrupt|handoff, ip?, domain? }   operator requests, team lead orders
 * POST /api/eon/decisions   { role, engagementId, decision: approve|reject, note? }   team lead only
 * POST /api/eon/scan        { role, unitId, mode: wide|economy }
 * POST /api/eon/battery     { role, unitId }          battery swap
 * POST /api/eon/quarantine  { role, unitId, on }      team lead only: withhold a device's reports
 * POST /api/eon/clock       { role, on }              team lead only: start or stop the live clock
 * POST /api/eon/reset       { role }                  team lead only
 */
export async function handleEonRequest(request: Request, splat: string, exercise: Exercise): Promise<Response> {
  const path = splat.replace(/^\/+|\/+$/g, "");
  const url = new URL(request.url);
  const person = request.headers.get(PERSON_HEADER)?.trim().slice(0, 254) || null;
  const clearance = request.headers.get(CLEARANCE_HEADER) === "teamlead" ? "teamlead" : request.headers.get(CLEARANCE_HEADER) ? "operator" : null;
  const cleared = (r: Role): Role => {
    if (r === "teamlead" && clearance === "operator") throw new Forbidden("Your sign-in is not cleared as team lead.");
    return r;
  };
  try {
    // HEAD on a GET route answers exactly as GET does, with no body, so uptime probes that use HEAD see the real status.
    if (request.method === "HEAD" && GET_PATHS.has(path)) {
      const got = await handleEonRequest(new Request(request.url, { method: "GET", headers: request.headers }), splat, exercise);
      return new Response(null, { status: got.status, headers: got.headers });
    }
    // A known path with the wrong method is a 405 naming the method it takes; an unknown path is a 404.
    if (request.method === "GET" && !GET_PATHS.has(path)) {
      return POST_PATHS.has(path) ? methodNotAllowed("POST") : json({ ok: false, error: "Not found." }, 404);
    }
    if (request.method === "POST" && !POST_PATHS.has(path)) {
      return GET_PATHS.has(path) ? methodNotAllowed("GET") : json({ ok: false, error: "Not found." }, 404);
    }
    if (request.method !== "GET" && request.method !== "POST") {
      return GET_PATHS.has(path) ? methodNotAllowed("GET") : POST_PATHS.has(path) ? methodNotAllowed("POST") : json({ ok: false, error: "Not found." }, 404);
    }
    if (request.method === "GET") {
      if (path === "health" || path === "") {
        const health = await exercise.read(async (eon) => {
          const ledger = await eon.verify();
          return {
            ok: ledger.ok,
            product: "E(O)N™ MIL",
            exercise: EXERCISE,
            tick: eon.tick,
            ledger,
            signer: eon.ledger.stable ? "stable" : "ephemeral",
            note: "Simulated exercise. Not for operational use. Counter-drone engagements are recorded decisions; no signal is modelled. Private ledger. No data sale.",
          };
        });
        // A broken ledger is not healthy: monitoring that reads the status code must see it.
        return json(health, health.ok ? 200 : 503);
      }
      if (path === "picture") {
        const r = cleared(role(url.searchParams.get("role")));
        return json({ ...(await exercise.read((eon) => eon.picture(r))), viewer: person, clearance });
      }
      if (path === "version") {
        // Schema-versioned API: clients check `api` before they rely on a route. Route lists come from the same sets the router uses.
        return json({
          ok: true,
          product: "E(O)N™ MIL",
          api: { version: API_VERSION, schema: `eon-mil-api/${API_VERSION}`, prefix: "/api/eon" },
          routes: { GET: [...GET_PATHS].sort(), POST: [...POST_PATHS].sort() },
          limits: { postBodyBytes: MAX_BODY_BYTES },
          idempotency: { header: IDEMPOTENCY_HEADER, ttlSeconds: IDEMPOTENCY_TTL_MS / 1000, keptAnswers: IDEMPOTENCY_MAX },
          retired: RETIRED_PATHS,
          ledger: { algorithm: "SHA-256 over canonical JSON, Ed25519 over 'E(O)N-LEDGER-V1' + newline + hash" },
        });
      }
      if (path === "metrics") {
        // Counts for monitoring. Any signed-in person may read them; they carry no positions, detections or ledger text.
        return json({ ok: true, api: { version: API_VERSION }, ...(await exercise.read((eon) => eon.metrics())) });
      }
      if (path === "me") {
        // Who the Worker verified and what clearance it gave them. Null in local runs, where no one is named.
        return json({ ok: true, viewer: person, clearance, teamLead: clearance !== "operator" });
      }
      if (path === "feed/odin") {
        return json(await exercise.read((eon) => eon.odinFeed()));
      }
      if (path === "wrist") {
        const unitId = text(url.searchParams.get("unit"), "unit");
        const result = await exercise.read((eon) => eon.wrist(unitId));
        return json(result, result.ok ? 200 : 404);
      }
      if (path === "report") {
        const r = cleared(role(url.searchParams.get("role")));
        // format=json (default) or format=md, a Markdown document for exercise control to save or print.
        const format = url.searchParams.get("format") ?? "json";
        if (format !== "json" && format !== "md") return json({ ok: false, error: "Format must be json or md." }, 400);
        const result = await exercise.read((eon) => eon.report(r));
        if (format === "md") {
          const report = result.data;
          if (!result.ok || report === undefined) return json(result, 403);
          return new Response(reportMarkdown(report), {
            status: 200,
            headers: {
              "content-type": "text/markdown; charset=utf-8",
              "cache-control": "no-store",
              "content-disposition": `attachment; filename="eon-after-action-${EXERCISE.toLowerCase()}.md"`,
            },
          });
        }
        return json(result, result.ok ? 200 : 403);
      }
      if (path === "ledger/head") {
        // Cheap sync check for monitors: length, head hash, key and verify status, with no entries. Team lead only, like the ledger.
        const r = cleared(role(url.searchParams.get("role")));
        if (r !== "teamlead") return json({ ok: false, error: "Only the team lead reads the ledger." }, 403);
        const head = await exercise.read(async (eon) => {
          const verify = await eon.verify();
          return {
            ok: verify.ok,
            product: "E(O)N™ MIL",
            exercise: EXERCISE,
            tick: eon.tick,
            length: verify.length,
            head: eon.ledger.head,
            publicKey: await eon.ledger.publicKeyHex(),
            signer: eon.ledger.stable ? "stable" : "ephemeral",
          };
        });
        // A broken chain answers 503 so a status-code probe sees it, as /api/eon/health does.
        return json(head, head.ok ? 200 : 503);
      }
      if (path === "ledger") {
        const r = cleared(role(url.searchParams.get("role")));
        if (r !== "teamlead") return json({ ok: false, error: "Only the team lead reads the ledger." }, 403);
        // Paging: `since` (entry number to start from) and `limit` (1–500). Without either, the whole ledger is returned as before.
        const paging = ledgerPaging(url.searchParams);
        if (!paging.ok) return json({ ok: false, error: paging.error }, 400);
        return json(
          await exercise.read(async (eon) => {
            const verify = await eon.verify();
            const entries = paging.window
              ? eon.ledger.entries.slice(paging.window.since, paging.window.since + paging.window.limit)
              : eon.ledger.entries;
            const page = paging.window
              ? {
                  since: paging.window.since,
                  limit: paging.window.limit,
                  count: entries.length,
                  nextSince: paging.window.since + entries.length,
                  complete: paging.window.since + entries.length >= eon.ledger.entries.length,
                }
              : undefined;
            return {
              ok: verify.ok,
              product: "E(O)N™ MIL",
              exercise: EXERCISE,
              tick: eon.tick,
              head: eon.ledger.head,
              length: verify.length,
              algorithm: "SHA-256 over canonical JSON, hex; Ed25519 signature over the bytes 'E(O)N-LEDGER-V1' + newline + the hash",
              publicKey: await eon.ledger.publicKeyHex(),
              signer: eon.ledger.stable ? "stable" : "ephemeral",
              keyNote: eon.ledger.stable
                ? "This instance's key, derived from the configured ledger seed. A restart keeps the same key."
                : "This instance's key. A restart re-signs the replayed log with a new key; the hash chain is unchanged.",
              verify: "node --experimental-strip-types scripts/verify-ledger.ts <this file>",
              ...(page ? { page } : {}),
              entries,
            };
          }),
        );
      }
      return json({ ok: false, error: "Not found." }, 404);
    }

    // Every request body here is a small JSON object. Refuse anything larger before it is read.
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > MAX_BODY_BYTES) return json({ ok: false, error: "Request body is too large." }, 413);
    const bodyText = await readCappedText(request, MAX_BODY_BYTES);
    if (bodyText === null) return json({ ok: false, error: "Request body is too large." }, 413);
    // Only a JSON object is a body; null, arrays, numbers and strings read as empty so the field checks answer 400.
    const raw: unknown = (() => {
      try {
        return bodyText ? JSON.parse(bodyText) : null;
      } catch {
        return null;
      }
    })();
    const body = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const parsed = parseAction(path, body);
    if (!parsed) return json({ ok: false, error: "Not found." }, 404);
    cleared(parsed.role);
    const action: Action = person ? { ...parsed, by: person } : parsed;

    // Idempotent retries: a device that lost an answer can resend the same Idempotency-Key and get the first answer back
    // without the action running a second time. Keys are scoped to the signed-in person and the route.
    const keyHeader = request.headers.get(IDEMPOTENCY_HEADER);
    let memoKey: string | null = null;
    let memo: Map<string, RememberedAnswer> | null = null;
    if (keyHeader !== null) {
      if (!IDEMPOTENCY_KEY.test(keyHeader)) {
        return json({ ok: false, error: `${IDEMPOTENCY_HEADER} must be 8 to 64 letters, digits, '.', '_' or '-'.` }, 400);
      }
      memoKey = `${person ?? ""}\n${path}\n${keyHeader}`;
      memo = rememberedFor(exercise);
      const hit = memo.get(memoKey);
      if (hit) {
        if (hit.fingerprint !== bodyText) {
          return json({ ok: false, error: `This ${IDEMPOTENCY_HEADER} was already used with a different request.` }, 422);
        }
        return new Response(JSON.stringify(hit.body), {
          status: hit.status,
          headers: { "content-type": "application/json", "cache-control": "no-store", "idempotent-replayed": "true" },
        });
      }
    }
    const outcome = await exercise.act(action);
    // A server failure is not an answer to keep: the client should be able to retry it for real.
    if (memo && memoKey !== null && outcome.status < 500) remember(memo, memoKey, { fingerprint: bodyText, status: outcome.status, body: outcome.body, at: Date.now() });
    return json(outcome.body, outcome.status);
  } catch (error) {
    if (error instanceof BadRequest) return json({ ok: false, error: error.message }, 400);
    if (error instanceof Forbidden) return json({ ok: false, error: error.message }, 403);
    // An unexpected failure is not the client's doing; its message may name
    // internals (storage paths, upstream hosts), so answer a fixed line.
    console.error("E(O)N request failed:", error instanceof Error ? error.stack ?? error.message : error);
    return json({ ok: false, error: "The exercise backend failed." }, 500);
  }
}
