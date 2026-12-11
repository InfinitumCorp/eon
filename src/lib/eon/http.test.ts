import assert from "node:assert/strict";
import { test } from "node:test";
import { Exercise, MemoryStore } from "./exercise.ts";
import { readCappedText } from "./body.ts";
import { API_VERSION, CLEARANCE_HEADER, MAX_BODY_BYTES, PERSON_HEADER, handleEonRequest } from "./http.ts";

/** Calls the HTTP contract directly, against a fresh in-memory exercise. */
function call(method: string, path: string, opts: { body?: unknown; query?: string; headers?: Record<string, string> } = {}) {
  const exercise = new Exercise(new MemoryStore());
  const url = `http://x/api/eon/${path}${opts.query ? `?${opts.query}` : ""}`;
  const init: RequestInit = { method, headers: { ...(opts.headers ?? {}) } };
  if (opts.body !== undefined) {
    init.body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    (init.headers as Record<string, string>)["content-type"] = "application/json";
  }
  return handleEonRequest(new Request(url, init), path.split("?")[0], exercise);
}

const LEAD = { [CLEARANCE_HEADER]: "teamlead" };
const OPERATOR = { [CLEARANCE_HEADER]: "operator" };

test("GET: a missing or unknown role is a 400", async () => {
  assert.equal((await call("GET", "picture")).status, 400);
  assert.equal((await call("GET", "picture", { query: "role=admin" })).status, 400);
  assert.equal((await call("GET", "ledger", { query: "role=nobody", headers: LEAD })).status, 400);
});

test("GET: a missing wrist unit is a 400 and an unknown unit is a 404", async () => {
  assert.equal((await call("GET", "wrist")).status, 400);
  assert.equal((await call("GET", "wrist", { query: "unit=eon-99" })).status, 404);
});

test("GET: an over-long wrist unit is a 400 that says it is too long, not that it is missing", async () => {
  const r = await call("GET", "wrist", { query: `unit=${"x".repeat(65)}` });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /too long/);
});

test("GET: operators are refused the ledger, the report and team-lead views with a 403", async () => {
  assert.equal((await call("GET", "ledger", { query: "role=teamlead", headers: OPERATOR })).status, 403);
  assert.equal((await call("GET", "report", { query: "role=teamlead", headers: OPERATOR })).status, 403);
  assert.equal((await call("GET", "picture", { query: "role=teamlead", headers: OPERATOR })).status, 403);
  assert.equal((await call("GET", "ledger", { query: "role=operator", headers: LEAD })).status, 403, "the ledger is team lead only even for a lead");
});

test("GET report: format=md is a Markdown download for the team lead; operators are refused", async () => {
  const r = await call("GET", "report", { query: "role=teamlead&format=md", headers: LEAD });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /^text\/markdown/);
  assert.match(r.headers.get("content-disposition") ?? "", /attachment; filename="eon-after-action-quietfield\.md"/);
  assert.match(await r.text(), /^# After-action report: QUIETFIELD/);
  assert.equal((await call("GET", "report", { query: "role=teamlead&format=md", headers: OPERATOR })).status, 403);
});

test("GET report: an unknown format is a 400 that names the choices; json stays the default", async () => {
  const bad = await call("GET", "report", { query: "role=teamlead&format=pdf", headers: LEAD });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /json or md/);
  const dflt = await call("GET", "report", { query: "role=teamlead", headers: LEAD });
  assert.equal(dflt.status, 200);
  assert.match(dflt.headers.get("content-type") ?? "", /application\/json/);
});

test("GET: cleared team leads read the ledger, report and picture", async () => {
  assert.equal((await call("GET", "ledger", { query: "role=teamlead", headers: LEAD })).status, 200);
  assert.equal((await call("GET", "report", { query: "role=teamlead", headers: LEAD })).status, 200);
  assert.equal((await call("GET", "picture", { query: "role=operator", headers: OPERATOR })).status, 200);
});

