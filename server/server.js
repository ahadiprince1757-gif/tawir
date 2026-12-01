import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import { readDb, writeDb } from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

function isSupabaseConfigured() {
  return Boolean(
    SUPABASE_URL &&
    SUPABASE_ANON_KEY &&
    SUPABASE_URL.startsWith('http') &&
    !SUPABASE_URL.includes('your-supabase-url')
  );
}

/**
 * Creates a user-scoped Supabase client (anon key + caller's JWT) so PostgreSQL
 * RLS remains the single source of truth for authorization.
 */
function createUserSupabaseClient(authHeader) {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authHeader } },
  });
}

/**
 * Creates a service-role Supabase admin client strictly for server-side
 * administrative operations (such as provisioning staff accounts).
 */
function createAdminSupabaseClient() {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return null;
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function requireAuth(req, res, next) {
  if (!isSupabaseConfigured()) {
    return next();
  }

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required (missing Bearer token).' });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ error: 'Authentication required (empty token).' });
  }

  try {
    const userClient = createUserSupabaseClient(authHeader);
    const { data, error } = await userClient.auth.getUser(token);
    if (error || !data?.user) {
      return res.status(401).json({ error: 'Invalid or expired session token.' });
    }
    req.user = data.user;
    req.supabase = userClient;
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Token verification failed.' });
  }
}

const app = express();
const PORT = process.env.PORT || 5000;

const corsOptions = {
  origin: true, // Allow any requesting origin (including https://tawir.vercel.app and preview domains)
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Origin'],
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json({ limit: '10mb' }));

// Serve built frontend assets when deployed as single fullstack container
const distPath = path.resolve(__dirname, '../react-app/dist');
app.use(express.static(distPath));

// Health Check (public)
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'Tawir Operating Memory Engine',
    version: '3.0.0',
    authMode: isSupabaseConfigured() ? 'supabase-jwt' : 'local-dev',
    time: new Date().toISOString()
  });
});

// Gate all remaining /api/* endpoints behind JWT verification when Supabase is configured
app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  return requireAuth(req, res, next);
});

// Settings & Setup
app.get('/api/settings', (req, res) => {
  const db = readDb();
  res.json(db.settings || { setupDone: false });
});

app.post('/api/settings/setup-done', (req, res) => {
  const db = readDb();
  db.settings = { ...db.settings, setupDone: true };
  writeDb(db);
  res.json({ success: true, settings: db.settings });
});

// Schools
app.get('/api/schools', (req, res) => {
  const db = readDb();
  res.json(db.schools || []);
});

// Classes
app.get('/api/classes', (req, res) => {
  const db = readDb();
  const { schoolId } = req.query;
  let classes = db.classes || [];
  if (schoolId) {
    classes = classes.filter(c => c.schoolId === schoolId);
  }
  res.json(classes);
});

// Users & Roles (Sensitive credential fields stripped)
app.get('/api/users', (req, res) => {
  const db = readDb();
  // Never expose PINs or credentials to the client
  const safeUsers = (db.users || []).map(({ pin, ...safeUser }) => safeUser);
  res.json(safeUsers);
});

// Authentication: Legacy PIN Login (disabled when Supabase Auth is configured)
app.post('/api/auth/login', (req, res) => {
  if (isSupabaseConfigured()) {
    return res.status(410).json({ success: false, error: 'PIN login is disabled. Please sign in with Google or Email.' });
  }
  const { userId, pin } = req.body;
  if (!userId || !pin) {
    return res.status(400).json({ success: false, error: 'User ID and PIN are required.' });
  }

  const db = readDb();
  const users = db.users || [];
  const user = users.find(u => u.userId === userId);

  if (!user) {
    return res.status(404).json({ success: false, error: 'User account not found.' });
  }

  if (String(user.pin).trim() !== String(pin).trim()) {
    return res.status(401).json({ success: false, error: 'Incorrect PIN.' });
  }

  // Return authenticated user without the sensitive PIN field
  const { pin: _p, ...safeUser } = user;
  const initialSchoolId = safeUser.platformRole === 'super_admin'
    ? (db.schools?.[0]?.id || '11111111-1111-1111-1111-111111111111')
    : (safeUser.memberships?.[0]?.schoolId || null);

  const initialClassId = safeUser.classAssignments?.[0]?.classId || null;

  res.json({
    success: true,
    user: safeUser,
    activeSchoolId: initialSchoolId,
    activeClassId: initialClassId,
  });
});

