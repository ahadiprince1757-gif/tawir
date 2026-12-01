/**
 * Class Results Builder
 *
 * Turns the raw event stream into a ranked, de-duplicated class result sheet
 * using the central Academic Records Engine (KJSEA grading).
 *
 * Pure functions only — no React — so it can be unit tested.
 */

import { compileClassRecord } from '../engine/classCompiler.js';
import { CANONICAL_SUBJECTS, normalizeSubject } from '../models/subjects.js';
import { resolveGrade } from '../models/gradingPolicies.js';

function eventTime(ev, index) {
  const t = Date.parse(ev.createdAt || ev.timestamp || ev.updatedAt || '');
  // Fallback: event streams are newest-first, so a lower index is newer.
  return Number.isNaN(t) ? -index : t;
}

/**
 * Build learnerId -> Map(subjectCode -> assessment[]) from events.
 * Re-saving the same assessment (same learner + subject + topic + date)
 * keeps only the most recent entry, so corrections replace old marks
 * instead of being averaged in.
 */
export function buildLearnerSubjectMap(events = [], learnerIds = null) {
  const latest = new Map(); // dedupeKey -> { ev, time }

  events.forEach((ev, index) => {
    if (ev?.type !== 'assessment' || !ev.learnerId || !ev.value) return;
    if (learnerIds && !learnerIds.has(ev.learnerId)) return;
    const score = Number(ev.value.score);
    const outOf = Number(ev.value.outOf || 100);
    if (ev.value.score === null || ev.value.score === undefined || Number.isNaN(score) || !(outOf > 0)) return;

    const subject = normalizeSubject(ev.value.subjectCode || ev.value.subject);
    if (!subject) return;

    const topic = String(ev.value.topic || ev.source || 'Assessment').trim().toLowerCase();
    const key = `${ev.learnerId}|${subject.code}|${topic}|${ev.date || ''}`;
    const time = eventTime(ev, index);
    const prev = latest.get(key);
    if (!prev || time > prev.time) {
      latest.set(key, { ev, subjectCode: subject.code, score, outOf, time });
    }
  });

  const map = new Map();
  for (const { ev, subjectCode, score, outOf } of latest.values()) {
    if (!map.has(ev.learnerId)) map.set(ev.learnerId, new Map());
    const sMap = map.get(ev.learnerId);
    if (!sMap.has(subjectCode)) sMap.set(subjectCode, []);
    sMap.get(subjectCode).push({
      score,
      outOf,
      title: ev.value.topic || ev.source || 'Assessment',
      date: ev.date,
    });
  }
  return map;
}

function ordinal(n) {
  const j = n % 10;
  const k = n % 100;
  if (j === 1 && k !== 11) return `${n}st`;
  if (j === 2 && k !== 12) return `${n}nd`;
  if (j === 3 && k !== 13) return `${n}rd`;
  return `${n}th`;
}

/** Standard competition ranking (1, 2, 2, 4) on a numeric key, descending. */
function rankDescending(items, valueOf) {
  const sorted = [...items].sort((a, b) => {
    const d = valueOf(b) - valueOf(a);
    if (Math.abs(d) > 0.0001) return d;
    return (a.fullName || '').localeCompare(b.fullName || '');
  });
  let rank = 1;
  return sorted.map((item, i) => {
    if (i > 0 && Math.abs(valueOf(item) - valueOf(sorted[i - 1])) > 0.0001) rank = i + 1;
    return { ...item, position: rank, positionLabel: ordinal(rank) };
  });
}

function levelCounts(rows, gradeOf) {
  const counts = { EE: 0, ME: 0, AE: 0, BE: 0 };
  for (const r of rows) {
    const lvl = gradeOf(r)?.level;
    if (lvl && counts[lvl] !== undefined) counts[lvl]++;
  }
  return counts;
}

/**
 * Overall ranked results for the class.
 */
export function buildClassResults({ learners = [], events = [], className = '', classId = '', expectedSubjects = CANONICAL_SUBJECTS }) {
  const activeSubjects = Array.isArray(expectedSubjects) && expectedSubjects.length > 0
    ? expectedSubjects
    : CANONICAL_SUBJECTS;
  const ids = new Set(learners.map(l => l.id));
  const learnerSubjectMap = buildLearnerSubjectMap(events, ids);

  const compiled = compileClassRecord({ classId, className, learners, learnerSubjectMap, expectedSubjects: activeSubjects });

  const withMarks = compiled.learnerRecords
    .filter(r => r.overallMean !== null)
    .map(r => ({
      ...r,
      totalPoints: r.subjectResults.reduce((acc, s) => acc + (s.hasRecords ? (s.grade?.points || 0) : 0), 0),
      totalPercent: Math.round(r.subjectResults.reduce((acc, s) => acc + (s.hasRecords ? s.percentage : 0), 0)),
    }));

  const ranked = rankDescending(withMarks, r => r.overallMean);
  const noMarks = compiled.learnerRecords
    .filter(r => r.overallMean === null)
    .sort((a, b) => (a.fullName || '').localeCompare(b.fullName || ''));

  const subjectsWithMarks = activeSubjects.filter(s =>
    compiled.subjectAverages.find(a => a.subjectCode === s.code && a.eligibleLearnersCount > 0)
  );

  return {
    className,
    totalLearners: learners.length,
    classMean: compiled.classMean,
    classGrade: compiled.classGrade,
    ranked,
    noMarks,
    levels: levelCounts(ranked, r => r.overallGrade),
    subjectAverages: compiled.subjectAverages,
    subjectsWithMarks,
    learnerRecords: compiled.learnerRecords,
  };
}

/**
 * Ranked results for a single subject, derived from an overall result.
 */
export function buildSubjectResults(classResults, subjectCode) {
  const rows = [];
  const noMarks = [];
  for (const lr of classResults.learnerRecords) {
    const s = lr.subjectResults.find(x => x.subjectCode === subjectCode);
    if (s && s.hasRecords && s.percentage !== null) {
      rows.push({
        learnerId: lr.learnerId,
        fullName: lr.fullName,
        admissionNumber: lr.admissionNumber,
        percentage: s.percentage,
        rawScore: s.rawScore,
        rawOutOf: s.rawOutOf,
        grade: s.grade,
        assessmentsCount: s.assessmentsCount,
      });
    } else {
      noMarks.push(lr);
    }
  }
  const ranked = rankDescending(rows, r => r.percentage);
  const avg = classResults.subjectAverages.find(a => a.subjectCode === subjectCode);
  return {
    ranked,
    noMarks: noMarks.sort((a, b) => (a.fullName || '').localeCompare(b.fullName || '')),
    mean: avg?.meanPercentage ?? null,
    meanGrade: resolveGrade(avg?.meanPercentage ?? null),
    highest: ranked[0] || null,
    lowest: ranked[ranked.length - 1] || null,
    levels: levelCounts(ranked, r => r.grade),
  };
}
