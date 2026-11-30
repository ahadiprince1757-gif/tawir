import React, { useMemo, useState } from 'react';
import { buildClassResults, buildSubjectResults } from '../features/academic-records/reports/classResults.js';

const LEVELS = [
  { key: 'EE', label: 'Exceeding' },
  { key: 'ME', label: 'Meeting' },
  { key: 'AE', label: 'Approaching' },
  { key: 'BE', label: 'Below' },
];

function fmtPct(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return `${Math.round(n * 10) / 10}%`;
}

function levelClass(grade) {
  return grade?.level ? `lvl-${grade.level.toLowerCase()}` : 'lvl-none';
}

export default function ClassResultsSheet({
  learners = [],
  events = [],
  currentUser,
  activeClass,
  onClose,
}) {
  const [view, setView] = useState('ALL'); // 'ALL' | subjectCode
  const [showNoMarks, setShowNoMarks] = useState(false);

  const className = currentUser?.className || activeClass?.name || activeClass?.className || 'Class';

  const results = useMemo(
    () => buildClassResults({ learners, events, className, classId: activeClass?.classId || '' }),
    [learners, events, className, activeClass]
  );

  const subjectView = useMemo(
    () => (view === 'ALL' ? null : buildSubjectResults(results, view)),
    [results, view]
  );

  const activeSubject = results.subjectsWithMarks.find(s => s.code === view);
  const rows = subjectView ? subjectView.ranked : results.ranked;
  const noMarks = subjectView ? subjectView.noMarks : results.noMarks;
  const levels = subjectView ? subjectView.levels : results.levels;
  const mean = subjectView ? subjectView.mean : results.classMean;
  const meanGrade = subjectView ? subjectView.meanGrade : results.classGrade;
  const leader = rows[0] || null;
  const totalRanked = rows.length;

  return (
    <div className="marks-sheet-fullscreen crs-root">
      {/* Header */}
      <header className="marks-fullscreen-header">
        <div className="marks-fullscreen-left">
          {onClose && (
            <button type="button" onClick={onClose} className="marks-back-button crs-print-hide">
              &larr; Back
            </button>
          )}
          <div className="marks-fullscreen-heading">
            <h1 className="marks-fullscreen-subject-name">
              {activeSubject ? activeSubject.name : 'Class Results'}
            </h1>
            <div className="marks-fullscreen-subtext">{className} &bull; KJSEA</div>
          </div>
        </div>
        <div className="marks-fullscreen-right crs-print-hide">
          <button type="button" className="marks-done-button" onClick={() => window.print()}>
            Print
          </button>
        </div>
      </header>

      {/* View tabs: Overall + subjects that have marks */}
      <nav className="marks-fullscreen-subject-bar crs-print-hide" aria-label="Result view">
        <button
          type="button"
          className={`marks-fullscreen-subject-tab ${view === 'ALL' ? 'active' : ''}`}
          onClick={() => setView('ALL')}
        >
          Overall
        </button>
        {results.subjectsWithMarks.map(s => (
          <button
            key={s.code}
            type="button"
            className={`marks-fullscreen-subject-tab ${view === s.code ? 'active' : ''}`}
            onClick={() => setView(s.code)}
          >
            {s.name}
          </button>
        ))}
      </nav>

      <main className="marks-fullscreen-roster-body crs-body">
        {totalRanked === 0 ? (
          <div className="crs-empty">
            <div className="crs-empty-title">No marks yet</div>
            <div className="crs-empty-sub">Enter marks for this class and the ranked results appear here.</div>
          </div>
        ) : (
          <>
            {/* Summary */}
            <section className="crs-summary">
              <div className="crs-stat">
                <div className="crs-stat-label">{subjectView ? 'Subject mean' : 'Class mean'}</div>
                <div className="crs-stat-value">
                  {fmtPct(mean)}
                  {meanGrade?.level && <span className={`crs-grade ${levelClass(meanGrade)}`}>{meanGrade.code}</span>}
                </div>
              </div>
              <div className="crs-stat crs-stat-leader">
                <div className="crs-stat-label">Leading</div>
                <div className="crs-stat-value crs-leader-name">{leader?.fullName || '—'}</div>
              </div>
              <div className="crs-stat">
                <div className="crs-stat-label">Ranked</div>
                <div className="crs-stat-value">
                  {totalRanked}<span className="crs-stat-of"> / {results.totalLearners}</span>
                </div>
              </div>
            </section>

            {/* Level distribution */}
            <section className="crs-levels" aria-label="Performance levels">
              <div className="crs-level-bar">
                {LEVELS.map(l => levels[l.key] > 0 && (
                  <div
                    key={l.key}
                    className={`crs-level-seg lvl-${l.key.toLowerCase()}`}
                    style={{ flexGrow: levels[l.key] }}
                    title={`${l.label}: ${levels[l.key]}`}
                  />
                ))}
              </div>
              <div className="crs-level-legend">
                {LEVELS.map(l => (
                  <span key={l.key} className="crs-legend-item">
                    <span className={`crs-dot lvl-${l.key.toLowerCase()}`} />
                    {l.key} <strong>{levels[l.key]}</strong>
                  </span>
                ))}
              </div>
            </section>

            {/* Ranked list */}
            <ol className="crs-list">
              {rows.map(r => {
                const pct = subjectView ? r.percentage : r.overallMean;
                const grade = subjectView ? r.grade : r.overallGrade;
                const podium = r.position <= 3 ? `crs-pos-${r.position}` : '';
                return (
                  <li key={r.learnerId} className="crs-row">
                    <div className={`crs-pos ${podium}`}>{r.position}</div>
                    <div className="crs-main">
                      <div className="crs-name-line">
                        <span className="crs-name">{r.fullName}</span>
                        {r.admissionNumber && <span className="crs-adm">#{r.admissionNumber}</span>}
                      </div>
                      {subjectView ? (
                        <div className="crs-sub-line">
                          {r.rawScore} / {r.rawOutOf}
                          {r.assessmentsCount > 1 && ` • ${r.assessmentsCount} assessments`}
                        </div>
                      ) : (
                        <div className="crs-sub-line crs-subject-chips">
                          {r.subjectResults.filter(s => s.hasRecords).map(s => (
                            <span key={s.subjectCode} className="crs-subj">
                              {s.subjectCode} <strong>{Math.round(s.percentage)}</strong>
                            </span>
                          ))}
                          <span className="crs-points">{r.totalPoints} pts</span>
                        </div>
                      )}
                      <div className="crs-bar">
                        <div className={`crs-bar-fill ${levelClass(grade)}`} style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
                      </div>
                    </div>
                    <div className="crs-score">
                      <div className="crs-pct">{fmtPct(pct)}</div>
                      <span className={`crs-grade ${levelClass(grade)}`}>{grade?.code || '—'}</span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </>
        )}

        {/* Learners without marks */}
        {noMarks.length > 0 && totalRanked > 0 && (
          <section className="crs-nomarks">
            <button type="button" className="crs-nomarks-toggle" onClick={() => setShowNoMarks(v => !v)}>
              No marks yet ({noMarks.length}) {showNoMarks ? '▲' : '▼'}
            </button>
            {showNoMarks && (
              <ul className="crs-nomarks-list">
                {noMarks.map(l => (
                  <li key={l.learnerId}>{l.fullName}</li>
                ))}
              </ul>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
