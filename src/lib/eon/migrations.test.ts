import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// Static checks on the eon schema migrations. No database is needed: these
// read the SQL and fail if a table is created without row-level security, or
// if anon or authenticated is granted anything on the eon schema.

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "supabase", "migrations");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const sql = files.map((f) => readFileSync(join(dir, f), "utf8")).join("\n");

function tablesCreated(text: string): string[] {
  return [...text.matchAll(/create table\s+eon\.([a-z_]+)/g)].map((m) => m[1]);
}

test("every eon table has row-level security turned on", () => {
  const tables = tablesCreated(sql);
  assert.ok(tables.length >= 3, "expected the eon tables to be created by the migrations");
  for (const table of tables) {
    assert.match(sql, new RegExp(`alter table eon\\.${table} enable row level security`), `${table} needs RLS`);
  }
});

test("no migration grants the eon schema to anon or authenticated", () => {
  for (const line of sql.split("\n")) {
    if (!/^\s*grant\b/i.test(line)) continue;
    assert.doesNotMatch(line, /\b(anon|authenticated)\b/, `grant must not reach anon or authenticated: ${line.trim()}`);
  }
});

test("the team-lead grant record is audit only and written by the service role", () => {
  assert.ok(tablesCreated(sql).includes("team_lead_grants"));
  assert.match(sql, /grant select, insert, update on eon\.team_lead_grants to service_role/);
});
