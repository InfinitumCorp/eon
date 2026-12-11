import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../../worker.ts";
import { type AccessJwk, resetAccessCache, verifyAccessJwt } from "./access.ts";

const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-eon";
const cfg = { teamDomain: TEAM, aud: AUD };

const enc = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

async function keypair(kid: string) {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid } as AccessJwk;
  return { kid, privateKey: pair.privateKey, jwk };
}

const signer = await keypair("k1");
const stranger = await keypair("k1");

async function token(claims: Record<string, unknown>, key = signer) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${enc({ alg: "RS256", kid: key.kid, typ: "JWT" })}.${enc({ iss: `https://${TEAM}`, aud: [AUD], exp: now + 600, iat: now, nbf: now, ...claims })}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString("base64url")}`;
}

function certs(keys: AccessJwk[]) {
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    calls.push(url);
    return { keys };
  };
  return { fetcher, calls };
}

test("Access tokens: a good one names the person; forged, expired or misaddressed ones are refused", async () => {
  resetAccessCache();
  const { fetcher, calls } = certs([signer.jwk]);
  const ok = await verifyAccessJwt(await token({ email: "lead@example.com" }), cfg, fetcher);
  assert.deepEqual(ok, { ok: true, email: "lead@example.com" });
  assert.deepEqual(calls, [`https://${TEAM}/cdn-cgi/access/certs`]);

  const refuse = async (t: string, pattern: RegExp) => {
    const r = await verifyAccessJwt(t, cfg, fetcher);
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, pattern);
  };
  await refuse(await token({ email: "x@example.com" }, stranger), /signature/);
  await refuse(await token({ email: "x@example.com", aud: ["other-app"] }), /another application/);
  await refuse(await token({ email: "x@example.com", iss: "https://evil.cloudflareaccess.com" }), /issuer/);
  await refuse(await token({ email: "x@example.com", exp: Math.floor(Date.now() / 1000) - 5 }), /expired/);
  await refuse(await token({}), /names no one/);
  await refuse("not.a.jwt", /Malformed/);
  const [h, p] = (await token({ email: "x@example.com" })).split(".");
  await refuse(`${h}.${enc({ iss: `https://${TEAM}`, aud: [AUD], exp: 9e9, email: "admin@example.com" })}.${(await token({})).split(".")[2]}`, /signature/);
  assert.ok(h && p);
  assert.equal(calls.length, 1, "keys are cached");

  const svc = await verifyAccessJwt(await token({ common_name: "ci-bot" }), cfg, fetcher);
  assert.deepEqual(svc, { ok: true, email: "service:ci-bot" });
});

test("Access tokens: an unknown key id triggers one refetch, for key rotation", async () => {
  resetAccessCache();
  const rotated = await keypair("k2");
  let keys: AccessJwk[] = [signer.jwk];
  let fetches = 0;
  const fetcher = async () => {
    fetches += 1;
    return { keys };
  };
  assert.equal((await verifyAccessJwt(await token({ email: "a@example.com" }), cfg, fetcher)).ok, true);
  keys = [signer.jwk, rotated.jwk];
  assert.equal((await verifyAccessJwt(await token({ email: "a@example.com" }, rotated), cfg, fetcher)).ok, true);
  assert.equal(fetches, 2);
});

test("the default certs fetch is bounded and forbids redirects", async () => {
  // The fetcher under test lives in the module; drive it through a token whose
  // key id is unknown so the forced refetch goes through the real default.
  resetAccessCache();
  const calls: { url: string; init?: RequestInit }[] = [];
  const original = globalThis.fetch;
  (globalThis as { fetch: typeof fetch }).fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ keys: [] }), { status: 200 });
  };
  try {
    const r = await verifyAccessJwt(await token({ email: "x@example.com" }), cfg);
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /Unknown Access signing key/);
  } finally {
    (globalThis as { fetch: typeof fetch }).fetch = original;
    resetAccessCache();
  }
  assert.equal(calls.length >= 1, true);
  for (const call of calls) {
    assert.equal(call.url, `https://${TEAM}/cdn-cgi/access/certs`);
    assert.ok(call.init?.signal instanceof AbortSignal, "the request carries a timeout signal");
    assert.equal(call.init?.redirect, "error");
  }
});

test("Access tokens: a token with a blank email or common name names no one", async () => {
  const blank = await verifyAccessJwt(await token({ email: "   " }), cfg, certs([signer.jwk]).fetcher);
  assert.deepEqual(blank, { ok: false, error: "Access token names no one." });
  const none = await verifyAccessJwt(await token({ common_name: "" }), cfg, certs([signer.jwk]).fetcher);
  assert.equal(none.ok, false);
});
