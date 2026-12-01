-- ==============================================================================
-- TAWI PHASE 2 MIGRATION: ROW-LEVEL SECURITY, AUTHORIZATION RPCs & AUDIT TRIGGER
-- Standard  : PostgreSQL 14+ / Supabase
-- Depends on: 001_phase1_identity_assignments_enrollments.sql
-- Idempotent: Yes — all blocks use CREATE OR REPLACE / DROP IF EXISTS / IF NOT EXISTS
--
-- Scope (Phase 2 ONLY):
--   1. Helper functions: current_school_id(), caller_role_in_school(), is_primary_teacher_for()
--   2. RLS enabled on all sensitive tables with school-scoped isolation policies
--   3. Immutable audit_log trigger   — fires on all sensitive INSERT/UPDATE/DELETE
--   4. onboard_staff_member()        — PRIMARY PATH: Super Admin creates staff + assignments
--   5. claim_my_staff_invitation()   — SECONDARY: optional self-service invite claiming
--   6. get_my_teaching_context()     — teacher's classes+subjects for the UI
--   7. expire_stale_invitations()    — idempotent expiry (callable by scheduled job)
--   8. Grant table: anon / authenticated receive minimum required privileges
-- ==============================================================================

begin;

-- ── 0. HELPER: resolve the current user's school_id ───────────────────────────
-- Returns NULL when the caller has no active membership (safe for policies).

create or replace function public.current_school_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select school_id
  from public.school_members
  where user_id = auth.uid()
    and status = 'active'
  limit 1;
$$;

-- ── 1. HELPER: return the caller's role inside a given school ──────────────────
-- Returns NULL when the caller is not an active member of that school.

