import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { formatDate, formatDateTime, nowLocal, todayLocal } from '../../lib/dates.js';
import {
  enumValue,
  optionalDate,
  optionalInt,
  optionalNumber,
  optionalString,
  requiredString,
  toId,
} from '../../lib/validation.js';
import { OpeningStatus } from '../../generated/prisma/enums.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { DEGREE_TYPES } from '../../lib/academics.js';
import { readSkillList, skillListSchema } from '../../lib/skills.js';

export const ALLOWED_DEGREE_TYPES = DEGREE_TYPES;
const STATUSES = Object.values(OpeningStatus) as [OpeningStatus, ...OpeningStatus[]];

export const openingSchema = z.object({
  companyName: requiredString('Company name is required', 100, 'Company name must not exceed 100 characters'),
  jobRole: requiredString('Job role is required', 100, 'Job role must not exceed 100 characters'),
  jobType: optionalString(50, 'Job type must not exceed 50 characters'),
  location: optionalString(100, 'Location must not exceed 100 characters'),
  workMode: optionalString(50, 'Work mode must not exceed 50 characters'),
  packageDetails: optionalString(100, 'Package details must not exceed 100 characters'),
  eligibility: optionalString(500, 'Eligibility must not exceed 500 characters'),
  degree: optionalString(),
  degreeTypes: optionalString(255, 'Degree types cannot exceed 255 characters'),
  eligibleBranches: optionalString(255, 'Eligible branches cannot exceed 255 characters'),
  graduationYearStart: optionalInt('Graduation start year must be a whole number'),
  graduationYearEnd: optionalInt('Graduation end year must be a whole number'),
  yearOfStudy: optionalString(50, 'Year of study must not exceed 50 characters'),
  minCgpa: optionalNumber('Minimum CGPA must be a number'),
  maxBacklogs: optionalInt('Maximum backlogs must be a whole number'),
  deadline: optionalDate('deadline'),
  description: optionalString(2000, 'Description / Mini JD must not exceed 2000 characters'),
  applicationLink: requiredString('Application link is required'),
  status: enumValue(STATUSES, 'Status').nullish(),
  // Structured skill requirements used by the career assistant. Optional; omitted on update = unchanged.
  requiredSkills: skillListSchema('requiredSkills', 30).nullish(),
  preferredSkills: skillListSchema('preferredSkills', 30).nullish(),
});
export type OpeningInput = z.infer<typeof openingSchema>;

const withCreator = { createdBy: { select: { profile: { select: { name: true } } } } } satisfies Prisma.PlacementOpeningInclude;
type OpeningWithCreator = Prisma.PlacementOpeningGetPayload<{ include: typeof withCreator }>;

export function toOpeningDto(o: OpeningWithCreator, trackedIds: Set<bigint>) {
  return {
    id: toId(o.id),
    companyName: o.companyName,
    jobRole: o.jobRole,
    jobType: o.jobType,
    location: o.location,
    workMode: o.workMode,
    packageDetails: o.packageDetails,
    eligibility: o.eligibility,
    degree: o.degree,
    degreeTypes: o.degreeTypes,
    eligibleBranches: o.eligibleBranches,
    graduationYearStart: o.graduationYearStart,
    graduationYearEnd: o.graduationYearEnd,
    yearOfStudy: o.yearOfStudy ?? 'All Years',
    minCgpa: o.minCgpa,
    maxBacklogs: o.maxBacklogs,
    publishedBy: o.createdBy?.profile?.name?.trim() || 'Placement Cell',
    isTracked: trackedIds.has(o.id),
    deadline: formatDate(o.deadline),
    description: o.description,
    requiredSkills: readSkillList(o.requiredSkills),
    preferredSkills: readSkillList(o.preferredSkills),
    applicationLink: o.applicationLink,
    status: o.status,
    createdAt: formatDateTime(o.createdAt),
    updatedAt: formatDateTime(o.updatedAt),
  };
}

