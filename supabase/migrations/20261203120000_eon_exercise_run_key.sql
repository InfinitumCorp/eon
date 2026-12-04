-- E(O)N™ MIL: an idempotency key for the run archive.
--
-- The Worker archives a finished run once and may retry that write after a
-- timeout or a 5xx answer. Each run carries a deterministic run_key
-- (exercise, end time and ledger head), so a retry that lands after the first
-- write was already stored is ignored instead of adding a duplicate row.
-- Rows written before this migration keep a null key, which unique allows.

alter table eon.exercise_runs
  add column run_key text unique check (length(run_key) <= 200);

comment on column eon.exercise_runs.run_key is
  'Deterministic key for one finished run (exercise, ended_at, ledger_head). Makes archive retries idempotent.';
