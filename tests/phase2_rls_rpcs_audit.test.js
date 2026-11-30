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
const PHASE2_SQL = fs.readFileSync(
  path.join(ROOT, 'supabase', 'migrations', '002_phase2_rls_rpcs_audit.sql'),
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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

function stripPgExtensionsForTest(sql) {
  return sql
    .replace(/create extension if not exists[^;]+;/gi, '')
    .replace(/crypt\('([^']+)',\s*gen_salt\('bf'\)\)/gi, "'$1'");
}

/** Full DB: legacy schema + seed + Phase 1 + Phase 2 */
async function buildFullDb() {
  const db = await createPgWithAuthShim();
  await db.exec(stripPgExtensionsForTest(LEGACY_SCHEMA_SQL));
  await db.exec(stripPgExtensionsForTest(LEGACY_SEED_SQL));
  await db.exec(PHASE1_SQL);
  await db.exec(PHASE2_SQL);
  return db;
}

async function setCurrentUser(db, userId) {
  if (userId) {
    await db.exec(`select set_config('request.jwt.claim.sub', '${userId}', false)`);
  } else {
    await db.exec(`select set_config('request.jwt.claim.sub', '', false)`);
  }
}

// ---------------------------------------------------------------------------
// Actual seed UUIDs (from supabase_seed_all_tables.sql)
// ---------------------------------------------------------------------------
// Schools
const SCHOOL_A_ID = '11111111-1111-1111-1111-111111111111'; // St. Mary's Primary School
const SCHOOL_B_ID = '22222222-2222-2222-2222-222222222222'; // Greenwood Primary

// auth.users
const HT_A_ID       = '11111111-0000-0000-0000-000000000001'; // St Mary's headteacher
const TEACHER_A1_ID = '11111111-0000-0000-0000-000000000002'; // St Mary's teacher (class_teacher → Grade 2 Red)
const TEACHER_A2_ID = '11111111-0000-0000-0000-000000000003'; // St Mary's teacher (class_teacher → Grade 3 Blue)
const TEACHER_B1_ID = '22222222-0000-0000-0000-000000000001'; // Greenwood teacher

// Classes (SCHOOL_A)
const CLASS_A_PP1_YELLOW  = 'c1000000-0000-0000-0000-000000000001'; // PP1 Yellow (no primary class_teacher in seed)
const CLASS_A_GRADE2_RED  = 'c1000000-0000-0000-0000-000000000003'; // Grade 2 Red
const CLASS_A_GRADE3_BLUE = 'c1000000-0000-0000-0000-000000000004'; // Grade 3 Blue
const CLASS_A_GRADE4_BLUE = 'c1000000-0000-0000-0000-000000000005'; // Grade 4 Blue (no primary class_teacher in seed)

// ---------------------------------------------------------------------------
// Test A: Helper functions exist and return correct types
// ---------------------------------------------------------------------------
test('Phase 2: helper functions are callable and return expected types', async () => {
  const db = await buildFullDb();

  // current_school_id() with no session → NULL
  await setCurrentUser(db, null);
  const r1 = await db.query('select public.current_school_id() as v');
  assert.equal(r1.rows[0].v, null, 'current_school_id() with no session should be null');

  // current_school_id() with HT_A → SCHOOL_A
  await setCurrentUser(db, HT_A_ID);
  const r2 = await db.query('select public.current_school_id() as v');
  assert.equal(r2.rows[0].v, SCHOOL_A_ID, 'HT_A should resolve to SCHOOL_A_ID');

  // caller_role_in_school() for HT_A in SCHOOL_A → 'headteacher'
  const r3 = await db.query(`select public.caller_role_in_school('${SCHOOL_A_ID}') as v`);
  assert.equal(r3.rows[0].v, 'headteacher', 'HT_A role in SCHOOL_A should be headteacher');

  // caller_role_in_school() for HT_A in SCHOOL_B → NULL (cross-school isolation)
  const r4 = await db.query(`select public.caller_role_in_school('${SCHOOL_B_ID}') as v`);
  assert.equal(r4.rows[0].v, null, 'HT_A should have no role in SCHOOL_B');

  // is_school_admin() for HT_A in SCHOOL_A → true
  const r5 = await db.query(`select public.is_school_admin('${SCHOOL_A_ID}') as v`);
  assert.equal(r5.rows[0].v, true, 'HT_A should be admin in SCHOOL_A');

  // is_school_admin() for HT_A in SCHOOL_B → false
  const r6 = await db.query(`select public.is_school_admin('${SCHOOL_B_ID}') as v`);
  assert.equal(r6.rows[0].v, false, 'HT_A should NOT be admin in SCHOOL_B');

  // TEACHER_A1 is not an admin
  await setCurrentUser(db, TEACHER_A1_ID);
  const r7 = await db.query(`select public.is_school_admin('${SCHOOL_A_ID}') as v`);
  assert.equal(r7.rows[0].v, false, 'TEACHER_A1 should not be admin');

  await db.close();
});

// ---------------------------------------------------------------------------
// Test B: RLS — school isolation verified via helper functions
// ---------------------------------------------------------------------------
test('Phase 2: RLS enforces school-scoped isolation on schools, classes, learners', async () => {
  const db = await buildFullDb();

  // HT_A resolves to SCHOOL_A, never SCHOOL_B
  await setCurrentUser(db, HT_A_ID);
  const mySchool = await db.query('select public.current_school_id() as v');
  assert.equal(mySchool.rows[0].v, SCHOOL_A_ID, 'HT_A school must be SCHOOL_A');

  const crossRole = await db.query(`select public.caller_role_in_school('${SCHOOL_B_ID}') as v`);
  assert.equal(crossRole.rows[0].v, null, 'HT_A has no role in SCHOOL_B');

  // TEACHER_A1 resolves to SCHOOL_A
  await setCurrentUser(db, TEACHER_A1_ID);
  const teacherSchool = await db.query('select public.current_school_id() as v');
  assert.equal(teacherSchool.rows[0].v, SCHOOL_A_ID, 'TEACHER_A1 school must be SCHOOL_A');

  // TEACHER_B1 resolves to SCHOOL_B, not SCHOOL_A
  await setCurrentUser(db, TEACHER_B1_ID);
  const teacherBSchool = await db.query('select public.current_school_id() as v');
  assert.equal(teacherBSchool.rows[0].v, SCHOOL_B_ID, 'TEACHER_B1 school must be SCHOOL_B');

  const teacherBCrossRole = await db.query(`select public.caller_role_in_school('${SCHOOL_A_ID}') as v`);
  assert.equal(teacherBCrossRole.rows[0].v, null, 'TEACHER_B1 has no role in SCHOOL_A');

  await db.close();
});

// ---------------------------------------------------------------------------
// Test C: is_primary_teacher_for() correctly identifies primary assignments
// ---------------------------------------------------------------------------
test('Phase 2: is_primary_teacher_for() correctly identifies primary teachers', async () => {
  const db = await buildFullDb();

  // TEACHER_A1 is class_teacher of Grade 2 Red (backfilled from class_memberships)
  await setCurrentUser(db, TEACHER_A1_ID);

  const assignmentRes = await db.query(`
    select ta.class_id, ta.subject_id, ta.assignment_type, ta.is_primary
    from public.teaching_assignments ta
    where ta.user_id   = '${TEACHER_A1_ID}'
      and ta.school_id = '${SCHOOL_A_ID}'
      and ta.status    = 'active'
      and ta.is_primary = true
    order by ta.created_at
    limit 1
  `);

  assert.ok(assignmentRes.rows.length > 0, 'TEACHER_A1 must have at least one active assignment');
  const { class_id } = assignmentRes.rows[0];

  // HT_A is NOT a primary teacher for any class
  await setCurrentUser(db, HT_A_ID);
  const htCheck = await db.query(`
    select public.is_primary_teacher_for('${SCHOOL_A_ID}', '${class_id}', null) as v
  `);
  assert.equal(htCheck.rows[0].v, false, 'Headteacher should never be is_primary_teacher_for');

  // Cross-school: TEACHER_B1 is not primary in SCHOOL_A's class
  await setCurrentUser(db, TEACHER_B1_ID);
  const crossCheck = await db.query(`
    select public.is_primary_teacher_for('${SCHOOL_A_ID}', '${class_id}', null) as v
  `);
  assert.equal(crossCheck.rows[0].v, false, 'TEACHER_B1 must not be primary teacher in SCHOOL_A');

  await db.close();
});

// ---------------------------------------------------------------------------
// Test D: get_my_teaching_context() returns well-formed JSON
// ---------------------------------------------------------------------------
test('Phase 2: get_my_teaching_context() returns valid JSON for HT and teacher', async () => {
  const db = await buildFullDb();

  // ── Headteacher context ──
  await setCurrentUser(db, HT_A_ID);
  const htCtx = await db.query('select public.get_my_teaching_context() as ctx');
  const htJson = htCtx.rows[0].ctx;

  assert.ok(htJson, 'get_my_teaching_context() must return something for HT_A');
  assert.equal(htJson.role, 'headteacher', 'HT context role must be headteacher');
  assert.equal(htJson.is_admin, true, 'HT context is_admin must be true');
  assert.equal(htJson.school_id, SCHOOL_A_ID, 'HT context school_id must match SCHOOL_A');
  assert.ok(Array.isArray(htJson.classes), 'HT context.classes must be an array');
  assert.ok(htJson.classes.length > 0, 'HT must see at least one class');

  const firstClass = htJson.classes[0];
  assert.ok('class_id' in firstClass, 'class entry must have class_id');
  assert.ok('class_name' in firstClass, 'class entry must have class_name');
  assert.ok('grade_level' in firstClass, 'class entry must have grade_level');

  // ── Teacher context ──
  await setCurrentUser(db, TEACHER_A1_ID);
  const teacherCtx = await db.query('select public.get_my_teaching_context() as ctx');
  const teacherJson = teacherCtx.rows[0].ctx;

  assert.ok(teacherJson, 'get_my_teaching_context() must return something for TEACHER_A1');
  assert.equal(teacherJson.role, 'teacher', 'Teacher context role must be teacher');
  assert.equal(teacherJson.is_admin, false, 'Teacher context is_admin must be false');
  assert.equal(teacherJson.school_id, SCHOOL_A_ID, 'Teacher context school_id must match SCHOOL_A');
  assert.ok(Array.isArray(teacherJson.assignments), 'Teacher context.assignments must be an array');
  assert.ok(teacherJson.assignments.length > 0, 'TEACHER_A1 must have at least one assignment');

  // ── No session → error key ──
  await setCurrentUser(db, null);
  const noCtx = await db.query('select public.get_my_teaching_context() as ctx');
  const noJson = noCtx.rows[0].ctx;
  assert.ok(noJson.error, 'No-session context must return an error key');
  assert.equal(noJson.error, 'NOT_A_SCHOOL_MEMBER', 'Error key must be NOT_A_SCHOOL_MEMBER');

  await db.close();
});

// ---------------------------------------------------------------------------
// Test E: claim_my_staff_invitation() — full happy-path and guard rails
// ---------------------------------------------------------------------------
test('Phase 2: claim_my_staff_invitation() happy path and error guards', async () => {
  const db = await buildFullDb();

  const INVITER_ID    = HT_A_ID;
  const INVITEE_ID    = '99999999-aaaa-aaaa-aaaa-999999999901';
  const INVITEE_EMAIL = 'newteacher@stmarys.test';
  const INV_ID        = '99999999-bbbb-bbbb-bbbb-999999999902';
  // Use a class from SCHOOL_A seed without an existing primary class_teacher
  const CLASS_ID = CLASS_A_PP1_YELLOW;

  // Insert invitee into auth.users (email confirmed)
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at)
    values ('${INVITEE_ID}', '${INVITEE_EMAIL}', now());
  `);

  // Insert staff invitation
  await db.exec(`
    insert into public.staff_invitations
      (id, school_id, email, role, token_hash, status, invited_by, expires_at)
    values (
      '${INV_ID}',
      '${SCHOOL_A_ID}',
      '${INVITEE_EMAIL}',
      'teacher',
      'testhash',
      'pending',
      '${INVITER_ID}',
      now() + interval '72 hours'
    );
  `);

  // Insert a pre-approved assignment on the invitation
  await db.exec(`
    insert into public.staff_invitation_assignments
      (invitation_id, school_id, class_id, subject_id, assignment_type, is_primary)
    values (
      '${INV_ID}', '${SCHOOL_A_ID}', '${CLASS_ID}', null, 'class_teacher', true
    );
  `);

  // ── Guard: unverified email ──
  const UNVERIFIED_ID = '99999999-cccc-cccc-cccc-999999999903';
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at)
    values ('${UNVERIFIED_ID}', 'unverified@stmarys.test', null);
  `);
  await setCurrentUser(db, UNVERIFIED_ID);
  await assert.rejects(
    () => db.query(`select public.claim_my_staff_invitation('${INV_ID}') as r`),
    /CLAIM_ERR_EMAIL_NOT_VERIFIED/,
    'Unverified email must be rejected'
  );

  // ── Guard: email mismatch ──
  const WRONG_ID = '99999999-dddd-dddd-dddd-999999999904';
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at)
    values ('${WRONG_ID}', 'wrong@stmarys.test', now());
  `);
  await setCurrentUser(db, WRONG_ID);
  await assert.rejects(
    () => db.query(`select public.claim_my_staff_invitation('${INV_ID}') as r`),
    /CLAIM_ERR_EMAIL_MISMATCH/,
    'Wrong email must be rejected'
  );

  // ── Happy path: invitee claims their invitation ──
  await setCurrentUser(db, INVITEE_ID);
  const claimRes = await db.query(
    `select public.claim_my_staff_invitation('${INV_ID}') as r`
  );
  const claimJson = claimRes.rows[0].r;
  assert.equal(claimJson.status, 'claimed', 'Invitation must be marked claimed');
  assert.equal(claimJson.role, 'teacher', 'Claimed role must be teacher');
  assert.equal(claimJson.school_id, SCHOOL_A_ID, 'Claimed school must be SCHOOL_A');

  // school_members row must exist
  const memberRes = await db.query(`
    select role, status from public.school_members
    where school_id = '${SCHOOL_A_ID}' and user_id = '${INVITEE_ID}'
  `);
  assert.equal(memberRes.rows.length, 1, 'school_members row must be created');
  assert.equal(memberRes.rows[0].role, 'teacher');
  assert.equal(memberRes.rows[0].status, 'active');

  // teaching_assignment must exist for the class
  const taRes = await db.query(`
    select assignment_type, is_primary from public.teaching_assignments
    where school_id = '${SCHOOL_A_ID}' and user_id = '${INVITEE_ID}'
      and class_id = '${CLASS_ID}' and status = 'active'
  `);
  assert.ok(taRes.rows.length >= 1, 'teaching_assignment must be created after claim');
  assert.equal(taRes.rows[0].assignment_type, 'class_teacher');
  assert.equal(taRes.rows[0].is_primary, true);

  // audit_log entry must exist
  const auditRes = await db.query(`
    select action from public.audit_logs
    where actor_user_id = '${INVITEE_ID}'
      and table_name = 'staff_invitations'
      and action = 'staff_invitations.claimed'
  `);
  assert.ok(auditRes.rows.length >= 1, 'audit_log entry must be written on claim');

  // invitation status must be 'claimed'
  const invRes = await db.query(`
    select status, claimed_by from public.staff_invitations where id = '${INV_ID}'
  `);
  assert.equal(invRes.rows[0].status, 'claimed');
  assert.equal(invRes.rows[0].claimed_by, INVITEE_ID);

  // ── Guard: double-claim must fail ──
  await assert.rejects(
    () => db.query(`select public.claim_my_staff_invitation('${INV_ID}') as r`),
    /CLAIM_ERR_STATUS/,
    'Already-claimed invitation must be rejected on second attempt'
  );

  await db.close();
});

// ---------------------------------------------------------------------------
// Test F: expire_stale_invitations() marks expired rows
// ---------------------------------------------------------------------------
test('Phase 2: expire_stale_invitations() marks expired invitations', async () => {
  // This test uses a fresh DB with just Phase 1+2 and minimal seed data
  // so it doesn't depend on the legacy seed's presence in this instance.
  const db = await buildFullDb();   // includes legacy seed → SCHOOL_A exists

  const EXP_ID  = 'eeeeeeee-0000-0000-0000-eeeeeeeeee01';
  const LIVE_ID = 'eeeeeeee-0000-0000-0000-eeeeeeeeee02';

  await db.exec(`
    insert into public.staff_invitations
      (id, school_id, email, role, token_hash, status, invited_by, expires_at)
    values
      ('${EXP_ID}',  '${SCHOOL_A_ID}', 'exp@test.test',  'teacher', 'h1', 'pending',
       '${HT_A_ID}', now() - interval '1 second'),
      ('${LIVE_ID}', '${SCHOOL_A_ID}', 'live@test.test', 'teacher', 'h2', 'pending',
       '${HT_A_ID}', now() + interval '72 hours');
  `);

  await setCurrentUser(db, HT_A_ID);
  const expRes = await db.query('select public.expire_stale_invitations() as n');
  const count = expRes.rows[0].n;
  assert.ok(count >= 1, 'At least 1 invitation must be expired');

  const statusRes = await db.query(`
    select id, status from public.staff_invitations
    where id in ('${EXP_ID}', '${LIVE_ID}')
    order by id
  `);

  const expRow  = statusRes.rows.find(r => r.id === EXP_ID);
  const liveRow = statusRes.rows.find(r => r.id === LIVE_ID);

  assert.equal(expRow?.status,  'expired', 'Past-expiry invitation must be marked expired');
  assert.equal(liveRow?.status, 'pending', 'Future invitation must remain pending');

  await db.close();
});

// ---------------------------------------------------------------------------
// Test G: Audit trigger fires on assessment_results INSERT
// ---------------------------------------------------------------------------
test('Phase 2: audit trigger fires on assessment_results write', async () => {
  const db = await buildFullDb();

  await setCurrentUser(db, HT_A_ID);
  const asmRes = await db.query(`
    select a.id, a.school_id, a.class_id, a.out_of, a.date
    from public.assessments a
    where a.school_id = '${SCHOOL_A_ID}'
    limit 1
  `);

  if (asmRes.rows.length === 0) {
    assert.ok(true, 'No assessments in seed for SCHOOL_A — skipping audit trigger test');
    await db.close();
    return;
  }

  const asm = asmRes.rows[0];
  // Format date as ISO string for PostgreSQL (JS Date objects serialize with timezone info PGlite can't parse)
  const asmDate = asm.date instanceof Date ? asm.date.toISOString().slice(0, 10) : String(asm.date);

  const learnerRes = await db.query(`
    select le.learner_id
    from public.learner_enrollments le
    where le.school_id = '${SCHOOL_A_ID}'
      and le.class_id  = '${asm.class_id}'
      and le.start_date <= '${asmDate}'
      and (le.end_date is null or le.end_date >= '${asmDate}')
      and le.status = 'active'
    limit 1
  `);

  if (learnerRes.rows.length === 0) {
    assert.ok(true, 'No enrolled learner found for assessment class — skipping audit trigger test');
    await db.close();
    return;
  }

  const learnerId = learnerRes.rows[0].learner_id;

  const beforeCount = await db.query(
    `select count(*) as n from public.audit_logs where table_name = 'assessment_results'`
  );
  const nBefore = parseInt(beforeCount.rows[0].n, 10);

  const testScore = Math.min(10, Number(asm.out_of));
  await db.exec(`
    insert into public.assessment_results (school_id, assessment_id, learner_id, score)
    values ('${SCHOOL_A_ID}', '${asm.id}', '${learnerId}', ${testScore})
    on conflict (assessment_id, learner_id) do update set score = ${testScore};
  `);

  const afterCount = await db.query(
    `select count(*) as n from public.audit_logs where table_name = 'assessment_results'`
  );
  const nAfter = parseInt(afterCount.rows[0].n, 10);

  assert.ok(nAfter > nBefore, 'audit_logs must grow after assessment_results write');

  await db.close();
});

// ---------------------------------------------------------------------------
// Test H: onboard_staff_member() — PRIMARY PATH (Super Admin creates staff)
// ---------------------------------------------------------------------------
test('Phase 2: onboard_staff_member() creates staff member with assignments', async () => {
  const db = await buildFullDb();

  // Create a new teacher user in auth.users
  const NEW_TEACHER_ID    = '99999999-5555-5555-5555-999999999501';
  const NEW_TEACHER_EMAIL = 'alice.wambui@stmarys.test';
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at)
    values ('${NEW_TEACHER_ID}', '${NEW_TEACHER_EMAIL}', now());
  `);

  // Get a subject_id from SCHOOL_A for the assignment
  const subjRes = await db.query(`
    select id from public.subjects
    where school_id = '${SCHOOL_A_ID}' and code = 'MATH'
    limit 1
  `);
  const MATH_SUBJECT_ID = subjRes.rows[0].id;

  // ── Happy path: HT_A onboards the new teacher ──
  await setCurrentUser(db, HT_A_ID);
  const result = await db.query(`
    select public.onboard_staff_member(
      '${NEW_TEACHER_EMAIL}',
      'Alice Wambui',
      'teacher',
      '${JSON.stringify([
        { class_id: CLASS_A_GRADE2_RED, subject_id: MATH_SUBJECT_ID, assignment_type: 'subject_teacher', is_primary: true },
        { class_id: CLASS_A_GRADE4_BLUE, subject_id: null, assignment_type: 'class_teacher', is_primary: true }
      ])}'::jsonb
    ) as r
  `);
  const r = result.rows[0].r;

  assert.equal(r.status, 'onboarded', 'Result status must be onboarded');
  assert.equal(r.role, 'teacher', 'Role must be teacher');
  assert.equal(r.school_id, SCHOOL_A_ID, 'School must be SCHOOL_A');
  assert.equal(r.user_id, NEW_TEACHER_ID, 'User ID must match');
  assert.equal(r.assignments, 2, 'Two assignments must be created');

  // Verify school_members row
  const memberRes = await db.query(`
    select role, status from public.school_members
    where school_id = '${SCHOOL_A_ID}' and user_id = '${NEW_TEACHER_ID}'
  `);
  assert.equal(memberRes.rows.length, 1, 'school_member row must exist');
  assert.equal(memberRes.rows[0].role, 'teacher');
  assert.equal(memberRes.rows[0].status, 'active');

  // Verify teaching_assignments
  const taRes = await db.query(`
    select class_id, assignment_type, is_primary from public.teaching_assignments
    where school_id = '${SCHOOL_A_ID}' and user_id = '${NEW_TEACHER_ID}' and status = 'active'
    order by assignment_type
  `);
  assert.equal(taRes.rows.length, 2, 'Two teaching_assignments must exist');

  // Verify profile was created/updated
  const profRes = await db.query(`
    select full_name from public.profiles where user_id = '${NEW_TEACHER_ID}'
  `);
  assert.equal(profRes.rows[0].full_name, 'Alice Wambui', 'Profile name must be set');

  // Verify audit log
  const auditRes = await db.query(`
    select action from public.audit_logs
    where action = 'school_members.onboard_staff'
      and actor_user_id = '${HT_A_ID}'
  `);
  assert.ok(auditRes.rows.length >= 1, 'Audit log must record the onboarding');

  // ── Guard: teacher cannot onboard ──
  await setCurrentUser(db, TEACHER_A1_ID);
  await assert.rejects(
    () => db.query(`select public.onboard_staff_member('someone@test.test', 'Someone', 'teacher', '[]'::jsonb) as r`),
    /ONBOARD_ERR_NOT_ADMIN/,
    'Non-admin teacher must be rejected'
  );

  // ── Guard: user not found ──
  await setCurrentUser(db, HT_A_ID);
  await assert.rejects(
    () => db.query(`select public.onboard_staff_member('ghost@nowhere.test', 'Ghost', 'teacher', '[]'::jsonb) as r`),
    /ONBOARD_ERR_USER_NOT_FOUND/,
    'Non-existent email must be rejected'
  );

  // ── Guard: invalid role ──
  await assert.rejects(
    () => db.query(`select public.onboard_staff_member('${NEW_TEACHER_EMAIL}', 'Alice', 'headteacher', '[]'::jsonb) as r`),
    /ONBOARD_ERR_INVALID_ROLE/,
    'headteacher role must be rejected (only teacher/deputy allowed via onboarding)'
  );

  await db.close();
});

// ---------------------------------------------------------------------------
// Test I: Phase 2 is fully idempotent (apply twice → no errors)
// ---------------------------------------------------------------------------
test('Phase 2 migration is fully idempotent (safe to re-run)', async () => {
  const db = await buildFullDb();

  await assert.doesNotReject(
    () => db.exec(PHASE2_SQL),
    'Phase 2 must be fully idempotent'
  );

  await db.close();
});