test("unknown paths are a 404 for both GET and POST", async () => {
  assert.equal((await call("GET", "nope")).status, 404);
  assert.equal((await call("POST", "nope", { body: { role: "operator" } })).status, 404);
  assert.equal((await call("PUT", "nope", { body: { role: "operator" } })).status, 404, "an unknown path is a 404 whatever the method");
});

test("a known path with the wrong method is a 405 that names the method it takes", async () => {
  const put = await call("PUT", "sweep", { body: { role: "operator" } });
  assert.equal(put.status, 405);
  assert.equal(put.headers.get("allow"), "POST");
  const getSweep = await call("GET", "sweep");
  assert.equal(getSweep.status, 405);
  assert.equal(getSweep.headers.get("allow"), "POST");
  const postPicture = await call("POST", "picture", { body: { role: "operator" } });
  assert.equal(postPicture.status, 405);
  assert.equal(postPicture.headers.get("allow"), "GET");
  assert.equal((await call("DELETE", "health")).headers.get("allow"), "GET");
});

test("POST: a body that is not JSON is read as empty, so the role is missing and the answer is a 400", async () => {
  assert.equal((await call("POST", "sweep", { body: "{not json" })).status, 400);
});

test("POST: bad field values are a 400 before any action runs", async () => {
  assert.equal((await call("POST", "sweep", { body: {} })).status, 400);
  assert.equal((await call("POST", "emcon", { body: { role: "teamlead", unitId: "eon-1", profile: "loud" }, headers: LEAD })).status, 400);
  assert.equal((await call("POST", "engagements", { body: { role: "operator", track: "x", method: "jam" } })).status, 400);
  assert.equal((await call("POST", "decisions", { body: { role: "teamlead", engagementId: "e1", decision: "maybe" }, headers: LEAD })).status, 400);
  assert.equal((await call("POST", "scan", { body: { role: "operator", unitId: "eon-1", mode: "fast" } })).status, 400);
  assert.equal((await call("POST", "quarantine", { body: { role: "teamlead", unitId: "eon-1", on: "yes" }, headers: LEAD })).status, 400);
  assert.equal((await call("POST", "clock", { body: { role: "teamlead", on: "true" }, headers: LEAD })).status, 400);
  assert.equal((await call("POST", "ack", { body: { role: "operator" } })).status, 400);
});

test("POST: a team-lead-only action sent by an operator sign-in is refused with a 403 before it runs", async () => {
  for (const path of ["emcon", "decisions", "quarantine", "clock", "reset"]) {
    const body = { role: "teamlead", unitId: "eon-1", profile: "silent", engagementId: "e1", decision: "approve", on: true };
    const r = await call("POST", path, { body, headers: OPERATOR });
    assert.equal(r.status, 403, `${path} must be refused for an operator sign-in`);
  }
});

test("POST: an operator's attempt at a team-lead action in the body is a 403", async () => {
  assert.equal((await call("POST", "emcon", { body: { role: "operator", unitId: "eon-1", profile: "silent" } })).status, 403);
  assert.equal((await call("POST", "reset", { body: { role: "operator" } })).status, 403);
  assert.equal((await call("POST", "clock", { body: { role: "operator", on: true } })).status, 403);
});

test("POST: ordinary operator actions succeed with a 200 for a known unit", async () => {
  assert.equal((await call("POST", "sweep", { body: { role: "operator" }, headers: OPERATOR })).status, 200);
  assert.equal((await call("POST", "scan", { body: { role: "operator", unitId: "eon-1", mode: "economy" }, headers: OPERATOR })).status, 200);
  assert.equal((await call("POST", "battery", { body: { role: "operator", unitId: "eon-1" }, headers: OPERATOR })).status, 200);
});

test("POST: an unknown unit or alert is a 404 and an unknown engagement is a 409", async () => {
  assert.equal((await call("POST", "battery", { body: { role: "operator", unitId: "eon-99" } })).status, 404);
  assert.equal((await call("POST", "ack", { body: { role: "operator", alertId: "nope" } })).status, 404);
  assert.equal((await call("POST", "decisions", { body: { role: "teamlead", engagementId: "nope", decision: "approve" }, headers: LEAD })).status, 409);
});