create or replace function public.caller_role_in_school(p_school_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role
  from public.school_members
  where school_id = p_school_id
    and user_id   = auth.uid()
    and status    = 'active'
  limit 1;
$$;

-- ── 2. HELPER: true if the caller is the PRIMARY teacher for class+subject ─────
-- Used by assessment_results INSERT/UPDATE policies.
-- `p_subject_id = NULL` matches a class_teacher with class_teacher_all_subjects.

create or replace function public.is_primary_teacher_for(
  p_school_id  uuid,
  p_class_id   uuid,
  p_subject_id uuid          -- pass NULL to check class-teacher-all-subjects
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_allow_all boolean;
begin
  -- Check explicit subject-teacher assignment
  if p_subject_id is not null then
    if exists (
      select 1
      from public.teaching_assignments ta
      where ta.school_id       = p_school_id
        and ta.class_id        = p_class_id
        and ta.user_id         = auth.uid()
        and ta.subject_id      = p_subject_id
        and ta.assignment_type = 'subject_teacher'
        and ta.is_primary      = true
        and ta.status          = 'active'
        and (ta.valid_to is null or ta.valid_to >= current_date)
    ) then
      return true;
    end if;
  end if;

  -- Check class_teacher + school allows class_teacher_all_subjects
  select class_teacher_all_subjects
  into v_allow_all
  from public.schools
  where id = p_school_id;

  if v_allow_all = true then
    if exists (
      select 1
      from public.teaching_assignments ta
      where ta.school_id       = p_school_id
        and ta.class_id        = p_class_id
        and ta.user_id         = auth.uid()
        and ta.assignment_type = 'class_teacher'
        and ta.is_primary      = true
        and ta.status          = 'active'
        and (ta.valid_to is null or ta.valid_to >= current_date)
    ) then
      return true;
    end if;
  end if;

  return false;
end;
$$;

-- ── 3. HELPER: true if the caller is a headteacher / deputy in a school ────────

create or replace function public.is_school_admin(p_school_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.school_members
    where school_id = p_school_id
      and user_id   = auth.uid()
      and status    = 'active'
      and role in ('headteacher', 'deputy_headteacher')
  );
$$;

-- ── 4. ENABLE RLS + POLICIES ───────────────────────────────────────────────────
-- Policy naming convention: pol_<table>_<role>_<operation>
-- Every table: school-scoped isolation first, then role-specific write gates.

-- ── 4a-0. platform_admins ──────────────────────────────────────────────────────
alter table public.platform_admins enable row level security;

-- Authenticated users may only read their own platform_admins row (never other admins)
drop policy if exists pol_platform_admins_own_select on public.platform_admins;

create policy pol_platform_admins_own_select on public.platform_admins for select
using (
    user_id = auth.uid()
);

-- ── 4a. schools ───────────────────────────────────────────────────────────────
alter table public.schools enable row level security;

-- Members of the school may read their school row
drop policy if exists pol_schools_member_select on public.schools;

create policy pol_schools_member_select on public.schools for
select using (
        exists (
            select 1
            from public.school_members sm
            where
                sm.school_id = id
                and sm.user_id = auth.uid ()
                and sm.status = 'active'
        )
    );

-- Only platform admins may insert/update/delete schools (service role handles this)
drop policy if exists pol_schools_admin_all on public.schools;

create policy pol_schools_admin_all on public.schools for all using (
    exists (
        select 1
        from public.platform_admins pa
        where
            pa.user_id = auth.uid ()
            and pa.active = true
    )
);

-- ── 4b. classes ───────────────────────────────────────────────────────────────
alter table public.classes enable row level security;

-- Any active member of the same school may read classes
drop policy if exists pol_classes_member_select on public.classes;

create policy pol_classes_member_select on public.classes for
select using (
        school_id = public.current_school_id ()
    );

-- Only school admins (headteacher / deputy) may create or modify classes
drop policy if exists pol_classes_admin_write on public.classes;

create policy pol_classes_admin_write on public.classes for all using (
    public.is_school_admin (school_id)
)
with
    check (
        public.is_school_admin (school_id)
    );

-- ── 4c. school_members ────────────────────────────────────────────────────────
alter table public.school_members enable row level security;

-- Members may read the full roster of their own school, OR read their own membership record directly
drop policy if exists pol_school_members_select on public.school_members;

create policy pol_school_members_select on public.school_members for select
using (
    user_id = auth.uid()
    or school_id = public.current_school_id()
);

-- Only admins manage membership
drop policy if exists pol_school_members_admin_write on public.school_members;

create policy pol_school_members_admin_write on public.school_members for all using (
    public.is_school_admin (school_id)
)
with
    check (
        public.is_school_admin (school_id)
    );

-- ── 4d. profiles ──────────────────────────────────────────────────────────────
alter table public.profiles enable row level security;

-- Users may read their own profile
drop policy if exists pol_profiles_own_select on public.profiles;

create policy pol_profiles_own_select on public.profiles for
select using (user_id = auth.uid ());

-- School members may read profiles of their colleagues (for name display)
drop policy if exists pol_profiles_colleague_select on public.profiles;

create policy pol_profiles_colleague_select on public.profiles for
select using (
        exists (
            select 1
            from public.school_members sm1
                join public.school_members sm2 on sm1.school_id = sm2.school_id
            where
                sm1.user_id = auth.uid ()
                and sm2.user_id = profiles.user_id
                and sm1.status = 'active'
                and sm2.status = 'active'
        )
    );

-- Users update their own profile only
drop policy if exists pol_profiles_own_update on public.profiles;

create policy pol_profiles_own_update on public.profiles for
update using (user_id = auth.uid ())
with
    check (user_id = auth.uid ());

-- ── 4e. subjects ──────────────────────────────────────────────────────────────
alter table public.subjects enable row level security;

drop policy if exists pol_subjects_member_select on public.subjects;

create policy pol_subjects_member_select on public.subjects for
select using (
        school_id = public.current_school_id ()
        or exists (
            select 1
            from public.platform_admins pa
            where pa.user_id = auth.uid ()
              and pa.active = true
        )
    );

drop policy if exists pol_subjects_admin_write on public.subjects;

create policy pol_subjects_admin_write on public.subjects for all using (
    public.is_school_admin (school_id)
    or exists (
        select 1
        from public.platform_admins pa
        where pa.user_id = auth.uid ()
          and pa.active = true
    )
)
with
    check (
        public.is_school_admin (school_id)
        or exists (
            select 1
            from public.platform_admins pa
            where pa.user_id = auth.uid ()
              and pa.active = true
        )
    );

-- ── 4f. teaching_assignments ──────────────────────────────────────────────────
alter table public.teaching_assignments enable row level security;

-- School members may read assignments in their school
drop policy if exists pol_ta_member_select on public.teaching_assignments;

create policy pol_ta_member_select on public.teaching_assignments for
select using (
        school_id = public.current_school_id ()
    );

-- Only admins manage assignments
drop policy if exists pol_ta_admin_write on public.teaching_assignments;

create policy pol_ta_admin_write on public.teaching_assignments for all using (
    public.is_school_admin (school_id)
)
with
    check (
        public.is_school_admin (school_id)
    );

-- ── 4g. staff_invitations ─────────────────────────────────────────────────────
alter table public.staff_invitations enable row level security;

-- Admins read & manage invitations for their school
drop policy if exists pol_si_admin_all on public.staff_invitations;

create policy pol_si_admin_all on public.staff_invitations for all using (
    public.is_school_admin (school_id)
)
with
    check (
        public.is_school_admin (school_id)
    );

-- A user can read a pending invitation addressed to their verified email
-- (needed for the claim flow — they must see the invitation to claim it)
drop policy if exists pol_si_own_pending_select on public.staff_invitations;

create policy pol_si_own_pending_select on public.staff_invitations for
select using (
        lower(email) = lower(
            (
                select p.email
                from public.profiles p
                where
                    p.user_id = auth.uid ()
            )
        )
        and status in (
            'pending', 'awaiting_confirmation'
        )
        and expires_at > now()
    );

-- ── 4h. staff_invitation_assignments ─────────────────────────────────────────
alter table public.staff_invitation_assignments enable row level security;

-- Admins only
drop policy if exists pol_sia_admin_all on public.staff_invitation_assignments;

create policy pol_sia_admin_all on public.staff_invitation_assignments for all using (
    public.is_school_admin (school_id)
)
with
    check (
        public.is_school_admin (school_id)
    );

-- Invitee can read their own invitation's assignments
drop policy if exists pol_sia_invitee_select on public.staff_invitation_assignments;

create policy pol_sia_invitee_select on public.staff_invitation_assignments for
select using (
        exists (
            select 1
            from public.staff_invitations si
                join public.profiles p on lower(p.email) = lower(si.email)
            where
                si.id = staff_invitation_assignments.invitation_id
                and si.school_id = staff_invitation_assignments.school_id
                and p.user_id = auth.uid ()
                and si.status in (
                    'pending', 'awaiting_confirmation'
                )
                and si.expires_at > now()
        )
    );

-- ── 4i. learners ──────────────────────────────────────────────────────────────
alter table public.learners enable row level security;

-- School members see only their school's learners
drop policy if exists pol_learners_member_select on public.learners;

create policy pol_learners_member_select on public.learners for
select using (
        school_id = public.current_school_id ()
    );

-- Teachers may see (but not update) all learners in their school
-- Admins may insert/update/delete learners
drop policy if exists pol_learners_admin_write on public.learners;

create policy pol_learners_admin_write on public.learners for all using (
    public.is_school_admin (school_id)
)
with
    check (
        public.is_school_admin (school_id)
    );

-- ── 4j. learner_enrollments ───────────────────────────────────────────────────
alter table public.learner_enrollments enable row level security;

drop policy if exists pol_le_member_select on public.learner_enrollments;

create policy pol_le_member_select on public.learner_enrollments for
select using (
        school_id = public.current_school_id ()
    );

drop policy if exists pol_le_admin_write on public.learner_enrollments;

create policy pol_le_admin_write on public.learner_enrollments for all using (
    public.is_school_admin (school_id)
)
with
    check (
        public.is_school_admin (school_id)
    );

-- ── 4k. assessments ───────────────────────────────────────────────────────────
alter table public.assessments enable row level security;

-- All school members may read assessments (teachers need to see titles, out_of, dates)
drop policy if exists pol_assessments_member_select on public.assessments;

create policy pol_assessments_member_select on public.assessments for
select using (
        school_id = public.current_school_id ()
    );

-- A teacher may INSERT an assessment only for a class+subject they are primary for
drop policy if exists pol_assessments_primary_insert on public.assessments;

create policy pol_assessments_primary_insert on public.assessments for
insert
with
    check (
        school_id = public.current_school_id ()
        and public.is_primary_teacher_for (
            school_id,
            class_id,
            subject_id
        )
    );

-- A teacher may UPDATE an assessment they created (only while status = 'open')
drop policy if exists pol_assessments_creator_update on public.assessments;

create policy pol_assessments_creator_update on public.assessments for
update using (
    school_id = public.current_school_id ()
    and created_by = auth.uid ()
    and status = 'open'
)
with
    check (
        school_id = public.current_school_id ()
        and created_by = auth.uid ()
    );

-- Admins may manage assessments (lock, archive, delete)
drop policy if exists pol_assessments_admin_all on public.assessments;

create policy pol_assessments_admin_all on public.assessments for all using (
    public.is_school_admin (school_id)
)
with
    check (
        public.is_school_admin (school_id)
    );

-- ── 4l. assessment_results ────────────────────────────────────────────────────
-- This is the most critical table: headteachers are NEVER allowed to write marks.

alter table public.assessment_results enable row level security;

-- All school members may read results (teacher needs to see class marks;
-- headteacher oversight). Learner privacy is enforced at the app layer for now;
-- Phase 5 will add fine-grained learner self-view.
drop policy if exists pol_ar_member_select on public.assessment_results;

create policy pol_ar_member_select on public.assessment_results for
select using (
        school_id = public.current_school_id ()
    );

-- A teacher may INSERT a result ONLY if:
--   • the assessment is 'open' (not locked)
--   • they are the primary teacher for that assessment's class+subject
--   • they are not a headteacher or deputy
drop policy if exists pol_ar_primary_teacher_insert on public.assessment_results;

create policy pol_ar_primary_teacher_insert on public.assessment_results for
insert
with
    check (
        school_id = public.current_school_id ()
        and public.caller_role_in_school (school_id) = 'teacher'
        and exists (
            select 1
            from public.assessments a
            where
                a.school_id = assessment_results.school_id
                and a.id = assessment_results.assessment_id
                and a.status = 'open'
                and public.is_primary_teacher_for (
                    a.school_id,
                    a.class_id,
                    a.subject_id
                )
        )
    );

-- A teacher may UPDATE a result they created (open assessment only)
drop policy if exists pol_ar_primary_teacher_update on public.assessment_results;

create policy pol_ar_primary_teacher_update on public.assessment_results for
update using (
    school_id = public.current_school_id ()
    and public.caller_role_in_school (school_id) = 'teacher'
    and created_by_user_id = auth.uid ()
    and exists (
        select 1
        from public.assessments a
        where
            a.school_id = assessment_results.school_id
            and a.id = assessment_results.assessment_id
            and a.status = 'open'
    )
)
with
    check (
        school_id = public.current_school_id ()
        and public.caller_role_in_school (school_id) = 'teacher'
    );

-- Headteachers and deputies: NO insert or update on assessment_results, ever.
-- (The SELECT policy above is the only access they get.)

-- ── 4m. attendance_sessions ───────────────────────────────────────────────────
alter table public.attendance_sessions enable row level security;

drop policy if exists pol_att_sess_member_select on public.attendance_sessions;

create policy pol_att_sess_member_select on public.attendance_sessions for
select using (
        school_id = public.current_school_id ()
    );

-- Teachers assigned to a class may record attendance for it
drop policy if exists pol_att_sess_teacher_insert on public.attendance_sessions;

create policy pol_att_sess_teacher_insert on public.attendance_sessions for
insert
with
    check (
        school_id = public.current_school_id ()
        and exists (
            select 1
            from public.teaching_assignments ta
            where
                ta.school_id = attendance_sessions.school_id
                and ta.class_id = attendance_sessions.class_id
                and ta.user_id = auth.uid ()
                and ta.status = 'active'
                and (
                    ta.valid_to is null
                    or ta.valid_to >= current_date
                )
        )
    );

drop policy if exists pol_att_sess_admin_all on public.attendance_sessions;

create policy pol_att_sess_admin_all on public.attendance_sessions for all using (
    public.is_school_admin (school_id)
)
with
    check (
        public.is_school_admin (school_id)
    );

-- ── 4n. attendance_records ────────────────────────────────────────────────────
alter table public.attendance_records enable row level security;

drop policy if exists pol_att_rec_member_select on public.attendance_records;

create policy pol_att_rec_member_select on public.attendance_records for
select using (
        school_id = public.current_school_id ()
    );

drop policy if exists pol_att_rec_teacher_write on public.attendance_records;

create policy pol_att_rec_teacher_write on public.attendance_records for
insert
with
    check (
        school_id = public.current_school_id ()
        and exists (
            select 1
            from public.attendance_sessions s
            where
                s.school_id = attendance_records.school_id
                and s.id = attendance_records.session_id
                and s.recorded_by = auth.uid ()
        )
    );

drop policy if exists pol_att_rec_admin_all on public.attendance_records;

create policy pol_att_rec_admin_all on public.attendance_records for all using (
    public.is_school_admin (school_id)
)
with
    check (
        public.is_school_admin (school_id)
    );

-- ── 4o. observations / behaviour_records / interventions ─────────────────────
alter table public.observations enable row level security;

alter table public.behaviour_records enable row level security;

alter table public.interventions enable row level security;

drop policy if exists pol_obs_member_select on public.observations;

create policy pol_obs_member_select on public.observations for
select using (
        school_id = public.current_school_id ()
    );

drop policy if exists pol_obs_teacher_write on public.observations;

create policy pol_obs_teacher_write on public.observations for
insert
with
    check (
        school_id = public.current_school_id ()
        and teacher_id = auth.uid ()
    );

drop policy if exists pol_obs_own_update on public.observations;

create policy pol_obs_own_update on public.observations for
update using (
    school_id = public.current_school_id ()
    and teacher_id = auth.uid ()
)
with
    check (
        school_id = public.current_school_id ()
    );

drop policy if exists pol_beh_member_select on public.behaviour_records;

create policy pol_beh_member_select on public.behaviour_records for
select using (
        school_id = public.current_school_id ()
    );

drop policy if exists pol_beh_teacher_write on public.behaviour_records;

create policy pol_beh_teacher_write on public.behaviour_records for
insert
with
    check (
        school_id = public.current_school_id ()
        and reported_by = auth.uid ()
    );

drop policy if exists pol_int_member_select on public.interventions;

create policy pol_int_member_select on public.interventions for
select using (
        school_id = public.current_school_id ()
    );

drop policy if exists pol_int_teacher_write on public.interventions;

create policy pol_int_teacher_write on public.interventions for
insert
with
    check (
        school_id = public.current_school_id ()
        and initiated_by = auth.uid ()
    );

drop policy if exists pol_int_teacher_update on public.interventions;

create policy pol_int_teacher_update on public.interventions for
update using (
    school_id = public.current_school_id ()
    and initiated_by = auth.uid ()
)
with
    check (
        school_id = public.current_school_id ()
    );

-- ── 4p. audit_logs (APPEND-ONLY — no UPDATE or DELETE ever) ──────────────────
alter table public.audit_logs enable row level security;

-- Admins may read audit logs for their school
drop policy if exists pol_audit_admin_select on public.audit_logs;

create policy pol_audit_admin_select on public.audit_logs for
select using (
        public.is_school_admin (school_id)
    );

-- Nobody (not even authenticated users) may update or delete audit_logs.
-- INSERT is only via the trigger function (security definer), so no INSERT policy needed.

-- ── 5. IMMUTABLE AUDIT LOG TRIGGER ────────────────────────────────────────────
-- Fires on INSERT/UPDATE/DELETE on all sensitive tables.
-- Runs as SECURITY DEFINER so it always writes even when RLS blocks the caller.

create or replace function public.trg_fn_audit_log()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_school_id uuid;
  v_record_id uuid;
  v_old jsonb;
  v_new jsonb;
begin
  -- Extract school_id and record id from the row
  if TG_OP = 'DELETE' then
    v_school_id := (row_to_json(OLD) ->> 'school_id')::uuid;
    v_record_id := (row_to_json(OLD) ->> 'id')::uuid;
    v_old       := row_to_json(OLD)::jsonb;
    v_new       := null;
  else
    v_school_id := (row_to_json(NEW) ->> 'school_id')::uuid;
    v_record_id := (row_to_json(NEW) ->> 'id')::uuid;
    v_old       := case when TG_OP = 'UPDATE' then row_to_json(OLD)::jsonb else null end;
    v_new       := row_to_json(NEW)::jsonb;
  end if;

  insert into public.audit_logs (
    actor_user_id,
    school_id,
    table_name,
    record_id,
    operation,
    action,
    tx_id,
    occurred_at,
    old_data,
    new_data,
    details
  ) values (
    auth.uid(),
    v_school_id,
    TG_TABLE_NAME,
    v_record_id,
    TG_OP,
    TG_TABLE_NAME || '.' || lower(TG_OP),
    txid_current(),
    clock_timestamp(),
    v_old,
    v_new,
    jsonb_build_object('trigger', TG_NAME, 'schema', TG_TABLE_SCHEMA)
  );

  return null;  -- AFTER trigger; return value ignored
end;
$$;

-- Attach audit trigger to all tables that hold sensitive school data
do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array[
    'assessments',
    'assessment_results',
    'teaching_assignments',
    'school_members',
    'staff_invitations',
    'learner_enrollments',
    'learners'
  ] loop
    execute format(
      'drop trigger if exists trg_audit_log on public.%I',
      v_tbl
    );
    execute format(
      'create trigger trg_audit_log
       after insert or update or delete on public.%I
       for each row execute function public.trg_fn_audit_log()',
      v_tbl
    );
  end loop;
end $$;

-- ── 6. RPC: onboard_staff_member() ────────────────────────────────────────────
-- PRIMARY ONBOARDING PATH for Tawi v1:
--   Super Admin (headteacher / deputy) creates the teacher's staff record,
--   assigns their role, and assigns their classes/subjects — all in one call.
--   The teacher then simply signs in with email OTP → Supabase Auth identifies
--   them → Tawi checks school_members + teaching_assignments → done.
--
-- Parameters:
--   p_email           — teacher's email (must exist in auth.users OR will be linked later)
--   p_full_name       — teacher's display name
--   p_role            — 'teacher' | 'deputy_headteacher'
--   p_assignments     — JSONB array of {class_id, subject_id, assignment_type, is_primary}
--
-- Returns: JSONB with created school_member id and assignment count

create or replace function public.onboard_staff_member(
  p_email       text,
  p_full_name   text,
  p_role        text default 'teacher',
  p_assignments jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller_school_id uuid;
  v_target_user_id   uuid;
  v_member_id        uuid;
  v_asgn             jsonb;
  v_asgn_count       integer := 0;
begin
  -- 1. Caller must be a school admin
  v_caller_school_id := public.current_school_id();
  if v_caller_school_id is null then
    raise exception 'ONBOARD_ERR_NO_SCHOOL: Caller is not a member of any school';
  end if;

  if not public.is_school_admin(v_caller_school_id) then
    raise exception 'ONBOARD_ERR_NOT_ADMIN: Only headteachers and deputies may onboard staff';
  end if;

  -- 2. Validate role
  if p_role not in ('teacher', 'deputy_headteacher') then
    raise exception 'ONBOARD_ERR_INVALID_ROLE: Role must be teacher or deputy_headteacher, got "%"', p_role;
  end if;

  -- 3. Look up the target user by email (may not exist yet — teacher hasn't signed up)
  select u.id into v_target_user_id
  from auth.users u
  where lower(u.email) = lower(trim(p_email))
  limit 1;

  -- If the teacher hasn't registered yet, we still create the school_member record.
  -- When they eventually sign up and sign in, they'll be linked via email matching.
  -- For now, we'll require the auth.users record to exist (teacher must sign up first).
  if v_target_user_id is null then
    raise exception 'ONBOARD_ERR_USER_NOT_FOUND: No Supabase Auth account found for email "%". The teacher must sign up first (email OTP), then you can onboard them.', p_email;
  end if;

  -- 4. Create / update school_members row
  insert into public.school_members (school_id, user_id, role, status, invited_by)
  values (v_caller_school_id, v_target_user_id, p_role, 'active', auth.uid())
  on conflict (school_id, user_id) do update
    set role       = excluded.role,
        status     = 'active',
        invited_by = excluded.invited_by,
        updated_at = now()
  returning id into v_member_id;

  -- 5. Update / create profile with display name
  insert into public.profiles (user_id, email, full_name)
  values (v_target_user_id, lower(trim(p_email)), trim(p_full_name))
  on conflict (user_id) do update
    set full_name  = case
          when trim(p_full_name) != '' then trim(p_full_name)
          else public.profiles.full_name
        end,
        updated_at = now();

  -- 6. Create teaching_assignments from the provided array
  for v_asgn in select * from jsonb_array_elements(p_assignments)
  loop
    insert into public.teaching_assignments (
      school_id, user_id, class_id, subject_id, assignment_type, is_primary,
      status, valid_from, assigned_by
    )
    values (
      v_caller_school_id,
      v_target_user_id,
      (v_asgn ->> 'class_id')::uuid,
      nullif(v_asgn ->> 'subject_id', '')::uuid,
      coalesce(v_asgn ->> 'assignment_type', 'class_teacher'),
      coalesce((v_asgn ->> 'is_primary')::boolean, true),
      'active',
      current_date,
      auth.uid()
    )
    on conflict do nothing;

    if found then
      v_asgn_count := v_asgn_count + 1;
    end if;
  end loop;

  -- 7. Write audit log
  insert into public.audit_logs (
    actor_user_id, school_id, table_name, record_id, operation, action,
    tx_id, occurred_at, details
  ) values (
    auth.uid(), v_caller_school_id, 'school_members', v_member_id,
    'RPC', 'school_members.onboard_staff',
    txid_current(), clock_timestamp(),
    jsonb_build_object(
      'email',       lower(trim(p_email)),
      'full_name',   trim(p_full_name),
      'role',        p_role,
      'target_user', v_target_user_id,
      'assignments', v_asgn_count
    )
  );

  return jsonb_build_object(
    'status',       'onboarded',
    'member_id',    v_member_id,
    'user_id',      v_target_user_id,
    'school_id',    v_caller_school_id,
    'role',         p_role,
    'assignments',  v_asgn_count
  );
end;
$$;

-- ── 6b. RPC: claim_my_staff_invitation() ──────────────────────────────────────
-- SECONDARY / OPTIONAL PATH: for future self-service onboarding.
-- The PRIMARY path is onboard_staff_member() above (Super Admin creates everything).
-- This RPC remains available for schools that want controlled invitation workflows.
-- Called by a newly signed-in teacher to claim a pending invitation.
-- Guards:
--   • Caller's email must be verified (email_confirmed_at IS NOT NULL in auth.users)
--   • Invitation must be for the caller's exact email (case-insensitive)
--   • Invitation must be pending and not yet expired
--   • Creates school_member row + teaching_assignments from staff_invitation_assignments
--   • Writes an audit log entry
--   • If school requires admin confirmation: sets status = 'awaiting_confirmation' instead

create or replace function public.claim_my_staff_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv         public.staff_invitations%rowtype;
  v_my_email    text;
  v_verified    boolean;
  v_member_id   uuid;
  v_sia         record;
begin
  -- 1. Verify caller's email is confirmed
  select
    lower(u.email),
    (u.email_confirmed_at is not null)
  into v_my_email, v_verified
  from auth.users u
  where u.id = auth.uid();

  if not found then
    raise exception 'CLAIM_ERR_NOT_AUTHENTICATED: No authenticated user found';
  end if;

  if not v_verified then
    raise exception 'CLAIM_ERR_EMAIL_NOT_VERIFIED: Please verify your email before claiming an invitation';
  end if;

  -- 2. Load the invitation
  select * into v_inv
  from public.staff_invitations
  where id = p_invitation_id
  for update;

  if not found then
    raise exception 'CLAIM_ERR_NOT_FOUND: Invitation % does not exist', p_invitation_id;
  end if;

  -- 3. Email must match (case-insensitive)
  if lower(v_inv.email) != v_my_email then
    raise exception 'CLAIM_ERR_EMAIL_MISMATCH: This invitation is not addressed to your email address';
  end if;

  -- 4. Invitation must be pending
  if v_inv.status not in ('pending') then
    raise exception 'CLAIM_ERR_STATUS: Invitation status is "%" — cannot be claimed', v_inv.status;
  end if;

  -- 5. Invitation must not be expired
  if v_inv.expires_at < now() then
    update public.staff_invitations
    set status = 'expired'
    where id = p_invitation_id;

    raise exception 'CLAIM_ERR_EXPIRED: This invitation expired at %', v_inv.expires_at;
  end if;

  -- 6. If the school requires admin confirmation, place into awaiting_confirmation
  if v_inv.requires_admin_confirmation then
    update public.staff_invitations
    set status     = 'awaiting_confirmation',
        claimed_by = auth.uid(),
        claimed_at = now()
    where id = p_invitation_id;

    -- Write audit entry
    insert into public.audit_logs (
      actor_user_id, school_id, table_name, record_id, operation, action, tx_id, occurred_at, details
    ) values (
      auth.uid(), v_inv.school_id, 'staff_invitations', p_invitation_id,
      'RPC', 'staff_invitations.claim_awaiting_confirmation',
      txid_current(), clock_timestamp(),
      jsonb_build_object('invitation_id', p_invitation_id, 'email', v_my_email)
    );

    return jsonb_build_object('status', 'awaiting_confirmation', 'invitation_id', p_invitation_id);
  end if;

  -- 7. Create school_member row
  insert into public.school_members (school_id, user_id, role, status, invited_by)
  values (v_inv.school_id, auth.uid(), v_inv.role, 'active', v_inv.invited_by)
  on conflict (school_id, user_id) do update
    set role       = excluded.role,
        status     = 'active',
        updated_at = now()
  returning id into v_member_id;

  -- 8. Create teaching_assignments from pre-approved class+subject pairs
  for v_sia in
    select * from public.staff_invitation_assignments
    where invitation_id = p_invitation_id
      and school_id     = v_inv.school_id
  loop
    insert into public.teaching_assignments (
      school_id, user_id, class_id, subject_id, assignment_type, is_primary,
      status, valid_from, assigned_by
    )
    values (
      v_inv.school_id, auth.uid(), v_sia.class_id, v_sia.subject_id,
      v_sia.assignment_type, v_sia.is_primary,
      'active', current_date, v_inv.invited_by
    )
    on conflict do nothing;
  end loop;

  -- 9. Mark invitation as claimed
  update public.staff_invitations
  set status     = 'claimed',
      claimed_by = auth.uid(),
      claimed_at = now()
  where id = p_invitation_id;

  -- 10. Write audit log
  insert into public.audit_logs (
    actor_user_id, school_id, table_name, record_id, operation, action, tx_id, occurred_at, details
  ) values (
    auth.uid(), v_inv.school_id, 'staff_invitations', p_invitation_id,
    'RPC', 'staff_invitations.claimed',
    txid_current(), clock_timestamp(),
    jsonb_build_object(
      'invitation_id', p_invitation_id,
      'email', v_my_email,
      'role', v_inv.role,
      'school_id', v_inv.school_id
    )
  );

  return jsonb_build_object(
    'status',        'claimed',
    'invitation_id', p_invitation_id,
    'school_id',     v_inv.school_id,
    'role',          v_inv.role
  );
end;
$$;

-- ── 7. RPC: get_my_teaching_context() ─────────────────────────────────────────
-- Returns all active classes and subjects the caller is primary-assigned to.
-- Used by the React app immediately after sign-in to build the teacher's view.

create or replace function public.get_my_teaching_context()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_school_id   uuid;
  v_role        text;
  v_allow_all   boolean;
  v_result      jsonb;
begin
  -- Resolve caller's school membership
  select sm.school_id, sm.role
  into v_school_id, v_role
  from public.school_members sm
  where sm.user_id = auth.uid() and sm.status = 'active'
  limit 1;

  if not found then
    return jsonb_build_object('error', 'NOT_A_SCHOOL_MEMBER');
  end if;

  -- For headteacher / deputy: return all classes in school (read-only view)
  if v_role in ('headteacher', 'deputy_headteacher') then
    select jsonb_build_object(
      'role',      v_role,
      'school_id', v_school_id,
      'is_admin',  true,
      'classes',   coalesce(jsonb_agg(jsonb_build_object(
        'class_id',    c.id,
        'class_name',  c.name,
        'grade_level', c.grade_level,
        'stream',      c.stream
      ) order by c.grade_level, c.stream), '[]'::jsonb)
    )
    into v_result
    from public.classes c
    where c.school_id = v_school_id and c.active = true;

    return v_result;
  end if;

  -- For teachers: return only their primary assignments
  select s.class_teacher_all_subjects
  into v_allow_all
  from public.schools s where s.id = v_school_id;

  select jsonb_build_object(
    'role',      v_role,
    'school_id', v_school_id,
    'is_admin',  false,
    'allow_class_teacher_all_subjects', coalesce(v_allow_all, false),
    'assignments', coalesce(jsonb_agg(jsonb_build_object(
      'assignment_id',   ta.id,
      'class_id',        ta.class_id,
      'class_name',      c.name,
      'grade_level',     c.grade_level,
      'stream',          c.stream,
      'assignment_type', ta.assignment_type,
      'subject_id',      ta.subject_id,
      'subject_code',    s.code,
      'subject_name',    s.name,
      'is_primary',      ta.is_primary
    ) order by c.grade_level, c.stream, s.sort_order), '[]'::jsonb)
  )
  into v_result
  from public.teaching_assignments ta
  join public.classes c on c.school_id = ta.school_id and c.id = ta.class_id
  left join public.subjects s on s.school_id = ta.school_id and s.id = ta.subject_id
  where ta.user_id   = auth.uid()
    and ta.school_id = v_school_id
    and ta.status    = 'active'
    and (ta.valid_to is null or ta.valid_to >= current_date)
    and c.active     = true;

  return v_result;
end;
$$;

-- ── 8. RPC: expire_stale_invitations() ────────────────────────────────────────
-- Idempotent: marks all past-expiry pending invitations as 'expired'.
-- Called by a Supabase Edge Function scheduled daily (Phase 6).

create or replace function public.expire_stale_invitations()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  with expired as (
    update public.staff_invitations
    set status = 'expired'
    where status in ('pending', 'awaiting_confirmation')
      and expires_at < now()
    returning id
  )
  select count(*) into v_count from expired;

  return v_count;
end;
$$;

-- ── 9. GRANT MINIMUM REQUIRED PRIVILEGES ──────────────────────────────────────
-- Supabase's `authenticated` role runs all RLS-gated queries.
-- `anon` gets nothing on data tables (login page only touches auth.users).

-- Allow authenticated users to call the helper functions
grant
execute on function public.current_school_id () to authenticated;

grant
execute on function public.caller_role_in_school (uuid) to authenticated;

grant
execute on function public.is_primary_teacher_for (uuid, uuid, uuid) to authenticated;

grant
execute on function public.is_school_admin (uuid) to authenticated;

grant
execute on function public.onboard_staff_member (text, text, text, jsonb) to authenticated;

grant
execute on function public.claim_my_staff_invitation (uuid) to authenticated;

grant
execute on function public.get_my_teaching_context () to authenticated;

-- Table privileges (RLS decides which rows; grants decide which columns)
grant select on public.platform_admins to authenticated;

grant select on public.schools to authenticated;

grant select on public.classes to authenticated;

grant select on public.school_members to authenticated;

grant select, update on public.profiles to authenticated;

grant select, insert, update, delete on public.subjects to authenticated;

grant select on public.subject_catalog to authenticated;

grant select on public.teaching_assignments to authenticated;

grant select on public.staff_invitations to authenticated;

grant select on public.staff_invitation_assignments to authenticated;

grant select on public.learners to authenticated;

grant select on public.learner_enrollments to authenticated;

grant select, insert , update on public.assessments to authenticated;

grant
select,
insert
,
update on public.assessment_results to authenticated;

grant
select,
insert
    on public.attendance_sessions to authenticated;

grant
select,
insert
    on public.attendance_records to authenticated;

grant
select,
insert
,
update on public.observations to authenticated;

grant
select,
insert
    on public.behaviour_records to authenticated;

grant
select,
insert
,
update on public.interventions to authenticated;
-- audit_logs: no direct grants to authenticated; trigger writes via SECURITY DEFINER
grant select on public.audit_logs to authenticated;

commit;