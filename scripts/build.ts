/**
 * Build gate for the E(O)N™ MIL backend: type check, then a Worker bundle with
 * `wrangler deploy --dry-run`. The dry run bundles src/worker.ts and checks the
 * bindings in wrangler.toml without uploading anything or calling Cloudflare's
 * deploy API. Output goes to dist/ (gitignored).
 *
 * Run with: npm run build
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

function run(label: string, cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env): void {
  console.log(`\n> ${label}`);
  const result = spawnSync(cmd, args, { cwd: ROOT, env, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) {
    console.error(`\nbuild failed at: ${label}`);
    process.exit(result.status ?? 1);
  }
}

run("typecheck", "npx", ["--no-install", "tsc", "-p", "tsconfig.json"]);

if (!existsSync(`${ROOT}node_modules/wrangler`)) {
  console.error("wrangler is not installed. Run npm ci first.");
  process.exit(1);
}
run("worker bundle (dry run, no upload)", "npx", ["--no-install", "wrangler", "deploy", "--dry-run", "--outdir", "dist"], {
  ...process.env,
  WRANGLER_SEND_METRICS: "false",
});
console.log("\nbuild ok.");
