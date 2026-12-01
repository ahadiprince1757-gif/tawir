import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../api.js';
import { supabase, isSupabaseConfigured } from '../core/database/supabaseClient.js';
import { useAuth } from '../core/auth/authContext.jsx';
import { CANONICAL_SUBJECTS } from '../features/academic-records/models/subjects.js';

export default function StaffOnboardingView({ activeSchool, isPlatformAdmin, onToast }) {
  const {
    classes: contextClasses = [],
    schoolSubjects = [],
    refreshSchoolSubjects,
  } = useAuth();

  const [subjectCatalog, setSubjectCatalog] = useState(CANONICAL_SUBJECTS);
  const [customSubjName, setCustomSubjName] = useState('');
  const [customSubjCode, setCustomSubjCode] = useState('');
  const [customSubjDept, setCustomSubjDept] = useState('General');
  const [savingSubject, setSavingSubject] = useState(false);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('teacher');
  const [authMode, setAuthMode] = useState('invite'); // 'invite' | 'password'
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const [selectedClassIds, setSelectedClassIds] = useState([]);
  const [assignmentType, setAssignmentType] = useState('class_teacher');

  const [schoolClasses, setSchoolClasses] = useState([]);
  const [staffRoster, setStaffRoster] = useState([]);
  const [loadingRoster, setLoadingRoster] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const loadSchoolData = useCallback(async () => {
    if (!activeSchool?.id) return;

    // 1. Classes for active school
    if (isSupabaseConfigured() && supabase) {
      try {
        const { data: clsData } = await supabase
          .from('classes')
          .select('id, name, grade_level, stream')
          .eq('school_id', activeSchool.id)
          .order('name');
        if (Array.isArray(clsData) && clsData.length > 0) {
          setSchoolClasses(clsData);
        } else {
          setSchoolClasses(contextClasses.filter((c) => c.schoolId === activeSchool.id));
        }
      } catch {
        setSchoolClasses(contextClasses.filter((c) => c.schoolId === activeSchool.id));
      }

      // 2. Staff roster for active school
      setLoadingRoster(true);
      try {
        const { data: members, error: memErr } = await supabase
          .from('school_members')
          .select('id, user_id, role, status, profiles(full_name, email)')
          .eq('school_id', activeSchool.id)
          .order('role');
        if (!memErr && Array.isArray(members)) {
          setStaffRoster(members);
        }
      } catch (err) {
        console.warn('Could not load staff roster:', err.message);
      } finally {
        setLoadingRoster(false);
      }
    } else {
      setSchoolClasses(contextClasses.filter((c) => c.schoolId === activeSchool.id));
    }
  }, [activeSchool?.id, contextClasses]);

  useEffect(() => {
    loadSchoolData();
  }, [loadSchoolData]);

  useEffect(() => {
    if (!isSupabaseConfigured() || !supabase) return;
    supabase
      .from('subject_catalog')
      .select('id, code, name, department, sort_order')
      .eq('active', true)
      .order('sort_order')
      .then(({ data }) => {
        if (Array.isArray(data) && data.length > 0) {
          setSubjectCatalog(data);
        }
      })
      .catch(() => {});
  }, []);

  const handleToggleCatalogSubject = async (cat) => {
    if (!activeSchool?.id || !isSupabaseConfigured() || !supabase) return;
    setSavingSubject(true);
    setError('');
    try {
      const existing = schoolSubjects.find(
        (s) => s.code.toUpperCase() === cat.code.toUpperCase()
      );
      if (existing) {
        const { error: updErr } = await supabase
          .from('subjects')
          .update({ active: false })
          .eq('id', existing.id);
        if (updErr) throw updErr;
        if (onToast) onToast(`Removed ${cat.name}`);
      } else {
        const { error: upsErr } = await supabase.from('subjects').upsert(
          {
            school_id: activeSchool.id,
            catalog_id: cat.id && String(cat.id).includes('-') ? cat.id : null,
            code: cat.code.toUpperCase(),
            name: cat.name,
            department: cat.department || 'General',
            sort_order: cat.sort_order ?? cat.order ?? 100,
            active: true,
          },
          { onConflict: 'school_id,code' }
        );
        if (upsErr) throw upsErr;
        if (onToast) onToast(`Added ${cat.name}`);
      }
      await refreshSchoolSubjects(activeSchool.id);
    } catch (err) {
      setError(err.message || 'Could not update school subject.');
    } finally {
      setSavingSubject(false);
    }
  };

  const handleAddCustomSubject = async (e) => {
    e.preventDefault();
    if (!activeSchool?.id || !isSupabaseConfigured() || !supabase) return;
    const name = customSubjName.trim();
    if (!name) return;
    const code = (
      customSubjCode.trim() ||
      name.replace(/[^A-Za-z0-9]/g, '').slice(0, 5)
    ).toUpperCase();
    if (!code) return;

    setSavingSubject(true);
    setError('');
    try {
      const { error: upsErr } = await supabase.from('subjects').upsert(
        {
          school_id: activeSchool.id,
          catalog_id: null,
          code,
          name,
          department: customSubjDept.trim() || 'General',
          sort_order: schoolSubjects.length + 1,
          active: true,
        },
        { onConflict: 'school_id,code' }
      );
      if (upsErr) throw upsErr;
      setCustomSubjName('');
      setCustomSubjCode('');
      if (onToast) onToast(`Added ${name} (${code})`);
      await refreshSchoolSubjects(activeSchool.id);
    } catch (err) {
      setError(err.message || 'Could not add custom subject.');
    } finally {
      setSavingSubject(false);
    }
  };

  const toggleClassId = (classId) => {
    setSelectedClassIds((prev) =>
      prev.includes(classId) ? prev.filter((id) => id !== classId) : [...prev, classId]
    );
  };

  const handleProvision = async (e) => {
    e.preventDefault();
    if (!activeSchool?.id) {
      setError('Select a school first.');
      return;
    }
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Please enter a valid staff email address.');
      return;
    }
    if (!fullName.trim()) {
      setError('Please enter the staff member full name.');
      return;
    }
    if (authMode === 'password' && temporaryPassword.length < 8) {
      setError('Temporary password must be at least 8 characters.');
      return;
    }

    setError('');
    setSuccessMsg('');
    setSubmitting(true);

    try {
      const assignments =
        role === 'teacher'
          ? selectedClassIds.map((classId) => ({
              classId,
              assignmentType,
              isPrimary: true,
            }))
          : [];

      const res = await api.provisionStaff({
        email: trimmedEmail,
        fullName: fullName.trim(),
        role,
        schoolId: activeSchool.id,
        temporaryPassword: authMode === 'password' ? temporaryPassword : undefined,
        assignments,
        redirectTo: window.location.origin,
      });

      const modeLabel =
        res.mode === 'password'
          ? 'Account created with temporary password.'
          : res.mode === 'invite'
          ? 'Email invite sent to set password.'
          : 'Existing account linked to school.';

      const msg = `${fullName.trim()} (${role}) provisioned for ${activeSchool.name}. ${modeLabel}`;
      setSuccessMsg(msg);
      if (onToast) onToast('Staff member onboarded!');

      setFullName('');
      setEmail('');
      setTemporaryPassword('');
      setSelectedClassIds([]);
      await loadSchoolData();
    } catch (err) {
      setError(err.message || 'Failed to provision staff member.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ maxWidth: 880, margin: '0 auto', padding: '8px 0 32px', display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h1 style={{ margin: '0 0 4px', fontSize: 22, fontWeight: 800, color: 'var(--ink)' }}>
          Staff Onboarding & Assignments
        </h1>
        <p style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)' }}>
          Provision staff accounts for <strong>{activeSchool?.name || 'Active School'}</strong>. Accounts are strictly admin-provisioned.
        </p>
      </div>

      {/* Provision Form Card */}
      <form
        onSubmit={handleProvision}
        style={{
          background: 'var(--surface)',
          border: '1.5px solid var(--border)',
          borderRadius: 14,
          padding: 20,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ink)' }}>
          Add / Onboard Staff Member
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 4 }}>
              Full Name
            </label>
            <input
              type="text"
              required
              placeholder="e.g. Jane Wanjiku"
              value={fullName}
              onChange={(e) => { setFullName(e.target.value); setError(''); }}
              disabled={submitting}
              style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--bg)', color: 'var(--ink)', fontSize: 13.5 }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 4 }}>
              Email Address
            </label>
            <input
              type="email"
              required
              placeholder="teacher@school.edu"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setError(''); }}
              disabled={submitting}
              style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--bg)', color: 'var(--ink)', fontSize: 13.5 }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 4 }}>
              School Role
            </label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value)}
              disabled={submitting}
              style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--bg)', color: 'var(--ink)', fontSize: 13.5 }}
            >
              <option value="teacher">Teacher</option>
              <option value="deputy_headteacher">Deputy Headteacher</option>
              {isPlatformAdmin && <option value="headteacher">Headteacher</option>}
            </select>
          </div>
        </div>

        {/* Account Setup Mode */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <div>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 4 }}>
              Account Setup Method
            </label>
            <select
              value={authMode}
              onChange={(e) => setAuthMode(e.target.value)}
              disabled={submitting}
              style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--bg)', color: 'var(--ink)', fontSize: 13.5 }}
            >
              <option value="invite">Send Email Invite (Staff sets password)</option>
              <option value="password">Set Temporary Password Now</option>
            </select>
          </div>

          {authMode === 'password' && (
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 4 }}>
                Temporary Password (min 8 chars)
              </label>
              <input
                type="password"
                minLength={8}
                required
                placeholder="Min 8 characters"
                value={temporaryPassword}
                onChange={(e) => { setTemporaryPassword(e.target.value); setError(''); }}
                disabled={submitting}
                style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--bg)', color: 'var(--ink)', fontSize: 13.5 }}
              />
            </div>
          )}
        </div>

        {/* Optional Class Assignments for Teachers */}
        {role === 'teacher' && schoolClasses.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase' }}>
                Assign Classes (Optional)
              </label>
              <select
                value={assignmentType}
                onChange={(e) => setAssignmentType(e.target.value)}
                disabled={submitting}
                style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--ink)', fontSize: 12 }}
              >
                <option value="class_teacher">Class Teacher (Primary)</option>
                <option value="subject_teacher">Subject Teacher</option>
              </select>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {schoolClasses.map((cls) => {
                const checked = selectedClassIds.includes(cls.id);
                return (
                  <button
                    key={cls.id}
                    type="button"
                    onClick={() => toggleClassId(cls.id)}
                    disabled={submitting}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 999,
                      border: checked ? '1.5px solid var(--ink)' : '1.5px solid var(--border)',
                      background: checked ? 'var(--ink)' : 'var(--bg)',
                      color: checked ? 'var(--surface)' : 'var(--ink)',
                      fontSize: 12.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {cls.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {error && (
          <div style={{ background: '#fff3cd', border: '1px solid #ffc107', borderRadius: 8, padding: '10px 12px', fontSize: 13, color: '#7d5a00' }}>
            {error}
          </div>
        )}

        {successMsg && (
          <div style={{ background: '#ecfdf5', border: '1px solid #10b981', borderRadius: 8, padding: '10px 12px', fontSize: 13, color: '#065f46' }}>
            {successMsg}
          </div>
        )}

        <div>
          <button
            type="submit"
            disabled={submitting}
            style={{
              padding: '10px 18px',
              borderRadius: 10,
              border: 'none',
              background: 'var(--ink)',
              color: 'var(--surface)',
              fontSize: 13.5,
              fontWeight: 600,
              cursor: submitting ? 'not-allowed' : 'pointer',
              opacity: submitting ? 0.65 : 1,
            }}
          >
            {submitting ? 'Provisioning…' : 'Provision Staff Member'}
          </button>
        </div>
      </form>

      {/* School Subjects Onboarding Card */}
      <div
        style={{
          background: 'var(--surface)',
          border: '1.5px solid var(--border)',
          borderRadius: 14,
          padding: 20,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ink)' }}>
            School Subjects ({schoolSubjects.length})
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
            Select or add the subjects offered at <strong>{activeSchool?.name || 'this school'}</strong>.
          </div>
        </div>

        {/* Catalog Quick-Toggle Chips */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {subjectCatalog.map((cat) => {
            const active = schoolSubjects.some(
              (s) => s.code.toUpperCase() === cat.code.toUpperCase()
            );
            return (
              <button
                key={cat.code}
                type="button"
                disabled={savingSubject}
                onClick={() => handleToggleCatalogSubject(cat)}
                style={{
                  padding: '6px 12px',
                  borderRadius: 999,
                  border: active ? '1.5px solid var(--ink)' : '1.5px solid var(--border)',
                  background: active ? 'var(--ink)' : 'var(--bg)',
                  color: active ? 'var(--surface)' : 'var(--ink)',
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: savingSubject ? 'not-allowed' : 'pointer',
                }}
              >
                {active ? '✓ ' : '+ '}{cat.name} ({cat.code})
              </button>
            );
          })}
          {/* Any custom subjects not in catalog */}
          {schoolSubjects
            .filter((s) => !subjectCatalog.some((c) => c.code.toUpperCase() === s.code.toUpperCase()))
            .map((custom) => (
              <button
                key={custom.id || custom.code}
                type="button"
                disabled={savingSubject}
                onClick={() => handleToggleCatalogSubject(custom)}
                style={{
                  padding: '6px 12px',
                  borderRadius: 999,
                  border: '1.5px solid var(--ink)',
                  background: 'var(--ink)',
                  color: 'var(--surface)',
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: savingSubject ? 'not-allowed' : 'pointer',
                }}
              >
                ✓ {custom.name} ({custom.code})
              </button>
            ))}
        </div>

        {/* Add Custom Subject */}
        <form
          onSubmit={handleAddCustomSubject}
          style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 4 }}
        >
          <input
            type="text"
            placeholder="Custom subject name (e.g. French)"
            value={customSubjName}
            onChange={(e) => setCustomSubjName(e.target.value)}
            disabled={savingSubject}
            style={{ flex: '1 1 180px', padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--bg)', color: 'var(--ink)', fontSize: 13 }}
          />
          <input
            type="text"
            placeholder="Code (e.g. FRE)"
            maxLength={6}
            value={customSubjCode}
            onChange={(e) => setCustomSubjCode(e.target.value.toUpperCase())}
            disabled={savingSubject}
            style={{ width: 100, padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--bg)', color: 'var(--ink)', fontSize: 13 }}
          />
          <input
            type="text"
            placeholder="Department"
            value={customSubjDept}
            onChange={(e) => setCustomSubjDept(e.target.value)}
            disabled={savingSubject}
            style={{ width: 120, padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--bg)', color: 'var(--ink)', fontSize: 13 }}
          />
          <button
            type="submit"
            disabled={savingSubject || !customSubjName.trim()}
            style={{
              padding: '8px 14px',
              borderRadius: 8,
              border: 'none',
              background: 'var(--ink)',
              color: 'var(--surface)',
              fontSize: 13,
              fontWeight: 600,
              cursor: savingSubject ? 'not-allowed' : 'pointer',
            }}
          >
            + Add Subject
          </button>
        </form>
      </div>

      {/* Staff Roster Card */}
      <div
        style={{
          background: 'var(--surface)',
          border: '1.5px solid var(--border)',
          borderRadius: 14,
          padding: 20,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ink)' }}>
            Current School Staff ({staffRoster.length})
          </div>
          <button
            type="button"
            onClick={loadSchoolData}
            disabled={loadingRoster}
            style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--ink)', fontSize: 12, cursor: 'pointer' }}
          >
            {loadingRoster ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        {staffRoster.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            {loadingRoster ? 'Loading staff roster…' : 'No staff members found in this school yet.'}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {staffRoster.map((m) => (
              <div
                key={m.id || m.user_id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: 'var(--bg)',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink)' }}>
                    {m.profiles?.full_name || 'Staff Member'}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {m.profiles?.email || m.user_id}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, padding: '3px 9px', borderRadius: 999, background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--ink)' }}>
                    {m.role}
                  </span>
                  <span
                    style={{
                      fontSize: 11.5,
                      fontWeight: 600,
                      padding: '3px 9px',
                      borderRadius: 999,
                      background: m.status === 'active' ? '#ecfdf5' : '#fef2f2',
                      color: m.status === 'active' ? '#065f46' : '#991b1b',
                    }}
                  >
                    {m.status}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
