-- ==============================================================================
-- TAWI PHASE 1 MIGRATION: IDENTITY, SUBJECTS, ASSIGNMENTS & ENROLLMENT HISTORY
-- Standard  : PostgreSQL 14+ / Supabase
-- Compatibility: Safe & idempotent on BOTH:
--   A) Fresh PostgreSQL database (creates base tables if absent + Phase 1 tables)
--   B) Existing populated database (supabase_multitenant_schema.sql + seeds)
--
-- Scope (Phase 1 ONLY):
--   - profiles (+ auth.users metadata sync trigger ONLY; never activates roles)
--   - schools enhancements (class_teacher_all_subjects, updated_at)
--   - school_members enhancements (deputy_headteacher role, composite UK)
--   - subject_catalog + tenant-owned public.subjects (composite FK uq_subjects_school_id)
--   - teaching_assignments (multi-class, multi-subject, primary unique indexes)
--   - staff_invitations + staff_invitation_assignments (takeover-safe schema)
--   - learner_accounts (strict learner identity binding)
--   - learner_enrollments (historical & active class tracking + backfill)
--   - assessments (subject_id composite FK, lock status) & assessment_results attribution
--   - audit_logs immutable-ready structure (tx_id, operation, old/new data, actors)
-- ==============================================================================

begin;

-- ── 0. PREREQUISITES ───────────────────────────────────────────────────────────
-- PostgreSQL 14+ core provides gen_random_uuid() and sha256() natively.

-- ── 1. ENSURE BASE TENANT TABLES EXIST (FRESH DB COMPATIBILITY) ───────────────

create table if not exists public.platform_admins (
    user_id uuid primary key references auth.users(id) on delete cascade,
    role text not null default 'super_admin' check (role in ('super_admin', 'support')),
    active boolean not null default true,
    created_at timestamptz not null default now()
);

create table if not exists public.schools (
    id uuid primary key default gen_random_uuid(),
    code text not null unique,
    name text not null,
    status text not null default 'onboarding' check (status in ('onboarding', 'live', 'suspended')),
    created_at timestamptz not null default now()
);

alter table public.schools
    add column if not exists class_teacher_all_subjects boolean not null default false,
    add column if not exists updated_at timestamptz not null default now();

create table if not exists public.classes (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null references public.schools(id) on delete cascade,
    name text not null,
    grade_level text not null,
    stream text default '',
    created_at timestamptz not null default now(),
    constraint uq_classes_school_id unique (school_id, id)
);

alter table public.classes
    add column if not exists active boolean not null default true;

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conrelid = 'public.classes'::regclass and conname = 'uq_classes_school_id'
    ) then
        alter table public.classes add constraint uq_classes_school_id unique (school_id, id);
    end if;
end $$;

create table if not exists public.school_members (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null references public.schools(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    role text not null default 'teacher',
    status text not null default 'active' check (status in ('active', 'inactive')),
    created_at timestamptz not null default now(),
    constraint uq_school_members_school_user unique (school_id, user_id)
);

-- Upgrade school_members role constraint to include deputy_headteacher + metadata cols
do $$
declare
    v_conname text;
begin
    for v_conname in
        select conname
        from pg_constraint
        where conrelid = 'public.school_members'::regclass
          and contype = 'c'
          and pg_get_constraintdef(oid) ~* '\yrole\y'
    loop
        execute format('alter table public.school_members drop constraint %I', v_conname);
    end loop;
end $$;

alter table public.school_members
    add constraint chk_school_members_role
        check (role in ('headteacher', 'deputy_headteacher', 'teacher')),
    add column if not exists invited_by uuid null references auth.users(id) on delete set null,
    add column if not exists updated_at timestamptz not null default now();

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conrelid = 'public.school_members'::regclass
          and contype = 'u'
          and conname = 'uq_school_members_school_user'
    ) then
        alter table public.school_members
            add constraint uq_school_members_school_user unique (school_id, user_id);
    end if;
end $$;

