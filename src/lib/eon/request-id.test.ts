import assert from "node:assert/strict";
import { test } from "node:test";
import worker, { requestIdOf, resetTeamLeadCache } from "../../worker.ts";
import { type CumulusJwk, resetCumulusIdCache } from "./cumulus-id.ts";

const ISSUER = "https://id.cumuluscloud.app/realms/cumulus";
const AUD = "eon-mil";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test("every answer carries an x-request-id; a well-formed client id is echoed back", async () => {
  resetTeamLeadCache();
  const r = await worker.fetch(new Request("http://x/api/eon/health", { headers: { "x-request-id": "trace-2026.12.04-01" } }), {});
  assert.equal(r.headers.get("x-request-id"), "trace-2026.12.04-01");
  const page = await worker.fetch(new Request("http://x/"), {});
  assert.match(page.headers.get("x-request-id") ?? "", UUID);
});

test("a malformed client id is replaced, so a caller cannot put text into the log", () => {
  for (const bad of ["short", "has space here", "x".repeat(65), "<script>alert(1)</script>", "a/b/c/d/e/f/g/h"]) {
    const id = requestIdOf(new Request("http://x/", { headers: { "x-request-id": bad } }));
    assert.match(id, UUID, `${bad} must not be echoed`);
  }
  assert.match(requestIdOf(new Request("http://x/")), UUID);
});

test("an unexpected failure answers a fixed 500 with the request id and no internal detail", async () => {
  resetCumulusIdCache();
  resetTeamLeadCache();
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "rid", alg: "ES256", use: "sig" } as CumulusJwk;
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = `${enc({ alg: "ES256", kid: "rid", typ: "JWT" })}.${enc({ iss: ISSUER, aud: [AUD], typ: "Bearer", sub: "u1", exp: now + 300, iat: now, email: "u1@example.com", email_verified: true })}`;
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(head));
  const token = `${head}.${Buffer.from(sig).toString("base64url")}`;
  const env = {
    CUMULUS_ID_ISSUER: ISSUER,
    CUMULUS_ID_AUDIENCE: AUD,
    CUMULUS_ID_KEYS: async () => ({ keys: [jwk] }),
    // A binding whose stub throws: the Worker must not pass the internal message to the client.
    EXERCISE: { idFromName: () => "x", get: () => ({ fetch: async () => { throw new Error("internal: secret-storage-path /var/lib/do"); } }) },
  };
  const r = await worker.fetch(new Request("http://x/api/eon/health", { headers: { authorization: `Bearer ${token}` } }), env);
  assert.equal(r.status, 500);
  assert.match(r.headers.get("x-request-id") ?? "", UUID);
  const body = await r.text();
  assert.equal(JSON.parse(body).error, "The exercise backend failed.");
  assert.ok(!body.includes("secret-storage-path"), "internal detail must not reach the client");
});

test("the browser's favicon request answers 204, not a 404 in the console", async () => {
  const r = await worker.fetch(new Request("http://x/favicon.ico"), {});
  assert.equal(r.status, 204);
  assert.equal(await r.text(), "");
});
