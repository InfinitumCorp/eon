import { readCappedText } from "../lib/eon/body.ts";
import { normalizeReport } from "./normalize.ts";
import { TOOL_CATALOG } from "./registry.ts";

const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

/** Largest report the normalizer accepts. */
const MAX_REPORT_BYTES = 1024 * 1024;

export async function handleAssuranceRequest(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  // Each route takes one method. The wrong method on a known route is a 405 naming the one it takes; an unknown route is a 404.
  const routes: Record<string, "GET" | "POST"> = { "/api/assurance/catalog": "GET", "/api/assurance/normalize": "POST" };
  const allowed = routes[path];
  if (!allowed) return Response.json({ error: "Not found." }, { status: 404, headers });
  // HEAD on the GET route answers its status with no body, as a probe expects.
  const isHead = request.method === "HEAD" && allowed === "GET";
  if (request.method !== allowed && !isHead) {
    return Response.json({ error: "Method not allowed." }, { status: 405, headers: { ...headers, allow: allowed } });
  }
  if (path === "/api/assurance/catalog") {
    const body = { product: "E(O)N™ Assurance™", mode: "report-review", tools: TOOL_CATALOG };
    return isHead ? new Response(null, { headers }) : Response.json(body, { headers });
  }
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return Response.json({ error: "Use application/json." }, { status: 415, headers });
  }
  // A body that cannot be read at all is treated as no body, so it answers 400 like an empty one.
  const text = await readCappedText(request, MAX_REPORT_BYTES).catch(() => "");
  if (text === null) return Response.json({ error: "Maximum report size is 1 MiB." }, { status: 413, headers });
  if (!text) return Response.json({ error: "Body required." }, { status: 400, headers });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400, headers });
  }
  // A JSON null, array or number is not a { source, report } envelope; say so rather than leak a property-access error.
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "Body must be a JSON object with source and report." }, { status: 400, headers });
  }
  try {
    const envelope = body as { source?: unknown; report?: unknown };
    const source = typeof envelope.source === "string" ? envelope.source : "";
    return Response.json(normalizeReport(source, envelope.report), { headers });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Invalid report." }, { status: 400, headers });
  }
}
