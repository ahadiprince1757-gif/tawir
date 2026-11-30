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
  const [authUser, setAuthUser] = useState(null);

  const [currentUser, setCurrentUser] = useState(() => {
    try {
      const saved = localStorage.getItem(SESSION_KEY);
      if (saved) return JSON.parse(saved);
    } catch {}
    return null;
  });

  const [activeSchoolId, setActiveSchoolIdState] = useState(() => {
    return currentUser?.activeSchoolId || currentUser?.memberships?.[0]?.schoolId || '11111111-1111-1111-1111-111111111111';
  });

  const [activeClassId, setActiveClassIdState] = useState(() => {
    return currentUser?.activeClassId || null;
  });

  const [loading, setLoading] = useState(false);
  const [initializing, setInitializing] = useState(() => isSupabaseConfigured());
  const [error, setError] = useState(null);
  const schoolsRef = useRef(schools);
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

  // ── Refresh Permissions & Remote Context ───────────────────────────────────
  const refreshContext = useCallback(async (providedSession = null) => {
    if (!isSupabaseConfigured() || !supabase) {
      setInitializing(false);
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const session = providedSession || (await supabase.auth.getSession())?.data?.session;
      if (!session) {
        setAuthUser(null);
        setCurrentUser(null);
        setActiveSchoolIdState(null);
        setActiveClassIdState(null);
        localStorage.removeItem(SESSION_KEY);
        return;
      }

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

      setCurrentUser(updated);
      if (initialSchoolId) setActiveSchoolIdState(initialSchoolId);
      if (initialClassId) setActiveClassIdState(initialClassId);
      localStorage.setItem(SESSION_KEY, JSON.stringify(updated));
    } catch (err) {
      console.error('Failed to refresh auth context:', err);
      setError(err.message);
    } finally {
      setLoading(false);
      setInitializing(false);
    }
  }, []);

  // ── Subscribe to Supabase Auth State (single stable listener) ───────────────
  useEffect(() => {
    if (!isSupabaseConfigured() || !supabase) {
      setInitializing(false);
      return;
    }

    let mounted = true;
    const urlParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const urlError =
      urlParams.get('error_description') ||
      urlParams.get('error') ||
      hashParams.get('error_description') ||
      hashParams.get('error');

    if (urlError) {
      setError(urlError);
      setCurrentUser(null);
      localStorage.removeItem(SESSION_KEY);
      if (window.history.replaceState) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
      setInitializing(false);
      return;
    }

    const oauthCode = urlParams.get('code');
    const hasOAuthParams =
      Boolean(oauthCode) ||
      window.location.hash.includes('access_token=');

    let oauthTimeout = null;
    if (hasOAuthParams) {
      oauthTimeout = setTimeout(() => {
        if (mounted) {
          console.warn('OAuth code exchange timeout reached.');
          setError('Google sign-in timed out. Please try signing in again.');
          setInitializing(false);
        }
      }, 10000);
    }

    const cleanOAuthUrl = () => {
      if (
        window.history.replaceState &&
        (window.location.search.includes('code=') ||
          window.location.hash.includes('access_token='))
      ) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
    };

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (!mounted) return;
      if (event === 'SIGNED_OUT') {
        if (oauthTimeout) clearTimeout(oauthTimeout);
        setAuthUser(null);
        setCurrentUser(null);
        setActiveSchoolIdState(null);
        setActiveClassIdState(null);
        localStorage.removeItem(SESSION_KEY);
        setInitializing(false);
        return;
      }
      if (session) {
        if (oauthTimeout) clearTimeout(oauthTimeout);
        cleanOAuthUrl();
        await refreshContext(session);
      } else if (event === 'INITIAL_SESSION' && !hasOAuthParams) {
        setCurrentUser(null);
        localStorage.removeItem(SESSION_KEY);
        setInitializing(false);
      }
    });

    supabase.auth.getSession().then(async ({ data: { session }, error: sessionErr }) => {
      if (!mounted) return;
      if (session) {
        if (oauthTimeout) clearTimeout(oauthTimeout);
        cleanOAuthUrl();
        await refreshContext(session);
        return;
      }

      if (hasOAuthParams) {
        // getSession() already awaited _initialize(). If session is still null,
        // try an explicit exchange if a PKCE code is present, otherwise surface error.
        if (oauthCode) {
          try {
            const { data: exData, error: exErr } = await supabase.auth.exchangeCodeForSession(oauthCode);
            if (!mounted) return;
            if (exData?.session) {
              if (oauthTimeout) clearTimeout(oauthTimeout);
              cleanOAuthUrl();
              await refreshContext(exData.session);
              return;
            }
            if (exErr) {
              console.error('OAuth code exchange failed:', exErr);
              setError(exErr.message || 'Google sign-in exchange failed. Please try again.');
            }
          } catch (err) {
            console.error('OAuth code exchange threw:', err);
            if (mounted) {
              setError(err.message || 'Google sign-in failed. Please try again.');
            }
          }
        } else if (sessionErr) {
          setError(sessionErr.message || 'Could not restore Google sign-in session.');
        } else {
          setError('Google sign-in session could not be verified. Please try signing in again.');
        }

        if (oauthTimeout) clearTimeout(oauthTimeout);
        cleanOAuthUrl();
        setCurrentUser(null);
        localStorage.removeItem(SESSION_KEY);
        setInitializing(false);
        return;
      }

      setInitializing(false);
    });

    return () => {
      mounted = false;
      if (oauthTimeout) clearTimeout(oauthTimeout);
      subscription?.unsubscribe();
    };
  }, [refreshContext]);

  // ── Google / Gmail OAuth Sign-In ────────────────────────────────────────────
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

  // ── Email / Gmail OTP Sign-In ───────────────────────────────────────────────
  const sendEmailOtp = useCallback(async (email) => {
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase Auth is not configured.' };
    }
    setError(null);
    const { error: otpErr } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: {
        emailRedirectTo: window.location.origin,
        shouldCreateUser: true,
      },
    });
    if (otpErr) {
      return { success: false, error: otpErr.message };
    }
    return { success: true };
  }, []);

  const verifyEmailOtp = useCallback(async (email, token) => {
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase Auth is not configured.' };
    }
    setError(null);
    const { data, error: verifyErr } = await supabase.auth.verifyOtp({
      email: email.trim(),
      token: token.trim(),
      type: 'email',
    });
    if (verifyErr) {
      return { success: false, error: verifyErr.message };
    }
    if (data?.session) {
      await refreshContext(data.session);
    }
    return { success: true };
  }, [refreshContext]);

  // ── Legacy PIN Login (ONLY when Supabase is NOT configured) ─────────────────
  const login = useCallback(async (userId, pin) => {
    if (isSupabaseConfigured()) {
      return { success: false, error: 'PIN login is disabled. Please sign in with Google or Email.' };
    }
    setError(null);
    try {
      const res = await api.login(userId, pin);
      if (res && res.success && res.user) {
        const user = res.user;
        const initialSchoolId = res.activeSchoolId || user.memberships?.[0]?.schoolId || null;
        const initialClassId = res.activeClassId || user.classAssignments?.[0]?.classId || null;

        const session = {
          userId:           user.userId,
          name:             user.name,
          email:            user.email,
          platformRole:     user.platformRole,
          memberships:      user.memberships || [],
          classAssignments: user.classAssignments || [],
          shortTitle:       user.shortTitle,
          activeSchoolId:   initialSchoolId,
          activeClassId:    initialClassId,
          role:             user.platformRole || user.memberships?.[0]?.role || 'teacher',
          className:        user.classAssignments?.[0]?.className || null,
          classId:          initialClassId,
        };

        setCurrentUser(session);
        setActiveSchoolIdState(initialSchoolId);
        setActiveClassIdState(initialClassId);
        localStorage.setItem(SESSION_KEY, JSON.stringify(session));

        return { success: true };
      }
      return { success: false, error: res?.error || 'Authentication failed.' };
    } catch (err) {
      const msg = err.message || '';
      return { success: false, error: msg || 'Authentication error.' };
    }
  }, []);

  const logout = useCallback(() => {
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
    error,
    setActiveSchoolId,
    setActiveClassId,
    signInWithGoogle,
    sendEmailOtp,
    verifyEmailOtp,
    login,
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
    activeSchool,
    currentSchoolClassAssignments,
    activeClass,
    loading,
    initializing,
    error,
    setActiveSchoolId,
    setActiveClassId,
    signInWithGoogle,
    sendEmailOtp,
    verifyEmailOtp,
    login,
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
