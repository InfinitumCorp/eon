/**
 * The Worker's link to the shared Infinitum Corp Supabase project, `eon` schema.
 *
 * Only two things live there: the team-lead roster and a record of each
 * finished run (timing, tick count, ledger head hash). The exercise picture and
 * its signed ledger stay in the Durable Object; no MIL picture data is sent.
 *
 * The service-role key is a Worker secret and never reaches the browser.
 * Without SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY nothing here runs and the
 * Worker behaves as before (TEAM_LEADS only, no archive).
 */

export interface SupabaseConfig {
  url: string;
  serviceKey: string;
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/** One finished exercise run, as stored in eon.exercise_runs. */
export interface RunRecord {
  exercise: string;
  /** Wall-clock time of the run's first action, ISO 8601; null if unknown. */
  started_at: string | null;
  ended_at: string;
  reason: "reset" | "limit";
  ticks: number;
  ledger_length: number;
  ledger_head: string;
  ledger_ok: boolean;
  /** Signed-in person who ended it; null when the clock's limit did. */
  ended_by: string | null;
}

/** One team-lead grant for the audit table. Field names follow the code, not the columns. */
export interface TeamLeadGrant {
  email: string;
  grantedBySubject: string;
  grantedByEmail?: string | null;
  note?: string | null;
}

function checkText(value: string, field: string, max: number): string {
  const v = value.trim();
  if (!v || v.length > max) throw new Error(`${field} must be 1 to ${max} characters.`);
  return v;
}

function normaliseGrantEmail(email: string): string {
  const e = checkText(email, "email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error("email must be an email address.");
  return e;
}

export function supabaseConfig(env: { SUPABASE_URL?: string; SUPABASE_SERVICE_ROLE_KEY?: string }): SupabaseConfig | null {
  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey) return null;
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)) return null;
  return { url, serviceKey };
}

/** Supabase calls never hang: each gets a timeout unless the caller set its own signal. Redirects are refused. */
const SUPABASE_TIMEOUT_MS = 8000;
const defaultFetch: Fetcher = (input, init) =>
  fetch(input, { redirect: "error", ...init, signal: init?.signal ?? AbortSignal.timeout(SUPABASE_TIMEOUT_MS) });

export class EonDb {
  private readonly cfg: SupabaseConfig;
  private readonly fetcher: Fetcher;

  constructor(cfg: SupabaseConfig, fetcher: Fetcher = defaultFetch) {
    this.cfg = cfg;
    this.fetcher = fetcher;
  }

