import { readCappedText } from "../lib/eon/body.ts";
import { normalizeReport } from "./normalize.ts";
import { TOOL_CATALOG } from "./registry.ts";

const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

/** Largest report the normalizer accepts. */
const MAX_REPORT_BYTES = 1024 * 1024;

export async function handleAssuranceRequest(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/api/assurance/catalog" && request.method === "GET") {
    return Response.json({ product: "E(O)N™ Assurance™", mode: "report-review", tools: TOOL_CATALOG }, { headers });
  }
  if (path !== "/api/assurance/normalize" || request.method !== "POST") {
    return Response.json({ error: "Not found." }, { status: 404, headers });
  }
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return Response.json({ error: "Use application/json." }, { status: 415, headers });
  }
  // A body that cannot be read at all is treated as no body, so it answers 400 like an empty one.
  const text = await readCappedText(request, MAX_REPORT_BYTES).catch(() => "");
  if (text === null) return Response.json({ error: "Maximum report size is 1 MiB." }, { status: 413, headers });
  if (!text) return Response.json({ error: "Body required." }, { status: 400, headers });
  try {
    const body = JSON.parse(text);
    return Response.json(normalizeReport(body.source, body.report), { headers });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Invalid report." }, { status: 400, headers });
  }
}