test("POST: an engagement on a track that is not there is refused with a 409", async () => {
  assert.equal((await call("POST", "engagements", { body: { role: "operator", track: "no-such-track", method: "disrupt" }, headers: OPERATOR })).status, 409);
});

test("POST: a team lead with no clearance header (a local run) is not refused", async () => {
  assert.equal((await call("POST", "emcon", { body: { role: "teamlead", unitId: "eon-1", profile: "reduced" } })).status, 200);
});

test("the person header is attached to actions and echoed to the viewer", async () => {
  const r = await call("GET", "picture", { query: "role=operator", headers: { ...OPERATOR, [PERSON_HEADER]: "op@example.com" } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).viewer, "op@example.com");
});

test("POST: a JSON body that is not an object (null, array, number, string) is a 400, never a 500", async () => {
  for (const body of ["null", "[]", "42", '"sweep"']) {
    assert.equal((await call("POST", "sweep", { body })).status, 400, `body ${body} must be a 400`);
  }
});

test("GET: health, the ODIN feed and /me answer without a role", async () => {
  const health = await call("GET", "health");
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
  assert.equal((await call("GET", "feed/odin")).status, 200);
  const me = await call("GET", "me", { headers: { ...OPERATOR, [PERSON_HEADER]: "op@example.com" } });
  assert.equal(me.status, 200);
  const body = await me.json();
  assert.equal(body.viewer, "op@example.com");
  assert.equal(body.teamLead, false, "an operator sign-in is not a team lead");
});

test("POST: a team lead can quarantine a device and start and stop the clock; an operator cannot", async () => {
  assert.equal((await call("POST", "quarantine", { body: { role: "teamlead", unitId: "eon-1", on: true }, headers: LEAD })).status, 200);
  assert.equal((await call("POST", "quarantine", { body: { role: "operator", unitId: "eon-1", on: true }, headers: OPERATOR })).status, 403, "operators may not quarantine");
  assert.equal((await call("POST", "clock", { body: { role: "teamlead", on: true }, headers: LEAD })).status, 200);
  assert.equal((await call("POST", "clock", { body: { role: "teamlead", on: false }, headers: LEAD })).status, 200);
});

test("POST: a body over 8 KB is a 413 before it is parsed, whether or not it declares its length", async () => {
  const big = JSON.stringify({ role: "operator", note: "x".repeat(9000) });
  assert.equal((await call("POST", "sweep", { body: big, headers: OPERATOR })).status, 413);
  const declared = new Request("http://x/api/eon/sweep", { method: "POST", body: big, headers: { "content-length": String(big.length), "content-type": "application/json" } });
  assert.equal((await handleEonRequest(declared, "sweep", new Exercise(new MemoryStore()))).status, 413);
});

test("POST: malformed JSON is read as empty and answers 400", async () => {
  assert.equal((await call("POST", "sweep", { body: "{\"role\":" })).status, 400);
});

test("GET: health answers 503 when the ledger no longer verifies, so a status-code probe sees it", async () => {
  const exercise = new Exercise(new MemoryStore());
  assert.equal((await handleEonRequest(new Request("http://x/api/eon/health"), "health", exercise)).status, 200);
  await exercise.read((eon) => {
    (eon.ledger.entries[0] as unknown as Record<string, unknown>).timestamp = "tampered";
  });
  const broken = await handleEonRequest(new Request("http://x/api/eon/health"), "health", exercise);
  assert.equal(broken.status, 503);
  assert.equal((await broken.json()).ok, false);
});

test("readCappedText: a chunked body with no declared length is cut off at the limit and the rest is never read", async () => {
  let pulled = 0;
  const chunks = Array.from({ length: 100 }, () => new Uint8Array(1024));
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks[pulled++];
      if (next) controller.enqueue(next);
      else controller.close();
    },
  });
  const request = new Request("http://x/api/eon/sweep", { method: "POST", body: stream, duplex: "half" } as RequestInit);
  assert.equal(await readCappedText(request, 4096), null);
  assert.ok(pulled < 100, `reading stopped early (pulled ${pulled} of 100 chunks)`);
});

