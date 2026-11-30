import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const PHASE1_SQL = fs.readFileSync(
  path.join(ROOT, 'supabase', 'migrations', '001_phase1_identity_assignments_enrollments.sql'),
  'utf8'
);
const LEGACY_SCHEMA_SQL = fs.readFileSync(
  path.join(ROOT, 'supabase_multitenant_schema.sql'),
  'utf8'
);
const LEGACY_SEED_SQL = fs.readFileSync(
  path.join(ROOT, 'supabase_seed_all_tables.sql'),
  'utf8'
);

/**
 * Creates an in-memory PostgreSQL instance with a minimal Supabase `auth` schema
 * (`auth.users`, `auth.uid()`, plus stub roles `anon`, `authenticated`).
 */
async function createPgWithAuthShim() {
  const db = new PGlite();
  await db.exec(`
    do $$
    begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then
        create role anon nologin;
      end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then
        create role authenticated nologin;
      end if;
    end $$;

    create schema if not exists auth;
    create table if not exists auth.users (
      instance_id uuid,
      id uuid primary key default gen_random_uuid(),
      aud text default 'authenticated',
      role text default 'authenticated',
      email text unique,
      encrypted_password text,
      email_confirmed_at timestamptz,
      raw_app_meta_data jsonb default '{}'::jsonb,
      raw_user_meta_data jsonb default '{}'::jsonb,
      created_at timestamptz default now(),
      updated_at timestamptz default now()
    );

    create or replace function auth.uid()
    returns uuid
    language sql
    stable
    as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
  `);
  return db;
}

/**
 * Strips `create extension` and `crypt()/gen_salt()` calls from legacy seed/schema files
 * so they can execute inside core PostgreSQL (PGlite) without pgcrypto.
 */
function stripPgExtensionsForTest(sql) {
  return sql
    .replace(/create extension if not exists[^;]+;/gi, '')
    .replace(/crypt\('([^']+)',\s*gen_salt\('bf'\)\)/gi, "'$1'");
}

test('Phase 1 migration applies cleanly and idempotently on a FRESH database', async () => {
  const db = await createPgWithAuthShim();

  // Run twice to verify full idempotency
  await db.exec(PHASE1_SQL);
  await db.exec(PHASE1_SQL);

  const catalog = await db.query('select code from public.subject_catalog order by sort_order');
  assert.deepEqual(
    catalog.rows.map(r => r.code),
    ['MATH', 'ENG', 'KIS', 'SCI', 'SST', 'AGR', 'CRE', 'CREA']
  );

  // Creating a school automatically provisions its 8 tenant subjects
  const schoolRes = await db.query(`
    insert into public.schools (code, name, status)
    values ('FRESH_001', 'Fresh Academy', 'live')
    returning id;
  `);
  const schoolId = schoolRes.rows[0].id;
  const subjectsRes = await db.query(
    'select code from public.subjects where school_id = $1 order by sort_order',
    [schoolId]
  );
  assert.equal(subjectsRes.rows.length, 8);
  assert.equal(subjectsRes.rows[0].code, 'MATH');
});

