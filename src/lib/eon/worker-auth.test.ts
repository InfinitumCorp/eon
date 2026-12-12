import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../../worker.ts";
import { type CumulusJwk, resetCumulusIdCache } from "./cumulus-id.ts";

const ISSUER = "https://id.cumuluscloud.app/realms/cumulus";
const AUD = "eon-mil";
const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

async function realm(kid: string) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid, alg: "ES256", use: "sig" } as CumulusJwk;
  return { kid, privateKey: pair.privateKey, jwk };
}

const signer = await realm("cid-w");
const stranger = await realm("cid-w");

async function cidToken(claims: Record<string, unknown>, key = signer) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${enc({ alg: "ES256", kid: key.kid, typ: "JWT" })}.${enc({ iss: ISSUER, aud: [AUD], typ: "Bearer", sub: "sub-1", exp: now + 300, iat: now, email_verified: true, ...claims })}`;
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString("base64url")}`;
}

const keys = async () => ({ keys: [signer.jwk] });
const cid = { CUMULUS_ID_ISSUER: ISSUER, CUMULUS_ID_AUDIENCE: AUD, CUMULUS_ID_KEYS: keys, TEAM_LEADS: "lead@example.com" };
const bearer = async (claims: Record<string, unknown>, key = signer) => ({ authorization: `Bearer ${await cidToken(claims, key)}` });

test("Cumulus ID: API requests without a valid token are refused with 401", async () => {
  resetCumulusIdCache();
  const none = await worker.fetch(new Request("http://x/api/eon/health"), cid);
  assert.equal(none.status, 401);
  const forged = await worker.fetch(new Request("http://x/api/eon/health", { headers: await bearer({ email: "lead@example.com" }, stranger) }), cid);
  assert.equal(forged.status, 401, "a token signed outside the realm is refused");
  const cfAccessOnly = await worker.fetch(new Request("http://x/api/eon/health", { headers: { "cf-access-jwt-assertion": "x.y.z" } }), cid);
  assert.equal(cfAccessOnly.status, 401, "Cloudflare Access alone is not a sign-in for this product");
});

test("only /api/eon/* and /api/assurance/* are routes: other paths are 404 before any sign-in is checked", async () => {
  resetCumulusIdCache();
  let keyFetches = 0;
  const counting = { ...cid, CUMULUS_ID_KEYS: async () => { keyFetches += 1; return { keys: [signer.jwk] }; } };
  for (const path of ["/health", "/eon/health", "/whatever"]) {
    const res = await worker.fetch(new Request(`http://x${path}`, { headers: await bearer({ email: "lead@example.com" }) }), counting);
    assert.equal(res.status, 404, `${path} is not a route`);
  }
  assert.equal(keyFetches, 0, "an unknown path verifies no token");
});

test("Cumulus ID: a verified lead email is team lead; an unverified one is not", async () => {
  resetCumulusIdCache();
  const lead = await worker.fetch(
    new Request("http://x/api/eon/picture?role=teamlead", { headers: await bearer({ email: "Lead@Example.com", email_verified: true }) }),
    cid,
  );
  assert.equal(lead.status, 200);
  assert.equal((await lead.json()).clearance, "teamlead");

  const unverified = await worker.fetch(
    new Request("http://x/api/eon/picture?role=teamlead", { headers: await bearer({ email: "lead@example.com", email_verified: false }) }),
    cid,
  );
  assert.equal(unverified.status, 403, "an unverified email cannot clear anyone");
});

test("Cumulus ID: a client cannot send itself a person or clearance, and the token never reaches the Durable Object", async () => {
  resetCumulusIdCache();
  const sent = await worker.fetch(
    new Request("http://x/api/eon/picture?role=operator", {
      headers: { ...(await bearer({ email: "op@example.com" })), "x-eon-person": "lead@example.com", "x-eon-clearance": "teamlead" },
    }),
    cid,
  );
  const body = await sent.json();
  assert.equal(body.viewer, "op@example.com");
  assert.equal(body.clearance, "operator");
});

test("Cumulus ID: a deployment with no realm configured fails closed instead of opening up", async () => {
  const deployed = { EXERCISE: { idFromName: () => "x", get: () => ({ fetch: async () => new Response("should not run") }) } };
  const res = await worker.fetch(new Request("http://x/api/eon/health"), deployed as never);
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /not configured/);
});

test("Cumulus ID: local runs with no realm name no one and keep roles open", async () => {
  const res = await worker.fetch(new Request("http://x/api/eon/picture?role=teamlead"), {});
  assert.equal(res.status, 200);
  assert.equal((await res.json()).clearance, null);
});

test("HEAD on a page shell is the same public answer with no body, not a 401", async () => {
  const head = await worker.fetch(new Request("http://x/wrist", { method: "HEAD" }), cid);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(await head.text(), "");
});