test("readCappedText: a body exactly at the limit is read whole, and an empty body is an empty string", async () => {
  const exact = "a".repeat(64);
  assert.equal(await readCappedText(new Request("http://x/", { method: "POST", body: exact }), 64), exact);
  assert.equal(await readCappedText(new Request("http://x/", { method: "POST", body: "" }), MAX_BODY_BYTES), "");
  assert.equal(await readCappedText(new Request("http://x/", { method: "POST", body: "é".repeat(3) }), MAX_BODY_BYTES), "é".repeat(3), "multi-byte text decodes intact");
});

test("POST: the 8 KB limit is inclusive: a body of exactly MAX_BODY_BYTES is parsed, one byte more is a 413", async () => {
  const pad = (n: number) => JSON.stringify({ role: "operator", note: "x".repeat(n) });
  const base = pad(0).length;
  const atLimit = pad(MAX_BODY_BYTES - base);
  assert.equal(new TextEncoder().encode(atLimit).byteLength, MAX_BODY_BYTES);
  assert.equal((await call("POST", "sweep", { body: atLimit, headers: OPERATOR })).status, 200);
  assert.equal((await call("POST", "sweep", { body: pad(MAX_BODY_BYTES - base + 1), headers: OPERATOR })).status, 413);
});

test("POST: an unexpected server error answers a fixed 500 message and never echoes the internal detail", async () => {
  const failing = {
    act: async () => {
      throw new Error("SQLITE_CORRUPT: /private/storage/page 17 at 0xdeadbeef");
    },
  } as unknown as Exercise;
  const originalError = console.error;
  console.error = () => {};
  try {
    const r = await handleEonRequest(new Request("http://x/api/eon/sweep", { method: "POST", body: JSON.stringify({ role: "operator" }), headers: { "content-type": "application/json" } }), "sweep", failing);
    assert.equal(r.status, 500);
    const body = await r.json();
    assert.equal(body.error, "The exercise backend failed.");
    assert.doesNotMatch(JSON.stringify(body), /SQLITE|private|deadbeef/);
  } finally {
    console.error = originalError;
  }
});

test("HEAD: a GET route answers the same status with no body, so an uptime probe sees the real answer", async () => {
  const health = await call("HEAD", "health");
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("cache-control"), "no-store");
  assert.equal(await health.text(), "");
  const picture = await call("HEAD", "picture", { query: "role=operator", headers: OPERATOR });
  assert.equal(picture.status, 200);
  assert.equal(await picture.text(), "");
  assert.equal((await call("HEAD", "picture", { query: "role=nobody" })).status, 400, "a HEAD keeps the GET status for a bad role");
  assert.equal((await call("HEAD", "wrist", { query: "unit=eon-99" })).status, 404);
});

test("HEAD: a POST route is still a 405 naming POST, and an unknown path is a 404", async () => {
  const sweep = await call("HEAD", "sweep");
  assert.equal(sweep.status, 405);
  assert.equal(sweep.headers.get("allow"), "POST");
  assert.equal((await call("HEAD", "nope")).status, 404);
});

test("GET: /version describes the contract version, its routes and the retired paths, with no sign-in data", async () => {
  const r = await call("GET", "version");
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.api.version, API_VERSION);
  assert.equal(body.api.schema, `eon-mil-api/${API_VERSION}`);
  assert.equal(body.limits.postBodyBytes, MAX_BODY_BYTES);
  assert.ok(body.routes.GET.includes("version") && body.routes.GET.includes("picture"));
  assert.ok(body.routes.POST.includes("sweep") && !body.routes.POST.includes("version"));
  assert.deepEqual(body.retired, [{ path: "/health", retiredIn: "1", use: "/api/eon/health" }]);
  assert.equal(body.viewer, undefined);
});

