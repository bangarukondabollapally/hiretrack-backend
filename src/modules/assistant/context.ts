import { prisma } from '../../db/prisma.js';
import { notFound } from '../../lib/errors.js';
import { formatDate, formatDateTime, nowLocal, todayLocal } from '../../lib/dates.js';
import { activeOpeningsWhere } from '../openings/openings.service.js';

/**
 * Builds the HireTrack data the assistant may use for one request.
 *
 * Scope rules:
 *  - Personal data (profile, applications, interviews, tracked openings) is read
 *    only for the requesting user.
 *  - Placement openings included are those every student can already browse
 *    (OPEN and not past deadline), plus openings the user tracked or applied to.
 *  - No emails, passwords, avatars, or other users' data are ever included.
 *  - Long free-text fields are truncated to bound prompt size.
 */

const MAX_OPENINGS = 25;
const MAX_APPLICATIONS = 40;
const RESUME_LIMIT = 8_000;
const JD_LIMIT = 4_000;
const OPENING_DESCRIPTION_LIMIT = 600;

const clip = (text: string | null | undefined, limit: number) => {
  const t = text?.trim();
  if (!t) return null;
  return t.length > limit ? `${t.slice(0, limit)}… [truncated]` : t;
};

const STOP_WORDS = new Set(
  'a an and are as at be by can do for from have how i in is it me my of on or should the to what which with you your about any there this that'.split(' '),
);
const keywords = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9+#.]+/)
      .filter((w) => w.length > 1 && !STOP_WORDS.has(w)),
  );

export interface OpeningContext {
  id: number;
  companyName: string;
  jobRole: string;
  status: string;
  tracked: boolean;
  appliedApplicationId: number | null;
  details: string;
}

export interface AssistantContext {
  text: string;
  openingCount: number;
}

