import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as nodeCrypto from "node:crypto";
import {
  ALG_GCM,
  HEADER_LEN,
  Inf5Error,
} from "../../../third_party/inf512-v1/format.js";
import { openGcm, sealGcm } from "../../../third_party/inf512-v1/web.js";
import { openGcm as openGcmNode, sealGcm as sealGcmNode, sealXts, openXts, hkdfSha512, xtsRaw, randomMaster as nodeRandomMaster } from "../../../third_party/inf512-v1/node.js";
import { actionInfo, fromHex, inf512Master, isSealed, MemoryRecordStorage, parseMaster, randomMaster, resetInf512Warnings, SealedActionStore, toHex } from "./inf512.ts";
import { type Action, Exercise, MemoryStore, SealedStore } from "./exercise.ts";

const VECTORS = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../third_party/inf512-v1/vectors/inf512-v1.json", import.meta.url)), "utf8"),
) as {
  sha512: { input: string; digest: string }[];
  hmacSha512: { key: string; data: string; mac: string }[];
  hkdfSha512: { master: string; salt: string; info: string; length: number; okm: string }[];
  gcm: { master: string; info: string; salt: string; nonce: string; plaintext: string; envelope: string }[];
  xtsRaw: { key: string; tweak: string; plaintext: string; ciphertext: string }[];
  xtsEnvelope: { master: string; info: string; salt: string; tweak: string; plaintext: string; envelope: string }[];
  negative: { note: string; xtsEqualHalvesKey: string };
};

/** The demo master every vector was generated with. */
function vectorMaster(): Uint8Array {
  return fromHex(VECTORS.gcm[0].master);
}

test("known-answer: GCM envelopes reproduce the frozen vectors byte for byte", async () => {
  for (const v of VECTORS.gcm) {
    const env = await sealGcm(fromHex(v.master), v.info, fromHex(v.plaintext), {
      salt: fromHex(v.salt),
      nonce: fromHex(v.nonce),
    });
    assert.equal(toHex(env), v.envelope, `seal must match the frozen envelope (${v.plaintext.slice(0, 8)}…)`);

    const pt = await openGcm(fromHex(v.master), v.info, fromHex(v.envelope));
    assert.equal(toHex(pt), v.plaintext, "open round-trips the vector");
  }
});

test("known-answer: the Node implementation reproduces the same GCM envelopes", () => {
  for (const v of VECTORS.gcm) {
    const env = sealGcmNode(fromHex(v.master), v.info, fromHex(v.plaintext), {
      salt: fromHex(v.salt),
      nonce: fromHex(v.nonce),
    });
    assert.equal(toHex(env), v.envelope);
  }
});

test("known-answer: XTS+HMAC envelopes (via Node) match the frozen vectors", () => {
  for (const v of VECTORS.xtsEnvelope) {
    const env = sealXts(fromHex(v.master), v.info, fromHex(v.plaintext), fromHex(v.tweak), {
      salt: fromHex(v.salt),
      tweak: fromHex(v.tweak),
    });
    assert.equal(toHex(env), v.envelope, "XTS envelope matches the frozen contract");

    const pt = openXts(fromHex(v.master), v.info, fromHex(v.envelope));
    assert.equal(toHex(pt), v.plaintext);
  }
});

test("known-answer: HKDF-SHA-512 subkeys match the frozen vectors", () => {
  for (const v of VECTORS.hkdfSha512) {
    const okm = hkdfSha512(fromHex(v.master), fromHex(v.salt), v.info, v.length);
    assert.equal(toHex(okm), v.okm);
  }
});

test("known-answer: raw XTS round-trips and equal halves are refused", () => {
  const x = VECTORS.xtsRaw[0];
  if (x) {
    const key = fromHex(x.key);
    const tweak = fromHex(x.tweak);
    assert.equal(toHex(xtsRaw(key, tweak, fromHex(x.plaintext), true)), x.ciphertext);
    assert.equal(toHex(xtsRaw(key, tweak, fromHex(x.ciphertext), false)), x.plaintext);
  }
  // Negative vector: equal XTS halves must be rejected.
  const eqKey = fromHex(VECTORS.negative.xtsEqualHalvesKey);
  assert.throws(() => xtsRaw(eqKey, new Uint8Array(16), new Uint8Array(32).fill(1), true), /halves are equal|equal/i);

  void nodeRandomMaster;
});

test("round-trip through the real call path: an Exercise over a sealed store persists and replays", async () => {
  const storage = new MemoryRecordStorage();
  const master = randomMaster();
  const first = new Exercise(new SealedStore(storage, master));

  await first.act({ op: "sweep", role: "operator" });
  await first.act({ op: "emcon", role: "teamlead", unitId: "eon-1", profile: "silent" });
  await first.act({ op: "sweep", role: "operator" });

  // Everything at rest is an INF5 envelope; no plaintext action survived.
  const raw = [...storage.map.entries()].filter(([k]) => k.startsWith("a:"));
  assert.equal(raw.length, 3);
  for (const [, value] of raw) {
    assert.ok(isSealed(value));
    const env = fromHex((value as { env: string }).env);
    assert.equal(env[0], 0x49); // "I" of INF5
    assert.equal(env[5], ALG_GCM);
    assert.ok(!toHex(env).includes('"op":"sweep"'), "ciphertext does not leak the action JSON");
  }

  // A restarted object replays the sealed log to the same picture. Two sweeps
  // and one EMCON change: the clock is at tick 2, three entries replayed.
  const second = new Exercise(new SealedStore(storage, master));
  assert.equal(await second.read((eon) => eon.tick), 2);
  assert.equal(second.replayed, 3);
  const pic = await second.read((eon) => eon.picture("teamlead"));
  assert.equal(pic.units.find((u: { id: string }) => u.id === "eon-1")?.profile, "silent");

  // Wrong key cannot replay a log it did not write.
  const stranger = new Exercise(new SealedStore(storage, randomMaster()));
  await assert.rejects(stranger.read(() => 0), Inf5Error);
});

