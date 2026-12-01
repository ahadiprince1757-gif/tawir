import React, { useState, useEffect, useMemo } from 'react';
import { SchoolMemory } from './core/memory/schoolMemory.js';
import { createLearner, createEvent } from './core/database/schema.js';
import { useAuth } from './core/auth/authContext.jsx';
import { getPermissions } from './core/auth/permissions.js';
import { api } from './api.js';
import { isSupabaseConfigured } from './core/database/supabaseClient.js';
import './App.css';

// Components & Navigation
import Toast from './components/Toast.jsx';
import GlobalSearchBar from './components/GlobalSearchBar.jsx';
import MobileHeaderNav from './components/navigation/MobileHeaderNav.jsx';
import BottomNav from './components/navigation/BottomNav.jsx';
import Sidebar from './components/navigation/Sidebar.jsx';
import LearnerMemoryModal from './components/LearnerMemoryModal.jsx';
import EraseDataModal from './components/EraseDataModal.jsx';

// Views
import LoginView from './views/LoginView.jsx';
import SetPasswordView from './views/SetPasswordView.jsx';
import TodayView from './views/TodayView.jsx';
import LearnersView from './views/LearnersView.jsx';
import EventTimelineView from './views/EventTimelineView.jsx';
import SmartSheetView from './views/SmartSheetView.jsx';
import StaffOnboardingView from './views/StaffOnboardingView.jsx';