export async function buildAssistantContext(
  userId: bigint,
  message: string,
  applicationId: bigint | null,
): Promise<AssistantContext> {
  const today = todayLocal();

  const [profile, applications, trackedRows, upcomingInterviews] = await Promise.all([
    prisma.profile.findUnique({ where: { userId } }),
    prisma.application.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: MAX_APPLICATIONS,
      include: { tags: { include: { tag: true } } },
    }),
    prisma.userTrackedOpening.findMany({ where: { userId }, select: { openingId: true } }),
    prisma.interview.findMany({
      where: { application: { userId }, interviewDate: { gte: nowLocal() }, outcome: 'PENDING' },
      include: { application: { select: { id: true, companyName: true, jobRole: true } } },
      orderBy: { interviewDate: 'asc' },
      take: 5,
    }),
  ]);

  // Focused application (ownership enforced: not found for other users' ids)
  const focused = applicationId
    ? await prisma.application.findFirst({
        where: { id: applicationId, userId },
        include: { interviews: { orderBy: { interviewDate: 'asc' } } },
      })
    : null;
  if (applicationId && !focused) throw notFound(`Application not found with id: ${applicationId}`);

  // Openings: active ones + any the user tracked or applied to
  const trackedIds = new Set(trackedRows.map((r) => r.openingId));
  const appliedByOpening = new Map<bigint, bigint>();
  for (const app of applications) if (app.placementOpeningId) appliedByOpening.set(app.placementOpeningId, app.id);
  if (focused?.placementOpeningId) appliedByOpening.set(focused.placementOpeningId, focused.id);

  const openings = await prisma.placementOpening.findMany({
    where: { OR: [activeOpeningsWhere(), { id: { in: [...trackedIds, ...appliedByOpening.keys()] } }] },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });

  // Rank by relevance to the question and the student's target role; always keep tracked/applied/focused ones.
  const terms = keywords(`${message} ${profile?.targetRole ?? ''}`);
  const scored = openings.map((o) => {
    const haystack = keywords(
      [o.companyName, o.jobRole, o.jobType, o.location, o.workMode, o.description, o.eligibility].filter(Boolean).join(' '),
    );
    let score = 0;
    for (const t of terms) if (haystack.has(t)) score += 1;
    if (trackedIds.has(o.id) || appliedByOpening.has(o.id)) score += 100;
    if (focused?.placementOpeningId === o.id) score += 1000;
    return { o, score };
  });
  scored.sort((a, b) => b.score - a.score || b.o.createdAt.getTime() - a.o.createdAt.getTime());
  const selected = scored.slice(0, MAX_OPENINGS).map((s) => s.o);

  const lines: string[] = [];
  lines.push(`Today's date: ${formatDate(today)}`);

  // Student profile
  lines.push('', '## Student profile');
  if (!profile) {
    lines.push('(No profile saved yet.)');
  } else {
    if (profile.name?.trim()) lines.push(`Name: ${profile.name.trim()}`);
    lines.push(`Target role: ${profile.targetRole?.trim() || '(not provided)'}`);
    lines.push(`Years of experience: ${profile.yearsOfExperience ?? '(not provided)'}`);
    lines.push(`Experience summary: ${clip(profile.experienceSummary, 3_000) ?? '(not provided)'}`);
    const resume = clip(profile.resumeText, RESUME_LIMIT);
    lines.push(resume ? `Resume text:\n${resume}` : 'Resume text: (not provided)');
  }

  // Applications
  lines.push('', `## Student's tracked job applications (${applications.length}${applications.length === MAX_APPLICATIONS ? '+, most recent shown' : ''})`);
  if (applications.length === 0) lines.push('(No applications tracked yet.)');
  for (const a of applications) {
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

  // Focused application detail
  if (focused) {
    lines.push('', `## Application in focus: [Application #${focused.id}] ${focused.companyName} — ${focused.jobRole}`);
    lines.push(`Status: ${focused.status}`);
    if (focused.jobType) lines.push(`Job type: ${focused.jobType}`);
    if (focused.appliedDate) lines.push(`Applied: ${formatDate(focused.appliedDate)}`);
    if (focused.followUpDate) lines.push(`Follow-up: ${formatDate(focused.followUpDate)}`);
    const notes = clip(focused.notes, 3_000);
    if (notes) lines.push(`Notes:\n${notes}`);
    const jd = clip(focused.jobDescription, JD_LIMIT);
    lines.push(jd ? `Job description:\n${jd}` : 'Job description: (not provided)');
    if (focused.interviews.length) {
      lines.push('Interview rounds:');
      for (const i of focused.interviews) {
        lines.push(`- ${i.round} | ${formatDateTime(i.interviewDate)} | outcome ${i.outcome}${i.notes?.trim() ? ` | notes: ${clip(i.notes, 1_000)}` : ''}`);
      }
    }
  }

  // Openings
  lines.push(
    '',
    `## Placement openings in HireTrack (${selected.length} shown of ${openings.length}; ranked by relevance to this question)`,
  );
  if (selected.length === 0) lines.push('(There are no open placement openings right now.)');
  for (const o of selected) {
    const flags = [
      o.status === 'CLOSED' || (o.deadline && o.deadline < today) ? 'CLOSED/EXPIRED' : 'OPEN',
      trackedIds.has(o.id) ? 'tracked by student' : null,
      appliedByOpening.has(o.id) ? `student has Application #${appliedByOpening.get(o.id)}` : null,
    ].filter(Boolean);
    lines.push(`### [Opening #${o.id}] ${o.companyName} — ${o.jobRole} (${flags.join('; ')})`);
    const facts = [
      o.jobType && `Type: ${o.jobType}`,
      o.location && `Location: ${o.location}`,
      o.workMode && `Work mode: ${o.workMode}`,
      o.packageDetails && `Package/stipend: ${o.packageDetails}`,
      o.deadline && `Deadline: ${formatDate(o.deadline)}`,
    ].filter(Boolean);
    if (facts.length) lines.push(facts.join(' | '));
    const eligibility = [
      o.degreeTypes && `Degrees: ${o.degreeTypes}`,
      o.eligibleBranches && `Branches: ${o.eligibleBranches}`,
      (o.graduationYearStart || o.graduationYearEnd) &&
        `Graduation year: ${o.graduationYearStart ?? '…'}–${o.graduationYearEnd ?? '…'}`,
      o.yearOfStudy && o.yearOfStudy !== 'All Years' && `Year of study: ${o.yearOfStudy}`,
      o.minCgpa != null && `Min CGPA: ${o.minCgpa}`,
      o.maxBacklogs != null && `Max backlogs: ${o.maxBacklogs}`,
    ].filter(Boolean);
    if (eligibility.length) lines.push(`Eligibility (mandatory): ${eligibility.join(' | ')}`);
    else if (o.eligibility) lines.push(`Eligibility: ${o.eligibility}`);
    const description = clip(o.description, OPENING_DESCRIPTION_LIMIT);
    if (description) lines.push(`Description: ${description}`);
  }

  return { text: lines.join('\n'), openingCount: openings.length };
}