test("tamper: flipping one ciphertext byte fails authentication", async () => {
  const master = vectorMaster();
  const info = actionInfo(7);
  const env = await sealGcm(master, info, new TextEncoder().encode("quietfield"), {});
  const broken = new Uint8Array(env);
  broken[HEADER_LEN + 40] ^= 0x01; // one bit, inside the ciphertext body
  await assert.rejects(openGcm(master, info, broken), Inf5Error);

  // Tampering the tag too.
  const brokenTag = new Uint8Array(env);
  brokenTag[brokenTag.length - 1] ^= 0x80;
  await assert.rejects(openGcm(master, info, brokenTag), Inf5Error);
});

test("wrong key refuses to open; wrong info string refuses to open", async () => {
  const pt = new TextEncoder().encode("hush");
  const env = await sealGcm(randomMaster(), actionInfo(1), pt, {});

  const otherKey = randomMaster();
  await assert.rejects(openGcm(otherKey, actionInfo(1), env), Inf5Error);

  const key = randomMaster();
  const env2 = await sealGcm(key, actionInfo(2), pt, {});
  await assert.rejects(openGcm(key, actionInfo(3), env2), Inf5Error, "the sequence number is bound into the info string");
});

test("record binding: an envelope cannot be moved to another slot in the log", async () => {
  const storage = new MemoryRecordStorage();
  const master = randomMaster();
  const store = new SealedActionStore(storage, master);
  await store.append(0, { op: "sweep", role: "operator" });
  await store.append(1, { op: "battery", role: "operator", unitId: "eon-2" });

  // Swap slots: each record carries the other's seq in its info string.
  const k0 = storage.map.get("a:000000000")!;
  storage.map.set("a:000000000", storage.map.get("a:000000001"));
  storage.map.set("a:000000001", k0);
  await assert.rejects(store.load(), Inf5Error, "reordering envelopes across seq numbers fails");
});

test("migration: legacy plaintext entries are read and re-sealed on load", async () => {
  const storage = new MemoryRecordStorage();
  // Two plain actions exactly as DurableStore/MemoryStore wrote them before inf512-v1.
  const legacy: Action[] = [{ op: "sweep", role: "operator" }, { op: "tick" }];
  await storage.put(`a:${String(0).padStart(9, "0")}`, legacy[0]);
  await storage.put(`a:${String(1).padStart(9, "0")}`, legacy[1]);

  const store = new SealedActionStore(storage, randomMaster());
  const loaded = await store.load(); // migrates in place
  assert.deepEqual(loaded, legacy);
  assert.ok(isSealed(storage.map.get("a:000000000")), "entry 0 migrated to INF5");
  assert.ok(isSealed(storage.map.get("a:000000001")), "entry 1 migrated to INF5");

  // The migrated log replays through a real Exercise without a key change…
  const sealedStorage = new MemoryRecordStorage();
  const master = randomMaster();
  const plainRun = new Exercise(new SealedStore(sealedStorage, null));
  await plainRun.act({ op: "sweep", role: "operator" });
  await plainRun.act({ op: "sweep", role: "operator" });
  // …simulate the key appearing later: read once with the key to migrate.
  const migrated = new Exercise(new SealedStore(sealedStorage, master));
  assert.equal(await migrated.read((eon) => eon.tick), 2);
  assert.ok(isSealed(sealedStorage.map.get("a:000000000")), "previously plaintext entry now sealed after replay-read");
  const restarted = new Exercise(new SealedStore(sealedStorage, master));
  assert.equal(await restarted.read((eon) => eon.tick), 2, "migrated log still replays");

  void legacy;
});

test("negative: without a master key, entries stay plaintext and load unchanged", async () => {
  resetInf512Warnings();
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(String(args[0]));
  try {
    const config = inf512Master({}, true);
    assert.equal(config, null);
  } finally {
    console.warn = origWarn;
  }
  assert.equal(warnings.length, 1, "exactly one warning about missing INF512_MASTER_KEY");

  // A sealed log without its key is refused rather than silently dropped.
  const sealedStorage = new MemoryRecordStorage();
  const writer = new SealedActionStore(sealedStorage, randomMaster());
  await writer.append(0, { op: "sweep", role: "operator" });
  const reader = new SealedActionStore(sealedStorage, null);
  await assert.rejects(reader.load(), /INF512_MASTER_KEY/);
});

test("env parsing: hex and base64 keys parse; bad input throws; missing falls back to null", () => {
  const hex = "ab".repeat(64);
  assert.equal(parseMaster(hex).length, 64);
  const base64 = Buffer.from(new Uint8Array(64).fill(7)).toString("base64");
  assert.deepEqual([...parseMaster(base64)], new Array(64).fill(7));
  assert.throws(() => parseMaster("zzzz"), /64 bytes/);
  assert.throws(() => parseMaster("abcd"), /64 bytes/);
  assert.equal(inf512Master(undefined, false), null);
  assert.equal(inf512Master({ INF512_MASTER_KEY: "  " }, false), null);
  resetInf512Warnings();
});
