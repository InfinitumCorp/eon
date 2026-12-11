/**
 * Input checks for the local Ollama™ advisory (scripts/assurance-ai.ts). Pure
 * and side-effect free, so the guards that stop a hosted model or an oversized
 * report can be tested without a network or a file.
 */

export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;

/** Largest report and largest batch the advisory accepts. Both are enforced before any network call. */
export const MAX_REPORT_BYTES = 1048576;
export const MAX_ADVISORY_FINDINGS = 100;

/** A local model id: letters, digits and . _ : / - only, and never a cloud-hosted route. */
export function isLocalModelId(model: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(model) && !/cloud/i.test(model);
}

export interface AdvisoryInput {
  counts: Record<(typeof SEVERITIES)[number], number>;
  findings: Array<{ title: string; severity: (typeof SEVERITIES)[number]; source: string }>;
}

/**
 * The part of a normalized report that is sent to the model: title, source and severity only.
 * Counts are recomputed here; any counts or instructions inside the report are not trusted.
 */
export function advisoryInput(report: unknown): AdvisoryInput {
  if (!report || typeof report !== "object" || !Array.isArray((report as { findings?: unknown }).findings)) {
    throw new Error("Expected a normalized findings report.");
  }
  const rows = (report as { findings: unknown[] }).findings;
  if (rows.length > 2000) throw new Error("Expected a normalized findings report.");
  const counts: AdvisoryInput["counts"] = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  const findings = rows.map((item) => {
    const f = item as Record<string, unknown>;
    if (!f || typeof f !== "object" || typeof f.severity !== "string" || !(SEVERITIES as readonly string[]).includes(f.severity)) {
      throw new Error("Invalid finding severity.");
    }
    const severity = f.severity as (typeof SEVERITIES)[number];
    counts[severity]++;
    return { title: String(f.title ?? "").slice(0, 200), severity, source: String(f.source ?? "").slice(0, 40) };
  });
  if (findings.length > MAX_ADVISORY_FINDINGS) throw new Error("AI review accepts up to 100 findings at a time. Split this report before continuing.");
  return { counts, findings };
}