test('Phase 1 migration upgrades an EXISTING populated database and backfills cleanly', async () => {
  const db = await createPgWithAuthShim();

  // 1. Setup legacy schema + full seed data
  await db.exec(stripPgExtensionsForTest(LEGACY_SCHEMA_SQL));
  await db.exec(stripPgExtensionsForTest(LEGACY_SEED_SQL));

  const legacyLearners = await db.query('select count(*)::int as c from public.learners');
  const legacyAssessments = await db.query('select count(*)::int as c from public.assessments');
  const legacyResults = await db.query('select count(*)::int as c from public.assessment_results');
  assert.equal(legacyLearners.rows[0].c, 125);
  assert.equal(legacyAssessments.rows[0].c, 6);
  assert.equal(legacyResults.rows[0].c, 10);

  // 2. Apply Phase 1 migration on top of populated DB (and re-run to verify idempotency)
  await db.exec(PHASE1_SQL);
  await db.exec(PHASE1_SQL);

  // 3. Verify backfills
  const profilesRes = await db.query('select count(*)::int as c from public.profiles');
  assert.equal(profilesRes.rows[0].c, 6, 'all 6 auth.users backfilled to profiles');

  const subjectsRes = await db.query('select count(*)::int as c from public.subjects');
  assert.equal(subjectsRes.rows[0].c, 24, 'all 3 schools provisioned 8 canonical subjects each');

  const enrollRes = await db.query(
    "select count(*)::int as c from public.learner_enrollments where status = 'active'"
  );
  assert.equal(enrollRes.rows[0].c, 125, 'every seeded learner has 1 active enrollment');

  const nullSubjAssess = await db.query(
    'select count(*)::int as c from public.assessments where subject_id is null'
  );
  assert.equal(nullSubjAssess.rows[0].c, 0, 'all assessments resolved to tenant subject_id');

  const attrResults = await db.query(
    'select count(*)::int as c from public.assessment_results where created_by_user_id is not null'
  );
  assert.equal(attrResults.rows[0].c, 10, 'all existing assessment_results backfilled creator attribution');

  const taRes = await db.query(
    "select assignment_type, count(*)::int as c from public.teaching_assignments group by assignment_type order by assignment_type"
  );
  const taCounts = Object.fromEntries(taRes.rows.map(r => [r.assignment_type, r.c]));
  assert.equal(taCounts.class_teacher, 5, '5 legacy class_teacher memberships migrated');
  assert.equal(taCounts.assistant, 2, '2 legacy subject_teacher rows safely downgraded to assistant pending subject mapping');
});

