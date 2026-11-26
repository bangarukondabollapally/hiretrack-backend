import { prisma } from '../../db/prisma.js';
import { notFound } from '../../lib/errors.js';
import { formatDate, formatDateTime, nowLocal, todayLocal } from '../../lib/dates.js';
import { activeOpeningsWhere } from '../openings/openings.service.js';
import { detectIntent, resolveOpeningReferences } from './intent.js';
import { assessOpening, keywords, rankScore } from './matching/assess.js';
import { buildStudentSnapshot, type StudentSnapshot } from './matching/student.js';
import type { GuidanceIntent, GuidancePayload, OpeningAssessment } from './matching/types.js';

/**
 * Builds everything the assistant may use for one turn.
 *
 * Scope rules:
 *  - Personal data (profile, applications, interviews, tracking) is read only for the requesting user.
 *  - Discoverable openings are OPEN and not past their deadline. Closed/expired openings are included
 *    only when the student tracked or applied to them, or they were referenced earlier in this conversation.
 *  - Never included: emails, passwords, avatars, who published an opening, other users' data.
 *  - Free text (resume, descriptions, notes) is truncated and treated as untrusted data.
 */

const MAX_OPENINGS_LOADED = 300;
const MAX_FOCUS = 3;
const MAX_DISCOVERY_CARDS = 5;
const MAX_APPLICATIONS = 25;

export interface BuildContextInput {
  userId: bigint;
  message: string;
  intent?: GuidanceIntent | null;
  openingIds?: number[] | null;
  applicationId: bigint | null;
  previousRefs: number[];
}

export interface AssistantContext {
  intent: GuidanceIntent;
  promptText: string;
  /** Deterministic guidance (verified data only), sent before the AI answers. */
  guidance: GuidancePayload;
  /** Openings the model was told about — the only ids it may reference. */
  allowedIds: Set<number>;
  assessments: OpeningAssessment[];
}

const clip = (text: string | null | undefined, limit: number) => {
  const t = text?.trim();
  if (!t) return null;
  return t.length > limit ? `${t.slice(0, limit)}… [truncated]` : t;
};

const label = (a: OpeningAssessment) => `${a.opening.companyName} — ${a.opening.jobRole}`;

function defaultSuggestions(intent: GuidanceIntent, cards: OpeningAssessment[]): string[] {
  const first = cards[0]?.opening.companyName;
  switch (intent) {
    case 'DISCOVER':
      return cards.length
        ? [`Am I ready for ${first}?`, ...(cards.length > 1 ? ['Compare the first two openings'] : []), `What should I learn for ${first}?`]
        : ['What should I add to my profile?', 'How can I prepare while new openings arrive?'];
    case 'READINESS':
      return cards.length ? [`What should I learn to close the gaps for ${first}?`, 'Which other openings suit my profile?'] : ['Which openings suit my profile?'];
    case 'UPSKILL':
      return cards.length ? [`Suggest a project for ${first}`, `Am I ready for ${first}?`] : ['Which openings suit my profile?'];
    case 'COMPARE':
      return ['Which one should I prioritise?', 'What should I learn for the better fit?'];
    default:
      return ['Which openings suit my profile?', 'What should I improve in my profile?'];
  }
}

function describeStudent(s: StudentSnapshot): string[] {
  const e = s.education;
  const v = (x: string | number | null) => (x == null || x === '' ? '(not provided)' : String(x));
  const lines = ['## Student profile'];
  if (s.name) lines.push(`Name: ${s.name}`);
  lines.push(
    `Target role: ${v(s.targetRole)}`,
    `Years of experience: ${v(s.yearsOfExperience)}`,
    `Degree: ${v(e.degreeType)} | Branch: ${v(e.branch)} | Year of study: ${v(e.yearOfStudy)} | Graduation year: ${v(e.graduationYear)}`,
    `CGPA: ${v(e.cgpa)} | Active backlogs: ${v(e.activeBacklogs)}`,
    `Skills listed: ${s.skills.length ? s.skills.map((k) => k.label).join(', ') : '(none listed)'}`,
  );
  if (s.projects.length) {
    lines.push('Projects:');
    for (const p of s.projects) {
      lines.push(`- ${p.title}${p.techStack.length ? ` [${p.techStack.join(', ')}]` : ''}${p.description ? `: ${clip(p.description, 300)}` : ''}`);
    }
  } else {
    lines.push('Projects: (none listed)');
  }
  lines.push(`Experience summary: ${clip(s.experienceSummary, 1500) ?? '(not provided)'}`);
  const resume = clip(s.resumeText, 6000);
  lines.push(resume ? `Resume text:\n${resume}` : 'Resume text: (not provided)');
  if (s.missing.length) lines.push(`Profile fields not provided (treat as UNKNOWN, not as gaps): ${s.missing.join(', ')}`);
  return lines;
}

