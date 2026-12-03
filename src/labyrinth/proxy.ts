import { readCappedText } from "../lib/eon/body.ts";
import { secureLabyrinthEndpoint } from "./client.ts";

/** Largest command the relay forwards. */
export const LABYRINTH_MAX_BODY_BYTES = 2 * 1024 * 1024;

/** The commands the thin client sends. The relay refuses any other action before the upstream sees it. */
export const LABYRINTH_ACTIONS: ReadonlySet<string> = new Set(["list", "create", "save", "load", "history", "diff", "provision", "token", "consent"]);

/** Thin Worker/browser-compatible relay. Access JWTs/product tokens are NOT CID identities. */
export async function proxyLabyrinthRequest(request: Request, endpoint: string | undefined, product: string, fetcher: typeof fetch = fetch): Promise<Response> {
  const fail = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
  if (!endpoint) return fail(503, "Labyrinth is not configured");
  if (request.method !== "POST") return fail(405, "POST required");
  const token = request.headers.get("authorization");
  if (!token || !/^Bearer [^\s]{1,512}$/.test(token)) return fail(401, "A Cumulus ID session bearer token is required");
  if (!request.headers.get("content-type")?.startsWith("application/json") || request.headers.get("x-labyrinth") !== "1") return fail(403, "Labyrinth JSON request header required");
  let url: string;
  try {
    url = secureLabyrinthEndpoint(endpoint);
  } catch {
    return fail(503, "Invalid Labyrinth service configuration");
  }
  let text: string | null;
  try {
    text = await readCappedText(request, LABYRINTH_MAX_BODY_BYTES);
  } catch {
    return fail(400, "Request body could not be read");
  }
  if (text === null) return fail(413, "Request too large");
  // A body that is not a JSON object is the client's fault (400), not the upstream's (502).
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail(400, "Invalid command");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail(400, "Invalid command");
  // Defence in depth: only the commands the client sends are forwarded, so a made-up action never reaches the central service.
  const action = (parsed as { action?: unknown }).action;
  if (typeof action !== "string" || !LABYRINTH_ACTIONS.has(action)) return fail(400, "Unknown Labyrinth command");
  try {
    const upstream = await fetcher(url, {
      method: "POST",
      headers: { authorization: token, "content-type": "application/json", "x-labyrinth": "1" },
      body: JSON.stringify({ ...(parsed as Record<string, unknown>), product }),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    return new Response(upstream.body, { status: upstream.status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  } catch {
    return fail(502, "Labyrinth service unavailable");
  }
}
