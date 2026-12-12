import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { forgetToken, keepToken, liveToken, prepareSignin, readCallback } from "./signin-plan.ts";

/** An in-memory tab store. */
function memoryStore(): { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void; map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    map,
  };
}

const sha256Sync = (bytes: Uint8Array): Buffer => createHash("sha256").update(bytes).digest();

const FLOW = { authorizationEndpoint: "https://id.cumuluscloud.app/realms/cumulus/protocol/openid-connect/auth", clientId: "eon-mil" };
const REDIRECT = "https://eon.infinitumcorp.workers.dev/wrist";

/** Bytes everyone can predict, so the PKCE shapes are exact in the tests. */
const fixedRandom = (bytes: number): Uint8Array => new Uint8Array(bytes).fill(7);
const sha256 = (bytes: Uint8Array): Promise<Uint8Array> => Promise.resolve(new Uint8Array(createHash("sha256").update(bytes).digest()));

test("plan: a prepared flow carries the PKCE fields and remembers its verifier and state", async () => {
  const store = memoryStore();
  const plan = await prepareSignin(FLOW, { redirectUri: REDIRECT, store, random: fixedRandom, digest: sha256 });
  assert.equal(plan.action, FLOW.authorizationEndpoint);
  // The challenge is SHA-256 over the verifier's character bytes, base64url-encoded.
  const verifierString = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url");
  const expectedChallenge = createHash("sha256").update(new TextEncoder().encode(verifierString)).digest("base64url");
  assert.deepEqual(plan.fields, {
    client_id: "eon-mil",
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: "openid",
    code_challenge: expectedChallenge.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    code_challenge_method: "S256",
    state: base64Of16Sevens(),
  });
  assert.match(store.map.get("eon.pkce.verifier") ?? "", /^.{43,}$/);
  assert.ok(store.map.has("eon.pkce.state"));
});

test("plan: a reload mid-flow reuses the pending verifier instead of stranding the code", async () => {
  const store = memoryStore();
  let step = 0;
  const countingRandom = (bytes: number): Uint8Array => new Uint8Array(bytes).fill(++step * 3);
  await prepareSignin(FLOW, { redirectUri: REDIRECT, store, random: countingRandom, digest: sha256 }, 1_000);
  const first = store.map.get("eon.pkce.verifier");
  await prepareSignin(FLOW, { redirectUri: REDIRECT, store, random: countingRandom, digest: sha256 }, 60_000);
  assert.equal(store.map.get("eon.pkce.verifier"), first, "the pending verifier is reused within its window");
  // Past the window the verifier ages out and a fresh flow is made.
  await prepareSignin(FLOW, { redirectUri: REDIRECT, store, random: countingRandom, digest: sha256 }, 1_000 + 15 * 60 * 1000 + 1);
  assert.notEqual(store.map.get("eon.pkce.verifier"), first);
});

test("plan: only the realm's own code with the state this tab kept is read back", async () => {
  const store = memoryStore();
  await prepareSignin(FLOW, { redirectUri: REDIRECT, store, random: fixedRandom, digest: sha256 });
  const state = store.map.get("eon.pkce.state")!;
  const verifier = store.map.get("eon.pkce.verifier")!;

  const good = readCallback(`https://eon.example/wrist?code=abc&state=${encodeURIComponent(state)}&session_state=x`, store);
  assert.deepEqual(good, { code: "abc", verifier, redirectUri: "https://eon.example/wrist?session_state=x" });
  // The flow's fields are gone after a read.
  assert.equal(store.map.has("eon.pkce.verifier"), false);

  // A foreign state (another tab's sign-in) is refused and leaves the query alone except code/state/session_state cleanup.
  const foreign = memoryStore();
  foreign.setItem("eon.pkce.state", "different");
  assert.equal(readCallback(`https://eon.example/wrist?code=abc&state=${state}`, foreign), null);
  // No code at all: the page just signs in normally.
  assert.equal(readCallback("https://eon.example/wrist", memoryStore()), null);
});

test("plan: a kept token answers while it counts and is forgotten once stale", async () => {
  const store = memoryStore();
  keepToken(store, { accessToken: "at-1", expiresIn: 300 }, 5_000);
  // The served life is expires_in minus the 30 s safety margin: 270 s.
  assert.equal(liveToken(store, 100_000), "at-1");
  assert.equal(liveToken(store, 5_000 + 269 * 1000), "at-1");
  assert.equal(liveToken(store, 5_000 + 271 * 1000), null);
  assert.equal(store.map.size, 0, "stale keys are removed");
  forgetToken(store);
});

const base64Of16Sevens = (): string => Buffer.from(new Uint8Array(16).fill(7)).toString("base64url");