test("GET: /version lists exactly the routes the router serves, so the list cannot drift", async () => {
  const body = await (await call("GET", "version")).json();
  for (const path of body.routes.GET) {
    if (path === "") continue;
    const r = await call("GET", path, { query: "role=teamlead&unit=eon-1", headers: LEAD });
    assert.notEqual(r.status, 404, `GET ${path} is listed but not served`);
  }
  for (const path of body.routes.POST) {
    const r = await call("POST", path, { body: {} });
    assert.notEqual(r.status, 404, `POST ${path} is listed but not served`);
  }
});

test("HEAD: /version answers 200 with no body", async () => {
  const r = await call("HEAD", "version");
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "");
});

test("GET: /metrics returns counts for any signed-in reader, with no positions, detections or ledger text", async () => {
  const r = await call("GET", "metrics", { headers: OPERATOR });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.ok, true);
  assert.equal(body.api.version, API_VERSION);
  assert.equal(body.tick, 0);
  assert.equal(body.clockOn, false);
  assert.ok(body.ledgerLength >= 1, "the exercise's opening entry is on the ledger");
  assert.equal(body.engagements.total, 0);
  assert.equal(body.units.total, 4);
  const text = JSON.stringify(body);
  for (const secret of ["truePos", "reportedPos", "payload", "detections", "entries", "publicKey"]) {
    assert.ok(!text.includes(`"${secret}"`), `metrics must not carry ${secret}`);
  }
});

test("GET: /metrics counts the sweep and rejects a write", async () => {
  const exercise = new Exercise(new MemoryStore());
  const sweep = await handleEonRequest(new Request("http://x/api/eon/sweep", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "operator" }) }), "sweep", exercise);
  assert.equal(sweep.status, 200);
  const metrics = await (await handleEonRequest(new Request("http://x/api/eon/metrics"), "metrics", exercise)).json();
  assert.equal(metrics.tick, 1);
  const post = await call("POST", "metrics", { body: { role: "operator" } });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET");
});

test("GET ledger: no paging parameters returns the whole ledger with no page block", async () => {
  const body = await (await call("GET", "ledger", { query: "role=teamlead", headers: LEAD })).json();
  assert.equal(body.page, undefined);
  assert.equal(body.entries.length, body.length);
});

test("GET ledger: since and limit return one page with a cursor that reaches the end", async () => {
  const whole = await (await call("GET", "ledger", { query: "role=teamlead", headers: LEAD })).json();
  const first = await (await call("GET", "ledger", { query: "role=teamlead&since=0&limit=1", headers: LEAD })).json();
  assert.equal(first.entries.length, 1);
  assert.equal(first.entries[0].seq, 0);
  assert.equal(first.page.nextSince, 1);
  assert.equal(first.page.complete, whole.length === 1);
  assert.equal(first.length, whole.length, "the page still reports the whole chain length");
  assert.equal(first.head, whole.head, "the page still reports the chain head");

  const rest = await (await call("GET", "ledger", { query: `role=teamlead&since=${first.page.nextSince}&limit=500`, headers: LEAD })).json();
  assert.equal(rest.entries.length, whole.length - 1);
  assert.equal(rest.page.complete, true);
});

test("GET ledger: a since past the end is an empty, complete page, not an error", async () => {
  const body = await (await call("GET", "ledger", { query: "role=teamlead&since=999999", headers: LEAD })).json();
  assert.equal(body.entries.length, 0);
  assert.equal(body.page.complete, true);
});

test("GET ledger/head: the team lead gets length, head, key and status with no entries", async () => {
  const r = await call("GET", "ledger/head", { query: "role=teamlead", headers: LEAD });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.ok, true);
  assert.equal(body.entries, undefined, "no entries on the head route");
  assert.match(body.head, /^[0-9a-f]{64}$/);
  assert.match(body.publicKey, /^[0-9a-f]{64}$/);
  assert.ok(body.length >= 1);
  const whole = await (await call("GET", "ledger", { query: "role=teamlead", headers: LEAD })).json();
  assert.equal(body.head, whole.head, "the head route agrees with the full ledger");
  assert.equal(body.length, whole.length);
});

