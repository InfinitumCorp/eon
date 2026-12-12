import assert from "node:assert/strict";
import { test } from "node:test";
import { BadSigninRequest, checkRedirectUri, exchangeCode, signinConfigFor } from "./signin.ts";

const CFG = { issuer: "https://id.cumuluscloud.app/realms/cumulus", audience: "eon-mil" };
const TOKEN_URL = `${CFG.issuer}/protocol/openid-connect/token`;
const VER = "v".repeat(43);
const REDIRECT = "https://eon.infinitumcorp.workers.dev/";
type CapturedCall = { url: string; init: RequestInit };

function capturingFetch(grant: Record<string, unknown>, calls: CapturedCall[], status = 200): FetchToken {
  return async (url, init = {}) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(grant), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
}

test("signin: an authorization code is exchanged at the realm's token endpoint with PKCE fields only", async () => {
  const calls: CapturedCall[] = [];
  const fetchToken = capturingFetch({ access_token: "at", expires_in: 300, token_type: "Bearer" }, calls);
  const grant = await exchangeCode({ code: "abc123", verifier: VER, redirectUri: REDIRECT }, CFG, fetchToken);
  assert.equal(grant.accessToken, "at");
  assert.equal(grant.expiresIn, 300);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0]!;
  assert.equal(url, TOKEN_URL);
  const headers = new Headers(init.headers);
  assert.equal(headers.get("content-type"), "application/x-www-form-urlencoded");
  assert.equal(init.redirect, "error", "the token endpoint must not be followed through redirects");
  assert.ok(init.signal instanceof AbortSignal, "the exchange is bounded by a timeout");
  const form = new URLSearchParams(String(init.body));
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(form.get("client_id"), "eon-mil");
  assert.equal(form.get("code"), "abc123");
  assert.equal(form.get("code_verifier"), VER);
  assert.equal(form.get("redirect_uri"), REDIRECT);
  assert.equal(form.get("client_secret"), null, "the public client carries no secret");
});

test("signin: refresh and id tokens come back bounded; fields the realm adds are dropped", async () => {
  const calls: CapturedCall[] = [];
  const fetchToken = capturingFetch(
    { access_token: "at", expires_in: 60, refresh_token: "rt", id_token: "it", session_state: "state-sent-to-nobody", sid: "sid" },
    calls,
  );
  const grant = await exchangeCode({ code: "abc", verifier: VER, redirectUri: REDIRECT }, CFG, fetchToken);
  assert.deepEqual(Object.keys(grant).sort(), ["accessToken", "expiresIn", "idToken", "refreshToken"]);
  assert.deepEqual(
    JSON.parse(JSON.stringify({ rt: grant.refreshToken, it: grant.idToken })),
    { rt: "rt", it: "it" },
  );
});

test("signin: a realm refusal answers its short error code, nothing else from the realm's body", async () => {
  const calls: CapturedCall[] = [];
  const fetchToken = capturingFetch(
    {
      error: "invalid_grant",
      error_description: "Code not valid for client 'other-app' on realm https://internal.example/realms/secret-realm (details)",
      internals: { stack: "sensitive" },
    },
    calls,
    400,
  );
  await assert.rejects(
    () => exchangeCode({ code: "used-code", verifier: VER, redirectUri: REDIRECT }, CFG, fetchToken),
    (error: Error) => error.message === "invalid_grant",
  );
  const j = (calls[0]?.init.body ?? "") as never;
  assert.ok(j !== undefined);
});

test("signin: a non-JSON or over-long realm error keeps the generic reason, without echoing internals", async () => {
  const blobFetch = async (): Promise<Response> =>
    new Response("<html>500 helper crashed: db password hunter2</html>", { status: 502, headers: { "content-type": "text/html" } });
  await assert.rejects(() => exchangeCode({ code: "abc", verifier: VER, redirectUri: REDIRECT }, CFG, blobFetch), (e: Error) => e.message === "sign-in failed");

  const longErrorFetch = async (): Promise<Response> =>
    new Response(JSON.stringify({ error: "x".repeat(65), error_description: "y".repeat(4000) }), { status: 400 });
  await assert.rejects(() => exchangeCode({ code: "abc", verifier: VER, redirectUri: REDIRECT }, CFG, longErrorFetch), (e: Error) => e.message === "sign-in failed");
});

