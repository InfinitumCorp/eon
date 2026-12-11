import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalize, GENESIS, Ledger, type LedgerExport, verifyEntries, verifyExport } from "./ledger.ts";
import type { LedgerEntry } from "./types.ts";

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256Hex(text: string) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

async function chain(n: number): Promise<{ exp: LedgerExport; ledger: Ledger }> {
  const ledger = await Ledger.create();
  for (let i = 0; i < n; i++) {
    await ledger.append({ timestamp: new Date(Date.UTC(2026, 11, 3, 0, i)).toISOString(), type: "sweep", actor: "operator", subject: "eon-1", payload: { i } });
  }
  return { ledger, exp: { head: ledger.head, entries: ledger.entries, publicKey: await ledger.publicKeyHex() } };
}

async function publicKeyOf(exp: LedgerExport): Promise<CryptoKey> {
  const raw = new Uint8Array(exp.publicKey.match(/../g)!.map((h) => Number.parseInt(h, 16)));
  return crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
}

test("an extra field on an entry breaks the chain at that entry", async () => {
  const { exp } = await chain(3);
  const tampered = structuredClone(exp);
  (tampered.entries[1] as LedgerEntry & { note?: string }).note = "added after signing";
  const r = await verifyExport(tampered);
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, 1, "a field outside the hash is refused, not ignored");
});

test("an entry with a wrong type breaks the chain at that entry", async () => {
  const { exp } = await chain(3);
  const badSeq = structuredClone(exp);
  (badSeq.entries[2] as unknown as Record<string, unknown>).seq = "2";
  assert.equal((await verifyExport(badSeq)).brokenAt, 2);

  const badTime = structuredClone(exp);
  (badTime.entries[0] as unknown as Record<string, unknown>).timestamp = "not a time";
  assert.equal((await verifyExport(badTime)).brokenAt, 0);

  const badPayload = structuredClone(exp);
  (badPayload.entries[1] as unknown as Record<string, unknown>).payload = ["not", "an", "object"];
  assert.equal((await verifyExport(badPayload)).brokenAt, 1);
});

test("a signature made over the bare hash, without the ledger's domain prefix, is refused", async () => {
  // A foreign key signs the hash with no prefix; the verifier must not accept it as a ledger entry.
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const body = { seq: 0, prevHash: GENESIS, timestamp: "2026-12-03T00:00:00.000Z", type: "sweep", actor: "operator", subject: "eon-1", payload: {} };
  const hash = await sha256Hex(canonicalize(body));
  const bare = hex(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, enc.encode(hash)));
  const entry = { ...body, hash, signature: bare } as LedgerEntry;
  assert.equal((await verifyEntries([entry], pair.publicKey)).ok, false);
});

test("a correctly prefixed signature from the right key verifies (control for the test above)", async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const body = { seq: 0, prevHash: GENESIS, timestamp: "2026-12-03T00:00:00.000Z", type: "sweep", actor: "operator", subject: "eon-1", payload: {} };
  const hash = await sha256Hex(canonicalize(body));
  const sig = hex(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, enc.encode(`E(O)N-LEDGER-V1\n${hash}`)));
  assert.equal((await verifyEntries([{ ...body, hash, signature: sig } as LedgerEntry], pair.publicKey)).ok, true);
});

test("the canonical form refuses values that JSON would silently change", () => {
  assert.throws(() => canonicalize({ x: Number.NaN }), TypeError);
  assert.throws(() => canonicalize({ x: Number.POSITIVE_INFINITY }), TypeError);
  assert.throws(() => canonicalize({ x: 1n }), TypeError);
  assert.throws(() => canonicalize({ x: () => 1 }), TypeError);
  assert.throws(() => canonicalize([1, undefined]), TypeError);
  assert.equal(canonicalize({ b: 1, a: [null, true, "s"], c: undefined }), '{"a":[null,true,"s"],"b":1}');
});