test("GET ledger/head: operators are refused with a 403, and a tampered chain answers 503", async () => {
  assert.equal((await call("GET", "ledger/head", { query: "role=teamlead", headers: OPERATOR })).status, 403);
  const exercise = new Exercise(new MemoryStore());
  await exercise.read((eon) => {
    (eon.ledger.entries[0] as unknown as Record<string, unknown>).timestamp = "tampered";
  });
  const broken = await handleEonRequest(new Request("http://x/api/eon/ledger/head?role=teamlead", { headers: LEAD }), "ledger/head", exercise);
  assert.equal(broken.status, 503);
  assert.equal((await broken.json()).ok, false);
});

test("GET ledger: a malformed since or limit is a 400 that names the field", async () => {
  for (const q of ["since=-1", "since=abc", "since=1.5", "since=1234567890", "limit=0", "limit=501", "limit=ten", "limit="]) {
    const r = await call("GET", "ledger", { query: `role=teamlead&${q}`, headers: LEAD });
    assert.equal(r.status, 400, q);
    assert.match((await r.json()).error, /since|limit/, q);
  }
});

function postWith(exercise: Exercise, path: string, body: unknown, headers: Record<string, string> = {}) {
  return handleEonRequest(
    new Request(`http://x/api/eon/${path}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    path,
    exercise,
  );
}

test("POST Idempotency-Key: a retry with the same key replays the first answer and runs the action once", async () => {
  const exercise = new Exercise(new MemoryStore());
  const key = { "idempotency-key": "retry-0001-abcd" };
  const first = await postWith(exercise, "sweep", { role: "operator" }, key);
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  const before = await exercise.read((eon) => eon.ledger.entries.length);

  const again = await postWith(exercise, "sweep", { role: "operator" }, key);
  assert.equal(again.status, 200);
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.deepEqual(await again.json(), firstBody, "the same answer comes back");
  assert.equal(await exercise.read((eon) => eon.ledger.entries.length), before, "the action did not run a second time");
});

test("POST Idempotency-Key: the same key with a different body is a 422, not a silent replay", async () => {
  const exercise = new Exercise(new MemoryStore());
  const key = { "idempotency-key": "retry-0002-abcd" };
  assert.equal((await postWith(exercise, "scan", { role: "operator", unitId: "eon-1", mode: "wide" }, key)).status, 200);
  const clash = await postWith(exercise, "scan", { role: "operator", unitId: "eon-1", mode: "economy" }, key);
  assert.equal(clash.status, 422);
  assert.match((await clash.json()).error, /different request/);
});

test("POST Idempotency-Key: a malformed key is a 400 that names the header; no key runs every time", async () => {
  const exercise = new Exercise(new MemoryStore());
  const bad = await postWith(exercise, "sweep", { role: "operator" }, { "idempotency-key": "short" });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /idempotency-key/);

  const n0 = await exercise.read((eon) => eon.ledger.entries.length);
  await postWith(exercise, "sweep", { role: "operator" });
  await postWith(exercise, "sweep", { role: "operator" });
  assert.ok((await exercise.read((eon) => eon.ledger.entries.length)) > n0, "without a key each request runs");
});

test("POST Idempotency-Key: a key is scoped to its route, so the same key on another route runs", async () => {
  const exercise = new Exercise(new MemoryStore());
  const key = { "idempotency-key": "retry-0003-abcd" };
  assert.equal((await postWith(exercise, "sweep", { role: "operator" }, key)).status, 200);
  const other = await postWith(exercise, "battery", { role: "operator", unitId: "eon-1" }, key);
  assert.equal(other.headers.get("idempotent-replayed"), null);
});

test("GET version: the idempotency contract (header, lifetime, kept answers) is published", async () => {
  const body = await (await call("GET", "version")).json();
  assert.equal(body.idempotency.header, "idempotency-key");
  assert.equal(body.idempotency.ttlSeconds, 600);
  assert.equal(body.idempotency.keptAnswers, 500);
});
