import React, { useMemo, useState } from 'react';
import { buildClassResults, buildSubjectResults } from '../features/academic-records/reports/classResults.js';
import { CANONICAL_SUBJECTS } from '../features/academic-records/models/subjects.js';
import { useAuth } from '../core/auth/authContext.jsx';

function fmtMean(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return `${Math.round(n * 10) / 10}%`;
}

function lvl(grade) {
  return grade?.level ? `lvl-${grade.level.toLowerCase()}` : '';
}

/**
 * Official landscape result sheet for ONE class, sorted by position descending.
 * Teachers see their own class. Headteachers pick one class at a time.
 */
export default function ClassResultsSheet({
  learners = [],
  events = [],
  currentUser,
  activeSchool,
  activeClass,
  onClose,
}) {
  const { schoolSubjects = [] } = useAuth();
  const subjectsList = schoolSubjects.length > 0 ? schoolSubjects : CANONICAL_SUBJECTS;
  const isTeacher = currentUser?.role === 'teacher';

  const classOptions = useMemo(() => {
    const set = new Set();
    learners.forEach(l => l.className && set.add(l.className));
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [learners]);

  const fallbackClassName =
    currentUser?.className || activeClass?.name || activeClass?.className || '';

  const defaultClass =
    (fallbackClassName && classOptions.includes(fallbackClassName) && fallbackClassName) ||
    classOptions[0] ||
    fallbackClassName;

  const [selectedClass, setSelectedClass] = useState(defaultClass);
  const [sortBy, setSortBy] = useState('ALL'); // 'ALL' or a subject code

  const className =
    classOptions.length > 0
      ? (classOptions.includes(selectedClass) ? selectedClass : defaultClass)
      : fallbackClassName;

  const classLearners = useMemo(
    () => (classOptions.length > 0 && className ? learners.filter(l => l.className === className) : learners),
    [learners, className, classOptions.length]
  );

  const results = useMemo(
    () => buildClassResults({ learners: classLearners, events, className, expectedSubjects: subjectsList }),
    [classLearners, events, className, subjectsList]
  );

  // Position per row depends on the active sort (overall or one subject)
  const subjectRank = useMemo(
    () => (sortBy === 'ALL' ? null : buildSubjectResults(results, sortBy)),
    [results, sortBy]
  );

  const recordById = useMemo(() => {
    const m = new Map();
    results.learnerRecords.forEach(r => m.set(r.learnerId, r));
    results.ranked.forEach(r => m.set(r.learnerId, r));
    return m;
  }, [results]);

  const rows = useMemo(() => {
    if (!subjectRank) {
      return [
        ...results.ranked.map(r => ({ rec: r, position: r.position })),
        ...results.noMarks.map(r => ({ rec: r, position: null })),
      ];
    }
    return [
      ...subjectRank.ranked.map(r => ({ rec: recordById.get(r.learnerId), position: r.position })),
      ...subjectRank.noMarks.map(r => ({ rec: recordById.get(r.learnerId) || r, position: null })),
    ];
  }, [results, subjectRank, recordById]);

  const rankedCount = subjectRank ? subjectRank.ranked.length : results.ranked.length;
  const sortName = sortBy === 'ALL' ? 'Overall' : subjectsList.find(s => s.code === sortBy)?.name;
  const showClassPicker = !isTeacher && classOptions.length > 1;

  return (
    <div className="marks-sheet-fullscreen crs-root">
      {/* Toolbar */}
      <header className="marks-fullscreen-header crs-print-hide">
        <div className="marks-fullscreen-left">
          {onClose && (
            <button type="button" onClick={onClose} className="marks-back-button">&larr; Back</button>
          )}
          <div className="marks-fullscreen-heading">
            <h1 className="marks-fullscreen-subject-name">Result Sheet</h1>
            <div className="marks-fullscreen-subtext">
              {className || 'Class'} &bull; KJSEA
            </div>
          </div>
        </div>
        <div className="marks-fullscreen-right">
          <button type="button" className="marks-done-button" onClick={() => window.print()}>Print</button>
        </div>
      </header>

      {/* Headteacher / Admin: pick one class at a time */}
      {showClassPicker && (
        <nav className="marks-fullscreen-subject-bar crs-print-hide" aria-label="Select class">
          {classOptions.map(c => (
            <button
              key={c}
              type="button"
              className={`marks-fullscreen-subject-tab ${className === c ? 'active' : ''}`}
              onClick={() => { setSelectedClass(c); setSortBy('ALL'); }}
            >
              {c}
            </button>
          ))}
        </nav>
      )}

      <main className="marks-fullscreen-roster-body crs-body">
        <div className="crs-paper">
          {/* Official sheet heading */}
          <div className="crs-sheet-head">
            <div className="crs-school">{(activeSchool?.name || "St. Mary's Primary School").toUpperCase()}</div>
            <div className="crs-title">Official Academic Performance Record (Landscape Sheet)</div>
            <div className="crs-meta">
              <span><b>Class:</b> {className || '—'}</span>
              <span><b>Learners:</b> {results.totalLearners}</span>
              <span><b>Ranked:</b> {rankedCount}</span>
              <span><b>Class Mean:</b> {fmtMean(results.classMean)}{results.classGrade?.level ? ` (${results.classGrade.code})` : ''}</span>
              <span><b>Sorted by:</b> {sortName}</span>
            </div>
          </div>

          {/* Ranked matrix */}
          <div className="crs-table-wrap">
            <table className="crs-table">
              <thead>
                <tr>
                  <th className="crs-c-pos">Pos</th>
                  <th className="crs-c-adm">Adm No</th>
                  <th className="crs-c-name">Learner Name</th>
                  {subjectsList.map(s => (
                    <th key={s.code} className={`crs-c-subj ${sortBy === s.code ? 'crs-sorted' : ''}`}>
                      <button
                        type="button"
                        onClick={() => setSortBy(sortBy === s.code ? 'ALL' : s.code)}
                        title={`Sort by ${s.name}`}
                      >
                        {s.code}
                      </button>
                    </th>
                  ))}
                  <th className="crs-c-num">Total</th>
                  <th className={`crs-c-num ${sortBy === 'ALL' ? 'crs-sorted' : ''}`}>
                    <button type="button" onClick={() => setSortBy('ALL')} title="Sort by overall mean">
                      Mean %
                    </button>
                  </th>
                  <th className="crs-c-num">Grade</th>
                  <th className="crs-c-num">Pts</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={subjectsList.length + 7} className="crs-empty-row">
                      No learners in this class.
                    </td>
                  </tr>
                )}
                {rows.map(({ rec, position }) => {
                  const hasMean = rec.overallMean !== null && rec.overallMean !== undefined;
                  return (
                    <tr
                      key={rec.learnerId}
                      className={`${position === null ? 'crs-unranked' : ''} ${position !== null && position <= 3 ? 'crs-top' : ''}`}
                    >
                      <td className="crs-c-pos">
                        <span className={`crs-pos-num ${position === 1 ? 'crs-pos-1' : ''}`}>
                          {position ?? '—'}
                        </span>
                      </td>
                      <td className="crs-c-adm">
                        {rec.admissionNumber ? <span className="crs-adm-pill">{rec.admissionNumber}</span> : '—'}
                      </td>
                      <td className="crs-c-name">{rec.fullName}</td>
                      {subjectsList.map(s => {
                        const sr = rec.subjectResults?.find(x => x.subjectCode === s.code);
                        const has = sr && sr.hasRecords && sr.percentage !== null;
                        return (
                          <td key={s.code} className={`crs-c-subj ${sortBy === s.code ? 'crs-sorted' : ''}`}>
                            {has ? <span className={`crs-mark ${lvl(sr.grade)}`}>{Math.round(sr.percentage)}</span> : '—'}
                          </td>
                        );
                      })}
                      <td className="crs-c-num">{hasMean ? rec.totalPercent : '—'}</td>
                      <td className={`crs-c-num crs-mean ${sortBy === 'ALL' ? 'crs-sorted' : ''}`}>
                        {fmtMean(rec.overallMean)}
                      </td>
                      <td className="crs-c-num">
                        {hasMean ? <span className={`crs-grade ${lvl(rec.overallGrade)}`}>{rec.overallGrade.code}</span> : '—'}
                      </td>
                      <td className="crs-c-num">{hasMean ? rec.totalPoints : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
              {rankedCount > 0 && (
                <tfoot>
                  <tr>
                    <td colSpan={3} className="crs-foot-label">Subject Mean</td>
                    {subjectsList.map(s => {
                      const a = results.subjectAverages.find(x => x.subjectCode === s.code);
                      return (
                        <td key={s.code} className="crs-c-subj">
                          {a && a.meanPercentage !== null ? Math.round(a.meanPercentage) : '—'}
                        </td>
                      );
                    })}
                    <td className="crs-c-num">—</td>
                    <td className="crs-c-num crs-mean">{fmtMean(results.classMean)}</td>
                    <td className="crs-c-num">
                      {results.classGrade?.level ? (
                        <span className={`crs-grade ${lvl(results.classGrade)}`}>{results.classGrade.code}</span>
                      ) : '—'}
                    </td>
                    <td className="crs-c-num">—</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          <div className="crs-footnote">
            Subject marks are percentages. Grades: KJSEA (EE1 90–100, EE2 75–89, ME1 58–74, ME2 41–57, AE1 31–40, AE2 21–30, BE1 11–20, BE2 0–10). Tap a subject header to rank by that subject.
          </div>
        </div>
      </main>
    </div>
  );
}