test('Phase 1 structural constraints enforce multi-role assignments, composite FKs, primary guarantees & enrollment history', async () => {
  const db = await createPgWithAuthShim();
  await db.exec(PHASE1_SQL);

  // Seed two schools and users
  const schA = '11111111-1111-1111-1111-111111111111';
  const schB = '22222222-2222-2222-2222-222222222222';
  const cls3 = 'c1000000-0000-0000-0000-000000000003';
  const cls4 = 'c1000000-0000-0000-0000-000000000004';
  const cls5 = 'c1000000-0000-0000-0000-000000000005';
  const clsB1 = 'c2000000-0000-0000-0000-000000000001';
  const uJane = '11111111-0000-0000-0000-000000000002';
  const uPeter = '11111111-0000-0000-0000-000000000003';
  const uHacker = '99999999-0000-0000-0000-000000000009';

  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
      ('${uJane}',   'jane@schoola.ac.ke', now(), '{"full_name":"Jane Wanjiku"}'),
      ('${uPeter}',  'peter@schoola.ac.ke', now(), '{"full_name":"Peter Kamau"}'),
      ('${uHacker}', 'learner@gmail.com', now(), '{"full_name":"Uninvited Learner"}');

    insert into public.schools (id, code, name, status) values
      ('${schA}', 'SCH_A', 'School Alpha', 'live'),
      ('${schB}', 'SCH_B', 'School Beta', 'live');

    insert into public.classes (id, school_id, name, grade_level) values
      ('${cls3}',  '${schA}', 'Class 3', 'Grade 3'),
      ('${cls4}',  '${schA}', 'Class 4', 'Grade 4'),
      ('${cls5}',  '${schA}', 'Class 5', 'Grade 5'),
      ('${clsB1}', '${schB}', 'Class B1', 'Grade 4');

    insert into public.school_members (school_id, user_id, role, status) values
      ('${schA}', '${uJane}',  'teacher', 'active'),
      ('${schA}', '${uPeter}', 'teacher', 'active');
  `);

  // A. Trigger creates profile ONLY, never grants school membership
  const hackerProfile = await db.query('select email from public.profiles where user_id = $1', [uHacker]);
  assert.equal(hackerProfile.rows[0].email, 'learner@gmail.com');
  const hackerMember = await db.query('select * from public.school_members where user_id = $1', [uHacker]);
  assert.equal(hackerMember.rows.length, 0);

  // Lookup tenant subject IDs for School A and School B
  const subA = Object.fromEntries(
    (await db.query('select code, id from public.subjects where school_id = $1', [schA]))
      .rows.map(r => [r.code, r.id])
  );
  const subB = Object.fromEntries(
    (await db.query('select code, id from public.subjects where school_id = $1', [schB]))
      .rows.map(r => [r.code, r.id])
  );

  // B. Jane holds multiple roles & subjects across Class 3, 4, and 5 simultaneously
  await db.exec(`
    insert into public.teaching_assignments (school_id, user_id, class_id, subject_id, assignment_type, is_primary) values
      ('${schA}', '${uJane}', '${cls3}', '${subA.MATH}', 'subject_teacher', true),
      ('${schA}', '${uJane}', '${cls4}', '${subA.ENG}',  'subject_teacher', true),
      ('${schA}', '${uJane}', '${cls5}', null,           'class_teacher',   true),
      ('${schA}', '${uJane}', '${cls5}', '${subA.ENG}',  'subject_teacher', true);
  `);

  // C. Reject assigning teacher who is NOT a member of School B
  await assert.rejects(
    db.query(`
      insert into public.teaching_assignments (school_id, user_id, class_id, subject_id, assignment_type)
      values ('${schB}', '${uJane}', '${clsB1}', '${subB.ENG}', 'subject_teacher')
    `),
    /foreign key|fk_ta_school_member/i
  );

  // D. Reject School A assignment referencing School B subject_id (composite FK)
  await assert.rejects(
    db.query(`
      insert into public.teaching_assignments (school_id, user_id, class_id, subject_id, assignment_type)
      values ('${schA}', '${uPeter}', '${cls4}', '${subB.SCI}', 'subject_teacher')
    `),
    /foreign key|fk_ta_subject/i
  );

  // E. Reject School A assessment referencing School B subject_id
  await assert.rejects(
    db.query(`
      insert into public.assessments (school_id, class_id, subject, subject_id, title, out_of, date, created_by)
      values ('${schA}', '${cls4}', 'Science', '${subB.SCI}', 'Cross-School Subject', 50, '2026-02-01', '${uJane}')
    `),
    /foreign key|fk_assessments_subject/i
  );

  // F. Enforce primary Class Teacher uniqueness & primary Subject Teacher uniqueness
  await assert.rejects(
    db.query(`
      insert into public.teaching_assignments (school_id, user_id, class_id, subject_id, assignment_type, is_primary)
      values ('${schA}', '${uPeter}', '${cls5}', null, 'class_teacher', true)
    `),
    /unique|uq_primary_class_teacher/i
  );

  await assert.rejects(
    db.query(`
      insert into public.teaching_assignments (school_id, user_id, class_id, subject_id, assignment_type, is_primary)
      values ('${schA}', '${uPeter}', '${cls4}', '${subA.ENG}', 'subject_teacher', true)
    `),
    /unique|uq_primary_subject_teacher/i
  );

  // Secondary co-teacher (is_primary = false) IS allowed
  await db.query(`
    insert into public.teaching_assignments (school_id, user_id, class_id, subject_id, assignment_type, is_primary)
    values ('${schA}', '${uPeter}', '${cls4}', '${subA.ENG}', 'subject_teacher', false)
  `);

  // G. Reject subject_teacher with NULL subject_id, or class_teacher with non-null subject_id
  await assert.rejects(
    db.query(`
      insert into public.teaching_assignments (school_id, user_id, class_id, subject_id, assignment_type)
      values ('${schA}', '${uPeter}', '${cls3}', null, 'subject_teacher')
    `),
    /check|chk_ta_subject_match/i
  );
  await assert.rejects(
    db.query(`
      insert into public.teaching_assignments (school_id, user_id, class_id, subject_id, assignment_type)
      values ('${schA}', '${uPeter}', '${cls3}', '${subA.ENG}', 'class_teacher')
    `),
    /check|chk_ta_subject_match/i
  );

  // H. Learner Enrollment History: January Class 4 -> June Class 5 promotion preserves historical Class 4 marks
  const lrnId = 'd4000000-0000-0000-0000-000000000184';
  await db.exec(`
    insert into public.learners (id, school_id, class_id, admission_number, full_name, created_at)
    values ('${lrnId}', '${schA}', '${cls4}', '184', 'Amina Wanjiku', '2026-01-05T08:00:00Z');
  `);
  // Auto-enrollment created active Class 4 enrollment starting 2026-01-05.
  // Reject creating a second active enrollment simultaneously:
  await assert.rejects(
    db.query(`
      insert into public.learner_enrollments (school_id, learner_id, class_id, start_date, status)
      values ('${schA}', '${lrnId}', '${cls5}', '2026-06-01', 'active')
    `),
    /unique|uq_active_learner_enrollment/i
  );

  // Record a January Class 4 assessment & score
  const janAssessId = 'a0000000-0000-0000-0000-000000000001';
  await db.exec(`
    insert into public.assessments (id, school_id, class_id, subject, subject_id, title, out_of, date, created_by)
    values ('${janAssessId}', '${schA}', '${cls4}', 'English Language', '${subA.ENG}', 'Jan CAT 1', 100, '2026-01-20', '${uJane}');

    insert into public.assessment_results (school_id, assessment_id, learner_id, score, created_by_user_id)
    values ('${schA}', '${janAssessId}', '${lrnId}', 78, '${uJane}');
  `);

  // Promote learner to Class 5 starting 2026-06-01
  await db.exec(`
    update public.learner_enrollments
       set status = 'promoted', end_date = '2026-05-31'
     where school_id = '${schA}' and learner_id = '${lrnId}' and status = 'active';

    insert into public.learner_enrollments (school_id, learner_id, class_id, start_date, status)
    values ('${schA}', '${lrnId}', '${cls5}', '2026-06-01', 'active');

    update public.learners set class_id = '${cls5}' where id = '${lrnId}';
  `);

  // Historical January Class 4 mark remains intact & valid even if updated cleanly!
  await db.query(
    `update public.assessment_results set score = 82 where assessment_id = $1 and learner_id = $2`,
    [janAssessId, lrnId]
  );

  // June Class 4 assessment for promoted learner MUST fail enrollment check (they are in Class 5 in June)
  const junClass4AssessId = 'a0000000-0000-0000-0000-000000000002';
  await db.exec(`
    insert into public.assessments (id, school_id, class_id, subject, subject_id, title, out_of, date, created_by)
    values ('${junClass4AssessId}', '${schA}', '${cls4}', 'English Language', '${subA.ENG}', 'June CAT', 100, '2026-06-15', '${uJane}');
  `);
  await assert.rejects(
    db.query(`
      insert into public.assessment_results (school_id, assessment_id, learner_id, score)
      values ('${schA}', '${junClass4AssessId}', '${lrnId}', 75)
    `),
    /no enrollment in class/i
  );

  // Score exceeding out_of is rejected by database trigger
  const junClass5AssessId = 'a0000000-0000-0000-0000-000000000003';
  await db.exec(`
    insert into public.assessments (id, school_id, class_id, subject, subject_id, title, out_of, date, created_by)
    values ('${junClass5AssessId}', '${schA}', '${cls5}', 'English Language', '${subA.ENG}', 'June Class 5 CAT', 50, '2026-06-15', '${uJane}');
  `);
  await assert.rejects(
    db.query(`
      insert into public.assessment_results (school_id, assessment_id, learner_id, score)
      values ('${schA}', '${junClass5AssessId}', '${lrnId}', 55)
    `),
    /out of valid range/i
  );

  // I. Staff invitation composite FK blocks referencing another school's class or subject
  const invId = '90000000-0000-0000-0000-000000000001';
  await db.exec(`
    insert into public.staff_invitations (id, school_id, email, full_name, role, token_hash, invited_by)
    values ('${invId}', '${schA}', 'newteacher@schoola.ac.ke', 'Mary Atieno', 'teacher', 'sha256dummy', '${uJane}');
  `);
  await assert.rejects(
    db.query(`
      insert into public.staff_invitation_assignments (invitation_id, school_id, class_id, subject_id, assignment_type)
      values ('${invId}', '${schA}', '${clsB1}', '${subA.ENG}', 'subject_teacher')
    `),
    /foreign key|fk_sia_class/i
  );
  await assert.rejects(
    db.query(`
      insert into public.staff_invitation_assignments (invitation_id, school_id, class_id, subject_id, assignment_type)
      values ('${invId}', '${schA}', '${cls4}', '${subB.ENG}', 'subject_teacher')
    `),
    /foreign key|fk_sia_subject/i
  );
});
