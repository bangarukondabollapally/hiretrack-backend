/**
 * Academic vocabulary shared by openings (eligibility) and student profiles.
 * Values mirror the frontend constants (frontend/src/lib/constants.js).
 */

export const DEGREE_TYPES = ['B.Tech / B.E.', 'M.Tech / M.E.', 'BCA', 'MCA', 'B.Sc', 'M.Sc', 'BBA', 'MBA'];

/** Current year of study for students; "Graduated" for alumni. */
export const STUDY_YEARS = ['1st Year', '2nd Year', '3rd Year', '4th Year', '5th Year', 'Graduated'];

const LEGACY_BRANCHES: Record<string, string> = {
  'computer science & engineering (cse)': 'CSE',
  'computer science & engineering': 'CSE',
  'computer science': 'CSE',
  'data science': 'CSE',
  'software engineering': 'CSE',
  'information technology (it)': 'IT',
  'information technology': 'IT',
  'artificial intelligence & machine learning (ai&ml)': 'AI & ML',
  'artificial intelligence & machine learning': 'AI & ML',
  'ai/ml': 'AI & ML',
  'ai&ml': 'AI & ML',
  'electronics & communication engineering (ece)': 'ECE',
  'electronics & communication engineering': 'ECE',
  'electrical & electronics engineering (eee)': 'EEE',
  'electrical & electronics engineering': 'EEE',
  'mechanical engineering': 'ME',
  mechanical: 'ME',
  'civil engineering': 'CE',
  civil: 'CE',
  'chemical engineering': 'CHE',
  chemical: 'CHE',
  biotechnology: 'Biotech',
  bt: 'Biotech',
};

/** Canonical branch key for comparisons ("Computer Science" and "cse" both → "cse"). */
export function branchKey(branch: string): string {
  const trimmed = branch.trim();
  return (LEGACY_BRANCHES[trimmed.toLowerCase()] ?? trimmed).toLowerCase().replace(/\s+/g, ' ');
}

/** Parses "2nd Year", "2nd Year - 4th Year", "All Years" into a 1-based index range; null = unrestricted. */
export function parseStudyYearRange(value: string | null | undefined): { from: number; to: number } | null {
  const text = value?.trim();
  if (!text || /^all years$/i.test(text)) return null;
  const years = [...text.matchAll(/([1-5])(?:st|nd|rd|th)\s*year/gi)].map((m) => Number(m[1]));
  if (years.length === 0) return null;
  const from = Math.min(...years);
  const to = Math.max(...years);
  return from === 1 && to === 4 ? null : { from, to };
}

/** 1..5 for current students, 6 for graduates, null when unknown. */
export function studyYearIndex(value: string | null | undefined): number | null {
  if (!value) return null;
  if (/^graduated$/i.test(value.trim())) return 6;
  const m = /^([1-5])(?:st|nd|rd|th)\s*year$/i.exec(value.trim());
  return m ? Number(m[1]) : null;
}
