-- E(O)N™ MIL: who granted each team lead.
--
-- Each time a team lead is added to eon.team_leads, a row here records the
-- Cumulus ID subject (the stable id from the realm, not the email) of the person
-- who made the grant, and the email they used at the time. The Worker writes the
-- row with the service-role key. Nothing here is picture data.
--
-- Same access rules as the eon schema: row-level security on with no policies,
-- and only service_role is granted anything.

create table eon.team_lead_grants (
  id bigint generated always as identity primary key,
  email text not null
    check (email = lower(email) and position('@' in email) > 1 and length(email) <= 254),
  granted_by_subject text not null check (length(granted_by_subject) between 1 and 255),
  granted_by_email text check (granted_by_email is null or length(granted_by_email) <= 254),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by_subject text check (revoked_by_subject is null or length(revoked_by_subject) <= 255),
  note text check (length(note) <= 280)
);

comment on table eon.team_lead_grants is
  'Each grant (and later revocation) of team lead, with the Cumulus ID subject that made it. Audit only; the Worker reads eon.team_leads for access.';

create index team_lead_grants_email_idx on eon.team_lead_grants (email, granted_at desc);

alter table eon.team_lead_grants enable row level security;
-- No policies on purpose: anon and authenticated get no rows. service_role bypasses RLS.

revoke all on eon.team_lead_grants from public, anon, authenticated;
grant select, insert, update on eon.team_lead_grants to service_role;
grant usage, select on all sequences in schema eon to service_role;
