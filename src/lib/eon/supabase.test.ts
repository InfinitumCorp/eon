import assert from "node:assert/strict";
import { test } from "node:test";
import worker, { EonExercise, resetTeamLeadCache } from "../../worker.ts";
import { Exercise, MemoryStore, type Scheduler } from "./exercise.ts";
import { CLOCK_LIMIT_TICKS } from "./scenario.ts";
import { cidEnv, cidToken, testRealm } from "./cid-test-realm.ts";
import { EonDb, MAX_STALE_MS, type RunRecord, runKey, supabaseConfig, TeamLeadCache } from "./supabase.ts";

const URL_OK = "https://ivqiskeziohbbtkcvlun.supabase.co";
const KEY = "test-service-role-key";

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

/** A fake PostgREST: records calls, answers team_leads from `leads`. */
function fakeSupabase(leads: string[] = [], fail = false) {
  const calls: Call[] = [];
  const fetcher = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : null });
    if (fail) return new Response("down", { status: 503 });
    if (url.includes("/team_leads")) return Response.json(leads.map((email) => ({ email })));
    return new Response(null, { status: 201 });
  };
  return { calls, fetcher };
}

const noClock: Scheduler = { async set() {}, async clear() {} };

test("config needs both URL and key, and only accepts a supabase.co project URL", () => {
  assert.equal(supabaseConfig({}), null);
  assert.equal(supabaseConfig({ SUPABASE_URL: URL_OK }), null);
  assert.equal(supabaseConfig({ SUPABASE_URL: "http://evil.example", SUPABASE_SERVICE_ROLE_KEY: KEY }), null);
  assert.deepEqual(supabaseConfig({ SUPABASE_URL: `${URL_OK}/`, SUPABASE_SERVICE_ROLE_KEY: KEY }), { url: URL_OK, serviceKey: KEY });
});

test("every request targets the eon schema with the service-role key", async () => {
  const { calls, fetcher } = fakeSupabase(["Lead@Example.com"]);
  const db = new EonDb({ url: URL_OK, serviceKey: KEY }, fetcher);
  assert.deepEqual(await db.teamLeads(), ["lead@example.com"]);
  const c = calls[0];
  assert.equal(c.url, `${URL_OK}/rest/v1/team_leads?select=email&active=eq.true`);
  assert.equal(c.headers.get("accept-profile"), "eon");
  assert.equal(c.headers.get("content-profile"), "eon");
  assert.equal(c.headers.get("apikey"), KEY);
  assert.equal(c.headers.get("authorization"), `Bearer ${KEY}`);
});

test("requests that arrive during one roster refresh share that single Supabase call", async () => {
  const { calls, fetcher } = fakeSupabase(["lead@x.io"]);
  const db = new EonDb({ url: URL_OK, serviceKey: KEY }, fetcher);
  const cache = new TeamLeadCache(60_000);
  const answers = await Promise.all([1, 2, 3, 4, 5].map(() => cache.get(db, 0)));
  for (const a of answers) assert.deepEqual(a, ["lead@x.io"]);
  assert.equal(calls.length, 1, "five concurrent requests, one roster call");
});

test("the roster cache serves the last good list when Supabase fails, and never widens access", async () => {
  const good = fakeSupabase(["a@x.io"]);
  const cache = new TeamLeadCache(60_000);
  assert.deepEqual(await cache.get(new EonDb({ url: URL_OK, serviceKey: KEY }, good.fetcher), 0), ["a@x.io"]);
  assert.equal(good.calls.length, 1);
  assert.deepEqual(await cache.get(new EonDb({ url: URL_OK, serviceKey: KEY }, good.fetcher), 30_000), ["a@x.io"], "cached");
  assert.equal(good.calls.length, 1);
  const down = fakeSupabase([], true);
  assert.deepEqual(await cache.get(new EonDb({ url: URL_OK, serviceKey: KEY }, down.fetcher), 120_000), ["a@x.io"], "stale but not empty");
  assert.equal(down.calls.length, 1);
  assert.deepEqual(await cache.get(new EonDb({ url: URL_OK, serviceKey: KEY }, down.fetcher), 121_000), ["a@x.io"], "a failed lookup pauses retries too");
  assert.equal(down.calls.length, 1, "no second Supabase call inside the retry pause");
  assert.deepEqual(await cache.get(new EonDb({ url: URL_OK, serviceKey: KEY }, down.fetcher), MAX_STALE_MS - 1_000), ["a@x.io"], "still within the staleness bound");
  assert.deepEqual(await cache.get(new EonDb({ url: URL_OK, serviceKey: KEY }, down.fetcher), MAX_STALE_MS + 1_000), [], "past the bound a revoked lead is not trusted through an outage");
  assert.deepEqual(await new TeamLeadCache().get(new EonDb({ url: URL_OK, serviceKey: KEY }, down.fetcher)), [], "no list, no leads");
});