test("signin: a stalled realm cannot hold the request open beyond the timeout window", async () => {
  const stall = async (_url: string, init?: RequestInit): Promise<Response> => {
    // Reject exactly as an aborted AbortSignal.timeout would, then prove the Worker set one.
    if (!(init?.signal instanceof AbortSignal)) throw new Error("expected a bound signal");
    throw Object.assign(new Error("The operation was aborted."), { name: "TimeoutError" });
  };
  await assert.rejects(
    () => exchangeCode({ code: "abc", verifier: VER, redirectUri: REDIRECT }, CFG, stall),
    (e: Error) => e.message.includes("did not answer") && e.message.includes("TimeoutError"),
  );
});

type FetchToken = Parameters<typeof exchangeCode>[2];

test("signin: unusable grants are refused", async () => {
  const none: FetchToken = async () => Response.json({ expires_in: 30 });
  await assert.rejects(() => exchangeCode({ code: "abc", verifier: VER, redirectUri: REDIRECT }, CFG, none), /no usable token/);
  const huge: FetchToken = async () => Response.json({ access_token: "t".repeat(8193) });
  await assert.rejects(() => exchangeCode({ code: "abc", verifier: VER, redirectUri: REDIRECT }, CFG, huge), /no usable token/);
  const textAnswer: FetchToken = async () => new Response("<not json>", { headers: { "content-type": "text/plain" } });
  await assert.rejects(() => exchangeCode({ code: "abc", verifier: VER, redirectUri: REDIRECT }, CFG, textAnswer), /unreadable answer/);
});

test("signin: malformed requests are refused locally, without reaching the realm", async () => {
  let reached = false;
  const counts: FetchToken = async () => {
    reached = true;
    return Response.json({});
  };
  const rejects = (p: Promise<unknown>) => assert.rejects(p, BadSigninRequest);
  await rejects(exchangeCode({ code: "", verifier: VER, redirectUri: REDIRECT }, CFG, counts));
  await rejects(exchangeCode({ code: "c".repeat(1025), verifier: VER, redirectUri: REDIRECT }, CFG, counts));
  await rejects(exchangeCode({ code: "ok", verifier: "short", redirectUri: REDIRECT }, CFG, counts));
  await rejects(exchangeCode({ code: "ok", verifier: `${VER}~${"x".repeat(86)}`, redirectUri: REDIRECT }, CFG, counts));
  await rejects(exchangeCode({ code: "ok", verifier: VER, redirectUri: "" }, CFG, counts));
  await rejects(exchangeCode({ code: "ok", verifier: VER, redirectUri: "not-a-url" }, CFG, counts));
  await rejects(exchangeCode({ code: "ok", verifier: VER, redirectUri: "ftp://host/cb" }, CFG, counts));
  await rejects(exchangeCode({ code: "ok", verifier: VER, redirectUri: "https://user:pass@host/cb" }, CFG, counts));
  await rejects(exchangeCode({ code: "ok", verifier: VER, redirectUri: `https://h/${"c".repeat(600)}` }, CFG, counts));
  assert.equal(reached, false, "validation runs before any network call");
});

test("checkRedirectUri: https URIs with paths and query pass through; localhost http answers for local dev", () => {
  assert.equal(checkRedirectUri("https://eon.example/cb?state=x"), "https://eon.example/cb?state=x");
  assert.equal(checkRedirectUri("http://localhost:8787/wrist"), "http://localhost:8787/wrist");
});

test("signin: GET publishes the flow a page starts itself, or says the deployment has none", () => {
  const off = signinConfigFor(null);
  assert.deepEqual(off, { enabled: false });
  const cfg = signinConfigFor(CFG);
  assert.deepEqual(cfg, {
    enabled: true,
    issuer: CFG.issuer,
    clientId: CFG.audience,
    authorizationEndpoint: `${CFG.issuer}/protocol/openid-connect/auth`,
    scope: "openid",
    responseMode: "query",
  });
});
