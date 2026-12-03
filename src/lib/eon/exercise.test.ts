import assert from "node:assert/strict";
import { test } from "node:test";
import { Exercise, MemoryStore } from "./exercise.ts";

test("an action the ledger refuses is not logged and leaves live state equal to a replay of the log", async () => {
  const store = new MemoryStore();
  const live = new Exercise(store);
  await live.act({ op: "sweep", role: "operator" });
  // Ledger text is capped at 256 characters, so the append is refused after the service has run the request.
  const longTrack = "T".repeat(300);
  await assert.rejects(live.act({ op: "engage", role: "operator", track: longTrack, method: "disrupt" }));
  assert.equal(store.log.length, 1, "the refused action is not in the log");

  // The live exercise must keep working and agree with a fresh replay of the same log.
  await live.act({ op: "sweep", role: "operator" });
  const replayed = new Exercise(store);
  assert.deepEqual(
    await live.read((eon) => eon.picture("operator")),
    await replayed.read((eon) => eon.picture("operator")),
    "the live picture matches a fresh replay of the log",
  );
});