/** Open openings whose deadline has not passed (deadline is inclusive). */
export const activeOpeningsWhere = (): Prisma.PlacementOpeningWhereInput => ({
  status: 'OPEN',
  OR: [{ deadline: null }, { deadline: { gte: todayLocal() } }],
});

async function trackedIdsFor(userId: bigint): Promise<Set<bigint>> {
  const rows = await prisma.userTrackedOpening.findMany({ where: { userId }, select: { openingId: true } });
  return new Set(rows.map((r) => r.openingId));
}

export async function listOpenings(includeClosed: boolean, userId: bigint) {
  const [openings, tracked] = await Promise.all([
    prisma.placementOpening.findMany({
      where: includeClosed ? {} : activeOpeningsWhere(),
      include: withCreator,
      orderBy: { createdAt: 'desc' },
    }),
    trackedIdsFor(userId),
  ]);
  return openings.map((o) => toOpeningDto(o, tracked));
}

export async function getOpening(id: bigint, userId: bigint) {
  const opening = await prisma.placementOpening.findUnique({ where: { id }, include: withCreator });
  if (!opening) throw notFound(`Placement opening not found with id: ${id}`);
  return toOpeningDto(opening, await trackedIdsFor(userId));
}

export async function listTrackedOpenings(userId: bigint) {
  const rows = await prisma.userTrackedOpening.findMany({
    where: { userId },
    include: { opening: { include: withCreator } },
    orderBy: { createdAt: 'desc' },
  });
  const tracked = new Set(rows.map((r) => r.openingId));
  return rows.map((r) => toOpeningDto(r.opening, tracked));
}

async function ensureOpeningExists(id: bigint) {
  if (!(await prisma.placementOpening.findUnique({ where: { id }, select: { id: true } }))) {
    throw notFound(`Placement opening not found with id: ${id}`);
  }
}

export async function trackOpening(openingId: bigint, userId: bigint) {
  await ensureOpeningExists(openingId);
  await prisma.userTrackedOpening.upsert({
    where: { userId_openingId: { userId, openingId } },
    update: {},
    create: { userId, openingId, createdAt: nowLocal() },
  });
  return { openingId: toId(openingId), isTracked: true, message: 'Opening tracked successfully' };
}

export async function untrackOpening(openingId: bigint, userId: bigint) {
  await ensureOpeningExists(openingId);
  await prisma.userTrackedOpening.deleteMany({ where: { userId, openingId } });
  return { openingId: toId(openingId), isTracked: false, message: 'Opening untracked successfully' };
}

// ---------------------------------------------------------------- admin

function validateOpening(input: OpeningInput) {
  const degrees = (input.degreeTypes ?? '')
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean);
  if (degrees.length === 0) throw badRequest('At least one degree type must be selected');
  const unknown = degrees.find((d) => !ALLOWED_DEGREE_TYPES.includes(d));
  if (unknown) throw badRequest(`Unknown or invalid degree type: ${unknown}`);

  const { graduationYearStart: start, graduationYearEnd: end } = input;
  if (start != null && (start < 2000 || start > 2100)) {
    throw badRequest('Graduation start year must be a valid year between 2000 and 2100');
  }
  if (end != null && (end < 2000 || end > 2100)) {
    throw badRequest('Graduation end year must be a valid year between 2000 and 2100');
  }
  if (start != null && end != null && start > end) {
    throw badRequest('Graduation start year cannot be greater than end year');
  }
  if (input.minCgpa != null && (input.minCgpa < 0 || input.minCgpa > 10)) {
    throw badRequest('Minimum CGPA must be between 0.0 and 10.0');
  }
  if (input.maxBacklogs != null && input.maxBacklogs < 0) {
    throw badRequest('Maximum backlogs cannot be negative');
  }
  return normalizeApplicationLink(input.applicationLink);
}

