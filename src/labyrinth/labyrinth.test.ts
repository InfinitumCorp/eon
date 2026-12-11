import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.ts";
import { createEonLabyrinth, proxyLabyrinthRequest } from "./index.ts";
import { LABYRINTH_ACTIONS } from "./proxy.ts";

test("repository route fails closed without configuration or a CID session", async () => {
  const request = () => new Request("https://product.example/api/labyrinth", { method: "POST", headers: { "content-type": "application/json", "x-labyrinth": "1" }, body: JSON.stringify({ action: "list" }) });
  assert.equal((await worker.fetch(request(), {})).status, 503);
  assert.equal((await worker.fetch(request(), { LBRNTH_ENDPOINT: "https://cid.example/api/labyrinth" })).status, 401);
});

test("thin client sends real CID bearer; relay pins product and preserves central denial", async () => {
  const client = createEonLabyrinth({ endpoint: "https://product.example/api/labyrinth", token: () => "cid-session", fetch: async (_url, init) => {
    const req = new Request("https://product.example/api/labyrinth", init);
    return proxyLabyrinthRequest(req, "https://cid.example/api/labyrinth", "eon", async (_target, forwarded) => {
      assert.equal(new Headers(forwarded?.headers).get("authorization"), "Bearer cid-session");
      assert.equal(JSON.parse(String(forwarded?.body)).product, "eon");
      assert.equal(forwarded?.redirect, "error");
      return Response.json([], { status: 200 });
    });
  } });
  assert.deepEqual(await client.repositories(), []);
  const req = new Request("https://product.example/api/labyrinth", { method: "POST", headers: { authorization: "Bearer forged", "content-type": "application/json", "x-labyrinth": "1" }, body: JSON.stringify({ action: "list", product: "spoof" }) });
  assert.equal((await proxyLabyrinthRequest(req, "https://cid.example/api/labyrinth", "eon", async () => Response.json({ error: "revoked" }, { status: 401 }))).status, 401);
});

test("the relay answers 400 for a body that is not JSON or not an object", async () => {
  const post = (body: string) =>
    proxyLabyrinthRequest(
      new Request("https://product.example/api/labyrinth", { method: "POST", headers: { authorization: "Bearer cid-session", "content-type": "application/json", "x-labyrinth": "1" }, body }),
      "https://cid.example/api/labyrinth",
      "eon",
      async () => {
        throw new Error("no upstream call expected");
      },
    );
  const bad = await post("{not json");
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as { error: string }).error, "Invalid JSON");
  for (const body of ["null", "[1,2]", '"x"']) {
    const res = await post(body);
    assert.equal(res.status, 400, `body ${body}`);
    assert.equal(((await res.json()) as { error: string }).error, "Invalid command");
  }
});

test("relay: a body that is not a JSON object is the client's 400, never an upstream 502", async () => {
  const endpoint = "https://cid.example/api/labyrinth";
  const upstream = async () => {
    throw new Error("the upstream must not be reached for a bad body");
  };
  const post = (body: string) =>
    new Request("https://product.example/api/labyrinth", {
      method: "POST",
      headers: { authorization: "Bearer cid-session", "content-type": "application/json", "x-labyrinth": "1" },
      body,
    });
  assert.equal((await proxyLabyrinthRequest(post("{not json"), endpoint, "eon", upstream)).status, 400, "malformed JSON");
  assert.equal((await proxyLabyrinthRequest(post(""), endpoint, "eon", upstream)).status, 400, "empty body");
  assert.equal((await proxyLabyrinthRequest(post("[1,2]"), endpoint, "eon", upstream)).status, 400, "array body");
  assert.equal((await proxyLabyrinthRequest(post("null"), endpoint, "eon", upstream)).status, 400, "null body");
});

test("relay: a body over 2 MiB is a 413 before it is parsed or forwarded", async () => {
  const big = JSON.stringify({ action: "list", note: "x".repeat(2 * 1024 * 1024) });
  const req = new Request("https://product.example/api/labyrinth", {
    method: "POST",
    headers: { authorization: "Bearer cid-session", "content-type": "application/json", "x-labyrinth": "1" },
    body: big,
  });
  const r = await proxyLabyrinthRequest(req, "https://cid.example/api/labyrinth", "eon", async () => {
    throw new Error("the upstream must not be reached for an oversized body");
  });
  assert.equal(r.status, 413);
});

test("relay: a valid command that the upstream cannot answer is a 502, not a client error", async () => {
  const req = new Request("https://product.example/api/labyrinth", {
    method: "POST",
    headers: { authorization: "Bearer cid-session", "content-type": "application/json", "x-labyrinth": "1" },
    body: JSON.stringify({ action: "list" }),
  });
  const r = await proxyLabyrinthRequest(req, "https://cid.example/api/labyrinth", "eon", async () => {
    throw new TypeError("network down");
  });
  assert.equal(r.status, 502);
});

test("relay: only the client's commands are forwarded; an unknown action is a 400 and the upstream is not reached", async () => {
  const endpoint = "https://cid.example/api/labyrinth";
  const upstream = async () => {
    throw new Error("the upstream must not be reached for an unknown action");
  };
  const post = (body: unknown) =>
    new Request("https://product.example/api/labyrinth", {
      method: "POST",
      headers: { authorization: "Bearer cid-session", "content-type": "application/json", "x-labyrinth": "1" },
      body: JSON.stringify(body),
    });
  assert.equal((await proxyLabyrinthRequest(post({ action: "wipe" }), endpoint, "eon", upstream)).status, 400);
  assert.equal((await proxyLabyrinthRequest(post({ action: "__proto__" }), endpoint, "eon", upstream)).status, 400);
  assert.equal((await proxyLabyrinthRequest(post({ note: "no action" }), endpoint, "eon", upstream)).status, 400);
  assert.equal((await proxyLabyrinthRequest(post({ action: ["list"] }), endpoint, "eon", upstream)).status, 400);
  assert.deepEqual([...LABYRINTH_ACTIONS].sort(), ["consent", "create", "diff", "history", "list", "load", "provision", "save", "token"]);
});