-- Preserve legacy class_memberships table if present; create minimal stub only if missing
-- (new code uses teaching_assignments; Phase 3 retires class_memberships reads)
create table if not exists public.class_memberships (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null,
    class_id uuid not null,
    user_id uuid not null references auth.users(id) on delete cascade,
    role text not null default 'class_teacher' check (role in ('class_teacher', 'subject_teacher', 'assistant')),
    created_at timestamptz not null default now(),
    constraint fk_class_memberships_class foreign key (school_id, class_id)
        references public.classes (school_id, id) on delete cascade,
    constraint uq_class_memberships unique (school_id, class_id, user_id)
);

create table if not exists public.learners (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null,
    class_id uuid not null,
    admission_number text not null,
    full_name text not null,
    gender text default '',
    date_of_birth date,
    guardian_name text default '',
    guardian_phone text default '',
    active boolean not null default true,
    created_at timestamptz not null default now(),
    constraint fk_learners_class foreign key (school_id, class_id)
        references public.classes (school_id, id) on delete restrict,
    constraint uq_learners_school_id unique (school_id, id),
    constraint uq_learners_school_adm unique (school_id, admission_number)
);

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conrelid = 'public.learners'::regclass and conname = 'uq_learners_school_id'
    ) then
        alter table public.learners add constraint uq_learners_school_id unique (school_id, id);
    end if;
end $$;

create table if not exists public.attendance_sessions (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null,
    class_id uuid not null,
    date date not null,
    recorded_by uuid not null references auth.users(id),
    submitted_at timestamptz not null default now(),
    constraint fk_attendance_sessions_class foreign key (school_id, class_id)
        references public.classes (school_id, id) on delete cascade,
    constraint uq_attendance_sessions_school_id unique (school_id, id),
    constraint uq_attendance_sessions_daily unique (school_id, class_id, date)
);

create table if not exists public.attendance_records (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null,
    session_id uuid not null,
    learner_id uuid not null,
    status text not null check (status in ('present', 'absent', 'late', 'excused')),
    constraint fk_attendance_records_session foreign key (school_id, session_id)
        references public.attendance_sessions (school_id, id) on delete cascade,
    constraint fk_attendance_records_learner foreign key (school_id, learner_id)
        references public.learners (school_id, id) on delete cascade,
    constraint uq_attendance_records_session_learner unique (session_id, learner_id)
);

create table if not exists public.assessments (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null,
    class_id uuid not null,
    subject text not null,
    title text not null,
    out_of numeric not null default 100 check (out_of > 0),
    date date not null,
    created_by uuid not null references auth.users(id),
    created_at timestamptz not null default now(),
    constraint fk_assessments_class foreign key (school_id, class_id)
        references public.classes (school_id, id) on delete cascade,
    constraint uq_assessments_school_id unique (school_id, id)
);

create table if not exists public.assessment_results (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null,
    assessment_id uuid not null,
    learner_id uuid not null,
    score numeric not null check (score >= 0),
    mistake_tag text,
    constraint fk_assessment_results_assessment foreign key (school_id, assessment_id)
        references public.assessments (school_id, id) on delete cascade,
    constraint fk_assessment_results_learner foreign key (school_id, learner_id)
        references public.learners (school_id, id) on delete cascade,
    constraint uq_assessment_results_learner unique (assessment_id, learner_id)
);

create table if not exists public.observations (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null,
    learner_id uuid not null,
    teacher_id uuid not null references auth.users(id),
    subject text,
    topic text,
    notes text not null,
    date date not null,
    created_at timestamptz not null default now(),
    constraint fk_observations_learner foreign key (school_id, learner_id)
        references public.learners (school_id, id) on delete cascade
);

create table if not exists public.behaviour_records (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null,
    learner_id uuid not null,
    reported_by uuid not null references auth.users(id),
    action_type text not null check (action_type in ('discipline', 'commendation', 'office_referral')),
    details text not null,
    date date not null,
    created_at timestamptz not null default now(),
    constraint fk_behaviour_learner foreign key (school_id, learner_id)
        references public.learners (school_id, id) on delete cascade
);

create table if not exists public.interventions (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null,
    learner_id uuid not null,
    initiated_by uuid not null references auth.users(id),
    target_skill text not null,
    plan_description text not null,
    status text not null default 'active' check (status in ('active', 'completed', 'reviewed')),
    start_date date not null,
    review_date date,
    constraint fk_interventions_learner foreign key (school_id, learner_id)
        references public.learners (school_id, id) on delete cascade
);