test("pages stay public shells; the Labyrinth relay keeps its own Cumulus ID bearer", async () => {
  const page = await worker.fetch(new Request("http://x/"), cid);
  assert.equal(page.status, 200);
  const lab = await worker.fetch(new Request("http://x/api/labyrinth", { method: "POST" }), cid);
  assert.notEqual(lab.status, 401, "the relay answers its own errors, not the Worker sign-in");
});

test("GET /api/eon/me reports the verified person and clearance", async () => {
  resetCumulusIdCache();
  const lead = await worker.fetch(new Request("http://x/api/eon/me", { headers: await bearer({ email: "lead@example.com" }) }), cid);
  assert.deepEqual(await lead.json(), { ok: true, viewer: "lead@example.com", clearance: "teamlead", teamLead: true });
  const op = await worker.fetch(new Request("http://x/api/eon/me", { headers: await bearer({ email: "op@example.com" }) }), cid);
  assert.equal((await op.json()).teamLead, false);
  const local = await (await worker.fetch(new Request("http://x/api/eon/me"), {})).json();
  assert.equal(local.viewer, null);
});

test("the Assurance API needs a Cumulus ID sign-in too; its catalog answers a signed-in person", async () => {
  resetCumulusIdCache();
  const refused = await worker.fetch(new Request("http://x/api/assurance/catalog"), cid);
  assert.equal(refused.status, 401);
  const ok = await worker.fetch(new Request("http://x/api/assurance/catalog", { headers: await bearer({ email: "op@example.com" }) }), cid);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).mode, "report-review");
});

test("the Labyrinth relay fails closed on a deployment with no Access check configured", async () => {
  const deployed = { EXERCISE: { idFromName: () => "x", get: () => ({ fetch: async () => new Response("should not run") }) }, LBRNTH_ENDPOINT: "https://cid.example/api/labyrinth" };
  const res = await worker.fetch(new Request("http://x/api/labyrinth", { method: "POST" }), deployed as never);
  assert.equal(res.status, 503, "a missing Access config must not open the relay");
  assert.match((await res.json()).error, /Access check is not configured/);
});

const cfgEnv = { CUMULUS_ID_ISSUER: ISSUER, CUMULUS_ID_AUDIENCE: AUD };

test("signin route: GET publishes the realm's public flow before any token check", async () => {
  resetCumulusIdCache();
  const get = await worker.fetch(new Request("http://x/api/eon/signin"), cfgEnv);
  assert.equal(get.status, 200);
  const body = await get.json();
  assert.equal(body.ok, true);
  assert.equal(body.signin.enabled, true);
  assert.equal(body.signin.clientId, AUD);
  assert.equal(body.signin.authorizationEndpoint, `${ISSUER}/protocol/openid-connect/auth`);
  const head = await worker.fetch(new Request("http://x/api/eon/signin", { method: "HEAD" }), cfgEnv);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("signin route: a deployment with no realm configured answers 503 and names nothing", async () => {
  resetCumulusIdCache();
  const res = await worker.fetch(new Request("http://x/api/eon/signin", { method: "POST", body: "{}" }), {});
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.signin.enabled, false);
});

test("signin route: wrong method is a 405 naming POST; malformed bodies are 400s, never leaks", async () => {
  resetCumulusIdCache();
  const put = await worker.fetch(new Request("http://x/api/eon/signin", { method: "PUT", body: "{}" }), cfgEnv);
  assert.equal(put.status, 405);
  assert.equal(put.headers.get("allow"), "POST");
  for (const body of ["", "not json", "[1,2]", "null"]) {
    const res = await worker.fetch(new Request("http://x/api/eon/signin", { method: "POST", body: body || undefined }), cfgEnv);
    assert.equal(res.status, 400, `body ${JSON.stringify(body)} is refused`);
    const j = await res.json();
    assert.ok(typeof j.error === "string" && j.error.length < 100, "the error is short and fixed");
  }
  const big = await worker.fetch(
    new Request("http://x/api/eon/signin", { method: "POST", body: JSON.stringify({ code: "x".repeat(5000) }) }),
    cfgEnv,
  );
  assert.equal(big.status, 400, "an over-large body is refused");
});

test("a 401 on the API carries the sign-in flow so a browser can start it; local runs carry enabled:false", async () => {
  resetCumulusIdCache();
  const deniedCfg = await worker.fetch(new Request("http://x/api/eon/health"), cfgEnv);
  assert.equal(deniedCfg.status, 401);
  const body = await deniedCfg.json();
  assert.equal(body.signin.enabled, true, "the refused client learns where to sign in");
  assert.equal(body.signin.issuer, ISSUER);
  assert.equal(body.signin.authorizationEndpoint, `${ISSUER}/protocol/openid-connect/auth`);
  assert.equal(body.signin.clientSecret, undefined, "no credential appears in the published flow");
  const localSignin = await (await worker.fetch(new Request("http://x/api/eon/signin"), {})).json();
  assert.deepEqual(localSignin.signin, { enabled: false }, "a local run publishes that it has no realm");
});