test("a cold roster cache that fails does not hammer Supabase on every request", async () => {
  const down = fakeSupabase([], true);
  const db = new EonDb({ url: URL_OK, serviceKey: KEY }, down.fetcher);
  const cache = new TeamLeadCache(60_000);
  // An outage at cold start: every request would otherwise wait on its own fetch.
  for (let t = 0; t < 3; t++) assert.deepEqual(await cache.get(db, t * 1_000), []);
  assert.equal(down.calls.length, 1, "the retry pause holds from the first failed lookup");
  assert.deepEqual(await cache.get(db, 5_000), [], "after the pause one more attempt is made");
  assert.equal(down.calls.length, 2);
  // Concurrent callers share the retry attempt instead of piling on.
  const [, , , shared] = await Promise.all([cache.get(db, 20_000), cache.get(db, 20_000), cache.get(db, 20_000), cache.get(db, 20_000)]);
  assert.deepEqual(shared, []);
  assert.equal(down.calls.length, 3);
});

test("reset archives the run that ended: timing, ticks and ledger head, no picture data", async () => {
  const exercise = new Exercise(new MemoryStore(), 7, noClock);
  let t = Date.parse("2026-11-07T10:00:00Z");
  exercise.now = () => t;
  const runs: RunRecord[] = [];
  exercise.archive = async (r) => {
    runs.push(r);
  };
  await exercise.act({ op: "sweep", role: "operator" });
  t += 60_000;
  await exercise.act({ op: "sweep", role: "teamlead" });
  const head = await exercise.read((eon) => eon.ledger.head);
  await exercise.act({ op: "reset", role: "teamlead", by: "lead@example.com" });
  assert.equal(runs.length, 1);
  const run = runs[0];
  assert.deepEqual(Object.keys(run).sort(), ["ended_at", "ended_by", "exercise", "ledger_head", "ledger_length", "ledger_ok", "reason", "started_at", "ticks"]);
  assert.equal(run.reason, "reset");
  assert.equal(run.ticks, 2);
  assert.equal(run.ledger_head, head);
  assert.match(run.ledger_head, /^[0-9a-f]{64}$/);
  assert.equal(run.ledger_ok, true);
  assert.equal(run.started_at, "2026-11-07T10:00:00.000Z");
  assert.equal(run.ended_at, "2026-11-07T10:01:00.000Z");
  assert.equal(run.ended_by, "lead@example.com");

  await exercise.act({ op: "reset", role: "teamlead" });
  assert.equal(runs.length, 1, "resetting an empty exercise archives nothing");
});

test("the run's start time survives a restart, and an archive failure never blocks reset", async () => {
  const store = new MemoryStore();
  const first = new Exercise(store, 7, noClock);
  first.now = () => Date.parse("2026-11-07T09:00:00Z");
  await first.act({ op: "sweep", role: "operator" });
  const again = new Exercise(store, 7, noClock);
  const runs: RunRecord[] = [];
  again.archive = async (r) => {
    runs.push(r);
    throw new Error("Supabase down");
  };
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    const r = await again.act({ op: "reset", role: "teamlead" });
    assert.equal(r.status, 200);
  } finally {
    console.error = original;
  }
  assert.equal(runs[0].started_at, "2026-11-07T09:00:00.000Z");
  assert.equal(errors.length, 1);
  assert.equal(await again.read((eon) => eon.tick), 0);
});