  private async rest(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("apikey", this.cfg.serviceKey);
    headers.set("authorization", `Bearer ${this.cfg.serviceKey}`);
    // PostgREST picks the schema from these; the `eon` schema must be exposed in the project's API settings.
    headers.set("accept-profile", "eon");
    headers.set("content-profile", "eon");
    const where = `${init.method ?? "GET"} ${path.split("?")[0]}`;
    let res: Response;
    try {
      // Bounded like every other outbound call: no redirect, ten seconds, then an error the caller can catch.
      res = await this.fetcher(`${this.cfg.url}/rest/v1/${path}`, { ...init, headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
    } catch (error) {
      throw new TransientSupabaseError(`Supabase ${where} did not answer: ${error instanceof Error ? error.name : "error"}`, { cause: error });
    }
    if (!res.ok) {
      const transient = res.status === 429 || res.status >= 500;
      const Failure = transient ? TransientSupabaseError : Error;
      throw new Failure(`Supabase ${where} failed: ${res.status}`);
    }
    return res;
  }

  /** Lower-cased emails of active team leads. */
  async teamLeads(): Promise<string[]> {
    const res = await this.rest("team_leads?select=email&active=eq.true");
    const rows = (await res.json()) as Array<{ email?: unknown }>;
    return rows.map((r) => (typeof r.email === "string" ? r.email.trim().toLowerCase() : "")).filter(Boolean);
  }

  /**
   * Audit row: who (by Cumulus ID subject) granted team lead to this email.
   * Validated before any request, so a bad value never reaches the table.
   */
  async recordGrant(grant: TeamLeadGrant): Promise<void> {
    const email = normaliseGrantEmail(grant.email);
    const subject = checkText(grant.grantedBySubject, "grantedBySubject", 255);
    const grantedByEmail = grant.grantedByEmail == null ? null : checkText(grant.grantedByEmail, "grantedByEmail", 254);
    const note = grant.note == null ? null : checkText(grant.note, "note", 280);
    await this.rest("team_lead_grants", {
      method: "POST",
      headers: { "content-type": "application/json", prefer: "return=minimal" },
      body: JSON.stringify({ email, granted_by_subject: subject, granted_by_email: grantedByEmail, note }),
    });
  }

  /** Marks the open grant for this email as revoked, by the Cumulus ID subject that revoked it. */
  async recordRevoke(email: string, revokedBySubject: string): Promise<void> {
    const address = normaliseGrantEmail(email);
    const subject = checkText(revokedBySubject, "revokedBySubject", 255);
    await this.rest(`team_lead_grants?email=eq.${encodeURIComponent(address)}&revoked_at=is.null`, {
      method: "PATCH",
      headers: { "content-type": "application/json", prefer: "return=minimal" },
      body: JSON.stringify({ revoked_at: new Date().toISOString(), revoked_by_subject: subject }),
    });
  }

  /**
   * Archives one finished run. The row carries a deterministic run_key, and the
   * write is an upsert that ignores duplicates, so a retry after a lost answer
   * cannot add the same run twice. Timeouts, network errors, 429 and 5xx are
   * retried a few times with a short pause; other refusals fail at once.
   */
  async archiveRun(run: RunRecord, retry: RetryPolicy = DEFAULT_RETRY): Promise<void> {
    const body = JSON.stringify({ ...run, run_key: runKey(run) });
    const path = "exercise_runs?on_conflict=run_key";
    for (let attempt = 1; ; attempt++) {
      try {
        await this.rest(path, {
          method: "POST",
          headers: { "content-type": "application/json", prefer: "resolution=ignore-duplicates,return=minimal" },
          body,
        });
        return;
      } catch (error) {
        const transient = error instanceof TransientSupabaseError;
        if (!transient || attempt >= retry.attempts) throw error;
        await retry.sleep(retry.baseMs * attempt);
      }
    }
  }
}

export interface RetryPolicy {
  /** Total tries, including the first. */
  attempts: number;
  /** Pause before the second try; each later pause is this times the try number. */
  baseMs: number;
  sleep: (ms: number) => Promise<void>;
}

export const DEFAULT_RETRY: RetryPolicy = {
  attempts: 3,
  baseMs: 500,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** A Supabase failure worth retrying: no answer, a 429, or a 5xx. */
export class TransientSupabaseError extends Error {}

/** Deterministic key for one finished run: the same run always gets the same key. */
export function runKey(run: Pick<RunRecord, "exercise" | "ended_at" | "ledger_head">): string {
  return `${run.exercise}:${run.ended_at}:${run.ledger_head}`;
}

/**
 * Team-lead roster cached for a minute so every request does not hit Supabase.
 * A failed lookup keeps the last good list, so an outage does not lock out the
 * leads, but only for MAX_STALE_MS: past that a list that cannot be refreshed is
 * no longer trusted (a revoked lead must not keep team-lead access through an
 * outage). A failed lookup also pauses retries for RETRY_MS, and requests that
 * arrive while one lookup runs share it instead of piling on.
 */
/** How long after a failed lookup before the next one is attempted. */
const RETRY_MS = 5_000;
export const MAX_STALE_MS = 10 * 60_000;

export class TeamLeadCache {
  private leads: string[] | null = null;
  /** Time the last lookup succeeded. */
  private at = 0;
  /** Time of the last failed lookup, or null once a lookup has succeeded. */
  private failedAt: number | null = null;
  /** The lookup currently running, if any; concurrent callers await the same promise. */
  private inflight: Promise<void> | null = null;
  private readonly ttlMs: number;

  constructor(ttlMs = 60_000) {
    this.ttlMs = ttlMs;
  }

  async get(db: EonDb, now = Date.now()): Promise<string[]> {
    // A good roster is served for the TTL; after a failure only a short retry
    // pause passes before the next attempt.
    if (this.leads && now - this.at < this.ttlMs) return this.trusted(now);
    if (this.failedAt !== null && now - this.failedAt < RETRY_MS) return this.trusted(now);
    // Requests that arrive while a refresh is in flight wait for that one call, not each their own.
    this.inflight ??= this.refresh(db, now).finally(() => {
      this.inflight = null;
    });
    await this.inflight;
    return this.trusted(now);
  }

  private async refresh(db: EonDb, now: number): Promise<void> {
    try {
      this.leads = await db.teamLeads();
      this.at = now;
      this.failedAt = null;
    } catch {
      // Keep the last good roster (trusted() bounds how long); pause so an outage
      // cannot turn every request into another hung Supabase call.
      this.failedAt = now;
    }
  }

  /** The last good roster, unless it is too old to trust. */
  private trusted(now: number): string[] {
    if (!this.leads || now - this.at > MAX_STALE_MS) return [];
    return this.leads;
  }
}
