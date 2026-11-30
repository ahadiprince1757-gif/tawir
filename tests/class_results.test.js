import test from 'node:test';
import assert from 'node:assert/strict';
import { buildClassResults, buildSubjectResults } from '../react-app/src/features/academic-records/reports/classResults.js';

const learners = [
  { id: 'a', fullName: 'Amina' },
  { id: 'b', fullName: 'Brian' },
  { id: 'c', fullName: 'Cynthia' },
  { id: 'd', fullName: 'David' },
  { id: 'e', fullName: 'Esther' }, // no marks
];

let t = 0;
const mark = (learnerId, subjectCode, score, outOf = 100, topic = 'End Term') => ({
  type: 'assessment', learnerId, date: '2026-11-20', createdAt: new Date(Date.UTC(2026, 10, 20, 8, 0, t++)).toISOString(),
  value: { subjectCode, subject: subjectCode, score, outOf, topic },
});

const events = [
  mark('a', 'MATH', 60), mark('a', 'ENG', 70),   // mean 65
  mark('b', 'MATH', 90), mark('b', 'ENG', 80),   // mean 85
  mark('c', 'MATH', 40), mark('c', 'ENG', 30),   // mean 35
  mark('d', 'MATH', 70), mark('d', 'ENG', 60),   // mean 65 (ties Amina)
];

test('overall results are sorted descending with tie-aware positions', () => {
  const r = buildClassResults({ learners, events });
  assert.deepEqual(r.ranked.map(x => x.fullName), ['Brian', 'Amina', 'David', 'Cynthia']);
  assert.deepEqual(r.ranked.map(x => x.position), [1, 2, 2, 4]);
  assert.equal(r.ranked[0].overallGrade.code, 'EE2');
  assert.equal(r.ranked[3].overallGrade.code, 'AE1');
});

test('learners without marks are listed separately, not ranked', () => {
  const r = buildClassResults({ learners, events });
  assert.deepEqual(r.noMarks.map(x => x.fullName), ['Esther']);
  assert.equal(r.totalLearners, 5);
});

test('level distribution counts KJSEA levels', () => {
  const r = buildClassResults({ learners, events });
  assert.deepEqual(r.levels, { EE: 1, ME: 2, AE: 1, BE: 0 });
});

test('subject view ranks by that subject only', () => {
  const r = buildClassResults({ learners, events });
  const eng = buildSubjectResults(r, 'ENG');
  assert.deepEqual(eng.ranked.map(x => x.fullName), ['Brian', 'Amina', 'David', 'Cynthia']);
  const math = buildSubjectResults(r, 'MATH');
  assert.deepEqual(math.ranked.map(x => x.fullName), ['Brian', 'David', 'Amina', 'Cynthia']);
  assert.equal(math.highest.fullName, 'Brian');
});

test('re-saved marks replace earlier ones instead of being averaged', () => {
  const corrected = [...events, mark('c', 'MATH', 95)]; // correction for same assessment
  const r = buildClassResults({ learners, events: corrected });
  const math = buildSubjectResults(r, 'MATH');
  assert.equal(math.ranked[0].fullName, 'Cynthia');
  assert.equal(math.ranked[0].rawScore, 95);
});

test('marks out of different totals are normalised', () => {
  const ev = [mark('a', 'MATH', 45, 50), mark('b', 'MATH', 80, 100)];
  const r = buildClassResults({ learners: learners.slice(0, 2), events: ev });
  assert.deepEqual(r.ranked.map(x => x.fullName), ['Amina', 'Brian']); // 90% vs 80%
});
