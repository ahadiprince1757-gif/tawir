import React, { useState, useMemo } from 'react';
import AddRecordModal from '../components/AddRecordModal.jsx';
import AddLearnerModal from '../components/AddLearnerModal.jsx';
import MarksEntrySheet from '../components/MarksEntrySheet.jsx';
import ClassResultsSheet from '../components/ClassResultsSheet.jsx';
import { runSchoolIntelligenceEngine } from '../features/school-intelligence/index.js';
import { todayDateKey, todayDateLabel, timeLabel } from '../utils/formatters.js';

export default function TodayView({
  schoolMemory,
  learners,
  events,
  currentUser,
  activeSchool,
  activeClass,
  classAssignments,
  onSelectClass,
  onCommitEvent,
  onCommitEvents,
  onToggleAttendance,
  onSelectLearner,
  onAddLearner,
  onToast,
  onNavigate,
}) {
  const isTeacher = currentUser?.role === 'teacher';
  const todayKey = todayDateKey();

  // Workbench Mode: 'attendance' | 'marks'
  const [teacherMode, setTeacherMode] = useState('attendance');

  // Modal State
  const [isAddRecordOpen, setIsAddRecordOpen] = useState(false);
  const [isAddLearnerOpen, setIsAddLearnerOpen] = useState(false);
  const [isLandscapeSheetOpen, setIsLandscapeSheetOpen] = useState(false);
  const [isMarksSheetModalOpen, setIsMarksSheetModalOpen] = useState(false);
  const [recordInitialType, setRecordInitialType] = useState('observation');

  // Filtering & Search State
  const [searchFilter, setSearchFilter] = useState('');
  const [activityCategory, setActivityCategory] = useState('all'); // 'all' | 'attendance' | 'assessment' | 'incident'
  const [activeFilter, setActiveFilter] = useState(null); // 'absent' | 'outstanding' | null
  const [selectedClass, setSelectedClass] = useState('ALL');

  const dailyBriefing = useMemo(
    () => schoolMemory.getDailyBriefing(todayKey),
    [schoolMemory, todayKey]
  );

  const learnerMap = useMemo(() => {
    const map = new Map();
    for (const l of learners) map.set(l.id, l);
    return map;
  }, [learners]);

  // Unique classes list
  const classesList = useMemo(() => {
    const set = new Set();
    learners.forEach((l) => {
      if (l.className) set.add(l.className);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [learners]);

  // Tawi School Intelligence Engine computation
  const intelligence = useMemo(() => {
    return runSchoolIntelligenceEngine({
      schoolId: activeSchool?.id || '11111111-1111-1111-1111-111111111111',
      schoolName: activeSchool?.name || "St. Mary's Primary School",
      learners,
      events,
      classes: classesList.map(name => ({ id: name, name })),
      todayDateKey: todayKey,
    });
  }, [activeSchool, learners, events, classesList, todayKey]);

  // Filtered class learners for Teacher View
  const filteredClassLearners = useMemo(() => {
    if (!searchFilter.trim()) return learners;
    const q = searchFilter.toLowerCase().trim();
    return learners.filter(
      (l) =>
        (l.fullName || '').toLowerCase().includes(q) ||
        String(l.admissionNumber || '').toLowerCase().includes(q)
    );
  }, [learners, searchFilter]);

  // Filtered Activity Stream for Headteacher View
  const filteredActivities = useMemo(() => {
    const stream = intelligence.activityStream || [];
    if (activityCategory === 'all') return stream;
    return stream.filter(item => item.category === activityCategory);
  }, [intelligence.activityStream, activityCategory]);

  const handleOpenAddRecord = (type = 'observation') => {
    setRecordInitialType(type);
    setIsAddRecordOpen(true);
  };

  // ═════════════════════════════════════════════════════════════════════════════
  // 1. TEACHER SURFACE: "MY CLASS" (Fast execution, 1-tap attendance roster)
  // ═════════════════════════════════════════════════════════════════════════════
  if (isTeacher) {
    const absentCount = dailyBriefing.absent || 0;
    const presentCount = Math.max(0, learners.length - absentCount);

    return (
      <section className="view active teacher-view-container">
        {/* Class Header */}
        <div className="teacher-header-bar">
          <div>
            <h1 className="teacher-class-title">
              {activeClass?.className || currentUser.className || 'My Class'}
            </h1>
            <div className="teacher-class-meta">
              {presentCount}/{learners.length} Present
              {absentCount > 0 && (
                <> • <strong style={{ color: '#b91c1c' }}>{absentCount} Absent</strong></>
              )}
            </div>
          </div>
          <span className="teacher-date-badge">{todayDateLabel()}</span>
        </div>

        {/* ── Single 3-Tab Switcher: Register | Marks | Results ── */}
        <div className="workbench-mode-switcher">
          <button
            type="button"
            className={`mode-tab-btn ${teacherMode === 'attendance' ? 'active' : ''}`}
            onClick={() => setTeacherMode('attendance')}
          >
            Register
          </button>
          <button
            type="button"
            className={`mode-tab-btn ${teacherMode === 'marks' ? 'active' : ''}`}
            onClick={() => setTeacherMode('marks')}
          >
            Marks
          </button>
          <button
            type="button"
            className={`mode-tab-btn ${teacherMode === 'results' ? 'active' : ''}`}
            onClick={() => setTeacherMode('results')}
          >
            Results
          </button>
        </div>

        {/* ── Compact Secondary Actions ───────────────────────────────────────── */}
        <div className="teacher-action-ribbon">
          <button onClick={() => setIsAddLearnerOpen(true)} className="ribbon-btn">
            + Learner
          </button>
          <button onClick={() => handleOpenAddRecord('observation')} className="ribbon-btn">
            + Note
          </button>
        </div>

        {teacherMode === 'results' ? (
          <ClassResultsSheet
            learners={learners}
            events={events}
            currentUser={currentUser}
            activeSchool={activeSchool}
            activeClass={activeClass}
            onClose={() => setTeacherMode('attendance')}
          />
        ) : teacherMode === 'marks' ? (
          <MarksEntrySheet
            learners={learners}
            events={events}
            currentUser={currentUser}
            activeSchool={activeSchool}
            activeClass={activeClass}
            onCommitEvents={onCommitEvents}
            onCommitEvent={onCommitEvent}
            onToast={onToast}
            onClose={() => setTeacherMode('attendance')}
          />
        ) : (
          /* ── Direct Attendance Class Roster (Zero Horizontal Scroll) ──────────── */
          <div className="teacher-roster-panel">
            <div className="roster-search-head">
              <input
                type="text"
                placeholder="Search learner in class..."
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                className="roster-search-input"
              />
            </div>

            <div className="teacher-learner-list">
              {filteredClassLearners.map((learner) => {
                const isAbsent = dailyBriefing.absentLearnerIds.includes(learner.id);
                return (
                  <div
                    key={learner.id}
                    className={`teacher-learner-card ${isAbsent ? 'learner-absent' : 'learner-present'}`}
                    onClick={() => onSelectLearner(learner.id)}
                  >
                    <div className="learner-info-col">
                      <div className="learner-card-name">
                        <strong>{learner.fullName}</strong>
                      </div>
                      {learner.admissionNumber && (
                        <div className="learner-card-sub">
                          #{learner.admissionNumber}
                        </div>
                      )}
                    </div>

                    {/* Dedicated 44px Direct Attendance Toggle Button */}
                    <button
                      type="button"
                      className={`btn-attendance-toggle ${isAbsent ? 'btn-absent' : 'btn-present'}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleAttendance(todayKey, learner.id);
                      }}
                    >
                      {isAbsent ? 'ABSENT' : 'PRESENT'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Modals */}
        <AddRecordModal
          isOpen={isAddRecordOpen}
          onClose={() => setIsAddRecordOpen(false)}
          learners={learners}
          currentUser={currentUser}
          activeSchool={activeSchool}
          activeClass={activeClass}
          onCommitEvent={onCommitEvent}
          onToast={onToast}
          initialType={recordInitialType}
        />

        <AddLearnerModal
          isOpen={isAddLearnerOpen}
          onClose={() => setIsAddLearnerOpen(false)}
          activeSchool={activeSchool}
          activeClass={activeClass}
          currentUser={currentUser}
          onAddLearner={onAddLearner}
          onToast={onToast}
        />

      </section>
    );
  }

  // ═════════════════════════════════════════════════════════════════════════════
  // 2. HEADTEACHER SURFACE: "SCHOOL INTELLIGENCE PORTAL"
  // ═════════════════════════════════════════════════════════════════════════════
  const { briefing } = intelligence;
  const pulse = briefing.pulse;

  return (
    <section className="view active headteacher-view-container">
      {/* Top Header */}
      <div className="headteacher-header-bar">
        <div>
          <h1 className="headteacher-title">{activeSchool?.name || "St. Mary's School"}</h1>
          <div className="headteacher-subtitle">{todayDateLabel()}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button
            onClick={() => setIsMarksSheetModalOpen(true)}
            className="btn-sheet-trigger"
          >
            Enter Marks
          </button>
          <button
            onClick={() => setIsLandscapeSheetOpen(true)}
            className="btn-sheet-trigger"
          >
            Result Sheet
          </button>
        </div>
      </div>

      {/* ── 1. School Pulse (Grounded in Verified Records) ────────────────────── */}
      <div className="school-pulse-grid">
        <div className="pulse-metric-card pulse-rate">
          <div className="pulse-value">{pulse.attendanceRate}%</div>
          <div className="pulse-label">Rate</div>
        </div>

        <div 
          className={`pulse-metric-card ${pulse.confirmedAbsentCount > 0 ? 'pulse-warning' : ''}`}
          onClick={() => setActiveFilter(activeFilter === 'absent' ? null : 'absent')}
          style={{ cursor: 'pointer' }}
        >
          <div className="pulse-value">{pulse.confirmedAbsentCount}</div>
          <div className="pulse-label">Absent {activeFilter === 'absent' ? '▴' : '▾'}</div>
        </div>

        <div className="pulse-metric-card">
          <div className="pulse-value">{pulse.recordedLearnersCount}/{pulse.enrolledCount}</div>
          <div className="pulse-label">Recorded</div>
        </div>

        <div 
          className={`pulse-metric-card ${pulse.outstandingClassesCount > 0 ? 'pulse-alert' : ''}`}
          onClick={() => setActiveFilter(activeFilter === 'outstanding' ? null : 'outstanding')}
          style={{ cursor: 'pointer' }}
        >
          <div className="pulse-value">{pulse.submittedClassesCount}/{pulse.totalClasses}</div>
          <div className="pulse-label">Submitted {activeFilter === 'outstanding' ? '▴' : '▾'}</div>
        </div>
      </div>

      {/* ── Filtered Attention Panel: Absent Learners or Outstanding Classes ───── */}
      {activeFilter === 'absent' && (
        <div className="intelligence-detail-card" style={{ marginBottom: 20 }}>
          <div className="detail-card-head">
            <strong>Absent ({intelligence.todayAbsentees.length})</strong>
            <button className="btn-close-compact" onClick={() => setActiveFilter(null)}>x</button>
          </div>
          {intelligence.todayAbsentees.length > 0 ? (
            <div className="absentee-list">
              {intelligence.todayAbsentees.map(l => (
                <div key={l.id} className="absentee-row" onClick={() => onSelectLearner(l.id)}>
                  <div>
                    <strong>{l.fullName}</strong>
                    <div className="absentee-meta">{l.className} • #{l.admissionNumber || '—'}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {l.guardianPhone && (
                      <a 
                        href={`tel:${l.guardianPhone}`} 
                        className="btn-call-guardian"
                        onClick={(e) => e.stopPropagation()}
                      >
                        Call
                      </a>
                    )}
                    <button
                      className="mini-toggle-btn toggle-absent"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleAttendance(todayKey, l.id);
                      }}
                    >
                      Mark Present
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty" style={{ padding: 12 }}>No absences today.</div>
          )}
        </div>
      )}

      {activeFilter === 'outstanding' && (
        <div className="intelligence-detail-card" style={{ marginBottom: 20 }}>
          <div className="detail-card-head">
            <strong>Pending Registers ({intelligence.outstandingClasses.length})</strong>
            <button className="btn-close-compact" onClick={() => setActiveFilter(null)}>x</button>
          </div>
          {intelligence.outstandingClasses.length > 0 ? (
            <div className="outstanding-list">
              {intelligence.outstandingClasses.map(cls => (
                <div key={cls.classId || cls.className} className="outstanding-row">
                  <div>
                    <strong>{cls.className}</strong>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                      {cls.totalLearners} learners
                    </div>
                  </div>
                  <span className="tag alert">Pending</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty" style={{ padding: 12 }}>All registers submitted.</div>
          )}
        </div>
      )}

      {/* ── 2. The 4-Question Headteacher Intelligence Briefing ────────────────── */}
      <div className="briefing-container">
        <h3 className="briefing-section-title">Daily Briefing</h3>

        <div className="briefing-box">
          {/* Question 1: What Happened */}
          <div className="briefing-item">
            <div className="briefing-item-head">
              <span className="briefing-bullet"></span>
              <strong>What Happened Today</strong>
            </div>
            <ul className="briefing-list">
              {briefing.whatHappened.map((st, i) => (
                <li key={i}>{st}</li>
              ))}
            </ul>
          </div>

          {/* Question 2: What Needs Attention */}
          {briefing.whatNeedsAttention.length > 0 && (
            <div className="briefing-item briefing-attention-item">
              <div className="briefing-item-head">
                <span className="briefing-bullet alert">!</span>
                <strong>What Needs Attention</strong>
              </div>
              <div className="briefing-attention-cards">
                {briefing.whatNeedsAttention.map((item, idx) => (
                  <div key={idx} className="attention-card">
                    <div className="attention-card-text">
                      <strong className="attention-card-title">{item.title}</strong>
                      <div className="attention-card-desc">{item.detail}</div>
                    </div>
                    {item.actionType === 'view_absentees' && (
                      <button 
                        className="btn-attention-action"
                        onClick={() => setActiveFilter('absent')}
                      >
                        {item.actionLabel}
                      </button>
                    )}
                    {item.actionType === 'filter_outstanding' && (
                      <button 
                        className="btn-attention-action"
                        onClick={() => setActiveFilter('outstanding')}
                      >
                        {item.actionLabel}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Question 3: What To Do Next */}
          <div className="briefing-item">
            <div className="briefing-item-head">
              <span className="briefing-bullet action">&rarr;</span>
              <strong>Recommended Action</strong>
            </div>
            <ul className="briefing-list">
              {briefing.whatToDo.map((todo, i) => (
                <li key={i}>{todo}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* ── 3. Chronological School Activity Stream ─────────────────────────── */}
      <div className="activity-stream-container">
        <div className="activity-stream-head">
          <h3 className="activity-title">Activity</h3>
          
          {/* Activity Category Filters */}
          <div className="activity-filter-pills">
            <button 
              className={`pill ${activityCategory === 'all' ? 'active' : ''}`}
              onClick={() => setActivityCategory('all')}
            >
              All
            </button>
            <button 
              className={`pill ${activityCategory === 'attendance' ? 'active' : ''}`}
              onClick={() => setActivityCategory('attendance')}
            >
              Attendance
            </button>
            <button 
              className={`pill ${activityCategory === 'assessment' ? 'active' : ''}`}
              onClick={() => setActivityCategory('assessment')}
            >
              Assessments
            </button>
            <button 
              className={`pill ${activityCategory === 'incident' ? 'active' : ''}`}
              onClick={() => setActivityCategory('incident')}
            >
              Notes
            </button>
          </div>
        </div>

        {filteredActivities.length > 0 ? (
          <div className="activity-feed-list">
            {filteredActivities.map((act) => (
              <div 
                key={act.id} 
                className="activity-feed-item"
                onClick={() => act.action?.payload && onSelectLearner(act.action.payload)}
              >
                {act.icon && <div className="activity-item-icon">{act.icon}</div>}
                <div className="activity-item-content">
                  <div className="activity-item-top">
                    <span className="activity-item-title">{act.title}</span>
                    <span className="activity-item-time">{act.timestamp}</span>
                  </div>
                  <div className="activity-item-sub">{act.subtitle}</div>
                </div>
                {act.action && (
                  <button 
                    className="btn-activity-action"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (act.action.payload) onSelectLearner(act.action.payload);
                    }}
                  >
                    {act.action.label}
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="empty" style={{ padding: 24, textAlign: 'center', color: 'var(--muted)' }}>
            No matching activity.
          </div>
        )}
      </div>

      {/* Per-class Result Sheet (one class at a time) */}
      {isLandscapeSheetOpen && (
        <ClassResultsSheet
          learners={learners}
          events={events}
          currentUser={currentUser}
          activeSchool={activeSchool}
          activeClass={activeClass}
          onClose={() => setIsLandscapeSheetOpen(false)}
        />
      )}

      {/* Fullscreen Class Marks Entry Sheet (Headteacher / Platform Admin) */}
      {isMarksSheetModalOpen && (
        <MarksEntrySheet
          learners={learners}
          events={events}
          currentUser={currentUser}
          activeSchool={activeSchool}
          activeClass={activeClass}
          onCommitEvents={onCommitEvents}
          onCommitEvent={onCommitEvent}
          onToast={onToast}
          onClose={() => setIsMarksSheetModalOpen(false)}
        />
      )}
    </section>
  );
}
