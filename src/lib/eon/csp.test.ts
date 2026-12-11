import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import worker from "../../worker.ts";
import { pageContentSecurityPolicy } from "./csp.ts";
import { CONSOLE_HTML } from "../../console.ts";
import { WRIST_HTML } from "../../wrist.ts";
import { ASSURANCE_HTML } from "../../assurance/page.ts";

const sha = (body: string) => `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`;

test("page CSP allows exactly the hashes of the page's own inline scripts, never unsafe-inline for scripts", async () => {
  const html = "<!doctype html><html><script>console.log(1)</script><script>var x=2;</script></html>";
  const csp = await pageContentSecurityPolicy(html);
  const scriptSrc = csp.split("; ").find((d) => d.startsWith("script-src "))!;
  assert.equal(scriptSrc, `script-src ${sha("console.log(1)")} ${sha("var x=2;")}`);
  assert.doesNotMatch(scriptSrc, /unsafe-inline|unsafe-eval|https?:/);
  assert.match(csp, /frame-ancestors 'none'/);
});

test("a page with no script gets script-src 'none'", async () => {
  const csp = await pageContentSecurityPolicy("<!doctype html><p>hi</p>");
  assert.match(csp, /script-src 'none'/);
});

test("a script tag with attributes or a src is refused, so it cannot silently fail to run", async () => {
  await assert.rejects(pageContentSecurityPolicy('<script src="https://evil.example/x.js"></script>'), /not a plain inline/);
  await assert.rejects(pageContentSecurityPolicy('<script type="module">1</script>'), /not a plain inline/);
});

test("each real page's CSP hashes its script body exactly as served", async () => {
  for (const [path, html] of [["/", CONSOLE_HTML], ["/wrist", WRIST_HTML], ["/assurance", ASSURANCE_HTML]] as const) {
    const res = await worker.fetch(new Request(`http://x${path}`), {});
    const csp = res.headers.get("content-security-policy") ?? "";
    const scriptSrc = csp.split("; ").find((d) => d.startsWith("script-src "))!;
    assert.doesNotMatch(scriptSrc, /unsafe-inline/, `${path} script-src`);
    const bodies = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.ok(bodies.length >= 1, `${path} has an inline script`);
    for (const body of bodies) assert.ok(scriptSrc.includes(sha(body)), `${path} allows its script by hash`);
    assert.match(csp, /style-src 'unsafe-inline'/, `${path} keeps style-src for run-time style attributes`);
  }
});