// Authentication: Legacy PIN Update (disabled when Supabase Auth is configured)
app.post('/api/auth/change-pin', (req, res) => {
  if (isSupabaseConfigured()) {
    return res.status(410).json({ success: false, error: 'PIN authentication is disabled.' });
  }
  const { userId, oldPin, newPin } = req.body;
  if (!userId || !oldPin || !newPin) {
    return res.status(400).json({ success: false, error: 'User ID, current PIN, and new PIN are required.' });
  }

  if (!/^\d{4}$/.test(String(newPin).trim())) {
    return res.status(400).json({ success: false, error: 'New PIN must be exactly 4 digits.' });
  }

  const db = readDb();
  const user = (db.users || []).find(u => u.userId === userId);

  if (!user) {
    return res.status(404).json({ success: false, error: 'User account not found.' });
  }

  if (String(user.pin).trim() !== String(oldPin).trim()) {
    return res.status(401).json({ success: false, error: 'Current PIN is incorrect.' });
  }

  if (String(oldPin).trim() === String(newPin).trim()) {
    return res.status(400).json({ success: false, error: 'New PIN must be different from your current PIN.' });
  }

  user.pin = String(newPin).trim();
  writeDb(db);

  res.json({ success: true, message: 'PIN changed successfully.' });
});

// Learners (Unified entity)
app.get('/api/learners', (req, res) => {
  const db = readDb();
  const learners = db.learners || db.students || [];
  res.json(learners);
});

// Alias for backwards compatibility
app.get('/api/students', (req, res) => {
  const db = readDb();
  const learners = db.learners || db.students || [];
  res.json(learners);
});

