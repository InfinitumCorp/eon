import type { Report } from "./types.ts";

/** Escapes a value for a Markdown table cell: pipes and line breaks would break the row. */
function cell(value: unknown): string {
  if (value === null || value === undefined) return "n/a";
  return String(value).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

function num(value: number | null, suffix = ""): string {
  return value === null ? "n/a" : `${value}${suffix}`;
}

/**
 * Renders the after-action report as a Markdown document for exercise control.
 * It only reads the report it is given: no positions, no ledger text and no
 * data beyond what GET /api/eon/report already returns to the team lead.
 */
export function reportMarkdown(report: Report): string {
  const s = report.summary;
  const lines: string[] = [];
  lines.push(`# After-action report: ${report.exercise}`, "");
  lines.push("Simulated exercise. Not for operational use. All emitters are synthetic placeholders.", "");
  lines.push(`Ticks run: ${report.ticks}`, "");
  lines.push("## Summary", "");
  lines.push("| Measure | Result |", "| --- | --- |");
  lines.push(`| Emitters detected | ${cell(s.emittersDetected)} |`);
  lines.push(`| Classified correctly | ${cell(s.classifiedRight)} |`);
  lines.push(`| Fixes inside the stated ellipse | ${cell(s.fixesInsideEllipse)} |`);
  lines.push(`| Median fix miss | ${num(s.medianFixMissM, " m")} |`);
  lines.push(`| Link availability | ${s.linkAvailabilityPct}% |`);
  lines.push(`| Hostile drones warned | ${cell(s.hostileDronesWarned)} |`);
  lines.push(`| Engagements ordered | ${s.engagements.ordered} |`);
  lines.push(`| Engagements refused | ${s.engagements.refused} |`);
  lines.push(`| Engagements effective | ${s.engagements.effective} |`);
  lines.push(`| Engagements intercepted | ${s.engagements.intercepted} |`);
  lines.push(`| Friendly units engaged | ${s.friendlyEngaged} |`);
  lines.push(`| Spoof detected after | ${num(s.spoofDetectedAfterTicks, " ticks")} |`);
  lines.push("");

  lines.push("## Emitters", "");
  if (report.emitters.length === 0) {
    lines.push("No emitters were scored.", "");
  } else {
    lines.push("| Emitter | Class | Track | Active from | Detected at | Latency (ticks) | Classified as | Right | Fix miss (m) | Fix error (m) | Inside ellipse |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const e of report.emitters) {
      lines.push(
        `| ${cell(e.emitter)} | ${cell(e.cls)} | ${cell(e.track)} | ${cell(e.activeFrom)} | ${cell(e.detectedTick)} | ${cell(e.latencyTicks)} | ${cell(e.classifiedAs)} | ${e.classifiedRight ? "yes" : "no"} | ${cell(e.fixMissM)} | ${cell(e.fixErrorM)} | ${e.insideEllipse === null ? "n/a" : e.insideEllipse ? "yes" : "no"} |`,
      );
    }
    lines.push("");
  }

  lines.push("## Links", "");
  lines.push("| Unit | Callsign | Clear | Degraded | Jammed | Switches |", "| --- | --- | --- | --- | --- | --- |");
  for (const l of report.links) {
    lines.push(`| ${cell(l.unitId)} | ${cell(l.callsign)} | ${l.clear} | ${l.degraded} | ${l.jammed} | ${l.switches} |`);
  }
  lines.push("");

  lines.push("## Lessons", "");
  if (report.lessons.length === 0) lines.push("No lessons recorded.");
  for (const lesson of report.lessons) lines.push(`- ${lesson.replace(/[\r\n]+/g, " ")}`);
  lines.push("");
  return lines.join("\n");
}
