-- =============================================================================
-- Treatment history (documentation records) — additive migration.
--
-- Creates two NEW tables only. Does not alter appointments, patient_profiles or
-- any existing policy. Safe to run more than once.
-- Requires: multi-tenant.sql (clinic_tenants) and the appointments table.
-- Access is server-only (SUPABASE_SERVICE_ROLE_KEY): RLS on, no policies.
-- =============================================================================

begin;

create table if not exists public.treatment_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.clinic_tenants(id),
  patient_key text not null,
  appointment_id uuid references public.appointments(id) on delete set null,
  -- {date,time,treatment_name,status,patient_name}; refreshed once, at finalization
  appointment_snapshot jsonb not null,
  treatment_date date not null,
  treatment_name text not null,
  status text not null default 'draft' check (status in ('draft', 'final')),
  finalized_at timestamptz,
  finalized_by text,
  voided_at timestamptz,
  voided_by text,
  treated_areas text[] not null default '{}',
  pressure text check (pressure in ('light', 'medium', 'firm')),
  patient_response text check (
    patient_response in ('relief', 'no_change', 'sensitivity', 'relaxed', 'fatigue')
  ),
  therapist_feedback text check (char_length(therapist_feedback) <= 600),
  next_time_note text check (char_length(next_time_note) <= 140),
  patient_feedback text check (char_length(patient_feedback) <= 600),
  patient_feedback_source text check (
    patient_feedback_source in ('therapist_on_behalf', 'patient_self')
  ),
  patient_feedback_by text,
  patient_feedback_at timestamptz,
  version integer not null default 1,
  -- id of the last accepted write, so a retried request is recognised
  last_request_id uuid not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_by text not null,
  updated_at timestamptz not null default now(),
  constraint treatment_sessions_final_complete check (
    status = 'draft'
    or (finalized_at is not null and finalized_by is not null and cardinality(treated_areas) >= 1)
  ),
  constraint treatment_sessions_void_attributed check ((voided_at is null) = (voided_by is null)),
  constraint treatment_sessions_feedback_attributed check (
    patient_feedback is null
    or (patient_feedback_source is not null and patient_feedback_at is not null)
  )
);

-- One active record per appointment; a voided record frees the appointment.
create unique index if not exists treatment_sessions_one_per_appointment
  on public.treatment_sessions (appointment_id)
  where appointment_id is not null and voided_at is null;

create index if not exists treatment_sessions_patient
  on public.treatment_sessions (tenant_id, patient_key, treatment_date)
  where voided_at is null;

create table if not exists public.treatment_session_audit (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.treatment_sessions(id),
  tenant_id text not null,
  actor text not null,
  action text not null,
  before jsonb,
  after jsonb not null,
  at timestamptz not null default now()
);

create index if not exists treatment_session_audit_session
  on public.treatment_session_audit (session_id, at);

-- ---------------------------------------------------------------------------
-- Guard rails enforced by the database, whatever code writes the row
-- ---------------------------------------------------------------------------

create or replace function public.treatment_sessions_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'treatment_sessions_no_delete';
  end if;

  if tg_op = 'INSERT' then
    if new.version <> 1 or new.voided_at is not null then
      raise exception 'treatment_sessions_invalid_insert';
    end if;
    return new;
  end if;

  -- The appointment was deleted (on delete set null): keep everything else as is.
  if old.appointment_id is not null and new.appointment_id is null
     and (to_jsonb(new) - 'appointment_id') = (to_jsonb(old) - 'appointment_id') then
    return new;
  end if;

  if old.voided_at is not null then
    raise exception 'treatment_sessions_voided_is_immutable';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'treatment_sessions_version_conflict';
  end if;
  if new.id <> old.id
     or new.tenant_id <> old.tenant_id
     or new.patient_key <> old.patient_key
     or new.appointment_id is distinct from old.appointment_id
     or new.created_by <> old.created_by
     or new.created_at <> old.created_at then
    raise exception 'treatment_sessions_immutable_column';
  end if;
  if old.status = 'final' and (
       new.status <> 'final'
       or new.treatment_date <> old.treatment_date
       or new.treatment_name <> old.treatment_name
       or new.appointment_snapshot <> old.appointment_snapshot
       or new.finalized_at is distinct from old.finalized_at
       or new.finalized_by is distinct from old.finalized_by
     ) then
    raise exception 'treatment_sessions_final_is_fixed';
  end if;
  return new;
end;
$$;

-- Audit row in the same transaction as every write.
create or replace function public.treatment_sessions_write_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_action text;
  v_actor text := new.updated_by;
  v_before jsonb;
begin
  if tg_op = 'INSERT' then
    v_action := case when new.status = 'final' then 'finalize' else 'create_draft' end;
  else
    v_before := to_jsonb(old);
    if old.appointment_id is not null and new.appointment_id is null then
      v_action := 'appointment_deleted';
      v_actor := 'system';
    elsif new.voided_at is not null then
      v_action := 'void';
      v_actor := new.voided_by;
    elsif old.status = 'draft' and new.status = 'final' then
      v_action := 'finalize';
    elsif new.status = 'final' then
      v_action := 'edit_final';
    else
      v_action := 'save_draft';
    end if;
  end if;

  insert into public.treatment_session_audit (session_id, tenant_id, actor, action, before, after)
  values (new.id, new.tenant_id, v_actor, v_action, v_before, to_jsonb(new));
  return null;
end;
$$;

create or replace function public.treatment_session_audit_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'treatment_session_audit_is_append_only';
end;
$$;

drop trigger if exists treatment_sessions_guard on public.treatment_sessions;
create trigger treatment_sessions_guard
  before insert or update or delete on public.treatment_sessions
  for each row execute function public.treatment_sessions_guard();

drop trigger if exists treatment_sessions_write_audit on public.treatment_sessions;
create trigger treatment_sessions_write_audit
  after insert or update on public.treatment_sessions
  for each row execute function public.treatment_sessions_write_audit();

drop trigger if exists treatment_session_audit_append_only on public.treatment_session_audit;
create trigger treatment_session_audit_append_only
  before update or delete on public.treatment_session_audit
  for each row execute function public.treatment_session_audit_append_only();

-- ---------------------------------------------------------------------------
-- Server-only access
-- ---------------------------------------------------------------------------

alter table public.treatment_sessions enable row level security;
alter table public.treatment_session_audit enable row level security;

revoke all on table public.treatment_sessions from public, anon, authenticated;
revoke all on table public.treatment_session_audit from public, anon, authenticated;
revoke all on table public.treatment_sessions from service_role;
revoke all on table public.treatment_session_audit from service_role;
grant select, insert, update on table public.treatment_sessions to service_role;
grant select on table public.treatment_session_audit to service_role;

commit;

-- Self-check after running (expect: both rowsecurity = true, zero policies):
-- select relname, relrowsecurity from pg_class
--   where relname in ('treatment_sessions', 'treatment_session_audit');
-- select * from pg_policies
--   where tablename in ('treatment_sessions', 'treatment_session_audit');