app.post('/api/learners', (req, res) => {
  const db = readDb();
  const payload = req.body;
  let current = db.learners || db.students || [];

  if (Array.isArray(payload)) {
    const newLearners = payload.map(item => ({
      id: item.id || `learner_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      admissionNumber: item.admissionNumber ? String(item.admissionNumber).trim() : '',
      fullName: item.fullName?.trim() || item.name?.trim() || 'Unnamed Learner',
      firstName: item.firstName?.trim() || '',
      lastName: item.lastName?.trim() || '',
      className: item.className?.trim() || 'General',
      classId: item.classId || (item.className ? item.className.toLowerCase().replace(/\s+/g, '_') : 'general'),
      section: item.section ? String(item.section).trim() : '',
      gender: item.gender ? String(item.gender).trim() : '',
      dateOfBirth: item.dateOfBirth ? String(item.dateOfBirth).trim() : '',
      guardianName: item.guardianName ? String(item.guardianName).trim() : '',
      guardianPhone: item.guardianPhone ? String(item.guardianPhone).trim() : '',
      email: item.email ? String(item.email).trim() : '',
      attendanceRate: item.attendanceRate !== undefined ? Number(item.attendanceRate) : null,
      active: item.active !== false,
      createdAt: item.createdAt || new Date().toISOString()
    }));

    db.learners = [...current, ...newLearners];
    db.students = db.learners;
    writeDb(db);
    return res.status(201).json({ success: true, count: newLearners.length, learners: db.learners });
  }

  const newLearner = {
    id: payload.id || `learner_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    admissionNumber: payload.admissionNumber ? String(payload.admissionNumber).trim() : '',
    fullName: payload.fullName?.trim() || payload.name?.trim() || 'Unnamed Learner',
    firstName: payload.firstName?.trim() || '',
    lastName: payload.lastName?.trim() || '',
    className: payload.className?.trim() || 'General',
    classId: payload.classId || (payload.className ? payload.className.toLowerCase().replace(/\s+/g, '_') : 'general'),
    section: payload.section ? String(payload.section).trim() : '',
    gender: payload.gender ? String(payload.gender).trim() : '',
    dateOfBirth: payload.dateOfBirth ? String(payload.dateOfBirth).trim() : '',
    guardianName: payload.guardianName ? String(payload.guardianName).trim() : '',
    guardianPhone: payload.guardianPhone ? String(payload.guardianPhone).trim() : '',
    email: payload.email ? String(payload.email).trim() : '',
    attendanceRate: payload.attendanceRate !== undefined ? Number(payload.attendanceRate) : null,
    active: payload.active !== false,
    createdAt: new Date().toISOString()
  };

  db.learners = [...current, newLearner];
  db.students = db.learners;
  writeDb(db);
  res.status(201).json(newLearner);
});

app.post('/api/students', (req, res) => {
  // Alias to /api/learners
  req.url = '/api/learners';
  return app._router.handle(req, res);
});

// Delete single learner
app.delete('/api/learners/:id', (req, res) => {
  const { id } = req.params;
  const db = readDb();
  let current = db.learners || db.students || [];
  db.learners = current.filter(l => l.id !== id);
  db.students = db.learners;
  if (db.events) {
    db.events = db.events.filter(e => e.learnerId !== id);
  }
  writeDb(db);
  res.json({ success: true, deleted: id, count: db.learners.length });
});

// Batch delete learners
app.post('/api/learners/delete-batch', (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids)) return res.status(400).json({ error: 'ids array required' });
  const idSet = new Set(ids);
  const db = readDb();
  let current = db.learners || db.students || [];
  db.learners = current.filter(l => !idSet.has(l.id));
  db.students = db.learners;
  if (db.events) {
    db.events = db.events.filter(e => !idSet.has(e.learnerId));
  }
  writeDb(db);
  res.json({ success: true, count: db.learners.length, deletedCount: ids.length });
});

// Events Engine
app.get('/api/events', (req, res) => {
  const db = readDb();
  res.json(db.events || []);
});

app.post('/api/events', (req, res) => {
  const db = readDb();
  const event = {
    id: req.body.id || `ev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: req.body.type || 'note',
    action: req.body.action || 'general',
    learnerId: req.body.learnerId || null,
    className: req.body.className || null,
    classId: req.body.classId || null,
    date: req.body.date || new Date().toISOString().split('T')[0],
    value: req.body.value || null,
    metadata: req.body.metadata || {},
    source: req.body.source || '',
    createdAt: req.body.createdAt || new Date().toISOString()
  };

  db.events = [event, ...(db.events || [])];
  writeDb(db);
  res.status(201).json(event);
});

// Batch create events (used for fluent class-wide marks entry)
app.post('/api/events/batch', (req, res) => {
  const { events } = req.body;
  if (!Array.isArray(events)) return res.status(400).json({ error: 'events array required' });
  const db = readDb();
  const createdEvents = events.map(ev => ({
    id: ev.id || `ev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: ev.type || 'assessment',
    action: ev.action || 'score',
    learnerId: ev.learnerId || null,
    className: ev.className || null,
    classId: ev.classId || null,
    date: ev.date || new Date().toISOString().split('T')[0],
    value: ev.value || null,
    metadata: ev.metadata || {},
    source: ev.source || '',
    createdByUserId: ev.createdByUserId || null,
    createdByName: ev.createdByName || null,
    createdByRole: ev.createdByRole || null,
    createdAt: ev.createdAt || new Date().toISOString()
  }));

  db.events = [...createdEvents, ...(db.events || [])];
  writeDb(db);
  res.status(201).json({ success: true, count: createdEvents.length, events: createdEvents });
});

// Delete a single event
app.delete('/api/events/:id', (req, res) => {
  const { id } = req.params;
  const db = readDb();
  const beforeCount = (db.events || []).length;
  db.events = (db.events || []).filter(e => e.id !== id);
  writeDb(db);
  res.json({ success: true, deleted: id, count: db.events.length });
});

