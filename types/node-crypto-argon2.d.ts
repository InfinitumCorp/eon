// Type declarations for Node's crypto.argon2* family, which ships in Node 24.7+
// (`node --experimental-strip-types` runs the repo's tests on Node 24/26) but is
// missing from the @types/node 22.x definitions this repo pins for its Worker
// target. Vendored from @types/node 26.6.12 (DefinitelyTyped), unmodified
// apart from indentation. When @types/node 22.x learns argon2, or the repo moves
// to types for a newer line, delete this file.
//
// `argon2Sync` is only called by third_party/inf512-v1/node.ts (Node runtime,
// never inside the Worker bundle). If Node rejects it at run time, that vendored
// file throws before any key material is derived.

import "node:crypto";

declare module "node:crypto" {
    type Argon2Algorithm = "argon2d" | "argon2i" | "argon2id";
    interface Argon2Parameters {
        message: BinaryLike;
        nonce: BinaryLike;
        parallelism: number;
        tagLength: number;
        memory: number;
        passes: number;
        secret?: BinaryLike | undefined;
        associatedData?: BinaryLike | undefined;
    }
    function argon2Sync(algorithm: Argon2Algorithm, parameters: Argon2Parameters): Buffer;
}
