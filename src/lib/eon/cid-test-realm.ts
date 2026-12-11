/**
 * Test-only Cumulus ID realm: an ES256 key pair that stands in for the Keycloak
 * realm, and a signer that issues access tokens the way the realm does.
 * Nothing here is a credential; the key is generated per test process.
 */
import type { CumulusJwk, JwksFetcher } from "./cumulus-id.ts";

export const TEST_ISSUER = "https://id.cumuluscloud.app/realms/cumulus";
export const TEST_AUDIENCE = "eon-mil";

const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

export async function testRealm(kid: string) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid, alg: "ES256", use: "sig" } as CumulusJwk;
  return { kid, privateKey: pair.privateKey, jwk };
}

export type TestRealm = Awaited<ReturnType<typeof testRealm>>;

/** Issue an access token from `key` (default: the realm's own key). Claims override the defaults. */
export async function cidToken(claims: Record<string, unknown>, key: TestRealm): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const body = `${enc({ alg: "ES256", kid: key.kid, typ: "JWT" })}.${enc({
    iss: TEST_ISSUER,
    aud: [TEST_AUDIENCE],
    typ: "Bearer",
    sub: "sub-1",
    exp: now + 300,
    iat: now,
    email_verified: true,
    ...claims,
  })}`;
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString("base64url")}`;
}

/** Env entries that point the Worker at a test realm. */
export function cidEnv(realm: TestRealm, extra: Record<string, string> = {}): Record<string, unknown> {
  const keys: JwksFetcher = async () => ({ keys: [realm.jwk] });
  return { CUMULUS_ID_ISSUER: TEST_ISSUER, CUMULUS_ID_AUDIENCE: TEST_AUDIENCE, CUMULUS_ID_KEYS: keys, ...extra };
}