// Batch delete events
app.post('/api/events/delete-batch', (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids)) return res.status(400).json({ error: 'ids array required' });
  const idSet = new Set(ids);
  const db = readDb();
  db.events = (db.events || []).filter(e => !idSet.has(e.id));
  writeDb(db);
  res.json({ success: true, count: db.events.length, deletedCount: ids.length });
});

// Erase all recorded events
app.delete('/api/events', (req, res) => {
  const db = readDb();
  db.events = [];
  writeDb(db);
  res.json({ success: true, message: 'All events erased', count: 0 });
});

// Reset system to pristine seed state
app.post('/api/reset', (req, res) => {
  const seedPath = path.join(__dirname, 'data', 'seed.json');
  try {
    if (fs.existsSync(seedPath)) {
      const seedRaw = fs.readFileSync(seedPath, 'utf8');
      const seedData = JSON.parse(seedRaw);
      writeDb(seedData);
      return res.json({ success: true, learners: seedData.learners, events: seedData.events });
    }
  } catch (err) {
    console.error('Error reading seed.json:', err);
  }
  const db = readDb();
  db.events = [];
  writeDb(db);
  res.json({ success: true, learners: db.learners || [], events: [] });
});

// Toggle Attendance via Event Stream
app.post('/api/attendance/toggle', (req, res) => {
  const { dateKey, studentId, learnerId } = req.body;
  const targetId = learnerId || studentId;
  const date = dateKey || new Date().toISOString().split('T')[0];

  if (!targetId) {
    return res.status(400).json({ error: 'learnerId is required' });
  }

  const db = readDb();
  let events = db.events || [];

  // Check if an absence event already exists for this learner on this date
  const existingAbsenceIndex = events.findIndex(
    e => e.type === 'attendance' && e.action === 'absent' && e.learnerId === targetId && e.date === date
  );

  let isNowAbsent = false;

  if (existingAbsenceIndex >= 0) {
    // If was absent, remove the absence event (making them present by default)
    events.splice(existingAbsenceIndex, 1);
    isNowAbsent = false;
  } else {
    // Record absence event
    const newEvent = {
      id: `ev_att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: 'attendance',
      action: 'absent',
      learnerId: targetId,
      date,
      source: 'Daily attendance checklist toggle',
      createdAt: new Date().toISOString()
    };
    events = [newEvent, ...events];
    isNowAbsent = true;
  }

  db.events = events;
  writeDb(db);

  res.json({
    success: true,
    learnerId: targetId,
    date,
    isAbsent: isNowAbsent,
    events
  });
});

// ── Admin Staff Provisioning (Super Admin / Headteacher only) ──────────────────
app.post('/api/admin/staff/provision', async (req, res) => {
  if (!isSupabaseConfigured()) {
    return res.status(503).json({ error: 'Supabase is not configured on the server.' });
  }

  const adminClient = createAdminSupabaseClient();
  if (!adminClient) {
    return res.status(503).json({ error: 'Service role key is not configured on the server.' });
  }

  const {
    email,
    fullName,
    role = 'teacher',
    schoolId,
    temporaryPassword,
    assignments = [],
    redirectTo,
  } = req.body || {};

  const normalizedEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(fullName || '').trim();
  if (!normalizedEmail || !normalizedEmail.includes('@')) {
    return res.status(400).json({ error: 'A valid staff email is required.' });
  }
  if (!schoolId) {
    return res.status(400).json({ error: 'Target schoolId is required.' });
  }
  if (!['teacher', 'deputy_headteacher', 'headteacher'].includes(role)) {
    return res.status(400).json({ error: 'Invalid staff role.' });
  }
  if (temporaryPassword && String(temporaryPassword).length < 8) {
    return res.status(400).json({ error: 'Temporary password must be at least 8 characters.' });
  }

  try {
    // 1. Verify caller authorization via DB (platform_admins or school admin)
    const { data: platformAdmin } = await adminClient
      .from('platform_admins')
      .select('role, active')
      .eq('user_id', req.user.id)
      .eq('active', true)
      .maybeSingle();

    const isPlatformAdmin = Boolean(platformAdmin);

    if (!isPlatformAdmin) {
      if (role === 'headteacher') {
        return res.status(403).json({ error: 'Only a Platform Admin can provision a headteacher.' });
      }
      const { data: callerMember } = await adminClient
        .from('school_members')
        .select('role, status')
        .eq('school_id', schoolId)
        .eq('user_id', req.user.id)
        .eq('status', 'active')
        .maybeSingle();

      if (!callerMember || !['headteacher', 'deputy_headteacher'].includes(callerMember.role)) {
        return res.status(403).json({ error: 'Forbidden: school admin privileges required.' });
      }
    }

    // 2. Find or create/invite Supabase Auth user
    let targetUserId = null;
    let mode = 'existing';

    const { data: existingList } = await adminClient.auth.admin.listUsers({ page: 1, perPage: 1000 });
    const existingUser = (existingList?.users || []).find(
      (u) => (u.email || '').toLowerCase() === normalizedEmail
    );

    if (existingUser) {
      targetUserId = existingUser.id;
    } else if (temporaryPassword) {
      const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
        email: normalizedEmail,
        password: String(temporaryPassword),
        email_confirm: true,
        user_metadata: { full_name: cleanName || normalizedEmail },
      });
      if (createErr) {
        return res.status(400).json({ error: createErr.message });
      }
      targetUserId = created.user.id;
      mode = 'password';
    } else {
      const { data: invited, error: inviteErr } = await adminClient.auth.admin.inviteUserByEmail(
        normalizedEmail,
        {
          data: { full_name: cleanName || normalizedEmail },
          redirectTo: redirectTo || undefined,
        }
      );
      if (inviteErr) {
        return res.status(400).json({ error: inviteErr.message });
      }
      targetUserId = invited.user.id;
      mode = 'invite';
    }

    // 3. Upsert profile
    await adminClient.from('profiles').upsert(
      {
        user_id: targetUserId,
        full_name: cleanName || normalizedEmail,
        email: normalizedEmail,
      },
      { onConflict: 'user_id' }
    );

    // 4. Upsert school_members
    const { error: memberErr } = await adminClient.from('school_members').upsert(
      {
        school_id: schoolId,
        user_id: targetUserId,
        role,
        status: 'active',
        invited_by: req.user.id,
      },
      { onConflict: 'school_id,user_id' }
    );

    if (memberErr) {
      return res.status(400).json({ error: memberErr.message });
    }

    // 5. Insert optional teaching assignments
    let assignmentsCount = 0;
    if (Array.isArray(assignments) && assignments.length > 0) {
      const rows = assignments
        .filter((a) => a && a.classId)
        .map((a) => ({
          school_id: schoolId,
          user_id: targetUserId,
          class_id: a.classId,
          subject_id: a.subjectId || null,
          assignment_type: a.assignmentType || 'subject_teacher',
          is_primary: a.isPrimary !== false,
          status: 'active',
        }));

      if (rows.length > 0) {
        const { error: asgnErr } = await adminClient.from('teaching_assignments').insert(rows);
        if (asgnErr) {
          return res.status(400).json({ error: asgnErr.message });
        }
        assignmentsCount = rows.length;
      }
    }

    return res.status(201).json({
      success: true,
      userId: targetUserId,
      email: normalizedEmail,
      role,
      schoolId,
      mode,
      assignmentsCount,
    });
  } catch (err) {
    console.error('Staff provision error:', err);
    return res.status(500).json({ error: err.message || 'Failed to provision staff member.' });
  }
});


// Fallback to index.html for SPA client-side routes (Render / Docker)
app.get('*', (req, res) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: 'Endpoint not found' });
  }
  res.sendFile(path.join(distPath, 'index.html'), (err) => {
    if (err) {
      res.status(200).send('Tawir API Server Running. Deploy client or build react-app.');
    }
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Tawir Operating Memory Engine running on http://0.0.0.0:${PORT}`);
});
