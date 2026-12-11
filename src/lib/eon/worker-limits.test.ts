import assert from "node:assert/strict";
import { test } from "node:test";
import worker, { resetTeamLeadCache } from "../../worker.ts";
import { type CumulusJwk, resetCumulusIdCache } from "./cumulus-id.ts";

const ISSUER = "https://id.cumuluscloud.app/realms/cumulus";
const AUD = "eon-mil";
const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

async function realm(kid: string) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid, alg: "ES256", use: "sig" } as CumulusJwk;
  return { kid, privateKey: pair.privateKey, jwk };
}

const signer = await realm("cid-limits");

async function token(sub: string) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${enc({ alg: "ES256", kid: signer.kid, typ: "JWT" })}.${enc({ iss: ISSUER, aud: [AUD], typ: "Bearer", sub, exp: now + 300, iat: now, email: `${sub}@example.com`, email_verified: true })}`;
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer.privateKey, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString("base64url")}`;
}

const env = { CUMULUS_ID_ISSUER: ISSUER, CUMULUS_ID_AUDIENCE: AUD, CUMULUS_ID_KEYS: async () => ({ keys: [signer.jwk] }) };

function reset() {
  resetCumulusIdCache();
  resetTeamLeadCache();
}

function from(address: string, path: string, init: RequestInit = {}, headers: Record<string, string> = {}) {
  return new Request(`http://x${path}`, { ...init, headers: { "cf-connecting-ip": address, ...headers } });
}

test("API requests are capped per client address before any sign-in is checked", async () => {
  reset();
  const statuses: number[] = [];
  for (let i = 0; i < 601; i += 1) {
    statuses.push((await worker.fetch(from("198.51.100.7", "/api/eon/health"), env)).status);
  }
  assert.equal(statuses.slice(0, 600).every((s) => s === 401), true, "the first 600 reach the sign-in check");
  const last = await worker.fetch(from("198.51.100.7", "/api/eon/health"), env);
  assert.equal(last.status, 429);
  assert.match(last.headers.get("retry-after") ?? "", /^\d+$/);
  assert.equal((await last.json()).ok, false);
  const other = await worker.fetch(from("198.51.100.8", "/api/eon/health"), env);
  assert.equal(other.status, 401, "another address has its own count");
});

test("a signed-in person has a read limit and a separate, lower write limit", async () => {
  reset();
  const auth = { authorization: `Bearer ${await token("reader")}` };
  let refused = 0;
  for (let i = 0; i < 241; i += 1) {
    const r = await worker.fetch(from("198.51.100.20", "/api/eon/me", {}, auth), env);
    if (r.status === 429) refused += 1;
    else assert.equal(r.status, 200);
  }
  assert.equal(refused, 1, "the 241st read in the window is refused");

  const writer = { authorization: `Bearer ${await token("writer")}`, "content-type": "application/json" };
  const bad = { method: "POST", body: "{}" };
  for (let i = 0; i < 60; i += 1) {
    const r = await worker.fetch(from("198.51.100.21", "/api/eon/sweep", bad, writer), env);
    assert.equal(r.status, 400, "a POST with no role is refused by the handler, not the limit");
  }
  const capped = await worker.fetch(from("198.51.100.21", "/api/eon/sweep", bad, writer), env);
  assert.equal(capped.status, 429);
});

test("API answers carry nosniff and same-origin headers; the page keeps its own CSP", async () => {
  reset();
  const auth = { authorization: `Bearer ${await token("headers")}` };
  const api = await worker.fetch(from("198.51.100.30", "/api/eon/me", {}, auth), env);
  assert.equal(api.headers.get("x-content-type-options"), "nosniff");
  assert.equal(api.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(api.headers.get("referrer-policy"), "no-referrer");
  assert.equal(api.headers.get("cache-control"), "no-store", "the route's own header is kept");
  assert.equal(api.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
  assert.equal(api.headers.get("x-frame-options"), "DENY");

  const page = await worker.fetch(from("198.51.100.30", "/"), env);
  assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
});

test("the page shells are not counted against the API limit", async () => {
  reset();
  for (let i = 0; i < 650; i += 1) {
    assert.equal((await worker.fetch(from("198.51.100.40", "/"), env)).status, 200);
  }
});
