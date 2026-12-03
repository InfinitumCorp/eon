import assert from "node:assert/strict";
import { test } from "node:test";
import { type CumulusJwk, cumulusIdConfigOf, resetCumulusIdCache, verifyCumulusIdToken } from "./cumulus-id.ts";

const ISSUER = "https://id.cumuluscloud.app/realms/cumulus";
const AUD = "eon-mil";
const cfg = { issuer: ISSUER, audience: AUD };

const enc = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

async function realm(kid: string) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid, alg: "ES256", use: "sig" } as CumulusJwk;
  return { kid, privateKey: pair.privateKey, jwk };
}

const signer = await realm("cid-1");
const stranger = await realm("cid-1");

/** Sign a JWS the way Keycloak does: ES256 with the raw r||s signature. */
async function token(claims: Record<string, unknown>, opts: { key?: { kid: string; privateKey: CryptoKey }; alg?: string } = {}) {
  const key = opts.key ?? signer;
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: opts.alg ?? "ES256", kid: key.kid, typ: "JWT" };
  const body = `${enc(header)}.${enc({ iss: ISSUER, aud: [AUD], typ: "Bearer", sub: "user-1", exp: now + 300, iat: now, email: "Person@Example.com", email_verified: true, ...claims })}`;
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString("base64url")}`;
}

const keys = async () => ({ keys: [signer.jwk] });

test("sign-ins that arrive together share one realm key fetch", async () => {
  resetCumulusIdCache();
  let calls = 0;
  const slow = async () => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return { keys: [signer.jwk] };
  };
  const tokens = await Promise.all([token({}), token({}), token({}), token({})]);
  const results = await Promise.all(tokens.map((t) => verifyCumulusIdToken(t, cfg, slow)));
  assert.ok(results.every((r) => r.ok));
  assert.equal(calls, 1, "four concurrent sign-ins, one key fetch");
  resetCumulusIdCache();
});

test("a valid Cumulus ID token names the person, with a lower-cased email", async () => {
  const r = await verifyCumulusIdToken(await token({}), cfg, keys);
  assert.deepEqual(r, { ok: true, subject: "user-1", email: "person@example.com", emailVerified: true });
});

test("an unverified email is returned as unverified, so it cannot clear anyone as team lead", async () => {
  const r = await verifyCumulusIdToken(await token({ email_verified: false }), cfg, keys);
  assert.equal(r.ok && r.emailVerified, false);
});

test("a token for another application or issuer is refused", async () => {
  assert.equal((await verifyCumulusIdToken(await token({ aud: ["other-app"] }), cfg, keys)).ok, false);
  assert.equal((await verifyCumulusIdToken(await token({ iss: "https://evil.example.com/realms/x" }), cfg, keys)).ok, false);
  const viaAzp = await verifyCumulusIdToken(await token({ aud: ["account"], azp: AUD }), cfg, keys);
  assert.equal(viaAzp.ok, true, "an authorized-party match is accepted");
});

test("expired, not-yet-valid and future-issued tokens are refused beyond a minute of skew", async () => {
  const now = Date.now();
  const old = await token({ exp: Math.floor(now / 1000) - 3600 });
  assert.equal((await verifyCumulusIdToken(old, cfg, keys, now)).ok, false);
  const early = await token({ nbf: Math.floor(now / 1000) + 3600 });
  assert.equal((await verifyCumulusIdToken(early, cfg, keys, now)).ok, false);
  const future = await token({ iat: Math.floor(now / 1000) + 3600 });
  assert.equal((await verifyCumulusIdToken(future, cfg, keys, now)).ok, false);
});

test("algorithm downgrades are refused: none, HS256 and RS256 never verify", async () => {
  const body = `${enc({ alg: "none", typ: "JWT" })}.${enc({ iss: ISSUER, aud: AUD, sub: "x", exp: 9999999999 })}.`;
  assert.equal((await verifyCumulusIdToken(body, cfg, keys)).ok, false);
  const hs = await token({}, { alg: "HS256" });
  assert.equal((await verifyCumulusIdToken(hs, cfg, keys)).ok, false);
  const rs = await token({}, { alg: "RS256" });
  assert.equal((await verifyCumulusIdToken(rs, cfg, keys)).ok, false);
});

test("a tampered payload or a key outside the realm is refused", async () => {
  const good = await token({});
  const [h, , s] = good.split(".");
  const forged = `${h}.${enc({ iss: ISSUER, aud: AUD, sub: "admin", exp: 9999999999, email: "theinfinitumcorp@gmail.com", email_verified: true })}.${s}`;
  assert.equal((await verifyCumulusIdToken(forged, cfg, keys)).ok, false);
  const outsider = await token({}, { key: stranger });
  assert.equal((await verifyCumulusIdToken(outsider, cfg, keys)).ok, false, "a same-kid key the realm did not publish fails the signature");
});

test("malformed and oversized tokens are refused without fetching keys", async () => {
  let fetched = 0;
  const counting = async () => {
    fetched++;
    return { keys: [signer.jwk] };
  };
  assert.equal((await verifyCumulusIdToken("a.b", cfg, counting)).ok, false);
  assert.equal((await verifyCumulusIdToken("!!!.@@@.###", cfg, counting)).ok, false);
  assert.equal((await verifyCumulusIdToken("x".repeat(9000), cfg, counting)).ok, false);
  assert.equal(fetched, 0);
});

test("keys are cached, and an unknown kid triggers exactly one refetch", async () => {
  resetCumulusIdCache();
  let fetched = 0;
  const f = async () => {
    fetched++;
    return { keys: [signer.jwk] };
  };
  await verifyCumulusIdToken(await token({}), cfg, f);
  await verifyCumulusIdToken(await token({}), cfg, f);
  assert.equal(fetched, 1, "second verify uses the cache");
  const rotated = await realm("cid-2");
  const r = await verifyCumulusIdToken(await token({}, { key: rotated }), cfg, f);
  assert.equal(r.ok, false);
  assert.equal(fetched, 2, "one refetch for the unknown kid, then refused");
  resetCumulusIdCache();
});

test("made-up kids cannot make the Worker hammer the realm: forced refetches are rate-limited", async () => {
  resetCumulusIdCache();
  let fetched = 0;
  const f = async () => {
    fetched++;
    return { keys: [signer.jwk] };
  };
  const now = Date.now();
  await verifyCumulusIdToken(await token({}), cfg, f, now);
  assert.equal(fetched, 1);
  for (let i = 0; i < 20; i++) {
    const bogus = await realm(`bogus-${i}`);
    const r = await verifyCumulusIdToken(await token({}, { key: bogus }), cfg, f, now + 1000 + i);
    assert.equal(r.ok, false, "an unknown kid is still refused");
  }
  assert.equal(fetched, 2, "one forced refetch inside the window, not one per token");
  // After the window a single forced refetch is allowed again.
  const bogus = await realm("bogus-later");
  await verifyCumulusIdToken(await token({}, { key: bogus }), cfg, f, now + 60_000);
  assert.equal(fetched, 3);
  resetCumulusIdCache();
});

test("the issuer and audience are read only from a well-formed configuration", () => {
  assert.deepEqual(cumulusIdConfigOf({ CUMULUS_ID_ISSUER: `${ISSUER}/`, CUMULUS_ID_AUDIENCE: AUD }), cfg);
  assert.equal(cumulusIdConfigOf({ CUMULUS_ID_ISSUER: ISSUER }), null, "no audience, no sign-in");
  assert.equal(cumulusIdConfigOf({ CUMULUS_ID_ISSUER: "http://id.example.com/realms/x", CUMULUS_ID_AUDIENCE: AUD }), null, "HTTPS only");
  assert.equal(cumulusIdConfigOf({ CUMULUS_ID_ISSUER: ISSUER, CUMULUS_ID_AUDIENCE: "has space" }), null);
});

test("a token that names no type is not accepted as an API credential", async () => {
  const untyped = await verifyCumulusIdToken(await token({ typ: undefined }), cfg, keys);
  assert.deepEqual(untyped, { ok: false, error: "Cumulus ID token is not an access token." });
});

test("an ID token or a refresh token is not accepted as an API credential", async () => {
  const idTok = await verifyCumulusIdToken(await token({ typ: "ID" }), cfg, keys);
  assert.deepEqual(idTok, { ok: false, error: "Cumulus ID token is not an access token." });
  const refresh = await verifyCumulusIdToken(await token({ typ: "Refresh" }), cfg, keys);
  assert.equal(refresh.ok, false);
  const access = await verifyCumulusIdToken(await token({ typ: "Bearer" }), cfg, keys);
  assert.equal(access.ok, true, "a Bearer access token still verifies");
});