create table if not exists public.events (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null references public.schools(id) on delete cascade,
    class_id uuid references public.classes(id) on delete set null,
    learner_id uuid references public.learners(id) on delete cascade,
    type text not null,
    action text not null,
    date date not null,
    value jsonb not null default '{}'::jsonb,
    source text default '',
    created_by_user_id uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references auth.users(id) on delete set null,
    school_id uuid references public.schools(id) on delete set null,
    action text not null,
    details jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

-- ── 2. PROFILES (IDENTITY LAYER ONLY — NEVER GRANTS AUTHORIZATION) ─────────────

create table if not exists public.profiles (
    user_id uuid primary key references auth.users(id) on delete cascade,
    email text not null,
    full_name text not null default '',
    phone text not null default '',
    status text not null default 'active' check (status in ('active', 'inactive')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create unique index if not exists uq_profiles_email_lower
    on public.profiles (lower(email));

create or replace function public.sync_profile_from_auth()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if new.email is null then
        return new;
    end if;

    insert into public.profiles (user_id, email, full_name)
    values (
        new.id,
        new.email,
        coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), split_part(new.email, '@', 1))
    )
    on conflict (user_id) do update
        set email = excluded.email,
            full_name = case
                when nullif(trim(new.raw_user_meta_data->>'full_name'), '') is not null
                    then trim(new.raw_user_meta_data->>'full_name')
                else public.profiles.full_name
            end,
            updated_at = now();

    return new;
end;
$$;

drop trigger if exists trg_sync_profile_from_auth on auth.users;
create trigger trg_sync_profile_from_auth
    after insert or update of email, raw_user_meta_data on auth.users
    for each row execute function public.sync_profile_from_auth();

-- Backfill existing auth.users into public.profiles
insert into public.profiles (user_id, email, full_name)
select
    u.id,
    coalesce(u.email, u.id::text || '@unknown.local'),
    coalesce(nullif(trim(u.raw_user_meta_data->>'full_name'), ''), split_part(coalesce(u.email, ''), '@', 1))
from auth.users u
on conflict (user_id) do update
    set email = excluded.email,
        full_name = case
            when public.profiles.full_name = '' then excluded.full_name
            else public.profiles.full_name
        end,
        updated_at = now();

-- ── 3. SUBJECT CATALOG & TENANT-OWNED SUBJECTS (COMPOSITE FK TARGET) ──────────

create table if not exists public.subject_catalog (
    id uuid primary key default gen_random_uuid(),
    code text not null unique,
    name text not null,
    department text not null default 'General',
    sort_order integer not null default 100,
    active boolean not null default true,
    created_at timestamptz not null default now()
);

-- Seed canonical KJSEA/CBC subjects matching subjects.js
insert into public.subject_catalog (code, name, department, sort_order) values
    ('MATH', 'Mathematics',                   'Mathematics',      1),
    ('ENG',  'English Language',              'Languages',        2),
    ('KIS',  'Kiswahili',                     'Languages',        3),
    ('SCI',  'Science & Technology',          'Sciences',         4),
    ('SST',  'Social Studies',                'Humanities',       5),
    ('AGR',  'Agriculture & Nutrition',       'Applied Sciences', 6),
    ('CRE',  'Religious Education (CRE/IRE)', 'Humanities',       7),
    ('CREA', 'Creative Arts & Sports',        'Creative Arts',    8)
on conflict (code) do update
    set name = excluded.name,
        department = excluded.department,
        sort_order = excluded.sort_order;

create table if not exists public.subjects (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null references public.schools(id) on delete cascade,
    catalog_id uuid null references public.subject_catalog(id) on delete restrict,
    code text not null,
    name text not null,
    department text not null default 'General',
    sort_order integer not null default 100,
    active boolean not null default true,
    created_at timestamptz not null default now(),
    constraint uq_subjects_school_id unique (school_id, id),
    constraint uq_subjects_school_code unique (school_id, code)
);

create unique index if not exists uq_subjects_school_code_upper
    on public.subjects (school_id, upper(code));

create or replace function public.provision_school_subjects(p_school_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    insert into public.subjects (school_id, catalog_id, code, name, department, sort_order)
    select p_school_id, sc.id, sc.code, sc.name, sc.department, sc.sort_order
    from public.subject_catalog sc
    where sc.active = true
    on conflict (school_id, code) do nothing;
end;
$$;

create or replace function public.trg_fn_schools_provision_subjects()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    perform public.provision_school_subjects(new.id);
    return new;
end;
$$;

drop trigger if exists trg_schools_provision_subjects on public.schools;
create trigger trg_schools_provision_subjects
    after insert on public.schools
    for each row execute function public.trg_fn_schools_provision_subjects();

-- Backfill canonical subjects for every existing school
do $$
declare
    v_sch record;
begin
    for v_sch in select id from public.schools loop
        perform public.provision_school_subjects(v_sch.id);
    end loop;
end $$;

-- ── 4. TEACHING ASSIGNMENTS (MULTI-CLASS + MULTI-SUBJECT + PRIMARY GUARANTEES)

create table if not exists public.teaching_assignments (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null,
    user_id uuid not null references auth.users(id) on delete cascade,
    class_id uuid not null,
    subject_id uuid null,
    assignment_type text not null check (assignment_type in ('class_teacher', 'subject_teacher', 'assistant')),
    is_primary boolean not null default true,
    status text not null default 'active' check (status in ('active', 'inactive')),
    valid_from date not null default current_date,
    valid_to date null,
    assigned_by uuid null references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint chk_ta_subject_match check (
        (assignment_type = 'subject_teacher' and subject_id is not null)
        or (assignment_type in ('class_teacher', 'assistant') and subject_id is null)
    ),
    constraint chk_ta_dates check (valid_to is null or valid_to >= valid_from),
    constraint fk_ta_school_member foreign key (school_id, user_id)
        references public.school_members (school_id, user_id) on delete cascade,
    constraint fk_ta_class foreign key (school_id, class_id)
        references public.classes (school_id, id) on delete cascade,
    constraint fk_ta_subject foreign key (school_id, subject_id)
        references public.subjects (school_id, id) on delete restrict
);

-- At most one active primary Class Teacher per class
create unique index if not exists uq_primary_class_teacher
    on public.teaching_assignments (school_id, class_id)
    where assignment_type = 'class_teacher' and status = 'active' and is_primary = true;

-- At most one active primary Subject Teacher per class + subject
create unique index if not exists uq_primary_subject_teacher
    on public.teaching_assignments (school_id, class_id, subject_id)
    where assignment_type = 'subject_teacher' and status = 'active' and is_primary = true;

-- Prevent duplicate identical active assignments
create unique index if not exists uq_active_teaching_assignment
    on public.teaching_assignments (
        school_id,
        class_id,
        user_id,
        assignment_type,
        coalesce(subject_id, '00000000-0000-0000-0000-000000000000'::uuid)
    )
    where status = 'active';

create index if not exists idx_ta_user_school_active
    on public.teaching_assignments (user_id, school_id)
    where status = 'active';

create index if not exists idx_ta_class_active
    on public.teaching_assignments (school_id, class_id)
    where status = 'active';

-- Safely backfill legacy class_memberships into teaching_assignments:
--  * class_teacher -> class_teacher (1st per class is_primary=true, subsequent co-class-teachers is_primary=false)
--  * legacy subject_teacher (which lacked subject_id) -> assistant (roster access without fabricated mark writes)
--  * assistant -> assistant
with ranked_legacy as (
    select
        cm.school_id,
        cm.class_id,
        cm.user_id,
        case when cm.role = 'class_teacher' then 'class_teacher' else 'assistant' end as assignment_type,
        case
            when cm.role = 'class_teacher'
             and row_number() over (partition by cm.school_id, cm.class_id, cm.role order by cm.created_at, cm.id) = 1
                then true
            else false
        end as is_primary,
        cm.created_at
    from public.class_memberships cm
    join public.school_members sm
      on sm.school_id = cm.school_id and sm.user_id = cm.user_id
)
insert into public.teaching_assignments (
    school_id, user_id, class_id, subject_id, assignment_type, is_primary, status, valid_from, created_at
)
select
    rl.school_id, rl.user_id, rl.class_id, null, rl.assignment_type, rl.is_primary,
    'active', (rl.created_at at time zone 'UTC')::date, rl.created_at
from ranked_legacy rl
on conflict do nothing;

-- ── 5. STAFF INVITATIONS & PRE-ASSIGNMENTS (TAKEOVER-SAFE) ────────────────────

create table if not exists public.staff_invitations (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null references public.schools(id) on delete cascade,
    email text not null,
    full_name text not null default '',
    role text not null check (role in ('headteacher', 'deputy_headteacher', 'teacher')),
    token_hash text not null,
    requires_token boolean not null default false,
    requires_admin_confirmation boolean not null default false,
    status text not null default 'pending'
        check (status in ('pending', 'awaiting_confirmation', 'claimed', 'revoked', 'expired')),
    invited_by uuid not null references auth.users(id),
    expires_at timestamptz not null default (now() + interval '72 hours'),
    claimed_by uuid null references auth.users(id),
    claimed_at timestamptz null,
    confirmed_by uuid null references auth.users(id),
    confirmed_at timestamptz null,
    revoked_by uuid null references auth.users(id),
    revoked_at timestamptz null,
    created_at timestamptz not null default now(),
    constraint uq_staff_invitations_school_id unique (school_id, id)
);

create index if not exists idx_staff_invitations_email_pending
    on public.staff_invitations (lower(email), status)
    where status in ('pending', 'awaiting_confirmation');

create table if not exists public.staff_invitation_assignments (
    id uuid primary key default gen_random_uuid(),
    invitation_id uuid not null,
    school_id uuid not null,
    class_id uuid not null,
    subject_id uuid null,
    assignment_type text not null check (assignment_type in ('class_teacher', 'subject_teacher', 'assistant')),
    is_primary boolean not null default true,
    created_at timestamptz not null default now(),
    constraint chk_sia_subject_match check (
        (assignment_type = 'subject_teacher' and subject_id is not null)
        or (assignment_type in ('class_teacher', 'assistant') and subject_id is null)
    ),
    constraint fk_sia_invitation foreign key (school_id, invitation_id)
        references public.staff_invitations (school_id, id) on delete cascade,
    constraint fk_sia_class foreign key (school_id, class_id)
        references public.classes (school_id, id) on delete cascade,
    constraint fk_sia_subject foreign key (school_id, subject_id)
        references public.subjects (school_id, id) on delete restrict
);

-- ── 6. LEARNER ACCOUNTS (LEARNER SELF-VIEW LINKAGE) ───────────────────────────

create table if not exists public.learner_accounts (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null references public.schools(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    learner_id uuid not null,
    status text not null default 'active' check (status in ('active', 'inactive')),
    created_at timestamptz not null default now(),
    constraint fk_learner_accounts_learner foreign key (school_id, learner_id)
        references public.learners (school_id, id) on delete cascade,
    constraint uq_learner_accounts_user unique (user_id),
    constraint uq_learner_accounts_learner unique (school_id, learner_id)
);

-- ── 7. LEARNER ENROLLMENTS (CLASS HISTORY & TRANSFERS) ────────────────────────

create table if not exists public.learner_enrollments (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null,
    learner_id uuid not null,
    class_id uuid not null,
    academic_year text not null default '2026',
    term text not null default 'Term 1',
    start_date date not null default current_date,
    end_date date null,
    status text not null default 'active'
        check (status in ('active', 'promoted', 'transferred', 'withdrawn')),
    recorded_by uuid null references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    constraint chk_le_dates check (end_date is null or end_date >= start_date),
    constraint fk_le_learner foreign key (school_id, learner_id)
        references public.learners (school_id, id) on delete cascade,
    constraint fk_le_class foreign key (school_id, class_id)
        references public.classes (school_id, id) on delete restrict
);

-- A learner can have at most one active enrollment per school
create unique index if not exists uq_active_learner_enrollment
    on public.learner_enrollments (school_id, learner_id)
    where status = 'active';

create index if not exists idx_le_lookup_dates
    on public.learner_enrollments (school_id, learner_id, class_id, start_date, end_date);

-- Auto-enroll newly inserted learners if no active enrollment exists yet
create or replace function public.trg_fn_learners_auto_enroll()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    insert into public.learner_enrollments (
        school_id, learner_id, class_id, start_date, status, recorded_by
    ) values (
        new.school_id,
        new.id,
        new.class_id,
        least((new.created_at at time zone 'UTC')::date, current_date),
        case when new.active then 'active' else 'withdrawn' end,
        auth.uid()
    )
    on conflict do nothing;

    return new;
end;
$$;

drop trigger if exists trg_learners_auto_enroll on public.learners;
create trigger trg_learners_auto_enroll
    after insert on public.learners
    for each row execute function public.trg_fn_learners_auto_enroll();

-- Backfill existing learners into learner_enrollments using an anchor start_date
-- covering any historical 2026 records in the school
insert into public.learner_enrollments (
    school_id, learner_id, class_id, academic_year, term, start_date, status
)
select
    l.school_id,
    l.id,
    l.class_id,
    '2026',
    'Term 1',
    least((l.created_at at time zone 'UTC')::date, date '2026-01-01'),
    case when l.active then 'active' else 'withdrawn' end
from public.learners l
where not exists (
    select 1 from public.learner_enrollments le
    where le.school_id = l.school_id and le.learner_id = l.id
)
on conflict do nothing;

-- ── 8. ASSESSMENTS & RESULTS (SUBJECT COMPOSITE FK, LOCKING, ATTRIBUTION) ─────

alter table public.assessments
    add column if not exists subject_id uuid null,
    add column if not exists status text not null default 'open' check (status in ('open', 'locked', 'archived')),
    add column if not exists locked_at timestamptz null,
    add column if not exists locked_by uuid null references auth.users(id) on delete set null,
    add column if not exists updated_by uuid null references auth.users(id) on delete set null,
    add column if not exists updated_at timestamptz not null default now();

-- Backfill assessments.subject_id from legacy text `subject` within the same school_id
do $$
declare
    v_row record;
    v_code text;
    v_subject_id uuid;
begin
    for v_row in select id, school_id, subject from public.assessments where subject_id is null loop
        v_code := case
            when lower(trim(v_row.subject)) in ('math', 'mathematics', 'maths') then 'MATH'
            when lower(trim(v_row.subject)) in ('eng', 'english', 'english language', 'language & literacy') then 'ENG'
            when lower(trim(v_row.subject)) in ('kis', 'kiswahili') then 'KIS'
            when lower(trim(v_row.subject)) in ('sci', 'science', 'science & technology', 'science / env') then 'SCI'
            when lower(trim(v_row.subject)) in ('sst', 'social studies') then 'SST'
            when lower(trim(v_row.subject)) in ('agr', 'agriculture', 'agriculture & nutrition') then 'AGR'
            when lower(trim(v_row.subject)) in ('cre', 'ire', 'religious education', 'religious education (cre/ire)') then 'CRE'
            when lower(trim(v_row.subject)) in ('crea', 'creative arts', 'creative arts & sports') then 'CREA'
            else coalesce(nullif(upper(regexp_replace(trim(v_row.subject), '[^A-Za-z0-9]', '', 'g')), ''), 'SUBJ')
        end;

        select s.id into v_subject_id
        from public.subjects s
        where s.school_id = v_row.school_id
          and (upper(s.code) = upper(v_code) or lower(s.name) = lower(trim(v_row.subject)))
        limit 1;

        if v_subject_id is null then
            insert into public.subjects (school_id, code, name)
            values (v_row.school_id, left(v_code, 12), trim(v_row.subject))
            on conflict (school_id, code) do update set name = excluded.name
            returning id into v_subject_id;
        end if;

        update public.assessments
        set subject_id = v_subject_id
        where id = v_row.id;
    end loop;
end $$;

alter table public.assessments
    alter column subject_id set not null;

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conrelid = 'public.assessments'::regclass and conname = 'fk_assessments_subject'
    ) then
        alter table public.assessments
            add constraint fk_assessments_subject
            foreign key (school_id, subject_id)
            references public.subjects (school_id, id) on delete restrict;
    end if;
end $$;

create index if not exists idx_assessments_school_class_subject
    on public.assessments (school_id, class_id, subject_id, status);

-- Assessment results attribution + score bounds + enrollment validation
alter table public.assessment_results
    add column if not exists created_by_user_id uuid null references auth.users(id) on delete set null,
    add column if not exists updated_by_user_id uuid null references auth.users(id) on delete set null,
    add column if not exists created_at timestamptz not null default now(),
    add column if not exists updated_at timestamptz not null default now();

update public.assessment_results ar
set created_by_user_id = a.created_by
from public.assessments a
where ar.assessment_id = a.id
  and ar.school_id = a.school_id
  and ar.created_by_user_id is null;

-- Structural integrity check on assessment_results (score <= out_of + learner enrollment on assessment date)
create or replace function public.trg_fn_validate_assessment_result_integrity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_assessment record;
begin
    select id, school_id, class_id, out_of, date
    into v_assessment
    from public.assessments
    where school_id = new.school_id and id = new.assessment_id;

    if not found then
        raise exception 'Assessment % not found in school %', new.assessment_id, new.school_id;
    end if;

    if new.score < 0 or new.score > v_assessment.out_of then
        raise exception 'Score % is out of valid range [0, %]', new.score, v_assessment.out_of;
    end if;

    if not exists (
        select 1 from public.learner_enrollments le
        where le.school_id = new.school_id
          and le.learner_id = new.learner_id
          and le.class_id = v_assessment.class_id
          and le.start_date <= v_assessment.date
          and (le.end_date is null or le.end_date >= v_assessment.date)
    ) then
        raise exception 'Learner % has no enrollment in class % on assessment date %',
            new.learner_id, v_assessment.class_id, v_assessment.date;
    end if;

    return new;
end;
$$;

drop trigger if exists trg_validate_assessment_result_integrity on public.assessment_results;
create trigger trg_validate_assessment_result_integrity
    before insert or update on public.assessment_results
    for each row execute function public.trg_fn_validate_assessment_result_integrity();

-- ── 9. AUDIT LOGS STRUCTURE UPGRADE ───────────────────────────────────────────

alter table public.audit_logs
    alter column user_id drop not null;

alter table public.audit_logs
    add column if not exists actor_user_id uuid null references auth.users(id) on delete set null,
    add column if not exists tx_id bigint not null default txid_current(),
    add column if not exists occurred_at timestamptz not null default clock_timestamp(),
    add column if not exists operation text not null default 'RPC'
        check (operation in ('INSERT', 'UPDATE', 'DELETE', 'RPC')),
    add column if not exists table_name text not null default '',
    add column if not exists record_id uuid null,
    add column if not exists original_creator_id uuid null references auth.users(id) on delete set null,
    add column if not exists last_updated_by_id uuid null references auth.users(id) on delete set null,
    add column if not exists old_data jsonb null,
    add column if not exists new_data jsonb null;

update public.audit_logs
set actor_user_id = user_id
where actor_user_id is null and user_id is not null;

create index if not exists idx_audit_logs_school_time
    on public.audit_logs (school_id, occurred_at desc);

-- ── 10. INDEXES FOR NEW & CORE TABLES ─────────────────────────────────────────

create index if not exists idx_classes_school on public.classes(school_id);
create index if not exists idx_school_members_lookup on public.school_members(user_id, school_id);
create index if not exists idx_learners_school_class on public.learners(school_id, class_id);
create index if not exists idx_learners_adm on public.learners(school_id, admission_number);
create index if not exists idx_attendance_sessions_query on public.attendance_sessions(school_id, class_id, date);
create index if not exists idx_attendance_records_lookup on public.attendance_records(school_id, learner_id);
create index if not exists idx_assessment_results_learner on public.assessment_results(school_id, learner_id);
create index if not exists idx_events_learner on public.events(school_id, learner_id);
create index if not exists idx_events_date on public.events(school_id, date);

commit;
