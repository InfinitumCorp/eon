import type { LedgerEntry } from "./types.ts";

/**
 * Private, permissioned chain of custody for the exercise
 * (the Firmament Network™ MIL role on the product page).
 * Each entry is SHA-256 hash-chained and Ed25519-signed by this instance.
 * Nothing here is written to a public network.
 */
export const GENESIS = "0".repeat(64);

/**
 * Domain separation for the signature. The signed bytes are this prefix plus
 * the entry's SHA-256 hash, so a signature made for some other protocol over
 * a hash cannot be replayed as a ledger entry.
 */
const SIGNED_PREFIX = "E(O)N-LEDGER-V1\n";

const ENTRY_KEYS = ["seq", "prevHash", "timestamp", "type", "actor", "subject", "payload", "hash", "signature"] as const;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;
const MAX_TEXT = 256;

/** Ed25519 seed length, and the PKCS#8 DER prefix that wraps a 32-byte seed. */
const ED25519_SEED_BYTES = 32;
const PKCS8_ED25519_PREFIX = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];

/** Decode a base64 seed for the ledger, or throw if it is not exactly 32 bytes. */
export function ledgerSeedFromBase64(value: string): Uint8Array {
  const bin = atob(value.trim());
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  if (bytes.length !== ED25519_SEED_BYTES) throw new TypeError("The ledger seed must decode to 32 bytes.");
  return bytes;
}

/** The exact shape of Date.prototype.toISOString(), which is how every entry is stamped. */
const ISO_UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function isTimestamp(v: unknown): v is string {
  return typeof v === "string" && ISO_UTC_MS.test(v) && !Number.isNaN(Date.parse(v));
}

/**
 * Canonical JSON for hashing. Only JSON data is allowed: non-finite numbers,
 * bigints, functions, symbols and undefined array slots would make two
 * different payloads hash alike, so they are refused.
 */
