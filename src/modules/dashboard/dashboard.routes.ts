import { Router } from 'express';
import { prisma } from '../../db/prisma.js';
import { currentUser } from '../../middleware/auth.js';
import { formatDate, formatDateTime, nowLocal, todayLocal } from '../../lib/dates.js';
import { toId } from '../../lib/validation.js';
import { ApplicationStatus } from '../../generated/prisma/enums.js';

const CLOSED_STATUSES: ApplicationStatus[] = ['OFFER', 'REJECTED', 'WITHDRAWN'];

const toFollowUp = (a: { id: bigint; companyName: string; followUpDate: Date | null }) => ({
  applicationId: toId(a.id),
  companyName: a.companyName,
  followUpDate: formatDate(a.followUpDate),
});

export async function getDashboard(userId: bigint) {
  const today = todayLocal();
  const followUpBase = { userId, status: { notIn: CLOSED_STATUSES } };
  const followUpSelect = { id: true, companyName: true, followUpDate: true } as const;

  const [grouped, upcomingInterviews, followUpsDue, upcomingFollowUps] = await Promise.all([
    prisma.application.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
    prisma.interview.findMany({
      where: { application: { userId }, interviewDate: { gte: nowLocal() }, outcome: 'PENDING' },
      include: { application: { select: { id: true, companyName: true, jobRole: true } } },
      orderBy: { interviewDate: 'asc' },
      take: 10,
    }),
    prisma.application.findMany({
      where: { ...followUpBase, followUpDate: { lte: today } },
      select: followUpSelect,
      orderBy: { followUpDate: 'asc' },
    }),
    prisma.application.findMany({
      where: { ...followUpBase, followUpDate: { gt: today } },
      select: followUpSelect,
      orderBy: { followUpDate: 'asc' },
      take: 5,
    }),
  ]);

  const statusCounts = Object.fromEntries(Object.values(ApplicationStatus).map((s) => [s, 0])) as Record<ApplicationStatus, number>;
  for (const row of grouped) statusCounts[row.status] = row._count._all;

  return {
    statusCounts,
    upcomingInterviews: upcomingInterviews.map((i) => ({
      applicationId: toId(i.application.id),
      companyName: i.application.companyName,
      jobRole: i.application.jobRole,
      interviewDate: formatDateTime(i.interviewDate),
    })),
    followUpsDue: followUpsDue.map(toFollowUp),
    upcomingFollowUps: upcomingFollowUps.map(toFollowUp),
  };
}

export const dashboardRouter = Router();

dashboardRouter.get('/', async (req, res) => {
  res.json(await getDashboard(currentUser(req).id));
});
