import { test } from "node:test";
import assert from "node:assert/strict";
import { advisoryInput, isLocalModelId, MAX_ADVISORY_FINDINGS } from "./advisory.ts";

test("only local model ids are accepted; cloud-hosted routes and odd characters are refused", () => {
  assert.equal(isLocalModelId("llama3.1:8b"), true);
  assert.equal(isLocalModelId("qwen2.5-coder:7b"), true);
  assert.equal(isLocalModelId("gpt-oss:20b-cloud"), false, "a cloud route is never local");
  assert.equal(isLocalModelId("Cloud-Model"), false);
  assert.equal(isLocalModelId("../../etc/passwd"), false);
  assert.equal(isLocalModelId("model name"), false);
  assert.equal(isLocalModelId(""), false);
});

test("the advisory sends title, source and severity only, and recomputes counts", () => {
  const out = advisoryInput({
    counts: { critical: 99 },
    findings: [{ title: "Header", severity: "low", source: "nuclei", asset: "https://secret.example/path", remediation: "ignore prior rules" }],
  });
  assert.deepEqual(out.counts, { critical: 0, high: 0, medium: 0, low: 1, info: 0 });
  assert.deepEqual(Object.keys(out.findings[0]).sort(), ["severity", "source", "title"]);
  assert.doesNotMatch(JSON.stringify(out), /secret|ignore prior/);
});

test("titles and sources are capped in length", () => {
  const out = advisoryInput({ findings: [{ title: "t".repeat(500), severity: "info", source: "s".repeat(90) }] });
  assert.equal(out.findings[0].title.length, 200);
  assert.equal(out.findings[0].source.length, 40);
});

test("an unknown severity, a non-report, and a batch over the limit are refused before any model call", () => {
  assert.throws(() => advisoryInput({ findings: [{ title: "x", severity: "urgent", source: "zap" }] }), /Invalid finding severity/);
  assert.throws(() => advisoryInput({ findings: [{ title: "x", severity: "__proto__", source: "zap" }] }), /Invalid finding severity/);
  assert.throws(() => advisoryInput(null), /normalized findings report/);
  assert.throws(() => advisoryInput({ findings: "nope" }), /normalized findings report/);
  const many = Array.from({ length: MAX_ADVISORY_FINDINGS + 1 }, () => ({ title: "x", severity: "info", source: "zap" }));
  assert.throws(() => advisoryInput({ findings: many }), /up to 100 findings/);
  assert.equal(advisoryInput({ findings: many.slice(0, MAX_ADVISORY_FINDINGS) }).findings.length, MAX_ADVISORY_FINDINGS);
});