export default function App() {
  const auth = useAuth();
  const {
    authUser,
    currentUser,
    initializing,
    needsPasswordSetup,
    isPlatformAdmin,
    isHeadteacher,
    isTeacher,
    activeSchool,
    availableSchools,
    setActiveSchoolId,
    classAssignments,
    activeClass,
    setActiveClassId,
    schoolSubjects,
    logout,
  } = auth;

  const perms = useMemo(() => getPermissions(auth), [auth]);

  const [view, setView] = useState('today');
  const [toastMessage, setToastMessage] = useState('');
  const [backendConnected, setBackendConnected] = useState(false);
  const [selectedLearnerId, setSelectedLearnerId] = useState(null);
  const [isEraseModalOpen, setIsEraseModalOpen] = useState(false);

  // ── Data store ───────────────────────────────────────────────────────────────
  const [learners, setLearners] = useState(() => {
    try {
      const saved = localStorage.getItem('school_memory_learners');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [events, setEvents] = useState(() => {
    try {
      const saved = localStorage.getItem('school_memory_events');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // ── Scoping: Multi-Tenant School & Class Relational Boundary ─────────────────
  const scopedLearners = useMemo(() => {
    if (!currentUser || !activeSchool) return [];

    // Rule 1: Tenant Boundary (School isolation)
    const schoolLearners = learners.filter(
      (l) => (l.schoolId || l.school_id) === activeSchool.id
    );

    // Platform Admin & Headteacher: see all learners across the active school
    if (isPlatformAdmin || isHeadteacher) {
      return schoolLearners;
    }

    // Teacher: only learners belonging to the teacher's active assigned class
    const targetClassId = activeClass?.classId || classAssignments[0]?.classId;
    if (!targetClassId) return [];

    return schoolLearners.filter(
      (l) => (l.classId || l.class_id) === targetClassId
    );
  }, [learners, currentUser, activeSchool, isPlatformAdmin, isHeadteacher, activeClass, classAssignments]);

  const scopedEvents = useMemo(() => {
    if (!currentUser || !activeSchool) return [];

    // Rule 1: Tenant Boundary (School isolation)
    const schoolEvents = events.filter(
      (e) => (e.schoolId || e.school_id) === activeSchool.id
    );

    // Platform Admin & Headteacher: see all events across the active school
    if (isPlatformAdmin || isHeadteacher) {
      return schoolEvents;
    }

    // Teacher: events for learners in their active assigned class
    const studentIds = new Set(scopedLearners.map((l) => l.id));
    const targetClassId = activeClass?.classId || classAssignments[0]?.classId;

    return schoolEvents.filter(
      (e) =>
        (e.learnerId && studentIds.has(e.learnerId)) ||
        (e.classId && e.classId === targetClassId)
    );
  }, [events, currentUser, activeSchool, isPlatformAdmin, isHeadteacher, scopedLearners, activeClass, classAssignments]);

  // Unified School Memory instance (scoped to active tenant & its onboarded subjects)
  const schoolMemory = useMemo(() => {
    return new SchoolMemory(scopedLearners, scopedEvents, schoolSubjects);
  }, [scopedLearners, scopedEvents, schoolSubjects]);

  // ── Backend sync (only when authenticated) ───────────────────────────────────
  useEffect(() => {
    if (!authUser) return;
    async function syncBackend() {
      try {
        const [learnersData, eventsData] = await Promise.all([
          api.getLearners(),
          api.getEvents(),
        ]);
        setBackendConnected(true);
        if (Array.isArray(learnersData)) {
          setLearners(learnersData.map(createLearner));
        }
        if (Array.isArray(eventsData)) {
          setEvents(eventsData.map(createEvent));
        }
      } catch (err) {
        console.warn('Backend not reachable, offline mode:', err.message);
        setBackendConnected(false);
      }
    }
    syncBackend();
  }, [authUser]);

  // ── LocalStorage mirror ───────────────────────────────────────────────────────
  useEffect(() => { localStorage.setItem('school_memory_learners', JSON.stringify(learners)); }, [learners]);
  useEffect(() => { localStorage.setItem('school_memory_events', JSON.stringify(events)); }, [events]);

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(''), 2500);
  };

  // Ownership stamp — attaches school_id, class_id, and user_id to every new event
  const ownershipFields = useMemo(() => ({
    schoolId:        activeSchool?.id    || null,
    classId:         activeClass?.classId || null,
    className:       activeClass?.name   || null,
    createdByUserId: currentUser?.userId || null,
    createdByName:   currentUser?.name   || null,
    createdByRole:   isPlatformAdmin ? 'super_admin' : isHeadteacher ? 'headteacher' : 'teacher',
  }), [activeSchool, activeClass, currentUser, isPlatformAdmin, isHeadteacher]);

  // ── Event handlers ────────────────────────────────────────────────────────────
  const handleCommitEvent = async (newEvent) => {
    const stamped = { ...ownershipFields, ...newEvent };
    setEvents((prev) => [stamped, ...prev]);
    try {
      await api.createEvent(stamped);
      setBackendConnected(true);
    } catch (err) {
      console.warn('Event saved locally:', err.message);
    }
  };

  const handleCommitEvents = async (newEvents) => {
    if (!newEvents || newEvents.length === 0) return;
    const stamped = newEvents.map((ev) => ({ ...ownershipFields, ...ev }));
    setEvents((prev) => [...stamped, ...prev]);
    try {
      await api.createEventsBatch(stamped);
      setBackendConnected(true);
    } catch (err) {
      console.warn('Events saved locally:', err.message);
    }
  };

  const handleToggleAttendance = async (dateKey, learnerId) => {
    const existingIndex = events.findIndex(
      (e) => e.type === 'attendance' && e.action === 'absent' && e.learnerId === learnerId && e.date === dateKey
    );

    if (existingIndex >= 0) {
      const existing = events[existingIndex];
      // Teachers can only undo their own attendance marks
      if (!isPlatformAdmin && !isHeadteacher && existing.createdByUserId && existing.createdByUserId !== currentUser?.userId) {
        showToast('You can only change attendance records you created.');
        return;
      }
      const updated = [...events];
      updated.splice(existingIndex, 1);
      setEvents(updated);
    } else {
      const learner = learners.find(l => l.id === learnerId);
      const absenceEvent = createEvent({
        type: 'attendance',
        action: 'absent',
        learnerId,
        schoolId:  activeSchool?.id,
        classId:   learner?.classId   || activeClass?.classId || null,
        className: learner?.className || activeClass?.name    || null,
        date: dateKey,
        source: 'Register checklist toggle',
        ...ownershipFields,
      });
      setEvents((prev) => [absenceEvent, ...prev]);
    }

    try {
      await api.toggleAttendance(dateKey, learnerId);
      setBackendConnected(true);
    } catch (err) {
      console.warn('Attendance toggled locally:', err.message);
    }
  };

  const handleAddLearner = async (learnerData) => {
    const stamped = {
      ...learnerData,
      schoolId: activeSchool?.id || learnerData.schoolId,
      classId:  activeClass?.classId || learnerData.classId,
    };
    setLearners((prev) => [...prev, stamped]);
    try {
      await api.addLearners([stamped]);
      setBackendConnected(true);
    } catch (err) {
      console.warn('Learner saved locally:', err.message);
    }
  };

  const handleImportLearners = async (newLearners, newEvents = []) => {
    const stampedLearners = newLearners.map(l => ({
      ...l,
      schoolId: activeSchool?.id,
      classId:  l.classId || activeClass?.classId,
    }));

    setLearners((prev) => [...prev, ...stampedLearners]);

    if (newEvents && newEvents.length > 0) {
      const stampedEvents = newEvents.map(e => ({
        ...e,
        schoolId: activeSchool?.id,
        ...ownershipFields,
      }));
      setEvents((prev) => [...stampedEvents, ...prev]);
    }

    try {
      await api.addLearners(stampedLearners);
      if (newEvents && newEvents.length > 0) {
        await Promise.allSettled(newEvents.map((ev) => api.createEvent(ev)));
      }
      setBackendConnected(true);
    } catch (err) {
      console.warn('Learners/events saved locally:', err.message);
    }
  };

  const handleDeleteEvent = async (eventId) => {
    const event = events.find(e => e.id === eventId);
    if (event && !isPlatformAdmin && !isHeadteacher && event.createdByUserId !== currentUser?.userId) {
      showToast('You can only delete records you created.');
      return;
    }
    setEvents((prev) => prev.filter((e) => e.id !== eventId));
    showToast('Event erased from memory.');
    try {
      await api.deleteEvent(eventId);
      setBackendConnected(true);
    } catch (err) {
      console.warn('Event deleted locally:', err.message);
    }
  };

  const handleDeleteEventsBatch = async (ids) => {
    if (!ids || ids.length === 0) return;
    const allowedIds = (isPlatformAdmin || isHeadteacher)
      ? ids
      : ids.filter(id => {
          const ev = events.find(e => e.id === id);
          return ev && ev.createdByUserId === currentUser?.userId;
        });
    if (allowedIds.length === 0) {
      showToast('You can only delete records you created.');
      return;
    }
    const idSet = new Set(allowedIds);
    setEvents((prev) => prev.filter((e) => !idSet.has(e.id)));
    showToast(allowedIds.length === 1 ? 'Event erased.' : `${allowedIds.length} events erased.`);
    try {
      if (allowedIds.length === 1) await api.deleteEvent(allowedIds[0]);
      else await api.deleteEventsBatch(allowedIds);
      setBackendConnected(true);
    } catch (err) {
      console.warn('Events erased locally:', err.message);
    }
  };

  const handleDeleteLearners = async (ids) => {
    if (!perms.canDeleteLearner) {
      showToast('Only the headteacher or platform administrator can remove learners.');
      return;
    }
    if (!ids || ids.length === 0) return;
    const idSet = new Set(ids);
    setLearners((prev) => prev.filter((l) => !idSet.has(l.id)));
    setEvents((prev) => prev.filter((e) => !idSet.has(e.learnerId)));
    showToast(ids.length === 1 ? 'Learner removed.' : `${ids.length} learners removed.`);
    try {
      if (ids.length === 1) await api.deleteLearner(ids[0]);
      else await api.deleteLearnersBatch(ids);
      setBackendConnected(true);
    } catch (err) {
      console.warn('Learners erased locally:', err.message);
    }
  };

  const handleClearColumn = async (colKey, affectedIds) => {
    if (!perms.canEditLearnerProfile) {
      showToast('Only the headteacher or platform administrator can clear learner data columns.');
      return;
    }
    if (!colKey) return;
    const idSet = new Set(affectedIds || []);
    if (colKey === 'attendance') {
      setEvents((prev) => prev.filter((e) => !(e.type === 'attendance' && idSet.has(e.learnerId))));
      showToast('Attendance reset to 100% Present for selected learners.');
      return;
    }
    setLearners((prev) =>
      prev.map((l) => {
        if (!idSet.has(l.id)) return l;
        const updated = { ...l };
        if (colKey === 'section') updated.section = '';
        if (colKey === 'guardianName') updated.guardianName = '';
        if (colKey === 'contact') { updated.guardianPhone = ''; updated.email = ''; }
        if (colKey === 'gender') updated.gender = '';
        return updated;
      })
    );
    showToast(`Column data cleared for ${affectedIds.length} learners.`);
  };

  const handleClearAllEvents = async () => {
    if (!perms.canEraseAllData) {
      showToast('Only the headteacher or platform administrator can erase all events.');
      return;
    }
    setEvents([]);
    localStorage.removeItem('school_memory_events');
    showToast('All events erased from the system.');
    try { await api.clearAllEvents(); setBackendConnected(true); } catch (err) { console.warn(err.message); }
  };

  const handleResetSystem = async () => {
    if (!perms.canResetSystem) {
      showToast('Only the headteacher or platform administrator can reset the system.');
      return;
    }
    try {
      const res = await api.resetSystem();
      if (res && res.learners) {
        setLearners(res.learners.map(createLearner));
        setEvents((res.events || []).map(createEvent));
        showToast('Backend reset to pristine seed state!');
        return;
      }
    } catch {
      // Fallback
    }
    const [fetchedLearners, fetchedEvents] = await Promise.all([
      api.getLearners().catch(() => []),
      api.getEvents().catch(() => []),
    ]);
    setLearners(fetchedLearners.map(createLearner));
    setEvents(fetchedEvents.map(createEvent));
    showToast('Data refreshed from database!');
  };

  // ── Gate 1: AUTH_INITIALIZING ───────────────────────────────────────────────
  if (initializing) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg)',
          color: 'var(--muted)',
          gap: 16,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <img src="/logo.png" alt="Tawi" style={{ width: 32, height: 32, objectFit: 'contain' }} />
          <span style={{ fontSize: 22, fontWeight: 800, color: 'var(--ink)' }}>Tawi</span>
        </div>
        <div style={{ fontSize: 14 }}>Connecting your session…</div>
      </div>
    );
  }

  // ── Gate 2: AUTH_UNAUTHENTICATED ────────────────────────────────────────────
  if (!authUser) return <LoginView />;

  // ── Gate 2b: First-time / recovery password setup ───────────────────────────
  if (needsPasswordSetup) return <SetPasswordView />;

  // ── Gate 3: AUTHENTICATED, identity still resolving ─────────────────────────
  if (!currentUser) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg)',
          color: 'var(--muted)',
          gap: 16,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <img src="/logo.png" alt="Tawi" style={{ width: 32, height: 32, objectFit: 'contain' }} />
          <span style={{ fontSize: 22, fontWeight: 800, color: 'var(--ink)' }}>Tawi</span>
        </div>
        <div style={{ fontSize: 14 }}>Resolving your school assignments…</div>
      </div>
    );
  }

  // ── Gate: membership query failed / network error ────────────────────────────
  if (currentUser.authStatus === 'error') {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg)',
          padding: 24,
        }}
      >
        <div
          style={{
            background: 'var(--surface)',
            border: '1.5px solid var(--border)',
            borderRadius: 16,
            padding: '32px 28px',
            maxWidth: 420,
            width: '100%',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div style={{ fontSize: 32 }}>⚠️</div>
          <h2 style={{ margin: 0, fontSize: 18, color: 'var(--ink)' }}>
            Connection Error
          </h2>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.5 }}>
            We could not verify your school membership due to a network or database issue:
          </p>
          <div
            style={{
              background: '#fef2f2',
              border: '1px solid #fecaca',
              borderRadius: 8,
              padding: '10px 12px',
              fontSize: 12,
              color: '#991b1b',
              textAlign: 'left',
              wordBreak: 'break-word',
            }}
          >
            {currentUser.membershipErrorMessage || 'Unknown connection error.'}
          </div>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 4 }}>
            <button
              type="button"
              onClick={() => auth.refreshContext()}
              style={{
                padding: '9px 16px',
                borderRadius: 8,
                border: 'none',
                background: 'var(--ink)',
                color: 'var(--surface)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Retry Connection
            </button>
            <button
              type="button"
              onClick={logout}
              style={{
                padding: '9px 16px',
                borderRadius: 8,
                border: '1.5px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--ink)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Gate: suspended teacher or suspended school ──────────────────────────────
  if (currentUser.authStatus === 'suspended') {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg)',
          padding: 24,
        }}
      >
        <div
          style={{
            background: 'var(--surface)',
            border: '1.5px solid var(--border)',
            borderRadius: 16,
            padding: '32px 28px',
            maxWidth: 420,
            width: '100%',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div style={{ fontSize: 32 }}>🚫</div>
          <h2 style={{ margin: 0, fontSize: 18, color: '#dc2626' }}>
            Access Suspended
          </h2>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.5 }}>
            Your staff account or school membership for <strong>{currentUser.email}</strong> is currently deactivated or suspended.
            Please contact your school administrator or Headteacher.
          </p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 4 }}>
            <button
              type="button"
              onClick={() => auth.refreshContext()}
              style={{
                padding: '9px 16px',
                borderRadius: 8,
                border: 'none',
                background: 'var(--ink)',
                color: 'var(--surface)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Check Status
            </button>
            <button
              type="button"
              onClick={logout}
              style={{
                padding: '9px 16px',
                borderRadius: 8,
                border: '1.5px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--ink)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Gate: authenticated-but-unassigned staff member ──────────────────────────
  if (currentUser.authStatus === 'unassigned' || currentUser.unassigned) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg)',
          padding: 24,
        }}
      >
        <div
          style={{
            background: 'var(--surface)',
            border: '1.5px solid var(--border)',
            borderRadius: 16,
            padding: '32px 28px',
            maxWidth: 420,
            width: '100%',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div style={{ fontSize: 32 }}>🏫</div>
          <h2 style={{ margin: 0, fontSize: 18, color: 'var(--ink)' }}>
            Waiting for School Assignment
          </h2>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.5 }}>
            You are signed in as <strong>{currentUser.email}</strong>, but your account has not been assigned to a school yet.
            Ask your Headteacher or Tawi Administrator to add this email to your school.
          </p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 4 }}>
            <button
              type="button"
              onClick={() => auth.refreshContext()}
              style={{
                padding: '9px 16px',
                borderRadius: 8,
                border: 'none',
                background: 'var(--ink)',
                color: 'var(--surface)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Check Again
            </button>
            <button
              type="button"
              onClick={logout}
              style={{
                padding: '9px 16px',
                borderRadius: 8,
                border: '1.5px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--ink)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Gate: teacher belongs to school but has no class assignments yet ────────
  if (isTeacher && classAssignments.length === 0) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg)',
          padding: 24,
        }}
      >
        <div
          style={{
            background: 'var(--surface)',
            border: '1.5px solid var(--border)',
            borderRadius: 16,
            padding: '32px 28px',
            maxWidth: 420,
            width: '100%',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div style={{ fontSize: 32 }}>📚</div>
          <h2 style={{ margin: 0, fontSize: 18, color: 'var(--ink)' }}>
            No Classes Assigned Yet
          </h2>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.5 }}>
            You are a staff member at <strong>{activeSchool?.name || 'your school'}</strong> ({currentUser.email}),
            but no classes or subjects have been assigned to you yet. Ask your Headteacher to assign your classes.
          </p>
          {availableSchools.length > 1 && (
            <select
              value={activeSchool?.id || ''}
              onChange={(e) => setActiveSchoolId(e.target.value)}
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: '1.5px solid var(--border)',
                background: 'var(--bg)',
                color: 'var(--ink)',
                fontSize: 13.5,
              }}
            >
              {availableSchools.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          )}
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 4 }}>
            <button
              type="button"
              onClick={() => auth.refreshContext()}
              style={{
                padding: '9px 16px',
                borderRadius: 8,
                border: 'none',
                background: 'var(--ink)',
                color: 'var(--surface)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Check Again
            </button>
            <button
              type="button"
              onClick={logout}
              style={{
                padding: '9px 16px',
                borderRadius: 8,
                border: '1.5px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--ink)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Main App ──────────────────────────────────────────────────────────────────
  return (
    <div className="app">
      <MobileHeaderNav
        onNavigate={setView}
        backendConnected={backendConnected}
        currentUser={currentUser}
        activeSchool={activeSchool}
        availableSchools={availableSchools}
        onSelectSchool={setActiveSchoolId}
        classAssignments={classAssignments}
        activeClass={activeClass}
        onSelectClass={setActiveClassId}
        isPlatformAdmin={isPlatformAdmin}
        isHeadteacher={isHeadteacher}
        isTeacher={isTeacher}
        onLogout={logout}
        onOpenEraseModal={perms.canEraseAllData ? () => setIsEraseModalOpen(true) : null}
      />

      <Sidebar
        view={view}
        onNavigate={setView}
        backendConnected={backendConnected}
        learnerCount={scopedLearners.length}
        currentUser={currentUser}
        activeSchool={activeSchool}
        availableSchools={availableSchools}
        onSelectSchool={setActiveSchoolId}
        classAssignments={classAssignments}
        activeClass={activeClass}
        onSelectClass={setActiveClassId}
        isPlatformAdmin={isPlatformAdmin}
        isHeadteacher={isHeadteacher}
        isTeacher={isTeacher}
        onLogout={logout}
        onOpenEraseModal={perms.canEraseAllData ? () => setIsEraseModalOpen(true) : null}
      />

      <main>
        <GlobalSearchBar
          learners={scopedLearners}
          schoolMemory={schoolMemory}
          onSelectLearner={(id) => setSelectedLearnerId(id)}
        />

        {view === 'today' && (
          <TodayView
            schoolMemory={schoolMemory}
            learners={scopedLearners}
            events={scopedEvents}
            currentUser={currentUser}
            activeSchool={activeSchool}
            activeClass={activeClass}
            classAssignments={classAssignments}
            onSelectClass={setActiveClassId}
            onCommitEvent={handleCommitEvent}
            onCommitEvents={handleCommitEvents}
            onToggleAttendance={handleToggleAttendance}
            onSelectLearner={(id) => setSelectedLearnerId(id)}
            onAddLearner={handleAddLearner}
            onToast={showToast}
            onNavigate={setView}
          />
        )}

        {view === 'learners' && (
          <LearnersView
            learners={scopedLearners}
            schoolMemory={schoolMemory}
            currentUser={currentUser}
            permissions={perms}
            activeSchool={activeSchool}
            activeClass={activeClass}
            onSelectLearner={(id) => setSelectedLearnerId(id)}
            onAddLearner={handleAddLearner}
            onDeleteLearners={handleDeleteLearners}
            onClearColumn={handleClearColumn}
            onToast={showToast}
          />
        )}

        {view === 'timeline' && (
          <EventTimelineView
            events={scopedEvents}
            learners={scopedLearners}
            currentUser={currentUser}
            onSelectLearner={(id) => setSelectedLearnerId(id)}
            onDeleteEvent={handleDeleteEvent}
            onDeleteEventsBatch={handleDeleteEventsBatch}
            onClearAllEvents={handleClearAllEvents}
          />
        )}

        {/* Staff Onboarding & Roster (Platform Admin & Headteacher) */}
        {view === 'staff' && perms.canManageStaff && (
          <StaffOnboardingView
            activeSchool={activeSchool}
            isPlatformAdmin={isPlatformAdmin}
            onToast={showToast}
          />
        )}

        {/* Smart Sheet (Strictly Super Admin / Platform Admin only) */}
        {view === 'smartsheet' && isPlatformAdmin && (
          <SmartSheetView
            existingLearners={scopedLearners}
            currentUser={currentUser}
            activeSchool={activeSchool}
            activeClass={activeClass}
            onImportRecords={handleImportLearners}
            onToast={showToast}
            onNavigate={setView}
          />
        )}
      </main>

      <BottomNav
        view={view}
        onNavigate={setView}
        learnerCount={scopedLearners.length}
        currentUser={currentUser}
        isPlatformAdmin={isPlatformAdmin}
        isHeadteacher={isHeadteacher}
        isTeacher={isTeacher}
      />

      {selectedLearnerId && (
        <LearnerMemoryModal
          learnerId={selectedLearnerId}
          schoolMemory={schoolMemory}
          onClose={() => setSelectedLearnerId(null)}
        />
      )}

      {perms.canEraseAllData && (
        <EraseDataModal
          isOpen={isEraseModalOpen}
          onClose={() => setIsEraseModalOpen(false)}
          onClearAllEvents={handleClearAllEvents}
          onResetSystem={handleResetSystem}
          eventCount={events.length}
        />
      )}

      <Toast message={toastMessage} />
    </div>
  );
}
