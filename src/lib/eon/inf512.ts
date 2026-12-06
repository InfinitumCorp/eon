import type { Action } from "./exercise.ts";
import { openGcm, sealGcm } from "../../../third_party/inf512-v1/web.js";
import { infoString, Inf5Error } from "../../../third_party/inf512-v1/format.js";

/**
 * inf512-v1 (512-bit key material) at rest for the E(O)N™ MIL action log.
 *
 * The exercise persists one thing: its ordered action log, in Durable Object
 * SQLite storage on Cloudflare or in memory locally. This module seals every
 * log entry with AES-256-GCM from the vendored reference implementation
 * (third_party/inf512-v1): the 512-bit master key is HKDF-SHA-512-split with a
 * fresh 32-byte salt per entry, and the entry's sequence number is bound into
 * the info string, so removing, reordering or copying an envelope to another
 * slot fails authentication on load.
 *
 * There is no XTS here on purpose: the Worker/browser runtime has WebCrypto,
 * and XTS is not faked. Envelopes are the frozen GCM form (alg 1).
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Info string for one action-log entry; the sequence number is the record id. */
export function actionInfo(seq: number): string {
  return infoString("eon", "action-log", String(seq));
}

export function toHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

export function fromHex(s: string): Uint8Array<ArrayBuffer> {
  if (s.length % 2 !== 0) throw new Error("hex string has odd length");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Read the 512-bit master key from configuration: 64 bytes as hex (128 chars)
 * or base64 (88 chars). Set it with `wrangler secret put INF512_MASTER_KEY`
 * (or the environment variable in local runs). A malformed value fails loudly;
 * a missing one falls back to plaintext with a single warning.
 */
export function inf512Master(source: { INF512_MASTER_KEY?: string } | undefined, warn = true): Uint8Array<ArrayBuffer> | null {
  const raw = source?.INF512_MASTER_KEY?.trim();
  if (!raw) {
    if (warn && !warnedNoKey) {
      warnedNoKey = true;
      console.warn("E(O)N: INF512_MASTER_KEY is not set; the action log is stored unencrypted.");
    }
    return null;
  }
  return parseMaster(raw);
}

let warnedNoKey = false;

/** Tests reset the once-per-process warning. */
export function resetInf512Warnings(): void {
  warnedNoKey = false;
}

/** Parse a configured key: hex or base64, exactly 64 bytes. */
export function parseMaster(raw: string): Uint8Array<ArrayBuffer> {
  if (/^[0-9a-fA-F]{128}$/.test(raw)) return fromHex(raw.toLowerCase());
  const b64 = /^[A-Za-z0-9+/]+={0,2}$/.test(raw) ? raw : "";
  if (b64) {
    const bin = atob(b64);
    if (bin.length === 64) {
      const out = new Uint8Array(64);
      for (let i = 0; i < 64; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
  }
  throw new Error("INF512_MASTER_KEY must be 64 bytes as 128 hex chars or base64");
}

/** Generate a fresh master key (Node or Workers; both have crypto.getRandomValues). */
export function randomMaster(): Uint8Array<ArrayBuffer> {
  const k = new Uint8Array(64);
  crypto.getRandomValues(k);
  return k;
}

/** How a sealed entry sits in storage next to where a plain Action used to sit. */
export interface SealedRecord {
  /** Marks the record as an INF5 envelope. Plain actions never carry this field. */
  inf5: true;
  /** The frozen INF5 GCM envelope, hex (header|salt|nonce|ct|tag). */
  env: string;
}

export function isSealed(value: unknown): value is SealedRecord {
  return typeof value === "object" && value !== null && (value as SealedRecord).inf5 === true && typeof (value as SealedRecord).env === "string";
}

async function sealRecord(master: Uint8Array, seq: number, action: Action): Promise<SealedRecord> {
  const env = await sealGcm(master, actionInfo(seq), enc.encode(JSON.stringify(action)));
  return { inf5: true, env: toHex(env) };
}

/**
 * The action log, sealed at rest. Reads back plain (legacy) entries written
 * before inf512-v1 and re-seals them, so a log migrates on first read after the
 * key appears. Without a master key nothing is sealed and behaviour is exactly
 * what it was before, plus one warning.
 *
 * Sequence numbers come from the storage key (`a:000000001`), matching the
 * convention in exercise.ts, and are bound into the info string of every
 * envelope.
 */
export class SealedActionStore {
  private readonly master: Uint8Array<ArrayBuffer> | null;
  /** Raw record storage: Durable Object storage, or a Map stand-in in tests. */
  private readonly storage: {
    list<T>(options: { prefix: string }): Promise<Map<string, T>>;
    put<T>(key: string, value: T): Promise<void>;
    deleteAll(): Promise<void>;
  };

  constructor(
    storage: {
      list<T>(options: { prefix: string }): Promise<Map<string, T>>;
      put<T>(key: string, value: T): Promise<void>;
      deleteAll(): Promise<void>;
    },
    master: Uint8Array<ArrayBuffer> | null,
  ) {
    this.storage = storage;
    this.master = master;
  }

  private static storageKey(seq: number): string {
    return `a:${String(seq).padStart(9, "0")}`;
  }

  private static seqOf(storageKey: string): number {
    const n = Number.parseInt(storageKey.slice(2), 10);
    if (!Number.isInteger(n) || n < 0) throw new Error(`bad action-log key ${storageKey}`);
    return n;
  }

  async load(): Promise<Action[]> {
    const entries = await this.storage.list<unknown>({ prefix: "a:" });
    const keys = [...entries.keys()].sort();
    const actions: Action[] = [];
    for (const k of keys) {
      const value = entries.get(k);
      if (isSealed(value)) {
        if (!this.master) throw new Inf5Error("sealed action log present but INF512_MASTER_KEY is not set");
        const pt = await openGcm(this.master, actionInfo(SealedActionStore.seqOf(k)), fromHex(value.env));
        actions.push(JSON.parse(dec.decode(pt)) as Action);
      } else {
        // Legacy plaintext from before inf512-v1: readable as-is, migrated below.
        actions.push(value as Action);
        if (this.master) {
          try {
            await this.storage.put(k, await sealRecord(this.master, SealedActionStore.seqOf(k), value as Action));
          } catch (error) {
            console.warn(`E(O)N: could not migrate log entry ${k}:`, error instanceof Error ? error.message : error);
          }
        }
      }
    }
    return actions;
  }

  async append(seq: number, action: Action): Promise<void> {
    if (!this.master) {
      await this.storage.put(SealedActionStore.storageKey(seq), action);
      return;
    }
    // Fresh salt per entry => fresh subkey per entry; seq is in the info string.
    await this.storage.put(SealedActionStore.storageKey(seq), await sealRecord(this.master, seq, action));
  }

  async clear(): Promise<void> {
    await this.storage.deleteAll();
  }
}

/**
 * Map-backed record storage for local runs and tests, standing in for Durable
 * Object storage. Same shape SealedActionStore needs.
 */
export class MemoryRecordStorage {
  readonly map = new Map<string, unknown>();
  async list<T>(options: { prefix: string }): Promise<Map<string, T>> {
    return new Map([...this.map].filter(([k]) => k.startsWith(options.prefix))) as Map<string, T>;
  }
  async put<T>(key: string, value: T): Promise<void> {
    this.map.set(key, structuredClone(value));
  }
  async deleteAll(): Promise<void> {
    this.map.clear();
  }
}
