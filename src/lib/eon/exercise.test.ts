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

test("a clock tick that fails to commit still books the next tick, so a running clock does not stop for good", async () => {
  const inner = new MemoryStore();
  let failNextTick = false;
  const store = {
    load: () => inner.load(),
    append: async (seq: number, action: Parameters<MemoryStore["append"]>[1]) => {
      if (action.op === "tick" && failNextTick) {
        failNextTick = false;
        throw new Error("storage unavailable");
      }
      return inner.append(seq, action);
    },
    clear: () => inner.clear(),
  };
  const armed: number[] = [];
  let cleared = 0;
  const scheduler = {
    set: async (atMs: number) => void armed.push(atMs),
    clear: async () => void (cleared += 1),
  };
  const live = new Exercise(store, 7, scheduler);
  assert.equal((await live.act({ op: "clock", role: "teamlead", on: true })).status, 200);
  const before = armed.length;
  failNextTick = true;
  await assert.rejects(live.tick(), /storage unavailable/);
  assert.ok(armed.length > before, "the next tick is booked after the failed one");
  assert.equal(cleared, 0, "a running clock is not cleared by the failure");
  // The rebuilt exercise keeps ticking on the next alarm.
  assert.ok(await live.tick(), "the next tick runs");
});
