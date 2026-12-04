/**
 * Repository lint for the E(O)N™ MIL backend. Fails the build on anything that
 * would break the MIL rules or leak a secret into a public repository:
 *
 *   - no secret material committed (keys, tokens, .env files, private keys)
 *   - no analytics, ads, tag managers or Amazon Cognito anywhere in the backend
 *   - no tabs or trailing whitespace in TypeScript sources
 *   - wrangler.toml carries configuration only, never a credential
 *   - every *.test.ts file is named in the npm test script, so none is silently skipped
 *
 * Files come from `git ls-files`, so ignored and generated output is skipped.
 * Run with: npm run lint
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** Text files that are linted. Binary geo datasets are never tracked (gitignored). */
const TEXT = /\.(ts|js|mjs|json|md|toml|yml|yaml|sql|html|css|txt|py)$/i;

/** This script quotes the patterns it looks for, so it is not scanned for them. */
const SELF = "scripts/lint.ts";

const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: "AWS access key id", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { name: "Stripe live key", re: /\b[sr]k_live_[A-Za-z0-9]{16,}\b/ },
  { name: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "Cloudflare API token value", re: /CLOUDFLARE_API_TOKEN\s*[:=]\s*["']?[A-Za-z0-9_-]{30,}/ },
  { name: "Supabase service-role key value", re: /SUPABASE_SERVICE_ROLE_KEY\s*[:=]\s*["']?[A-Za-z0-9._-]{20,}/ },
  { name: "bearer token literal", re: /Bearer [A-Za-z0-9._~+/-]{40,}=*/ },
  { name: "JWT literal", re: /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/ },
];

/** MIL products carry no analytics, ads, tag managers or Amazon Cognito. */
const FORBIDDEN_MIL: Array<{ name: string; re: RegExp }> = [
  { name: "Amplitude", re: /amplitude/i },
  { name: "Google Analytics or tag manager", re: /google-analytics|googletagmanager|\bgtag\(/i },
  { name: "ad network", re: /adsense|adsbygoogle|doubleclick|admob/i },
  { name: "Amazon Cognito", re: /cognito/i },
  { name: "third-party analytics snippet", re: /segment\.(io|com)\/analytics|plausible\.io|mixpanel|posthog/i },
];

interface Finding {
  file: string;
  line: number;
  rule: string;
}

const findings: Finding[] = [];

function trackedFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  return out.split("\0").filter(Boolean);
}

function scanText(file: string, text: string) {
  text.split(/\r?\n/).forEach((line, i) => {
    if (file === SELF) return;
    for (const p of SECRET_PATTERNS) if (p.re.test(line)) findings.push({ file, line: i + 1, rule: `secret: ${p.name}` });
    for (const p of FORBIDDEN_MIL) if (p.re.test(line)) findings.push({ file, line: i + 1, rule: `MIL rule: ${p.name} is not allowed` });
    if (/\.ts$/.test(file)) {
      if (/\t/.test(line)) findings.push({ file, line: i + 1, rule: "tab character in TypeScript (use spaces)" });
      if (/[ \t]+$/.test(line)) findings.push({ file, line: i + 1, rule: "trailing whitespace" });
    }
  });
}

const files = trackedFiles();

for (const file of files) {
  const base = file.split("/").pop() ?? file;
  if (/^\.env(\..*)?$/.test(base) && base !== ".env.example") {
    findings.push({ file, line: 1, rule: "env file tracked: keep .env files out of git" });
  }
  if (/\.(pem|key|p12|pfx|keystore|jks)$/i.test(base) || base === "credentials.json") {
    findings.push({ file, line: 1, rule: "key or credential file tracked" });
  }
  if (!TEXT.test(file)) continue;
  let text: string;
  try {
    text = readFileSync(`${ROOT}${file}`, "utf8");
  } catch {
    continue; // listed by git but deleted in the working tree
  }
  scanText(file, text);
}

// CI stays lean: a scheduled workflow burns runner minutes on every tick, so none is allowed. Start a run by hand (workflow_dispatch).
for (const file of files) {
  if (!/^\.github\/workflows\/.+\.ya?ml$/.test(file)) continue;
  let workflow = "";
  try {
    workflow = readFileSync(`${ROOT}${file}`, "utf8");
  } catch {
    continue;
  }
  workflow.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*#/.test(line)) return;
    if (/^\s*(schedule:|-?\s*cron:)/.test(line)) findings.push({ file, line: i + 1, rule: "scheduled workflow: CI stays lean; use workflow_dispatch" });
  });
}

// wrangler.toml is configuration only: secrets are set with `wrangler secret put`, never written here.
let wrangler = "";
try {
  wrangler = readFileSync(`${ROOT}wrangler.toml`, "utf8");
} catch {
  findings.push({ file: "wrangler.toml", line: 1, rule: "wrangler.toml is missing" });
}
wrangler.split("\n").forEach((line, i) => {
  if (/^\s*#/.test(line)) return;
  if (/secret|token|password|service_role/i.test(line)) {
    findings.push({ file: "wrangler.toml", line: i + 1, rule: "secret-like name in wrangler.toml: use wrangler secret put" });
  }
});

// A test file that `npm test` does not name is never run. The Assurance tests were silently skipped like this once.
let testScript = "";
try {
  testScript = String((JSON.parse(readFileSync(`${ROOT}package.json`, "utf8")) as { scripts?: Record<string, string> }).scripts?.test ?? "");
} catch {
  findings.push({ file: "package.json", line: 1, rule: "package.json is missing or unreadable" });
}
const namedInTest = new Set(testScript.split(/\s+/).map((t) => t.replace(/^\.\//, "")));
for (const file of files) {
  if (!/\.test\.ts$/.test(file)) continue;
  if (!namedInTest.has(file)) findings.push({ file, line: 1, rule: "test file is not run by npm test (add it to the test script)" });
}

if (findings.length) {
  for (const f of findings) console.error(`${f.file}:${f.line}: ${f.rule}`);
  console.error(`\nlint failed: ${findings.length} finding${findings.length === 1 ? "" : "s"}.`);
  process.exit(1);
}
console.log(`lint ok: ${files.length} tracked files checked.`);
