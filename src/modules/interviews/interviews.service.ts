import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { notFound } from '../../lib/errors.js';
import { formatDateTime, nowLocal } from '../../lib/dates.js';
import { enumValue, optionalString, requiredDateTime, requiredString, toId } from '../../lib/validation.js';
import { InterviewOutcome } from '../../generated/prisma/enums.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { getOwnedApplication } from '../applications/applications.service.js';

export const OUTCOMES = Object.values(InterviewOutcome) as [InterviewOutcome, ...InterviewOutcome[]];

export const interviewSchema = z.object({
  round: requiredString('Round is required', 100, 'Round must not exceed 100 characters'),
  interviewDate: requiredDateTime('Interview date is required', 'interviewDate'),
  interviewType: optionalString(50, 'Interview type must not exceed 50 characters'),
  outcome: enumValue(OUTCOMES, 'Outcome').nullish(),
  notes: optionalString(),
});
export type InterviewInput = z.infer<typeof interviewSchema>;

type InterviewRow = Prisma.InterviewGetPayload<object>;

export function toInterviewDto(interview: InterviewRow, app: { id: bigint; companyName: string; jobRole: string }) {
  return {
    id: toId(interview.id),
    applicationId: toId(app.id),
    companyName: app.companyName,
    jobRole: app.jobRole,
    round: interview.round,
    interviewDate: formatDateTime(interview.interviewDate),
    interviewType: interview.interviewType,
    outcome: interview.outcome,
    notes: interview.notes,
  };
}

const ACCESS = 'access interviews for this application';

async function getInterviewInApplication(interviewId: bigint, applicationId: bigint) {
  const interview = await prisma.interview.findFirst({ where: { id: interviewId, applicationId } });
  if (!interview) {
    throw notFound(`Interview not found with id: ${interviewId} for application: ${applicationId}`);
  }
  return interview;
}

export async function createInterview(applicationId: bigint, input: InterviewInput, userId: bigint) {
  const app = await getOwnedApplication(applicationId, userId, ACCESS);
  const interview = await prisma.interview.create({
    data: {
      round: input.round,
      interviewDate: input.interviewDate,
      interviewType: input.interviewType,
      outcome: input.outcome ?? 'PENDING',
      notes: input.notes,
      applicationId,
      createdAt: nowLocal(),
    },
  });
  return toInterviewDto(interview, app);
}

export async function listApplicationInterviews(applicationId: bigint, userId: bigint) {
  const app = await getOwnedApplication(applicationId, userId, ACCESS);
  const interviews = await prisma.interview.findMany({ where: { applicationId }, orderBy: { interviewDate: 'asc' } });
  return interviews.map((i) => toInterviewDto(i, app));
}

export async function updateInterview(applicationId: bigint, interviewId: bigint, input: InterviewInput, userId: bigint) {
  const app = await getOwnedApplication(applicationId, userId, ACCESS);
  await getInterviewInApplication(interviewId, applicationId);
  const interview = await prisma.interview.update({
    where: { id: interviewId },
    data: {
      round: input.round,
      interviewDate: input.interviewDate,
      interviewType: input.interviewType,
      ...(input.outcome ? { outcome: input.outcome } : {}),
      notes: input.notes,
    },
  });
  return toInterviewDto(interview, app);
}

export async function deleteInterview(applicationId: bigint, interviewId: bigint, userId: bigint) {
  await getOwnedApplication(applicationId, userId, ACCESS);
  await getInterviewInApplication(interviewId, applicationId);
  await prisma.interview.delete({ where: { id: interviewId } });
}

export const interviewQuerySchema = z.object({
  scope: z
    .string()
    .optional()
    .transform((v) => (v?.trim() ? v.trim().toLowerCase() : 'all')),
  applicationId: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().positive().optional()),
  outcome: z.preprocess((v) => (v === '' ? undefined : v), enumValue(OUTCOMES, 'Outcome').optional()),
});

/** All interviews across the user's applications; scope = all | upcoming | past. */
export async function listUserInterviews(query: z.infer<typeof interviewQuerySchema>, userId: bigint) {
  const now = nowLocal();
  const where: Prisma.InterviewWhereInput = {
    application: { userId },
    ...(query.applicationId ? { applicationId: BigInt(query.applicationId) } : {}),
    ...(query.outcome ? { outcome: query.outcome } : {}),
    ...(query.scope === 'upcoming' ? { interviewDate: { gte: now } } : {}),
    ...(query.scope === 'past' ? { interviewDate: { lt: now } } : {}),
  };
  const interviews = await prisma.interview.findMany({
    where,
    include: { application: { select: { id: true, companyName: true, jobRole: true } } },
    orderBy: { interviewDate: query.scope === 'past' ? 'desc' : 'asc' },
  });
  return interviews.map((i) => toInterviewDto(i, i.application));
}
