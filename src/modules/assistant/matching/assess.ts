import type { PlacementOpening } from '../../../generated/prisma/client.js';
import { formatDate } from '../../../lib/dates.js';
import { branchKey, parseStudyYearRange, studyYearIndex } from '../../../lib/academics.js';
import { readSkillList } from '../../../lib/skills.js';
import { findSkillMentions, normalizeSkill, textMentionsSkill, type NormalizedSkill } from './skillCatalog.js';
import type { StudentSnapshot } from './student.js';
import type {
  Availability,
  EligibilityCriterion,
  EligibilityVerdict,
  OpeningAssessment,
  ReadinessLevel,
  SkillAssessment,
  SkillImportance,
} from './types.js';

/**
 * Deterministic matching. Nothing here guesses: a requirement the profile cannot
 * answer is UNKNOWN, never a failure. The AI explains these results; it does not
 * recompute or override them.
 */

const splitList = (value: string | null | undefined) =>
  (value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

function criterion(
  key: EligibilityCriterion['key'],
  label: string,
  requirement: string,
  studentValue: string | null,
  meets: () => boolean,
): EligibilityCriterion {
  return { key, label, requirement, studentValue, status: studentValue == null ? 'UNKNOWN' : meets() ? 'MET' : 'NOT_MET' };
}

export function evaluateEligibility(opening: PlacementOpening, student: StudentSnapshot) {
  const e = student.education;
  const criteria: EligibilityCriterion[] = [];

  const degrees = splitList(opening.degreeTypes || opening.degree);
  if (degrees.length) {
    criteria.push(
      criterion('degree', 'Degree', degrees.join(', '), e.degreeType, () =>
        degrees.some((d) => d.toLowerCase() === e.degreeType!.toLowerCase()),
      ),
    );
  }

  const branches = splitList(opening.eligibleBranches);
  if (branches.length && !branches.some((b) => b.toUpperCase() === 'ALL')) {
    criteria.push(
      criterion('branch', 'Branch', branches.join(', '), e.branch, () => branches.some((b) => branchKey(b) === branchKey(e.branch!))),
    );
  }

  const yearRange = parseStudyYearRange(opening.yearOfStudy);
  if (yearRange) {
    criteria.push(
      criterion('yearOfStudy', 'Year of study', opening.yearOfStudy!, e.yearOfStudy, () => {
        const idx = studyYearIndex(e.yearOfStudy);
        return idx != null && idx >= yearRange.from && idx <= yearRange.to;
      }),
    );
  }

  const { graduationYearStart: gStart, graduationYearEnd: gEnd } = opening;
  if (gStart != null || gEnd != null) {
    const requirement = gStart != null && gEnd != null ? (gStart === gEnd ? `${gStart}` : `${gStart}–${gEnd}`) : gStart != null ? `${gStart} or later` : `${gEnd} or earlier`;
    criteria.push(
      criterion('graduationYear', 'Graduation year', requirement, e.graduationYear != null ? String(e.graduationYear) : null, () => {
        const y = e.graduationYear!;
        return (gStart == null || y >= gStart) && (gEnd == null || y <= gEnd);
      }),
    );
  }

  if (opening.minCgpa != null) {
    criteria.push(
      criterion('cgpa', 'CGPA', `at least ${opening.minCgpa}`, e.cgpa != null ? String(e.cgpa) : null, () => e.cgpa! >= opening.minCgpa!),
    );
  }

  if (opening.maxBacklogs != null) {
    criteria.push(
      criterion(
        'backlogs',
        'Active backlogs',
        opening.maxBacklogs === 0 ? 'none allowed' : `at most ${opening.maxBacklogs}`,
        e.activeBacklogs != null ? String(e.activeBacklogs) : null,
        () => e.activeBacklogs! <= opening.maxBacklogs!,
      ),
    );
  }

  const verdict: EligibilityVerdict = criteria.some((c) => c.status === 'NOT_MET')
    ? 'NOT_ELIGIBLE'
    : criteria.some((c) => c.status === 'UNKNOWN')
      ? 'UNCONFIRMED'
      : 'ELIGIBLE';
  return { verdict, criteria };
}

function assessSkill(skill: NormalizedSkill, importance: SkillImportance, student: StudentSnapshot): SkillAssessment {
  const base = { skill: skill.label, importance };
  if (student.skills.some((s) => s.key === skill.key)) {
    return { ...base, status: 'MET', evidence: 'Listed in your skills' };
  }
  const project = student.projects.find((p) => p.techStack.some((t) => normalizeSkill(t).key === skill.key));
  if (project) return { ...base, status: 'MET', evidence: `Used in your project "${project.title}"` };

  const mentionedIn = [
    textMentionsSkill(student.resumeText, skill) && 'resume',
    textMentionsSkill(student.experienceSummary, skill) && 'experience summary',
    student.projects.some((p) => textMentionsSkill(`${p.title} ${p.description}`, skill)) && 'project descriptions',
  ].filter(Boolean);
  if (mentionedIn.length) {
    return { ...base, status: 'PARTIAL', evidence: `Mentioned in your ${mentionedIn.join(' and ')}, but not listed as a skill or shown in a project` };
  }
  if (!student.hasSkillEvidence) {
    return { ...base, status: 'UNKNOWN', evidence: 'Your profile has no skills, projects or resume yet' };
  }
  return { ...base, status: 'GAP', evidence: 'Not shown in your skills, projects or resume' };
}

export function availabilityOf(opening: PlacementOpening, today: Date): Availability {
  if (opening.status === 'CLOSED') return 'CLOSED';
  if (opening.deadline && opening.deadline < today) return 'EXPIRED';
  return 'OPEN';
}

function readinessFrom(
  verdict: EligibilityVerdict,
  assessed: SkillAssessment[],
  student: StudentSnapshot,
): { level: ReadinessLevel; reasons: string[] } {
  const reasons: string[] = [];
  if (verdict === 'NOT_ELIGIBLE') {
    reasons.push('You do not meet at least one mandatory eligibility criterion.');
    return { level: 'NOT_ELIGIBLE', reasons };
  }
  if (verdict === 'UNCONFIRMED') reasons.push('Some eligibility criteria cannot be checked until you add the missing details to your profile.');

  if (assessed.length === 0) {
    reasons.push('This opening does not list required skills, so readiness is based on eligibility only.');
    return { level: verdict === 'ELIGIBLE' ? 'READY' : 'NEEDS_INFO', reasons };
  }
  if (!student.hasSkillEvidence || assessed.every((s) => s.status === 'UNKNOWN')) {
    reasons.push('Add your skills, projects or resume so your skills can be compared with this opening.');
    return { level: 'NEEDS_INFO', reasons };
  }

  const gaps = assessed.filter((s) => s.status === 'GAP').length;
  const partial = assessed.filter((s) => s.status === 'PARTIAL').length;
  const met = assessed.filter((s) => s.status === 'MET').length;
  reasons.push(`${met} of ${assessed.length} key skills shown in your profile${partial ? `, ${partial} only mentioned` : ''}${gaps ? `, ${gaps} not shown` : ''}.`);

  const tolerance = Math.max(1, Math.floor(assessed.length / 4));
  if (gaps === 0 && partial === 0) return { level: 'READY', reasons };
  if (gaps <= tolerance) return { level: 'NEARLY_READY', reasons };
  return { level: 'NOT_YET', reasons };
}

export function assessOpening(
  opening: PlacementOpening,
  student: StudentSnapshot,
  ctx: { today: Date; trackedIds: Set<bigint>; applicationByOpening: Map<bigint, bigint> },
): OpeningAssessment {
  const eligibility = evaluateEligibility(opening, student);

  const required = readSkillList(opening.requiredSkills).map(normalizeSkill);
  const requiredKeys = new Set(required.map((s) => s.key));
  const preferred = readSkillList(opening.preferredSkills)
    .map(normalizeSkill)
    .filter((s) => !requiredKeys.has(s.key));

  let skillSource: OpeningAssessment['skillSource'] = 'STRUCTURED';
  let skills: SkillAssessment[];
  if (required.length || preferred.length) {
    skills = [...required.map((s) => assessSkill(s, 'REQUIRED', student)), ...preferred.map((s) => assessSkill(s, 'PREFERRED', student))];
  } else {
    // Legacy openings without structured skills: use known skills named in the description,
    // clearly labelled as "described" rather than mandatory/preferred.
    const described = findSkillMentions(`${opening.jobRole}. ${opening.description ?? ''}`).slice(0, 12);
    skillSource = described.length ? 'DESCRIPTION' : 'NONE';
    skills = described.map((s) => assessSkill(s, 'DESCRIBED', student));
  }

  // Readiness is judged on the key skills: required ones, or (legacy openings) the described ones.
  // Preferred skills inform the advice but never decide readiness on their own.
  const assessed = required.length
    ? skills.filter((s) => s.importance === 'REQUIRED')
    : skillSource === 'DESCRIPTION'
      ? skills
      : [];
  const readiness = readinessFrom(eligibility.verdict, assessed, student);

  return {
    opening: {
      id: Number(opening.id),
      companyName: opening.companyName,
      jobRole: opening.jobRole,
      jobType: opening.jobType,
      location: opening.location,
      workMode: opening.workMode,
      packageDetails: opening.packageDetails,
      deadline: formatDate(opening.deadline),
      availability: availabilityOf(opening, ctx.today),
      tracked: ctx.trackedIds.has(opening.id),
      applicationId: ctx.applicationByOpening.has(opening.id) ? Number(ctx.applicationByOpening.get(opening.id)) : null,
      applicationLink: opening.applicationLink,
      description: opening.description ? opening.description.slice(0, 600) : null,
    },
    eligibility,
    skills,
    skillSource,
    readiness,
    counts: {
      required: assessed.length,
      met: assessed.filter((s) => s.status === 'MET').length,
      partial: assessed.filter((s) => s.status === 'PARTIAL').length,
      gaps: assessed.filter((s) => s.status === 'GAP').length,
      unknown: assessed.filter((s) => s.status === 'UNKNOWN').length,
    },
  };
}

const STOP_WORDS = new Set(
  'a an and are as at be by can do for from have how i in is it me my of on or should the to what which with you your about any there this that openings opening jobs job role roles suit suitable available currently find show me'.split(
    ' ',
  ),
);
export const keywords = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9+#.]+/)
      .filter((w) => w.length > 1 && !STOP_WORDS.has(w)),
  );

/**
 * Ranking for discovery (internal only; never shown as a score): relevance of the
 * question/target role, verified skill matches, and eligibility.
 */
export function rankScore(a: OpeningAssessment, queryTerms: Set<string>): number {
  const o = a.opening;
  const haystack = keywords([o.companyName, o.jobRole, o.jobType, o.location, o.workMode, o.description, ...a.skills.map((s) => s.skill)].filter(Boolean).join(' '));
  let relevance = 0;
  for (const t of queryTerms) if (haystack.has(t)) relevance += 1;
  const eligibilityBoost = a.eligibility.verdict === 'ELIGIBLE' ? 2 : a.eligibility.verdict === 'NOT_ELIGIBLE' ? -10 : 0;
  return relevance * 3 + a.counts.met * 2 + a.counts.partial + eligibilityBoost;
}
