/**
 * Grading Policy — KJSEA 8-Level Performance Scale (KNEC KJSEA Regulations, 2026)
 *
 * This is the ONLY grading system used in Tawi.
 *
 *   90–100 -> EE1 -> 8     41–57 -> ME2 -> 5
 *   75–89  -> EE2 -> 7     31–40 -> AE1 -> 4
 *   58–74  -> ME1 -> 6     21–30 -> AE2 -> 3
 *                          11–20 -> BE1 -> 2
 *                           0–10 -> BE2 -> 1
 *
 * Note: EE1 is HIGHER than EE2 (the digit is the position within the band).
 * Bands are applied with lower-bound thresholds, so fractional percentages
 * fall into the band whose minimum they reach (e.g. 89.6 -> EE2, 90 -> EE1).
 */

export const KJSEA_BANDS = [
  { code: 'EE1', level: 'EE', label: 'Exceeding Expectation',   min: 90, max: 100, points: 8 },
  { code: 'EE2', level: 'EE', label: 'Exceeding Expectation',   min: 75, max: 89,  points: 7 },
  { code: 'ME1', level: 'ME', label: 'Meeting Expectation',     min: 58, max: 74,  points: 6 },
  { code: 'ME2', level: 'ME', label: 'Meeting Expectation',     min: 41, max: 57,  points: 5 },
  { code: 'AE1', level: 'AE', label: 'Approaching Expectation', min: 31, max: 40,  points: 4 },
  { code: 'AE2', level: 'AE', label: 'Approaching Expectation', min: 21, max: 30,  points: 3 },
  { code: 'BE1', level: 'BE', label: 'Below Expectation',       min: 11, max: 20,  points: 2 },
  { code: 'BE2', level: 'BE', label: 'Below Expectation',       min: 0,  max: 10,  points: 1 },
];

export const KJSEA = {
  id: 'kjsea_8_level',
  name: 'KJSEA 8-Level Performance Scale',
  bands: KJSEA_BANDS,
};

// Single grading system registry — KJSEA only.
export const GRADING_SYSTEMS = { KJSEA };

export const DEFAULT_GRADING_SYSTEM = KJSEA;

const NO_GRADE = { code: '—', level: null, label: 'No Grade', points: 0 };

/**
 * Resolves the KJSEA band for a given percentage (0–100).
 */
export function resolveGrade(percentage, system = KJSEA) {
  if (percentage === null || percentage === undefined || percentage === '' || isNaN(percentage)) {
    return NO_GRADE;
  }
  const p = Math.max(0, Math.min(100, Number(percentage)));
  const bands = system?.bands || KJSEA_BANDS;
  for (const band of bands) {
    if (p >= band.min) return band;
  }
  return bands[bands.length - 1];
}