test("the clock's limit archives the run with no person named", async () => {
  const exercise = new Exercise(new MemoryStore(), 7, noClock);
  const runs: RunRecord[] = [];
  exercise.archive = async (r) => {
    runs.push(r);
  };
  await exercise.act({ op: "clock", role: "teamlead", on: true });
  for (let i = 0; i < CLOCK_LIMIT_TICKS + 2; i++) await exercise.tick();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].reason, "limit");
  assert.equal(runs[0].ticks, CLOCK_LIMIT_TICKS);
  assert.equal(runs[0].ended_by, null);
});

test("Worker: the Supabase roster clears a team lead TEAM_LEADS does not name", async () => {
  resetTeamLeadCache();
  const { calls, fetcher } = fakeSupabase(["second.lead@example.com"]);
  // Clearance applies once a Cumulus ID realm is configured, so sign real test tokens against a stub realm.
  const realm = await testRealm("roster-1");
  const env = {
    ...cidEnv(realm, { TEAM_LEADS: "first.lead@example.com" }),
    SUPABASE_URL: URL_OK,
    SUPABASE_SERVICE_ROLE_KEY: KEY,
    SUPABASE_FETCH: fetcher,
  };
  const ask = async (email: string) => {
    const token = await cidToken({ email }, realm);
    const res = await worker.fetch(new Request("http://x/api/eon/picture?role=operator", { headers: { authorization: `Bearer ${token}` } }), env);
    return ((await res.json()) as { clearance: string }).clearance;
  };
  assert.equal(await ask("first.lead@example.com"), "teamlead", "TEAM_LEADS still works, without a Supabase call");
  assert.equal(calls.length, 0);
  assert.equal(await ask("Second.Lead@example.com"), "teamlead");
  assert.equal(await ask("someone@example.com"), "operator");
  assert.equal(calls.length, 1, "roster fetched once and cached");
  resetTeamLeadCache();
});

