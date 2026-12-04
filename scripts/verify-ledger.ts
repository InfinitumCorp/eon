/**
 * Check an exported E(O)N™ MIL ledger without E(O)N.
 *
 *   node --experimental-strip-types scripts/verify-ledger.ts eon-ledger-tick-12.json
 *
 *   node --experimental-strip-types scripts/verify-ledger.ts eon-ledger-tick-12.json --public-key <64 hex>
 *
 * The file is what GET /api/eon/ledger?role=teamlead returns (the console's
 * "Download ledger" button saves it). Checks every entry's sequence, hash
 * chain, SHA-256 hash and Ed25519 signature against the public key in the file,
 * and that the stated head is the last hash. Exit code 0 when it verifies.
 *
 * With --public-key the file must also be signed by that key, which is the
 * instance's key as recorded when the exercise ran. Without it the check only
 * proves the file agrees with the key inside it, not who signed it.
 */
import { readFileSync } from "node:fs";
import { verifyExport } from "../src/lib/eon/ledger.ts";

const args = process.argv.slice(2);
const pinAt = args.indexOf("--public-key");
const expectedPublicKey = pinAt === -1 ? undefined : args[pinAt + 1];
const valueAt = pinAt === -1 ? -1 : pinAt + 1;
const path = args.find((a, i) => a !== "--public-key" && i !== valueAt);
if (!path) {
  console.error("Usage: node --experimental-strip-types scripts/verify-ledger.ts <ledger.json> [--public-key <64 hex>]");
  process.exit(2);
}
if (pinAt !== -1 && !/^[0-9a-fA-F]{64}$/.test(expectedPublicKey ?? "")) {
  console.error("--public-key takes the 64-character hex key from the ledger file.");
  process.exit(2);
}

let data: unknown;
try {
  data = JSON.parse(readFileSync(path, "utf8"));
} catch (error) {
  console.error(`Could not read ${path}: ${error instanceof Error ? error.message : error}`);
  process.exit(2);
}

const r = await verifyExport(data as Parameters<typeof verifyExport>[0], { expectedPublicKey });
if (r.reason === "key-mismatch") {
  console.log(`NOT SIGNED BY THE PINNED KEY: the file's key is not ${expectedPublicKey}.`);
  process.exit(1);
}
if (r.ok) {
  console.log(`Verified: ${r.length} entries, head ${r.head}.`);
  if (!r.pinned) console.log("Note: checked against the key inside the file only. Pass --public-key to prove which instance signed it.");
} else {
  console.log(`BROKEN at entry ${r.brokenAt} of ${r.length}.`);
  process.exit(1);
}
