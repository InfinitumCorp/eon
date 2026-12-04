import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeReport } from "./normalize.ts";
import { handleAssuranceRequest } from "./http.ts";
import worker from "../worker.ts";
import plugin from "../../integrations/openclaw/index.ts";
const row = { "template-id": "lab-header", info: { name: "Header missing", severity: "low" }, "matched-at": "https://user:password@lab.example/private?token=secret", request: "SECRET", response: "SECRET" };
test("Nuclei deduplicates and omits raw traffic, credentials, URL paths and query", () => {
  const out = normalizeReport("nuclei", [row, row]);
  assert.equal(out.findings.length, 1); assert.equal(out.counts.low, 1);
  assert.equal(out.findings[0].asset, "https://lab.example");
  assert.doesNotMatch(JSON.stringify(out), /password|token=|SECRET|\/private/);
});
test("ZAP maps severity and retains review evidence", () => {
  const out = normalizeReport("zap", { site: [{ "@name": "https://lab.example", alerts: [{ pluginid: "1", alert: "Header", riskcode: "3", solution: "Set header" }] }] });
  assert.equal(out.findings[0].severity, "high"); assert.equal(out.findings[0].remediation, "Set header");
});
test("malformed and oversized finding arrays fail closed", () => {
  assert.throws(() => normalizeReport("nuclei", [{}]));
  assert.throws(() => normalizeReport("zap", { site: [{}] }));
  assert.throws(() => normalizeReport("shell", []));
  assert.throws(() => normalizeReport("nuclei", Array(2001).fill(row)), /2,000/);
});
test("HTTP enforces method, content type and streamed size", async () => {
  const url = "https://eon.test/api/assurance/normalize";
  const get = await handleAssuranceRequest(new Request(url));
  assert.equal(get.status, 405, "normalize takes POST only");
  assert.equal(get.headers.get("allow"), "POST");
  assert.equal((await handleAssuranceRequest(new Request(url, { method: "POST", body: "{}" }))).status, 415);
  const large = new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(1048577) });
  assert.equal((await handleAssuranceRequest(large)).status, 413);
});
/** A Cloudflare deployment has the Durable Object binding; local runs do not. */
const cloudflare = { EXERCISE: { idFromName: () => null, get: () => ({ fetch: async () => new Response("unused") }) } };
const realm = { CUMULUS_ID_ISSUER: "https://id.cumuluscloud.app/realms/cumulus", CUMULUS_ID_AUDIENCE: "eon-test-client" };

test("the Assurance API is behind Cumulus ID: a Cloudflare deployment with no realm refuses, and a request with no token is a 401", async () => {
  for (const path of ["/api/assurance/catalog", "/api/assurance/normalize"]) {
    const unconfigured = await worker.fetch(new Request("https://eon.test" + path, { method: "POST", headers: { "content-type": "application/json" }, body: "[]" }), cloudflare);
    assert.equal(unconfigured.status, 503, `${path} fails closed without a realm`);
    const anonymous = await worker.fetch(new Request("https://eon.test" + path, { method: "POST", headers: { "content-type": "application/json" }, body: "[]" }), { ...cloudflare, ...realm });
    assert.equal(anonymous.status, 401, `${path} needs a Cumulus ID token`);
  }
});

test("the Assurance page shell stays public even on a Cloudflare deployment with no sign-in configured", async () => {
  assert.equal((await worker.fetch(new Request("https://eon.test/assurance"), cloudflare)).status, 200);
});
test("worker routes serve page/catalog and normalize reports without persistence", async () => {
  assert.equal((await worker.fetch(new Request("https://eon.test/assurance"))).status, 200);
  const catalog = await (await worker.fetch(new Request("https://eon.test/api/assurance/catalog"))).json() as { tools: unknown[] };
  assert.equal(catalog.tools.length, 10);
  const result = await worker.fetch(new Request("https://eon.test/api/assurance/normalize", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "nuclei", report: [row] }) }));
  assert.equal(result.status, 200); assert.equal(result.headers.get("cache-control"), "no-store");
});
test("normalize answers 400 with a clear message for a body that is not a { source, report } object", async () => {
  const post = (body: string) => worker.fetch(new Request("https://eon.test/api/assurance/normalize", { method: "POST", headers: { "content-type": "application/json" }, body }));
  for (const body of ["null", "[]", "42", "\"text\"", "{"]) {
    const r = await post(body);
    assert.equal(r.status, 400, body);
    assert.doesNotMatch(String((await r.json() as { error: string }).error), /Cannot read|reading /, body);
  }
});
test("Assurance routes answer the wrong method with 405 and an Allow header; unknown routes stay 404", async () => {
  const catalogPost = await handleAssuranceRequest(new Request("https://eon.test/api/assurance/catalog", { method: "POST", body: "{}" }));
  assert.equal(catalogPost.status, 405);
  assert.equal(catalogPost.headers.get("allow"), "GET");
  assert.equal((await handleAssuranceRequest(new Request("https://eon.test/api/assurance/nope"))).status, 404);
});
test("OpenClaw™ plugin registers only two report-review tools", async () => {
  const tools: any[] = [];
  plugin.register({ registerTool(tool) { tools.push(tool); } });
  assert.deepEqual(tools.map(t => t.name), ["eon_assurance_catalog", "eon_assurance_normalize"]);
  const result = await tools[1].execute("test", { source: "nuclei", reportJson: JSON.stringify([row]) });
  assert.equal(JSON.parse(result.content[0].text).findings.length, 1);
  await assert.rejects(tools[1].execute("test", { source: "nuclei", reportJson: "x".repeat(1048577) }));
});

test("HEAD on the Assurance catalog answers 200 with no body; HEAD on normalize is still a 405", async () => {
  const head = await handleAssuranceRequest(new Request("https://eon.test/api/assurance/catalog", { method: "HEAD" }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  const normalize = await handleAssuranceRequest(new Request("https://eon.test/api/assurance/normalize", { method: "HEAD" }));
  assert.equal(normalize.status, 405);
  assert.equal(normalize.headers.get("allow"), "POST");
});