test("holes and non-plain objects are refused, so the hashed form always equals the exported JSON", () => {
  const sparse = [1, , 3] as unknown[];
  assert.throws(() => canonicalize(sparse), TypeError);
  assert.throws(() => canonicalize({ when: new Date(0) }), TypeError);
  assert.throws(() => canonicalize({ m: new Map() }), TypeError);
  class Thing {
    x = 1;
  }
  assert.throws(() => canonicalize({ t: new Thing() }), TypeError);
  // A null-prototype object is plain data and still allowed.
  const bare = Object.assign(Object.create(null) as Record<string, unknown>, { a: 1 });
  assert.equal(canonicalize({ bare }), '{"bare":{"a":1}}');
});

test("a ledger refuses a payload with a hole before it is hashed", async () => {
  const ledger = await Ledger.create();
  const base = { timestamp: "2026-12-03T00:00:00.000Z", type: "sweep", actor: "operator", subject: "eon-1" };
  await assert.rejects(ledger.append({ ...base, payload: { list: [1, , 3] as unknown[] } as Record<string, unknown> }), TypeError);
  assert.equal(ledger.entries.length, 0);
});

test("the ledger refuses to append what verification would later refuse", async () => {
  const ledger = await Ledger.create();
  const base = { timestamp: "2026-12-03T00:00:00.000Z", type: "sweep", actor: "operator", subject: "eon-1" };
  await assert.rejects(ledger.append({ ...base, payload: { bad: Number.NaN } }), TypeError);
  await assert.rejects(ledger.append({ ...base, payload: [] as unknown as Record<string, unknown> }), TypeError);
  await assert.rejects(ledger.append({ ...base, subject: "x".repeat(300), payload: {} }), TypeError);
  await assert.rejects(ledger.append({ ...base, timestamp: "yesterday", payload: {} }), TypeError);
  assert.equal(ledger.entries.length, 0);
});

test("a malformed public key is refused without throwing", async () => {
  const { exp } = await chain(2);
  const short = await verifyExport({ ...exp, publicKey: "ab" });
  assert.equal(short.ok, false);
  const nonsense = await verifyExport({ ...exp, publicKey: "00".repeat(32) });
  assert.equal(nonsense.ok, false, "a key that does not match the signatures never verifies");
  assert.ok(await publicKeyOf(exp));
});

test("a pinned key must match the file's key: the right key verifies, any other key is refused as a key mismatch", async () => {
  const { exp } = await chain(3);
  const pinned = await verifyExport(exp, { expectedPublicKey: exp.publicKey.toUpperCase() });
  assert.equal(pinned.ok, true, "pin matches (case-insensitive)");
  assert.equal(pinned.pinned, true);

  // A whole chain rewritten and re-signed by a different instance still verifies against its own key, so the pin is what catches it.
  const forged = await chain(3);
  const wrong = await verifyExport(forged.exp, { expectedPublicKey: exp.publicKey });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.reason, "key-mismatch");
  assert.equal(wrong.brokenAt, undefined, "no entry is blamed when the signer is the problem");
});

test("without a pin the result says the key inside the file was used, and the self-consistent forgery verifies", async () => {
  const forged = await chain(2);
  const unpinned = await verifyExport(forged.exp);
  assert.equal(unpinned.ok, true, "a self-consistent file verifies against its own key");
  assert.equal(unpinned.pinned, undefined, "no pin was given, so nothing is marked pinned");
});

