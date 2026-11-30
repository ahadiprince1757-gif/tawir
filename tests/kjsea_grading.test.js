import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveGrade, GRADING_SYSTEMS, KJSEA_BANDS } from '../react-app/src/features/academic-records/models/gradingPolicies.js';

test('KJSEA is the only grading system', () => {
  assert.deepEqual(Object.keys(GRADING_SYSTEMS), ['KJSEA']);
  assert.equal(KJSEA_BANDS.length, 8);
});

test('KJSEA examples map to correct code and points', () => {
  const cases = [
    [45, 'ME2', 5], [67, 'ME1', 6], [78, 'EE2', 7], [92, 'EE1', 8],
    [36, 'AE1', 4], [24, 'AE2', 3], [15, 'BE1', 2], [7, 'BE2', 1],
  ];
  for (const [pct, code, points] of cases) {
    const g = resolveGrade(pct);
    assert.equal(g.code, code, `${pct}% -> ${code}`);
    assert.equal(g.points, points, `${pct}% -> ${points} pts`);
  }
});

test('KJSEA band boundaries', () => {
  const edges = [
    [100, 'EE1'], [90, 'EE1'], [89, 'EE2'], [75, 'EE2'], [74, 'ME1'], [58, 'ME1'],
    [57, 'ME2'], [41, 'ME2'], [40, 'AE1'], [31, 'AE1'], [30, 'AE2'], [21, 'AE2'],
    [20, 'BE1'], [11, 'BE1'], [10, 'BE2'], [0, 'BE2'],
  ];
  for (const [pct, code] of edges) assert.equal(resolveGrade(pct).code, code, `${pct}%`);
});

test('KJSEA handles empty input', () => {
  assert.equal(resolveGrade(null).code, '—');
  assert.equal(resolveGrade(undefined).points, 0);
});