function describeAssessment(a: OpeningAssessment): string[] {
  const o = a.opening;
  const lines = [`### Opening #${o.id}: ${label(a)} (${o.availability}${o.tracked ? '; tracked by student' : ''}${o.applicationId ? `; student has Application #${o.applicationId}` : ''})`];
  const facts = [
    o.jobType && `Type: ${o.jobType}`,
    o.location && `Location: ${o.location}`,
    o.workMode && `Work mode: ${o.workMode}`,
    o.packageDetails && `Package/stipend: ${o.packageDetails}`,
    o.deadline && `Deadline: ${o.deadline}`,
  ].filter(Boolean);
  if (facts.length) lines.push(facts.join(' | '));
  lines.push(`Eligibility verdict (verified): ${a.eligibility.verdict}`);
  for (const c of a.eligibility.criteria) {
    lines.push(`- ${c.label}: requires ${c.requirement} | student: ${c.studentValue ?? 'not provided'} | ${c.status}`);
  }
  lines.push(
    a.skillSource === 'NONE'
      ? 'Skills: none listed by the placement cell.'
      : `Skills (verified against the profile; source: ${a.skillSource === 'STRUCTURED' ? 'listed by the placement cell' : 'detected in the description'}):`,
  );
  for (const s of a.skills) lines.push(`- [${s.importance}] ${s.skill}: ${s.status} (${s.evidence})`);
  lines.push(`Readiness (verified): ${a.readiness.level}. ${a.readiness.reasons.join(' ')}`);
  // Opening-specific reminders: general instructions alone were not enough for the model to keep these apart.
  if (a.readiness.level === 'NEEDS_INFO') {
    lines.push('Note: describe this as "needs more profile details" — NOT as "not ready" or "not yet ready".');
  }
  const unknownSkills = a.skills.filter((s) => s.status === 'UNKNOWN').map((s) => s.skill);
  if (unknownSkills.length) {
    lines.push(
      `Note: ${unknownSkills.join(', ')} ${unknownSkills.length === 1 ? 'is' : 'are'} UNKNOWN — do not present ${unknownSkills.length === 1 ? 'it' : 'them'} as skills to learn; ask whether the student already has ${unknownSkills.length === 1 ? 'it' : 'them'} and suggest adding ${unknownSkills.length === 1 ? 'it' : 'them'} to the profile.`,
    );
  }
  const description = clip(o.description, 600);
  if (description) lines.push(`Description: ${description}`);
  return lines;
}

function describeCompact(a: OpeningAssessment): string {
  const o = a.opening;
  const gaps = a.skills.filter((s) => s.status === 'GAP').map((s) => s.skill);
  // Name the exact criteria behind a non-ELIGIBLE verdict so the model cannot guess a reason.
  const unmet = a.eligibility.criteria
    .filter((c) => c.status !== 'MET')
    .map((c) => `${c.label} ${c.status === 'UNKNOWN' ? 'unknown' : `not met: requires ${c.requirement}, student ${c.studentValue}`}`);
  return [
    `- Opening #${o.id}: ${label(a)}`,
    o.jobType,
    o.deadline && `deadline ${o.deadline}`,
    o.availability !== 'OPEN' && o.availability,
    `readiness ${a.readiness.level}`,
    `eligibility ${a.eligibility.verdict}${unmet.length ? ` (${unmet.join('; ')}; all other criteria met)` : ''}`,
    a.counts.required ? `key skills shown ${a.counts.met}/${a.counts.required}` : null,
    gaps.length ? `not shown: ${gaps.slice(0, 5).join(', ')}` : null,
  ]
    .filter(Boolean)
    .join(' | ');
}

/** Prevents untrusted text from closing the data block or faking the guidance block. */
export const neutralizeUntrusted = (text: string) =>
  text.replace(/<\/?\s*hiretrack_data/gi, '[hiretrack-data]').replace(/```\s*hiretrack/gi, '``` hiretrack-quoted');

export async function buildAssistantContext(input: BuildContextInput): Promise<AssistantContext> {
  const { userId, message } = input;
  const today = todayLocal();

  const [profile, applications, trackedRows, upcomingInterviews] = await Promise.all([
    prisma.profile.findUnique({ where: { userId } }),
    prisma.application.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      include: { tags: { include: { tag: true } } },
    }),
    prisma.userTrackedOpening.findMany({ where: { userId }, select: { openingId: true } }),
    prisma.interview.findMany({
      where: { application: { userId }, interviewDate: { gte: nowLocal() }, outcome: 'PENDING' },
      include: { application: { select: { companyName: true, jobRole: true } } },
      orderBy: { interviewDate: 'asc' },
      take: 5,
    }),
  ]);

  const focusedApp = input.applicationId
    ? await prisma.application.findFirst({
        where: { id: input.applicationId, userId },
        include: { interviews: { orderBy: { interviewDate: 'asc' } } },
      })
    : null;
  if (input.applicationId && !focusedApp) throw notFound(`Application not found with id: ${input.applicationId}`);

  const trackedIds = new Set(trackedRows.map((r) => r.openingId));
  const applicationByOpening = new Map<bigint, bigint>();
  for (const a of applications) if (a.placementOpeningId) applicationByOpening.set(a.placementOpeningId, a.id);

  const personalIds = [...trackedIds, ...applicationByOpening.keys()];
  const openings = await prisma.placementOpening.findMany({
    where: { OR: [activeOpeningsWhere(), { id: { in: [...personalIds, ...input.previousRefs.map(BigInt)] } }] },
    orderBy: { createdAt: 'desc' },
    take: MAX_OPENINGS_LOADED,
  });

  const student = buildStudentSnapshot(profile);
  const assessments = openings.map((o) => assessOpening(o, student, { today, trackedIds, applicationByOpening }));
  const byId = new Map(assessments.map((a) => [a.opening.id, a]));

  const intent = detectIntent(message, input.intent);
  const notices: string[] = [];

  // Explicit and textual references, restricted to openings this student may see.
  const refs = resolveOpeningReferences(message, {
    explicitIds: input.openingIds,
    previousRefs: input.previousRefs.filter((id) => byId.has(id)),
    candidates: assessments.map((a) => ({ id: a.opening.id, companyName: a.opening.companyName })),
  });
  let focusIds = refs.filter((id) => byId.has(id));
  for (const id of refs.filter((id) => !byId.has(id))) {
    notices.push(`Opening #${id} is not available to you (it may be closed or removed).`);
  }
  const linkedOpening = focusedApp?.placementOpeningId ? Number(focusedApp.placementOpeningId) : null;
  if (linkedOpening && byId.has(linkedOpening) && !focusIds.includes(linkedOpening)) focusIds.push(linkedOpening);

  // Discovery ranking over openings students can actually apply to.
  const queryTerms = keywords(`${message} ${student.targetRole ?? ''}`);
  const discoverable = assessments
    .filter((a) => a.opening.availability === 'OPEN')
    .map((a, index) => ({ a, index, score: rankScore(a, queryTerms) }))
    .sort((x, y) => y.score - x.score || x.index - y.index)
    .map((x) => x.a);

  const personalActive = discoverable.filter((a) => a.opening.tracked || a.opening.applicationId).map((a) => a.opening.id);
  const previousValid = input.previousRefs.filter((id) => byId.has(id));
  if (focusIds.length === 0 && (intent === 'READINESS' || intent === 'UPSKILL')) {
    focusIds = (personalActive.length ? personalActive : previousValid.length ? previousValid : discoverable.map((a) => a.opening.id)).slice(0, MAX_FOCUS);
  }
  if (intent === 'COMPARE' && focusIds.length < 2) {
    const pool = previousValid.length >= 2 ? previousValid : personalActive.length >= 2 ? personalActive : discoverable.map((a) => a.opening.id);
    for (const id of pool) if (focusIds.length < MAX_FOCUS && !focusIds.includes(id)) focusIds.push(id);
    if (focusIds.length < 2) notices.push('At least two openings are needed for a comparison.');
  }
  focusIds = focusIds.slice(0, MAX_FOCUS);
  const focus = focusIds.map((id) => byId.get(id)!);

  // Cards shown in the UI
  let cards: OpeningAssessment[];
  if (intent === 'DISCOVER') {
    const eligibleFirst = discoverable.filter((a) => a.eligibility.verdict !== 'NOT_ELIGIBLE');
    const pool = eligibleFirst.length >= 3 ? eligibleFirst : discoverable;
    cards = [...focus];
    for (const a of pool) if (cards.length < MAX_DISCOVERY_CARDS && !cards.includes(a)) cards.push(a);
    if (discoverable.length === 0) notices.push('There are no open placement openings in HireTrack right now.');
  } else {
    cards = focus;
  }

  // What the model is told about (and may therefore reference)
  const candidates = discoverable.filter((a) => !focus.includes(a)).slice(0, intent === 'DISCOVER' ? 10 : 5);
  const personal = assessments.filter((a) => (a.opening.tracked || a.opening.applicationId) && !focus.includes(a) && !candidates.includes(a));
  const previous = previousValid.map((id) => byId.get(id)!).filter((a) => !focus.includes(a) && !candidates.includes(a) && !personal.includes(a));
  const listed = [...new Set([...cards, ...focus, ...candidates, ...personal, ...previous])];
  const allowedIds = new Set(listed.map((a) => a.opening.id));

  // ---- Prompt data
  const lines: string[] = [`Today's date: ${formatDate(today)}`, `Detected request type: ${intent}`];
  lines.push('', ...describeStudent(student));

  lines.push('', `## Student's job applications (${applications.length})`);
  if (applications.length === 0) lines.push('(No applications tracked yet.)');
  for (const a of applications.slice(0, MAX_APPLICATIONS)) {
    const parts = [`[Application #${a.id}] ${a.companyName} — ${a.jobRole}`, `status ${a.status}`];
    if (a.appliedDate) parts.push(`applied ${formatDate(a.appliedDate)}`);
    if (a.followUpDate) parts.push(`follow-up ${formatDate(a.followUpDate)}${a.followUpDate <= today ? ' (due)' : ''}`);
    if (a.placementOpeningId) parts.push(`from Opening #${a.placementOpeningId}`);
    if (a.tags.length) parts.push(`tags: ${a.tags.map((t) => t.tag.name).join(', ')}`);
    lines.push(`- ${parts.join(' | ')}`);
  }
  if (upcomingInterviews.length) {
    lines.push('', '## Upcoming interviews');
    for (const i of upcomingInterviews) {
      lines.push(`- ${formatDateTime(i.interviewDate)} | ${i.application.companyName} — ${i.application.jobRole} | round: ${i.round}${i.interviewType ? ` (${i.interviewType})` : ''}`);
    }
  }
  if (focusedApp) {
    lines.push('', `## Application in focus: [Application #${focusedApp.id}] ${focusedApp.companyName} — ${focusedApp.jobRole}`);
    lines.push(`Status: ${focusedApp.status}${focusedApp.followUpDate ? ` | follow-up ${formatDate(focusedApp.followUpDate)}` : ''}`);
    const notes = clip(focusedApp.notes, 2000);
    if (notes) lines.push(`Notes:\n${notes}`);
    const jd = clip(focusedApp.jobDescription, 3000);
    lines.push(jd ? `Job description:\n${jd}` : 'Job description: (not provided)');
    for (const i of focusedApp.interviews) {
      lines.push(`- Interview: ${i.round} | ${formatDateTime(i.interviewDate)} | outcome ${i.outcome}${i.notes?.trim() ? ` | notes: ${clip(i.notes, 500)}` : ''}`);
    }
  }

  if (previousValid.length) {
    lines.push('', '## Openings referenced in your previous answer (in order; use for "the first/second one")');
    previousValid.forEach((id, i) => lines.push(`${i + 1}. Opening #${id}: ${label(byId.get(id)!)}`));
  }

  if (focus.length) {
    lines.push('', '## Openings in focus — verified assessments (do not contradict these statuses)');
    for (const a of focus) lines.push(...describeAssessment(a), '');
  }
  if (intent === 'DISCOVER' && cards.some((a) => !focus.includes(a))) {
    lines.push('', '## Best-matching open openings — verified assessments (shown to the student as cards, in this order)');
    for (const a of cards.filter((c) => !focus.includes(c))) lines.push(...describeAssessment(a), '');
  }
  const compactOthers = [...candidates, ...personal, ...previous].filter((a) => !cards.includes(a));
  if (compactOthers.length) {
    lines.push('', '## Other openings the student can see (summary)');
    for (const a of compactOthers) lines.push(describeCompact(a));
  }
  if (discoverable.length === 0) lines.push('', '(There are no open placement openings right now.)');
  if (notices.length) lines.push('', '## Notices', ...notices.map((n) => `- ${n}`));

  const guidance: GuidancePayload = {
    version: 1,
    intent,
    openings: cards,
    focusIds,
    referencedOpeningIds: (focusIds.length ? focusIds : cards.map((a) => a.opening.id)).slice(0, 10),
    learningPlan: [],
    suggestedQuestions: defaultSuggestions(intent, cards),
    profile: { missing: student.missing },
    notices,
    complete: false,
  };

  return {
    intent,
    promptText: neutralizeUntrusted(lines.join('\n')),
    guidance,
    allowedIds,
    assessments: listed,
  };
}