test("Durable Object: with Supabase configured, reset posts the run to eon.exercise_runs", async () => {
  const { calls, fetcher } = fakeSupabase();
  const map = new Map<string, unknown>();
  const storage = {
    async list<T>({ prefix }: { prefix: string }) {
      return new Map([...map].filter(([k]) => k.startsWith(prefix))) as Map<string, T>;
    },
    async put<T>(k: string, v: T) {
      map.set(k, v);
    },
    async deleteAll() {
      map.clear();
    },
    async setAlarm() {},
    async deleteAlarm() {},
  };
  const object = new EonExercise({ storage }, { SUPABASE_URL: URL_OK, SUPABASE_SERVICE_ROLE_KEY: KEY, SUPABASE_FETCH: fetcher });
  const post = (path: string, body: unknown) => object.fetch(new Request(`http://x/api/eon/${path}`, { method: "POST", body: JSON.stringify(body) }));
  await post("sweep", { role: "operator" });
  assert.equal((await post("reset", { role: "teamlead" })).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${URL_OK}/rest/v1/exercise_runs?on_conflict=run_key`);
  assert.equal(calls[0].method, "POST");
  assert.equal((calls[0].body as RunRecord).reason, "reset");
  assert.equal((calls[0].body as RunRecord).ticks, 1);
});

test("team-lead grants: a grant is written with the granting subject, and a bad value never reaches the table", async () => {
  const f = fakeSupabase();
  const db = new EonDb({ url: URL_OK, serviceKey: KEY }, f.fetcher);
  await db.recordGrant({ email: " New.Lead@Example.com ", grantedBySubject: "sub-7", grantedByEmail: "lead@example.com", note: "ops" });
  const [call] = f.calls;
  assert.equal(call.method, "POST");
  assert.match(call.url, /\/rest\/v1\/team_lead_grants$/);
  assert.equal(call.headers.get("accept-profile"), "eon");
  assert.deepEqual(call.body, { email: "new.lead@example.com", granted_by_subject: "sub-7", granted_by_email: "lead@example.com", note: "ops" });

  await assert.rejects(db.recordGrant({ email: "not-an-email", grantedBySubject: "sub-7" }), /email must be an email address/);
  await assert.rejects(db.recordGrant({ email: "a@b.co", grantedBySubject: "   " }), /grantedBySubject/);
  await assert.rejects(db.recordGrant({ email: "a@b.co", grantedBySubject: "s", note: "x".repeat(281) }), /note/);
  assert.equal(f.calls.length, 1, "invalid grants make no request");
});

test("team-lead revocation marks only the open grant for that email, by the revoking subject", async () => {
  const f = fakeSupabase();
  const db = new EonDb({ url: URL_OK, serviceKey: KEY }, f.fetcher);
  await db.recordRevoke("Lead@Example.com", "sub-9");
  const [call] = f.calls;
  assert.equal(call.method, "PATCH");
  assert.match(call.url, /team_lead_grants\?email=eq\.lead%40example\.com&revoked_at=is\.null$/);
  const body = call.body as { revoked_at: string; revoked_by_subject: string };
  assert.equal(body.revoked_by_subject, "sub-9");
  assert.ok(!Number.isNaN(Date.parse(body.revoked_at)));
});

test("team-lead grant write failure surfaces as an error the caller can log", async () => {
  const db = new EonDb({ url: URL_OK, serviceKey: KEY }, fakeSupabase([], true).fetcher);
  await assert.rejects(db.recordGrant({ email: "a@b.co", grantedBySubject: "s" }), /failed: 503/);
});

const RUN: RunRecord = {
  exercise: "QUIETFIELD",
  started_at: "2026-11-07T09:00:00.000Z",
  ended_at: "2026-11-07T10:01:00.000Z",
  reason: "reset",
  ticks: 2,
  ledger_length: 9,
  ledger_head: "a".repeat(64),
  ledger_ok: true,
  ended_by: "lead@example.com",
};

/** A fetcher that answers each call from a script: a status, or "throw" for a network failure. */
function scripted(answers: Array<number | "throw">) {
  const calls: Call[] = [];
  const fetcher = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : null });
    const next = answers.shift() ?? 201;
    if (next === "throw") throw new TypeError("fetch failed");
    return new Response(null, { status: next });
  };
  return { calls, fetcher };
}

const noWait = { attempts: 3, baseMs: 1, sleep: async () => {} };

test("an archived run is an idempotent upsert keyed by a deterministic run_key", async () => {
  const f = scripted([201]);
  await new EonDb({ url: URL_OK, serviceKey: KEY }, f.fetcher).archiveRun(RUN, noWait);
  const [call] = f.calls;
  assert.match(call.url, /\/rest/);
  assert.match(call.url, /\/exercise_runs\?on_conflict=run_key$/);
  assert.match(String(call.headers.get("prefer")), /resolution=ignore-duplicates/);
  assert.equal((call.body as { run_key: string }).run_key, runKey(RUN));
  assert.equal(runKey(RUN), `QUIETFIELD:2026-11-07T10:01:00.000Z:${"a".repeat(64)}`);
  assert.notEqual(runKey({ ...RUN, ledger_head: "b".repeat(64) }), runKey(RUN), "a different ledger is a different run");
});

test("an archive write that times out or hits a 503 is retried, and the retry reuses the same key", async () => {
  const sleeps: number[] = [];
  const f = scripted(["throw", 503, 201]);
  await new EonDb({ url: URL_OK, serviceKey: KEY }, f.fetcher).archiveRun(RUN, { attempts: 3, baseMs: 10, sleep: async (ms) => void sleeps.push(ms) });
  assert.equal(f.calls.length, 3);
  const keys = new Set(f.calls.map((c) => (c.body as { run_key: string }).run_key));
  assert.equal(keys.size, 1, "every try carries the same key, so a duplicate is ignored");
  assert.deepEqual(sleeps, [10, 20]);
});

test("an archive refusal that will not change on retry fails at once", async () => {
  const f = scripted([400, 201]);
  await assert.rejects(new EonDb({ url: URL_OK, serviceKey: KEY }, f.fetcher).archiveRun(RUN, noWait), /failed: 400/);
  assert.equal(f.calls.length, 1);
});

test("an archive that keeps failing gives up after the last try", async () => {
  const f = scripted([502, 502, 502, 201]);
  await assert.rejects(new EonDb({ url: URL_OK, serviceKey: KEY }, f.fetcher).archiveRun(RUN, noWait), /failed: 502/);
  assert.equal(f.calls.length, 3);
});

test("a rate-limited archive write (429) is retried", async () => {
  const f = scripted([429, 201]);
  await new EonDb({ url: URL_OK, serviceKey: KEY }, f.fetcher).archiveRun(RUN, noWait);
  assert.equal(f.calls.length, 2);
});