/** Rejects script-capable schemes, defaults to https://, requires a host. */
export function normalizeApplicationLink(raw: string): string {
  let link = raw.trim();
  const lower = link.toLowerCase();
  if (['javascript:', 'data:', 'vbscript:'].some((s) => lower.startsWith(s))) {
    throw badRequest('Invalid application link scheme');
  }
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) link = `https://${link}`;
  let host = '';
  try {
    host = new URL(link).hostname;
  } catch {
    throw badRequest('Invalid application link format');
  }
  if (!host) throw badRequest('Application link must contain a valid domain host');
  if (link.length > 1000) throw badRequest('Application link must not exceed 1000 characters');
  return link;
}

/** Human-readable eligibility summary derived from the structured fields when none is given. */
function resolveEligibilityText(input: OpeningInput): string | null {
  if (input.eligibility?.trim()) return input.eligibility;
  const parts: string[] = [];
  const degree = input.degreeTypes?.trim() || input.degree?.trim();
  if (degree) parts.push(degree);
  if (input.eligibleBranches?.trim()) parts.push(input.eligibleBranches);
  const { graduationYearStart: start, graduationYearEnd: end } = input;
  if (input.yearOfStudy?.trim()) {
    parts.push(input.yearOfStudy);
  } else if (start != null && end != null) {
    parts.push(start === end ? String(start) : `${start} to ${end}`);
  } else if (start != null) {
    parts.push(`${start}+`);
  } else if (end != null) {
    parts.push(`up to ${end}`);
  }
  return parts.length ? parts.join(' — ').slice(0, 500) : null;
}

function openingData(input: OpeningInput, applicationLink: string) {
  return {
    companyName: input.companyName,
    jobRole: input.jobRole,
    jobType: input.jobType,
    location: input.location,
    workMode: input.workMode,
    packageDetails: input.packageDetails,
    eligibility: resolveEligibilityText(input),
    // Legacy single-degree column (VARCHAR(50)); the full list lives in degreeTypes.
    degree: (input.degree ?? input.degreeTypes)?.slice(0, 50) ?? null,
    degreeTypes: input.degreeTypes,
    eligibleBranches: input.eligibleBranches,
    graduationYearStart: input.graduationYearStart,
    graduationYearEnd: input.graduationYearEnd,
    minCgpa: input.minCgpa,
    maxBacklogs: input.maxBacklogs,
    deadline: input.deadline,
    description: input.description,
    applicationLink,
    ...(input.requiredSkills != null ? { requiredSkills: input.requiredSkills } : {}),
    ...(input.preferredSkills != null ? { preferredSkills: input.preferredSkills } : {}),
  };
}

export async function createOpening(input: OpeningInput, adminId: bigint) {
  const applicationLink = validateOpening(input);
  const now = nowLocal();
  const opening = await prisma.placementOpening.create({
    data: {
      ...openingData(input, applicationLink),
      yearOfStudy: input.yearOfStudy?.trim() ? input.yearOfStudy : 'All Years',
      status: input.status ?? 'OPEN',
      createdByUserId: adminId,
      createdAt: now,
      updatedAt: now,
    },
    include: withCreator,
  });
  return toOpeningDto(opening, new Set());
}

export async function updateOpening(id: bigint, input: OpeningInput) {
  const applicationLink = validateOpening(input);
  await ensureOpeningExists(id);
  const opening = await prisma.placementOpening.update({
    where: { id },
    data: {
      ...openingData(input, applicationLink),
      ...(input.yearOfStudy != null ? { yearOfStudy: input.yearOfStudy } : {}),
      ...(input.status ? { status: input.status } : {}),
      updatedAt: nowLocal(),
    },
    include: withCreator,
  });
  return toOpeningDto(opening, new Set());
}

export async function closeOpening(id: bigint) {
  await ensureOpeningExists(id);
  const opening = await prisma.placementOpening.update({
    where: { id },
    data: { status: 'CLOSED', updatedAt: nowLocal() },
    include: withCreator,
  });
  return toOpeningDto(opening, new Set());
}

export async function deleteOpening(id: bigint) {
  await ensureOpeningExists(id);
  await prisma.$transaction([
    prisma.userTrackedOpening.deleteMany({ where: { openingId: id } }),
    prisma.placementOpening.delete({ where: { id } }),
  ]);
}