test("timestamps must be the toISOString shape, so a loose date string cannot be signed or verified", async () => {
  const ledger = await Ledger.create();
  const base = { type: "sweep", actor: "operator", subject: "eon-1", payload: {} };
  for (const timestamp of ["2026-12-03", "Dec 3 2026", "2026-12-03T00:00:00Z", "2026-12-03T00:00:00.000+03:00"]) {
    await assert.rejects(ledger.append({ ...base, timestamp }), TypeError, timestamp);
  }
  assert.equal(ledger.entries.length, 0);
  // A forged entry with a loose timestamp is refused by verification, even with a valid signature over it.
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const body = { seq: 0, prevHash: GENESIS, timestamp: "Dec 3 2026", type: "sweep", actor: "operator", subject: "eon-1", payload: {} };
  const hash = await sha256Hex(canonicalize(body));
  const sig = hex(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, enc.encode(`E(O)N-LEDGER-V1\n${hash}`)));
  assert.equal((await verifyEntries([{ ...body, hash, signature: sig } as LedgerEntry], pair.publicKey)).ok, false);
});

test("a long chain (past one verification batch) reports the first broken entry, not a later one", async () => {
  const ledger = await Ledger.create();
  for (let i = 0; i < 300; i++) {
    await ledger.append({ timestamp: new Date(Date.UTC(2026, 11, 3) + i * 1000).toISOString(), type: "t", actor: "a", subject: "s", payload: { i } });
  }
  const exp = { head: ledger.head, entries: ledger.entries.map((e) => ({ ...e })), publicKey: await ledger.publicKeyHex() };
  assert.equal((await verifyExport(exp)).ok, true, "a clean 300-entry chain verifies");

  // A bad signature at 10 and a changed payload at 200: the earlier one is the one reported.
  const both = { ...exp, entries: exp.entries.map((e) => ({ ...e })) };
  both.entries[200] = { ...both.entries[200], payload: { i: "changed" } };
  both.entries[10] = { ...both.entries[10], signature: "00".repeat(64) };
  assert.equal((await verifyExport(both)).brokenAt, 10);

  // Only the later one changed: it is reported at its own index, not at a batch boundary.
  const late = { ...exp, entries: exp.entries.map((e) => ({ ...e })) };
  late.entries[200] = { ...late.entries[200], payload: { i: "changed" } };
  assert.equal((await verifyExport(late)).brokenAt, 200);

  // A cut-off tail is reported at the length the file claims to have.
  const cut = { ...exp, entries: exp.entries.slice(0, 150) };
  assert.equal((await verifyExport(cut)).ok, false);
});

test("a seeded ledger keeps the same public key across instances, and the seed is required to be 32 bytes", async () => {
  const seed = new Uint8Array(32).map((_, i) => i + 1);
  const a = await Ledger.create(seed);
  const b = await Ledger.create(seed);
  assert.equal(a.stable, true);
  assert.equal(await a.publicKeyHex(), await b.publicKeyHex());
  const other = await Ledger.create(new Uint8Array(32).fill(9));
  assert.notEqual(await a.publicKeyHex(), await other.publicKeyHex());
  const fresh = await Ledger.create();
  assert.equal(fresh.stable, false);
  await assert.rejects(Ledger.create(new Uint8Array(31)), TypeError);
});

test("a ledger signed under a seed verifies against that seed's public key, and a random key does not", async () => {
  const seed = new Uint8Array(32).fill(7);
  const ledger = await Ledger.create(seed);
  await ledger.append({ timestamp: "2026-12-03T00:00:00.000Z", type: "sweep", actor: "a", subject: "s", payload: { n: 1 } });
  const pinned = await ledger.publicKeyHex();
  const exp = { entries: ledger.entries, head: ledger.head, publicKey: pinned };
  assert.equal((await verifyExport(exp, { expectedPublicKey: pinned })).ok, true);
  const stranger = await Ledger.create();
  const wrong = { ...exp, publicKey: await stranger.publicKeyHex() };
  assert.equal((await verifyExport(wrong, { expectedPublicKey: pinned })).ok, false);
});

test("ledgerSeedFromBase64 decodes exactly 32 bytes and refuses anything else", async () => {
  const { ledgerSeedFromBase64 } = await import("./ledger.ts");
  const good = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)));
  assert.equal(ledgerSeedFromBase64(good).length, 32);
  assert.throws(() => ledgerSeedFromBase64(btoa("short")), TypeError);
});
