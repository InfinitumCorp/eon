import assert from "node:assert/strict";
import { test } from "node:test";
import { reportMarkdown } from "./report-markdown.ts";
import type { Report } from "./types.ts";

function sampleReport(overrides: Partial<Report> = {}): Report {
  return {
    exercise: "QUIETFIELD",
    ticks: 8,
    summary: {
      emittersDetected: "3 of 4",
      classifiedRight: "2 of 3",
      fixesInsideEllipse: "97 of 100",
      medianFixMissM: 12.5,
      linkAvailabilityPct: 94,
      hostileDronesWarned: "1 of 1",
      engagements: { ordered: 1, refused: 1, effective: 1, intercepted: 0 },
      friendlyEngaged: 0,
      spoofDetectedAfterTicks: 2,
    },
    emitters: [
      {
        emitter: "E-ALPHA",
        cls: "voice",
        track: "T-1",
        activeFrom: 1,
        detectedTick: 1,
        latencyTicks: 0,
        classifiedAs: "voice",
        classifiedRight: true,
        affiliation: null,
        fixMissM: 9.1,
        fixErrorM: 14,
        insideEllipse: true,
      },
    ],
    links: [{ unitId: "eon-1", callsign: "ASH 1-1", clear: 6, degraded: 1, jammed: 1, switches: 2 }],
    lessons: ["Hold position when GNSS disagrees with inertial."],
    ...overrides,
  } as Report;
}

test("reportMarkdown: renders the title, the summary table and each section", () => {
  const md = reportMarkdown(sampleReport());
  assert.match(md, /^# After-action report: QUIETFIELD/);
  assert.match(md, /Simulated exercise\. Not for operational use/);
  assert.match(md, /\| Link availability \| 94% \|/);
  assert.match(md, /\| Median fix miss \| 12\.5 m \|/);
  assert.match(md, /\| Spoof detected after \| 2 ticks \|/);
  assert.match(md, /## Emitters/);
  assert.match(md, /\| E-ALPHA \| voice \| T-1 \|/);
  assert.match(md, /## Links/);
  assert.match(md, /\| eon-1 \| ASH 1-1 \| 6 \| 1 \| 1 \| 2 \|/);
  assert.match(md, /- Hold position when GNSS disagrees with inertial\./);
});

test("reportMarkdown: a null measure reads n/a, not null or undefined", () => {
  const r = sampleReport({ summary: { ...sampleReport().summary, medianFixMissM: null, spoofDetectedAfterTicks: null } });
  const md = reportMarkdown(r);
  assert.match(md, /\| Median fix miss \| n\/a \|/);
  assert.match(md, /\| Spoof detected after \| n\/a \|/);
  assert.doesNotMatch(md, /null|undefined/);
});

test("reportMarkdown: pipes and line breaks in a cell cannot break the table", () => {
  const r = sampleReport({
    links: [{ unitId: "eon|1\nx", callsign: "ASH \\ 1-1", clear: 0, degraded: 0, jammed: 0, switches: 0 }],
  });
  const md = reportMarkdown(r);
  assert.match(md, /\| eon\\\|1 x \| ASH \\\\ 1-1 \|/);
  for (const line of md.split("\n").filter((l) => l.startsWith("| eon"))) {
    assert.equal(line.split(/(?<!\\)\|/).length - 1, 7, "six cells plus the outer bars");
  }
});

test("reportMarkdown: an empty emitter list and empty lessons say so", () => {
  const md = reportMarkdown(sampleReport({ emitters: [], lessons: [] }));
  assert.match(md, /No emitters were scored\./);
  assert.match(md, /No lessons recorded\./);
});

test("reportMarkdown: a lesson with a line break stays one list item", () => {
  const md = reportMarkdown(sampleReport({ lessons: ["first\nsecond"] }));
  assert.match(md, /^- first second$/m);
});
