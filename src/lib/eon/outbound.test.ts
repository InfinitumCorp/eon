import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { type AccessConfig, resetAccessCache, verifyAccessJwt } from "./access.ts";
import { type CumulusIdConfig, resetCumulusIdCache, verifyCumulusIdToken } from "./cumulus-id.ts";
import { EonDb } from "./supabase.ts";

/** Replaces global fetch with one that records the call and then fails, so no network is used. */
function captureFetch(): { calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    throw new Error("stub: no network");
  }) as typeof fetch;
  return { calls };
}

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  resetCumulusIdCache();
  resetAccessCache();
});

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

test("Cumulus ID realm keys: the fetch has a timeout and refuses redirects", async () => {
  const { calls } = captureFetch();
  const cfg: CumulusIdConfig = { issuer: "https://id.cumuluscloud.app/realms/cumulus", audience: "eon-test-client" };
  const token = `${b64url({ alg: "ES256", kid: "k1" })}.${b64url({ sub: "u" })}.${Buffer.alloc(64).toString("base64url")}`;
  await assert.rejects(verifyCumulusIdToken(token, cfg), /stub: no network/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://id.cumuluscloud.app/realms/cumulus/protocol/openid-connect/certs");
  assert.ok(calls[0].init?.signal, "the key fetch carries a timeout signal");
  assert.equal(calls[0].init?.redirect, "error", "the key fetch refuses redirects");
});

test("Access signing certs: the fetch has a timeout and refuses redirects", async () => {
  const { calls } = captureFetch();
  const cfg: AccessConfig = { teamDomain: "team.example.com", aud: "aud-tag" };
  const token = `${b64url({ alg: "RS256", kid: "a1" })}.${b64url({ aud: ["aud-tag"] })}.${Buffer.alloc(8).toString("base64url")}`;
  await assert.rejects(verifyAccessJwt(token, cfg), /stub: no network/);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].init?.signal, "the certs fetch carries a timeout signal");
  assert.equal(calls[0].init?.redirect, "error", "the certs fetch refuses redirects");
});

test("Supabase: every call carries a timeout and refuses redirects", async () => {
  const { calls } = captureFetch();
  const db = new EonDb({ url: "https://project.supabase.co", serviceKey: "service-key-for-test" });
  await assert.rejects(db.teamLeads(), (error: unknown) => error instanceof Error && /did not answer/.test(error.message) && /stub: no network/.test(String((error as Error & { cause?: unknown }).cause)));
  assert.equal(calls.length, 1);
  assert.ok(calls[0].init?.signal, "the REST call carries a timeout signal");
  assert.equal(calls[0].init?.redirect, "error");
});
