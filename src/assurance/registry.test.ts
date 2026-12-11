import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TOOL_CATALOG } from "./registry.ts";

test("the served catalog is exactly the documented repository list (docs/assurance-repositories.json)", () => {
  const documented = JSON.parse(readFileSync(new URL("../../docs/assurance-repositories.json", import.meta.url), "utf8"));
  assert.deepEqual(TOOL_CATALOG, documented, "edit both files together, so the catalog and the documented SHAs cannot drift");
});

test("every catalog entry pins a 40-character commit, an https URL and a status", () => {
  assert.equal(TOOL_CATALOG.length, 10);
  for (const tool of TOOL_CATALOG) {
    assert.match(tool.commit, /^[0-9a-f]{40}$/, tool.id);
    assert.ok(new URL(tool.url).protocol === "https:", tool.id);
    assert.ok(["reference-only", "json-import"].includes(tool.status), tool.id);
  }
  assert.equal(new Set(TOOL_CATALOG.map((t) => t.id)).size, TOOL_CATALOG.length, "ids are unique");
});