export function canonicalize(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Ledger payloads take finite numbers only.");
    return JSON.stringify(value);
  }
  if (typeof value !== "object") throw new TypeError(`Ledger payloads cannot carry a ${typeof value}.`);
  if (Array.isArray(value)) {
    // Index loop, not map: map skips holes, and a hole would serialise differently from the JSON copy that is verified later.
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) {
      if (!(i in value) || value[i] === undefined) throw new TypeError("Ledger payload arrays cannot hold holes or undefined.");
      parts.push(canonicalize(value[i]));
    }
    return `[${parts.join(",")}]`;
  }
  // Only plain JSON objects. A Date, Map or class instance would hash as {} here but serialise to something else once exported.
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new TypeError("Ledger payloads take plain JSON objects only.");
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(",")}}`;
}

const enc = new TextEncoder();

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function unhex(s: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

type Body = Omit<LedgerEntry, "hash" | "signature">;

function bodyOf(e: Body): string {
  const { seq, prevHash, timestamp, type, actor, subject, payload } = e;
  return canonicalize({ seq, prevHash, timestamp, type, actor, subject, payload });
}

export interface VerifyResult {
  ok: boolean;
  length: number;
  brokenAt?: number;
  /** Set when the file is not signed by the pinned key, so no entry was checked against it. */
  reason?: "key-mismatch";
}

/**
 * Shape check for one entry: exactly the known fields, with the right types.
 * An extra field would sit outside the hash, so it is refused, not ignored.
 */
function wellFormed(e: unknown): e is LedgerEntry {
  if (!e || typeof e !== "object" || Array.isArray(e)) return false;
  const keys = Object.keys(e);
  if (keys.length !== ENTRY_KEYS.length || !ENTRY_KEYS.every((k) => keys.includes(k))) return false;
  const x = e as Record<string, unknown>;
  const text = (v: unknown) => typeof v === "string" && v.length <= MAX_TEXT;
  return (
    Number.isSafeInteger(x.seq) &&
    (x.seq as number) >= 0 &&
    typeof x.prevHash === "string" &&
    HEX64.test(x.prevHash) &&
    typeof x.hash === "string" &&
    HEX64.test(x.hash) &&
    typeof x.signature === "string" &&
    HEX128.test(x.signature) &&
    isTimestamp(x.timestamp) &&
    text(x.type) &&
    text(x.actor) &&
    text(x.subject) &&
    typeof x.payload === "object" &&
    x.payload !== null &&
    !Array.isArray(x.payload)
  );
}

/** Entries checked at once. Each check is an independent WebCrypto call, so a batch runs concurrently. */
const VERIFY_BATCH = 128;

/**
 * Check a run of entries: shape, sequence, hash chain, each hash, each signature.
 *
 * Each entry's hash and signature depend only on that entry, so they are checked
 * in parallel batches (about 8x faster than one call at a time on 800 entries).
 * The chain itself is then read in order, so the first entry that fails is still
 * the one reported, exactly as a sequential check would report it.
 */
export async function verifyEntries(entries: readonly LedgerEntry[], publicKey: CryptoKey): Promise<VerifyResult> {
  const checks: Array<{ hashOk: boolean; sigOk: boolean } | null> = new Array(entries.length).fill(null);
  for (let start = 0; start < entries.length; start += VERIFY_BATCH) {
    const batch = entries.slice(start, start + VERIFY_BATCH);
    const results = await Promise.all(batch.map((e) => checkOwn(e, publicKey)));
    results.forEach((r, i) => {
      checks[start + i] = r;
    });
  }
  let prev = GENESIS;
  for (const [i, e] of entries.entries()) {
    const broken = { ok: false, length: entries.length, brokenAt: i };
    const c = checks[i];
    if (!c || !wellFormed(e)) return broken;
    if (e.seq !== i || e.prevHash !== prev) return broken;
    if (!c.hashOk || !c.sigOk) return broken;
    prev = e.hash;
  }
  return { ok: true, length: entries.length };
}

/** One entry's own checks: its hash over its body, and its signature over the hash. Neither reads any other entry. */
async function checkOwn(e: unknown, publicKey: CryptoKey): Promise<{ hashOk: boolean; sigOk: boolean } | null> {
  if (!wellFormed(e)) return null;
  let hash: string;
  try {
    hash = await sha256Hex(bodyOf(e));
  } catch {
    return { hashOk: false, sigOk: false };
  }
  const hashOk = hash === e.hash;
  const sigOk = await crypto.subtle
    .verify({ name: "Ed25519" }, publicKey, unhex(e.signature), enc.encode(SIGNED_PREFIX + hash))
    .catch(() => false);
  return { hashOk, sigOk };
}

/** What GET /api/eon/ledger returns: everything needed to check the chain without E(O)N. */
export interface LedgerExport {
  head: string;
  entries: LedgerEntry[];
  /** Raw Ed25519 public key, hex. */
  publicKey: string;
}

/**
 * Verify an exported ledger offline, against the public key it carries. Also
 * checks that the stated head is the last entry's hash.
 */
export async function verifyExport(
  exp: LedgerExport,
  options: { expectedPublicKey?: string } = {},
): Promise<VerifyResult & { head?: string; pinned?: true }> {
  if (!exp || !Array.isArray(exp.entries) || typeof exp.publicKey !== "string" || !HEX64.test(exp.publicKey)) {
    return { ok: false, length: 0, brokenAt: 0 };
  }
  // Without a pinned key this only proves the file agrees with the key inside it. A pinned key proves which instance signed it.
  const pinned = options.expectedPublicKey !== undefined;
  if (pinned && options.expectedPublicKey?.toLowerCase() !== exp.publicKey.toLowerCase()) {
    return { ok: false, length: exp.entries.length, reason: "key-mismatch", pinned: true };
  }
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("raw", unhex(exp.publicKey), { name: "Ed25519" }, false, ["verify"]);
  } catch {
    return { ok: false, length: exp.entries.length, brokenAt: 0 };
  }
  const r = await verifyEntries(exp.entries, key);
  // `pinned` is only added when a key was pinned, so the default result shape stays as it was.
  const mark: { pinned?: true } = pinned ? { pinned: true } : {};
  if (!r.ok) return { ...r, ...mark };
  const head = exp.entries.at(-1)?.hash ?? GENESIS;
  if (exp.head !== head) return { ok: false, length: exp.entries.length, brokenAt: exp.entries.length, ...mark };
  return { ...r, head, ...mark };
}

export class Ledger {
  readonly entries: LedgerEntry[] = [];
  private readonly keys: CryptoKeyPair;
  /** True when the key comes from a seed, so it is the same across restarts. */
  readonly stable: boolean;

  private constructor(keys: CryptoKeyPair, stable: boolean) {
    this.keys = keys;
    this.stable = stable;
  }

  /**
   * A new signing key, or, with `seed`, the Ed25519 key that seed derives. The
   * same 32-byte seed gives the same public key across restarts, so a pinned
   * key keeps working; without one the key is new for each running instance.
   */
  static async create(seed?: Uint8Array): Promise<Ledger> {
    if (seed === undefined) {
      const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
      return new Ledger(keys, false);
    }
    if (seed.length !== ED25519_SEED_BYTES) throw new TypeError("The ledger seed must be 32 bytes.");
    // PKCS#8 wrapper for an Ed25519 private key: the seed is the inner OCTET STRING.
    const pkcs8 = new Uint8Array([...PKCS8_ED25519_PREFIX, ...seed]);
    // Extractable only long enough to read the public half back out as a JWK; the key is never exported further.
    const priv = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
    const jwk = (await crypto.subtle.exportKey("jwk", priv)) as JsonWebKey;
    const pub = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, { name: "Ed25519" }, true, ["verify"]);
    return new Ledger({ privateKey: priv, publicKey: pub }, true);
  }

  /**
   * Raw Ed25519 public key, hex. A ledger created without a seed belongs to
   * its running instance: a restart replays the log and re-signs with a new
   * key, while the hash chain stays the same. A seeded ledger keeps its key.
   */
  async publicKeyHex(): Promise<string> {
    return hex((await crypto.subtle.exportKey("raw", this.keys.publicKey)) as ArrayBuffer);
  }

  get head(): string {
    return this.entries.at(-1)?.hash ?? GENESIS;
  }

  async append(input: { timestamp: string; type: string; actor: string; subject: string; payload: Record<string, unknown> }) {
    // Refuse at write time what verification would refuse later, so the chain never holds an entry that cannot be checked.
    if (!input.payload || typeof input.payload !== "object" || Array.isArray(input.payload)) throw new TypeError("Ledger payloads are objects.");
    for (const field of [input.type, input.actor, input.subject]) {
      if (typeof field !== "string" || field.length > MAX_TEXT) throw new TypeError("Ledger type, actor and subject are short text.");
    }
    if (!isTimestamp(input.timestamp)) throw new TypeError("Ledger timestamps must be ISO 8601 UTC, as toISOString writes them.");
    const body: Body = { seq: this.entries.length, prevHash: this.head, ...input };
    const canonical = bodyOf(body);
    const hash = await sha256Hex(canonical);
    const sig = await crypto.subtle.sign({ name: "Ed25519" }, this.keys.privateKey, enc.encode(SIGNED_PREFIX + hash));
    const entry: LedgerEntry = { ...body, hash, signature: hex(sig) };
    this.entries.push(entry);
    return entry;
  }

  verify(): Promise<VerifyResult> {
    return verifyEntries(this.entries, this.keys.publicKey);
  }
}
