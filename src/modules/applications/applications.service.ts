import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { formatDate, nowLocal } from '../../lib/dates.js';
import { enumValue, optionalDate, optionalString, requiredString, toId } from '../../lib/validation.js';
import { ApplicationStatus } from '../../generated/prisma/enums.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { toInterviewDto } from '../interviews/interviews.service.js';

const STATUSES = Object.values(ApplicationStatus) as [ApplicationStatus, ...ApplicationStatus[]];

export const applicationSchema = z.object({
  companyName: requiredString('Company name is required', 100, 'Company name must not exceed 100 characters'),
  jobRole: requiredString('Job role is required', 100, 'Job role must not exceed 100 characters'),
  status: enumValue(STATUSES, 'Status', 'Status is required'),
  jobType: optionalString(50, 'Job type must not exceed 50 characters'),
  jobUrl: optionalString(500, 'Job URL must not exceed 500 characters'),
  notes: optionalString(),
  appliedDate: optionalDate('appliedDate'),
  followUpDate: optionalDate('followUpDate'),
  jobDescription: optionalString(),
  placementOpeningId: z.preprocess(
    (v) => (v === '' ? null : v),
    z.coerce.number().int().positive('placementOpeningId must be a positive id').nullish(),
  ),
});
export type ApplicationInput = z.infer<typeof applicationSchema>;

const detailInclude = {
  tags: { include: { tag: true } },
  interviews: { orderBy: { id: 'asc' } },
} satisfies Prisma.ApplicationInclude;

type ApplicationWithDetails = Prisma.ApplicationGetPayload<{ include: typeof detailInclude }>;

export function toApplicationDto(app: ApplicationWithDetails) {
  return {
    id: toId(app.id),
    userId: toId(app.userId),
    companyName: app.companyName,
    jobRole: app.jobRole,
    status: app.status,
    jobType: app.jobType,
    jobUrl: app.jobUrl,
    notes: app.notes,
    jobDescription: app.jobDescription,
    appliedDate: formatDate(app.appliedDate),
    followUpDate: formatDate(app.followUpDate),
    placementOpeningId: toId(app.placementOpeningId),
    tags: app.tags.map(({ tag }) => ({ id: toId(tag.id), name: tag.name })),
    interviews: app.interviews.map((i) => toInterviewDto(i, app)),
  };
}

/**
 * Loads an application and enforces ownership: 404 when it does not exist,
 * 403 when it belongs to another user (same semantics as before).
 */
export async function getOwnedApplication(id: bigint, userId: bigint, action: string) {
  const app = await prisma.application.findUnique({ where: { id } });
  if (!app) throw notFound(`Application not found with id: ${id}`);
  if (app.userId !== userId) throw forbidden(`You do not have permission to ${action}`);
  return app;
}

export async function listApplications(userId: bigint) {
  const apps = await prisma.application.findMany({
    where: { userId },
    orderBy: [{ appliedDate: 'desc' }, { id: 'desc' }],
    include: { tags: { include: { tag: true } } },
  });
  return apps.map((app) => ({
    id: toId(app.id),
    companyName: app.companyName,
    jobRole: app.jobRole,
    status: app.status,
    appliedDate: formatDate(app.appliedDate),
    followUpDate: formatDate(app.followUpDate),
    placementOpeningId: toId(app.placementOpeningId),
    tags: app.tags.map(({ tag }) => tag.name).sort(),
  }));
}

/**
 * A linked HireTrack opening must exist, and a student can have only one
 * application per opening (manual/external applications are not linked and
 * are never treated as duplicates).
 */
async function assertOpeningLinkAllowed(openingId: bigint, userId: bigint, exceptApplicationId?: bigint) {
  const opening = await prisma.placementOpening.findUnique({ where: { id: openingId }, select: { id: true } });
  if (!opening) throw notFound(`Placement opening not found with id: ${openingId}`);
  const existing = await prisma.application.findFirst({
    where: { userId, placementOpeningId: openingId, ...(exceptApplicationId ? { id: { not: exceptApplicationId } } : {}) },
    select: { id: true, companyName: true, jobRole: true },
  });
  if (existing) {
    throw conflict(`You already have an application for this opening (${existing.companyName} — ${existing.jobRole}, Application #${existing.id})`);
  }
}

export async function getApplication(id: bigint, userId: bigint) {
  await getOwnedApplication(id, userId, 'view this application');
  const app = await prisma.application.findUniqueOrThrow({ where: { id }, include: detailInclude });
  return toApplicationDto(app);
}

export async function createApplication(input: ApplicationInput, userId: bigint) {
  if (input.placementOpeningId != null) await assertOpeningLinkAllowed(BigInt(input.placementOpeningId), userId);
  const now = nowLocal();
  const app = await prisma.application.create({
    data: {
      companyName: input.companyName,
      jobRole: input.jobRole,
      status: input.status,
      jobType: input.jobType,
      jobUrl: input.jobUrl,
      notes: input.notes,
      appliedDate: input.appliedDate,
      followUpDate: input.followUpDate,
      jobDescription: input.jobDescription,
      placementOpeningId: input.placementOpeningId != null ? BigInt(input.placementOpeningId) : null,
      userId,
      createdAt: now,
      updatedAt: now,
    },
    include: detailInclude,
  });
  return toApplicationDto(app);
}

export async function updateApplication(id: bigint, input: ApplicationInput, userId: bigint) {
  const current = await getOwnedApplication(id, userId, 'update this application');
  if (input.placementOpeningId != null && BigInt(input.placementOpeningId) !== current.placementOpeningId) {
    await assertOpeningLinkAllowed(BigInt(input.placementOpeningId), userId, id);
  }
  const app = await prisma.application.update({
    where: { id },
    data: {
      companyName: input.companyName,
      jobRole: input.jobRole,
      status: input.status,
      jobType: input.jobType,
      jobUrl: input.jobUrl,
      notes: input.notes,
      appliedDate: input.appliedDate,
      followUpDate: input.followUpDate,
      // These two are only overwritten when provided (unchanged behaviour)
      ...(input.jobDescription != null ? { jobDescription: input.jobDescription } : {}),
      ...(input.placementOpeningId != null ? { placementOpeningId: BigInt(input.placementOpeningId) } : {}),
      updatedAt: nowLocal(),
    },
    include: detailInclude,
  });
  return toApplicationDto(app);
}

export async function deleteApplication(id: bigint, userId: bigint) {
  await getOwnedApplication(id, userId, 'delete this application');
  await prisma.$transaction([
    prisma.interview.deleteMany({ where: { applicationId: id } }),
    prisma.applicationTag.deleteMany({ where: { applicationId: id } }),
    prisma.application.delete({ where: { id } }),
  ]);
}
