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

// The columns the Worker writes (src/lib/eon/supabase.ts) must exist in the table the migrations create.
function columnsOf(table: string): string[] {
  const m = new RegExp(String.raw`create table eon\.${table} \(([\s\S]*?)\n\);`).exec(sql);
  assert.ok(m, `${table} is created by a migration`);
  // A column line starts with a name at the top level; constraints and comments are skipped.
  const created = [...m[1].matchAll(/^\s{2}([a-z_]+)\s/gm)].map((c) => c[1]).filter((c) => !["primary", "unique", "check", "constraint"].includes(c));
  // Columns added later by an alter table migration count too.
  const added = [...sql.matchAll(new RegExp(String.raw`alter table eon\.${table}\s+add column\s+([a-z_]+)`, "g"))].map((c) => c[1]);
  return [...created, ...added];
}

test("the columns the Worker writes to exercise_runs exist in the migration", () => {
  const cols = columnsOf("exercise_runs");
  for (const field of ["exercise", "started_at", "ended_at", "reason", "ticks", "ledger_length", "ledger_head", "ledger_ok", "ended_by", "run_key"]) {
    assert.ok(cols.includes(field), `exercise_runs.${field} is missing`);
  }
});

test("the columns the Worker writes to team_lead_grants exist in the migration", () => {
  const cols = columnsOf("team_lead_grants");
  for (const field of ["email", "granted_by_subject", "granted_by_email", "note", "revoked_at", "revoked_by_subject"]) {
    assert.ok(cols.includes(field), `team_lead_grants.${field} is missing`);
  }
});

test("the roster the Worker reads (team_leads) has the email and active columns it filters on", () => {
  const cols = columnsOf("team_leads");
  assert.ok(cols.includes("email") && cols.includes("active"));
});
