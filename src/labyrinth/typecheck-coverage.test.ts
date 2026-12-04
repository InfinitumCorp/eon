// Guards the strict Labyrinth typecheck: every TypeScript file in src/labyrinth must be named in
// `typecheck:labyrinth`, because the script takes an explicit list (a glob only expands on POSIX shells).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("every Labyrinth source and test file is named in the strict typecheck script", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const script = pkg.scripts["typecheck:labyrinth"];
  assert.ok(script, "typecheck:labyrinth script is missing");
  const named = new Set(script.split(/\s+/).filter((token) => token.startsWith("src/labyrinth/")));
  const files = readdirSync(join(root, "src", "labyrinth")).filter((name) => name.endsWith(".ts"));
  assert.ok(files.length > 0);
  for (const file of files) assert.ok(named.has(`src/labyrinth/${file}`), `src/labyrinth/${file} is not in typecheck:labyrinth`);
});
