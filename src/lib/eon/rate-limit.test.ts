import assert from "node:assert/strict";
import { test } from "node:test";
import { FixedWindowLimiter } from "./rate-limit.ts";

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

test("a key may make `limit` requests in a window, then is refused until the window closes", () => {
  const c = clock();
  const l = new FixedWindowLimiter(3, 60_000, c.now);
  assert.deepEqual(l.take("a"), { ok: true, remaining: 2 });
  assert.deepEqual(l.take("a"), { ok: true, remaining: 1 });
  assert.deepEqual(l.take("a"), { ok: true, remaining: 0 });
  const refused = l.take("a");
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.retryAfterSec, 60);
  c.advance(59_000);
  const still = l.take("a");
  assert.equal(still.ok, false);
  if (!still.ok) assert.equal(still.retryAfterSec, 1, "the wait is rounded up to whole seconds");
  c.advance(1_000);
  assert.deepEqual(l.take("a"), { ok: true, remaining: 2 }, "a new window starts a fresh count");
});

test("keys are counted separately", () => {
  const l = new FixedWindowLimiter(1, 1_000, clock().now);
  assert.equal(l.take("person-a").ok, true);
  assert.equal(l.take("person-a").ok, false);
  assert.equal(l.take("person-b").ok, true, "another person is not held back by person-a");
});

test("a refused request still counts, so a flood stays refused for the rest of the window", () => {
  const c = clock();
  const l = new FixedWindowLimiter(2, 10_000, c.now);
  for (let i = 0; i < 50; i += 1) l.take("flood");
  c.advance(9_999);
  assert.equal(l.take("flood").ok, false);
});

test("the map stays bounded: closed windows are dropped, then the oldest key", () => {
  const c = clock();
  const l = new FixedWindowLimiter(5, 1_000, c.now, 3);
  l.take("k1");
  l.take("k2");
  l.take("k3");
  assert.equal(l.size, 3);
  c.advance(1_000);
  l.take("k4");
  assert.equal(l.size, 1, "closed windows are dropped when the map is full");
  l.take("x1");
  l.take("x2");
  l.take("x3");
  assert.equal(l.size, 3);
  l.take("x4");
  assert.equal(l.size, 3, "with every window open, the oldest key is dropped, never the map grown");
});

test("when the map is full, the least recently used key goes, not one that is active again", () => {
  const c = clock();
  const l = new FixedWindowLimiter(5, 60_000, c.now, 2);
  l.take("a"); // window opens at t0
  c.advance(100);
  l.take("b"); // b is still inside its window when c arrives
  c.advance(59_900);
  l.take("a"); // a's window has closed and reopened: a is now the most recent key
  c.advance(50);
  l.take("c"); // the map is full and nothing has expired: b is the least recently used, so b goes
  assert.equal(l.size, 2);
  assert.deepEqual(l.take("a"), { ok: true, remaining: 3 }, "a kept its count: it was not evicted and recounted");
});

test("bad settings are refused at construction", () => {
  assert.throws(() => new FixedWindowLimiter(0, 1_000), RangeError);
  assert.throws(() => new FixedWindowLimiter(1.5, 1_000), RangeError);
  assert.throws(() => new FixedWindowLimiter(1, 0), RangeError);
  assert.throws(() => new FixedWindowLimiter(1, 1_000, Date.now, 0), RangeError);
});
