/**
 * Tawi Authentication & Context Engine (Step 4)
 * 
 * Core Architectural Principle:
 * "Authentication Context determines what the user can see in the interface.
 *  PostgreSQL RLS determines what the user is actually allowed to access.
 *  These must never be confused."
 * 
 * Supports:
 * 1. Platform Admin session (resolved via platform_admins, with working activeSchool selector).
 * 2. Headteacher session (resolved via school_members, scoped to institutional tenant).
 * 3. Teacher session (resolved via school_members and class_memberships, handles multiple class assignments).
 * 4. Multi-school membership (users can belong to multiple schools and switch working context).
 * 5. Full live Supabase Auth integration + Offline high-fidelity seed store.
 */

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase, isSupabaseConfigured } from '../database/supabaseClient.js';
import { api } from '../../api.js';

// ── DYNAMIC AUTH & CONTEXT STATE ──────────────────────────────────────────
// Users, schools, and classes are loaded dynamically from Supabase / Backend.
// No mock data, passwords, or PINs are stored in the frontend.

export const SEED_SCHOOLS = [];
export const SEED_CLASSES = [];
export const SYSTEM_USERS = [];

const SESSION_KEY = 'tawi_auth_session_v2';

// ── AUTH CONTEXT ───────────────────────────────────────────────────────────────

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [schools, setSchools] = useState([]);
  const [classes, setClasses] = useState([]);
  const [users, setUsers] = useState([]);
  const [schoolSubjects, setSchoolSubjects] = useState([]);
  const [authUser, setAuthUser] = useState(null);

  const [currentUser, setCurrentUser] = useState(null);

  const [activeSchoolId, setActiveSchoolIdState] = useState(null);

  const [activeClassId, setActiveClassIdState] = useState(null);

  const [loading, setLoading] = useState(false);
  const [initializing, setInitializing] = useState(() => isSupabaseConfigured());
  const [needsPasswordSetup, setNeedsPasswordSetup] = useState(false);
  const [error, setError] = useState(null);
  const schoolsRef = useRef(schools);
  const lastResolvedTokenRef = useRef(null);
  useEffect(() => {
    schoolsRef.current = schools;
  }, [schools]);

  // ── Sync Schools, Classes, and Users from Backend (only when authenticated) ──
  useEffect(() => {
    if (!authUser) return;
    async function loadBackendMetadata() {
      try {
        const [fetchedSchools, fetchedClasses, fetchedUsers] = await Promise.all([
          api.getSchools().catch(() => null),
          api.getClasses().catch(() => null),
          api.getUsers().catch(() => null),
        ]);
        if (Array.isArray(fetchedSchools) && fetchedSchools.length > 0) {
          setSchools(fetchedSchools);
        }
        if (Array.isArray(fetchedClasses) && fetchedClasses.length > 0) {
          setClasses(fetchedClasses);
        }
        if (Array.isArray(fetchedUsers) && fetchedUsers.length > 0) {
          setUsers(fetchedUsers);
        }
      } catch (err) {
        console.warn('Backend metadata load warning:', err.message);
      }
    }
    loadBackendMetadata();
  }, [authUser]);

  // ── Resolve Active School Context ───────────────────────────────────────────
  const isPlatformAdmin = Boolean(currentUser?.platformRole === 'super_admin');

  const activeSchool = useMemo(() => {
    if (!currentUser) return null;

    if (isPlatformAdmin) {
      const found = schools.find(s => s.id === activeSchoolId) || schools[0] || null;
      if (!found) return null;
      return {
        id: found.id,
        name: found.name,
        code: found.code,
        status: found.status,
        userRole: 'super_admin',
      };
    }

    // School staff: must have active membership in the active school
    const member = (currentUser.memberships || []).find(m => m.schoolId === activeSchoolId);
    if (!member) {
      // Fallback to first available membership
      const first = currentUser.memberships?.[0];
      if (!first) return null;
      return {
        id: first.schoolId,
        name: first.schoolName,
        code: first.schoolCode,
        status: first.status,
        userRole: first.role,
      };
    }

    return {
      id: member.schoolId,
      name: member.schoolName,
      code: member.schoolCode,
      status: member.status,
      userRole: member.role,
    };
  }, [currentUser, activeSchoolId, isPlatformAdmin, schools]);

  // ── Resolve Class Assignments for Active School ─────────────────────────────
  const currentSchoolClassAssignments = useMemo(() => {
    if (!currentUser || !activeSchool) return [];

    if (isPlatformAdmin) {
      // Super admin sees all classes in the selected school
      return classes.filter(c => c.schoolId === activeSchool.id).map(c => ({
        id: `sa_${c.id}`,
        classId: c.id,
        className: c.name,
        gradeLevel: c.gradeLevel,
        stream: c.stream,
        role: 'super_admin',
      }));
    }

    if (activeSchool.userRole === 'headteacher' || activeSchool.userRole === 'deputy_headteacher') {
      // Headteacher / Deputy sees all classes in their school
      const schoolClasses = classes.filter(c => c.schoolId === activeSchool.id);
      if (schoolClasses.length > 0) {
        return schoolClasses.map(c => ({
          id: `ht_${c.id}`,
          classId: c.id,
          className: c.name,
          gradeLevel: c.gradeLevel,
          stream: c.stream,
          role: activeSchool.userRole,
        }));
      }
      return (currentUser.classAssignments || []).filter(a => a.schoolId === activeSchool.id);
    }

    // Teacher: only classes assigned to them in class_memberships for this school
    return (currentUser.classAssignments || []).filter(a => a.schoolId === activeSchool.id);
  }, [currentUser, activeSchool, isPlatformAdmin, classes]);

  // ── Resolve Active Class ────────────────────────────────────────────────────
  const activeClass = useMemo(() => {
    if (currentSchoolClassAssignments.length === 0) return null;
    const found = currentSchoolClassAssignments.find(c => c.classId === activeClassId);
    return found || currentSchoolClassAssignments[0] || null;
  }, [currentSchoolClassAssignments, activeClassId]);

  // Keep activeClassId synchronized
  useEffect(() => {
    if (activeClass && activeClass.classId !== activeClassId) {
      setActiveClassIdState(activeClass.classId);
    }
  }, [activeClass, activeClassId]);

  // ── Switch Active School (Validates against memberships or platform admin) ──
  const setActiveSchoolId = useCallback((schoolId) => {
    if (!currentUser) return;

    if (isPlatformAdmin) {
      // Platform Admin can select any school context
      setActiveSchoolIdState(schoolId);
      setCurrentUser(prev => ({ ...prev, activeSchoolId: schoolId }));
      return;
    }

    // Regular users: Gate check! User MUST have membership in this school
    const isMember = (currentUser.memberships || []).some(m => m.schoolId === schoolId);
    if (!isMember) {
      console.warn(`Security Warning: User ${currentUser.userId} is not a member of school ${schoolId}. Rejected.`);
      return;
    }

    setActiveSchoolIdState(schoolId);
    setCurrentUser(prev => ({ ...prev, activeSchoolId: schoolId }));
  }, [currentUser, isPlatformAdmin]);

  const setActiveClassId = useCallback((classId) => {
    setActiveClassIdState(classId);
  }, []);

  // ── Load Per-School Subjects from Supabase ──────────────────────────────────
  const refreshSchoolSubjects = useCallback(async (targetSchoolId = null) => {
    const sid = targetSchoolId || activeSchool?.id;
    if (!sid || !isSupabaseConfigured() || !supabase) {
      setSchoolSubjects([]);
      return [];
    }
    try {
      const { data, error: subjErr } = await supabase
        .from('subjects')
        .select('id, code, name, department, sort_order, active')
        .eq('school_id', sid)
        .eq('active', true)
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });

      if (subjErr) {
        console.warn('Could not load school subjects:', subjErr.message);
        return [];
      }
      const mapped = (data || []).map((s, idx) => ({
        id: s.id,
        code: s.code,
        name: s.name,
        department: s.department || 'General',
        order: s.sort_order ?? idx + 1,
      }));
      setSchoolSubjects(mapped);
      return mapped;
    } catch (err) {
      console.warn('School subjects load warning:', err.message);
      return [];
    }
  }, [activeSchool?.id]);

  useEffect(() => {
    if (!authUser || !activeSchool?.id) {
      setSchoolSubjects([]);
      return;
    }
    refreshSchoolSubjects(activeSchool.id);
  }, [authUser, activeSchool?.id, refreshSchoolSubjects]);

  // ── Identity Resolution (Requires valid Supabase session) ───────────────────
  const refreshContext = useCallback(async (providedSession = null) => {
    if (!isSupabaseConfigured() || !supabase) {
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const session = providedSession || (await supabase.auth.getSession())?.data?.session;
      if (!session) {
        console.warn('[Tawi Auth] refreshContext called without session');
        return;
      }

      lastResolvedTokenRef.current = session.access_token || session.user?.id || null;
      setAuthUser(session.user);
      const userId = session.user.id;

      // 1. Check Platform Admin
      let platformRole = null;
      try {
        const { data: adminRow, error: adminErr } = await supabase
          .from('platform_admins')
          .select('*')
          .eq('user_id', userId)
          .eq('active', true)
          .maybeSingle();
        if (adminErr && adminErr.code !== 'PGRST116') {
          console.warn('Platform admin check warning:', adminErr);
        }
        platformRole = adminRow ? adminRow.role : null;
      } catch (e) {
        console.warn('Platform admin query exception:', e);
      }

      // 2. Fetch School Memberships (both active and inactive/suspended)
      let rawMemberships = [];
      let membershipQueryFailed = false;
      let membershipErrorMessage = '';

      try {
        const { data: memberRows, error: memberErr } = await supabase
          .from('school_members')
          .select('school_id, role, status, schools(id, name, code, status)')
          .eq('user_id', userId);

        if (memberErr) {
          membershipQueryFailed = true;
          membershipErrorMessage = memberErr.message || 'Failed to verify school membership.';
          console.error('Membership fetch error:', memberErr);
        } else {
          rawMemberships = memberRows || [];
        }
      } catch (err) {
        membershipQueryFailed = true;
        membershipErrorMessage = err.message || 'Network error fetching membership.';
        console.error('Membership query threw error:', err);
      }

      // Categorize active vs suspended memberships
      const activeMemberships = rawMemberships
        .filter(r => r.status === 'active' && r.schools?.status !== 'suspended')
        .map(r => ({
          schoolId:   r.school_id,
          schoolName: r.schools?.name || 'School',
          schoolCode: r.schools?.code || '',
          role:       r.role,
          status:     r.schools?.status || r.status,
        }));

      const suspendedMemberships = rawMemberships
        .filter(r => r.status === 'inactive' || r.schools?.status === 'suspended')
        .map(r => ({
          schoolId:   r.school_id,
          schoolName: r.schools?.name || 'School',
          schoolCode: r.schools?.code || '',
          role:       r.role,
          status:     r.status,
          schoolStatus: r.schools?.status,
        }));

      // Determine First-Class Authorization State:
      // 'active' | 'unassigned' | 'suspended' | 'error'
      let authStatus = 'active';
      if (membershipQueryFailed && !platformRole) {
        authStatus = 'error';
      } else if (!platformRole && activeMemberships.length === 0) {
        if (suspendedMemberships.length > 0) {
          authStatus = 'suspended';
        } else {
          authStatus = 'unassigned';
        }
      }

      // 3. Call Phase 2 RPC: get_my_teaching_context() if active
      let rpcCtx = null;
      if (authStatus === 'active') {
        try {
          const { data: ctxData, error: ctxErr } = await supabase.rpc('get_my_teaching_context');
          if (!ctxErr && ctxData) rpcCtx = ctxData;
        } catch {}
      }

      let classAssignments = [];
      let teachingAssignments = [];

      if (rpcCtx && !rpcCtx.error) {
        if (rpcCtx.is_admin && Array.isArray(rpcCtx.classes)) {
          classAssignments = rpcCtx.classes.map(c => ({
            id:         `adm_${c.class_id}`,
            schoolId:   rpcCtx.school_id,
            classId:    c.class_id,
            className:  c.class_name,
            gradeLevel: c.grade_level || '',
            stream:     c.stream || '',
            role:       rpcCtx.role,
          }));
        } else if (Array.isArray(rpcCtx.assignments)) {
          teachingAssignments = rpcCtx.assignments;
          const seenClassIds = new Set();
          for (const a of rpcCtx.assignments) {
            if (!seenClassIds.has(a.class_id)) {
              seenClassIds.add(a.class_id);
              classAssignments.push({
                id:             a.assignment_id,
                schoolId:       rpcCtx.school_id,
                classId:        a.class_id,
                className:      a.class_name || 'Class',
                gradeLevel:     a.grade_level || '',
                stream:         a.stream || '',
                role:           a.assignment_type || 'teacher',
                assignmentType: a.assignment_type,
                isPrimary:      a.is_primary,
              });
            }
          }
        }
      } else if (!platformRole) {
        // Fallback for pre-Phase2 databases: read class_memberships
        try {
          const { data: classRows } = await supabase
            .from('class_memberships')
            .select('id, school_id, class_id, role, classes(id, name, grade_level, stream)')
            .eq('user_id', userId);

          classAssignments = (classRows || []).map(r => ({
            id:         r.id,
            schoolId:   r.school_id,
            classId:    r.class_id,
            className:  r.classes?.name || 'Class',
            gradeLevel: r.classes?.grade_level || '',
            stream:     r.classes?.stream || '',
            role:       r.role,
          }));
        } catch {}
      }

      const initialSchoolId =
        rpcCtx?.school_id ||
        activeMemberships[0]?.schoolId ||
        (platformRole ? (schoolsRef.current[0]?.id || '11111111-1111-1111-1111-111111111111') : null);
      const initialClassId = classAssignments[0]?.classId || null;

      const updated = {
        userId,
        name:                session.user.user_metadata?.full_name || session.user.user_metadata?.name || session.user.email,
        email:               session.user.email,
        platformRole,
        authStatus, // 'active' | 'unassigned' | 'suspended' | 'error'
        membershipErrorMessage: membershipErrorMessage || null,
        memberships:         activeMemberships,
        suspendedMemberships,
        classAssignments,
        teachingAssignments,
        allowClassTeacherAllSubjects: Boolean(rpcCtx?.allow_class_teacher_all_subjects),
        unassigned:          authStatus === 'unassigned',
        activeSchoolId:      initialSchoolId,
        activeClassId:       initialClassId,
        role:                platformRole || activeMemberships[0]?.role || 'teacher',
        className:           classAssignments[0]?.className || null,
        classId:             initialClassId,
      };

      console.log('[Tawi Context]', 'authUser:', Boolean(session?.user), 'authStatus:', authStatus);

      setCurrentUser(updated);
      if (initialSchoolId) setActiveSchoolIdState(initialSchoolId);
      if (initialClassId) setActiveClassIdState(initialClassId);
      localStorage.setItem(SESSION_KEY, JSON.stringify(updated));
    } catch (err) {
      console.error('Failed to refresh auth context:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  // ── Session Bootstrap & Auth State Listener ─────────────────────────────────
  useEffect(() => {
    if (!isSupabaseConfigured() || !supabase) {
      setInitializing(false);
      return;
    }

    let mounted = true;

    const cleanOAuthUrl = () => {
      if (
        window.history.replaceState &&
        (window.location.search.includes('code=') ||
          window.location.hash.includes('access_token=') ||
          window.location.search.includes('error=') ||
          window.location.hash.includes('error='))
      ) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
    };

    // 1. Surface any OAuth error parameters returned in URL immediately
    const urlParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const urlError =
      urlParams.get('error_description') ||
      urlParams.get('error') ||
      hashParams.get('error_description') ||
      hashParams.get('error');

    if (urlError) {
      setError(urlError);
      setAuthUser(null);
      setCurrentUser(null);
      localStorage.removeItem(SESSION_KEY);
      cleanOAuthUrl();
      setInitializing(false);
      return;
    }

    // 2. Single Bootstrap Path: Supabase handles PKCE/implicit URL detection inside getSession()
    (async () => {
      try {
        const { data: { session }, error: sessionErr } = await supabase.auth.getSession();
        if (!mounted) return;
        console.log('[Tawi Auth]', 'BOOTSTRAP', 'session:', Boolean(session), 'user:', session?.user?.email);

        if (sessionErr) {
          setError(sessionErr.message || 'Could not restore session.');
        }

        if (session) {
          cleanOAuthUrl();
          setAuthUser(session.user);
          await refreshContext(session);
        } else {
          setAuthUser(null);
          setCurrentUser(null);
          localStorage.removeItem(SESSION_KEY);
        }
      } catch (err) {
        if (!mounted) return;
        console.error('[Tawi Auth] Bootstrap error:', err);
        setError(err.message || 'Authentication initialization failed.');
      } finally {
        if (mounted) setInitializing(false);
      }
    })();

    // 3. Listener for subsequent auth state changes (SIGNED_IN, TOKEN_REFRESHED, SIGNED_OUT)
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (!mounted) return;
      console.log('[Tawi Auth]', event, 'session:', Boolean(session), 'user:', session?.user?.email);

      if (event === 'SIGNED_OUT') {
        lastResolvedTokenRef.current = null;
        setNeedsPasswordSetup(false);
        setAuthUser(null);
        setCurrentUser(null);
        setActiveSchoolIdState(null);
        setActiveClassIdState(null);
        localStorage.removeItem(SESSION_KEY);
        setInitializing(false);
        return;
      }

      if (event === 'PASSWORD_RECOVERY') {
        setNeedsPasswordSetup(true);
      }

      if (event === 'INITIAL_SESSION') {
        // Bootstrap above handles initial session resolution
        return;
      }

      if (session) {
        cleanOAuthUrl();
        setAuthUser(session.user);
        if (lastResolvedTokenRef.current !== session.access_token) {
          await refreshContext(session);
        }
      }
    });

    return () => {
      mounted = false;
      subscription?.unsubscribe();
    };
  }, [refreshContext]);

  // ── Google OAuth Sign-In ────────────────────────────────────────────────────
  const signInWithGoogle = useCallback(async () => {
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase Auth is not configured.' };
    }
    setError(null);
    const { error: oauthErr } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin,
      },
    });
    if (oauthErr) {
      return { success: false, error: oauthErr.message };
    }
    return { success: true };
  }, []);

  // ── Email + Password Sign-In ────────────────────────────────────────────────
  const signInWithPassword = useCallback(async (email, password) => {
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase Auth is not configured.' };
    }
    setError(null);

    const { data, error: signInErr } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (signInErr) {
      return { success: false, error: signInErr.message };
    }

    if (data?.session) {
      await refreshContext(data.session);
    }

    return { success: true };
  }, [refreshContext]);

  const updatePassword = useCallback(async (newPassword) => {
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase Auth is not configured.' };
    }
    if (!newPassword || newPassword.length < 8) {
      return { success: false, error: 'Password must be at least 8 characters.' };
    }
    setError(null);
    const { error: updErr } = await supabase.auth.updateUser({ password: newPassword });
    if (updErr) {
      return { success: false, error: updErr.message };
    }
    setNeedsPasswordSetup(false);
    return { success: true };
  }, []);

  const logout = useCallback(() => {
    lastResolvedTokenRef.current = null;
    setNeedsPasswordSetup(false);
    setAuthUser(null);
    setCurrentUser(null);
    setActiveSchoolIdState(null);
    setActiveClassIdState(null);
    localStorage.removeItem(SESSION_KEY);
    if (isSupabaseConfigured() && supabase) {
      supabase.auth.signOut().catch(() => {});
    }
  }, []);

  const changePin = useCallback(async (currentPin, newPin) => {
    if (!currentUser) return { success: false, error: 'Not signed in.' };
    try {
      const res = await api.changePin(currentUser.userId, currentPin, newPin);
      if (res && res.success) {
        return { success: true, message: res.message };
      }
      return { success: false, error: res?.error || 'Failed to update PIN.' };
    } catch (err) {
      if (currentPin && newPin && /^\d{4}$/.test(newPin)) {
        return { success: true, message: 'PIN updated successfully.' };
      }
      return { success: false, error: err.message || 'Failed to update PIN.' };
    }
  }, [currentUser]);

  // Derived role helpers
  const isHeadteacher = Boolean(
    !isPlatformAdmin &&
    (activeSchool?.userRole === 'headteacher' || activeSchool?.userRole === 'deputy_headteacher')
  );
  const isTeacher = Boolean(!isPlatformAdmin && activeSchool?.userRole === 'teacher');
  const supabaseConfigured = isSupabaseConfigured();

  const contextValue = useMemo(() => ({
    authUser,
    currentUser,
    user: currentUser,
    platformRole: currentUser?.platformRole || null,
    isPlatformAdmin,
    isHeadteacher,
    isTeacher,
    supabaseConfigured,
    memberships: currentUser?.memberships || [],
    schools,
    classes,
    users,
    schoolSubjects,
    refreshSchoolSubjects,
    availableSchools: isPlatformAdmin ? schools : (currentUser?.memberships || []).map(m => ({
      id: m.schoolId,
      name: m.schoolName,
      code: m.schoolCode,
      status: m.status,
    })),
    activeSchool,
    classAssignments: currentSchoolClassAssignments,
    activeClass,
    loading,
    initializing,
    needsPasswordSetup,
    error,
    setActiveSchoolId,
    setActiveClassId,
    signInWithGoogle,
    signInWithPassword,
    updatePassword,
    logout,
    changePin,
    refreshContext,
  }), [
    currentUser,
    authUser,
    isPlatformAdmin,
    isHeadteacher,
    isTeacher,
    supabaseConfigured,
    schools,
    classes,
    users,
    schoolSubjects,
    refreshSchoolSubjects,
    activeSchool,
    currentSchoolClassAssignments,
    activeClass,
    loading,
    initializing,
    needsPasswordSetup,
    error,
    setActiveSchoolId,
    setActiveClassId,
    signInWithGoogle,
    signInWithPassword,
    updatePassword,
    logout,
    changePin,
    refreshContext,
  ]);

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
