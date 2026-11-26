import bcrypt from 'bcryptjs';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db/prisma.js';
import { nowLocal } from '../src/lib/dates.js';
import { signToken } from '../src/modules/auth/jwt.js';
import type { Role } from '../src/generated/prisma/enums.js';

export const app = createApp();
export const api = () => request(app);

/** Clears all rows (children first). Only ever runs against the *_test database. */
export async function resetDb() {
  if (!process.env.DB_NAME?.endsWith('_test')) throw new Error('resetDb() refused: not a *_test database');
  await prisma.chatMessage.deleteMany();
  await prisma.conversation.deleteMany();
  await prisma.applicationTag.deleteMany();
  await prisma.interview.deleteMany();
  await prisma.tag.deleteMany();
  await prisma.application.deleteMany();
  await prisma.userTrackedOpening.deleteMany();
  await prisma.placementOpening.deleteMany();
  await prisma.profile.deleteMany();
  await prisma.user.deleteMany();
}

export interface TestUser {
  id: bigint;
  email: string;
  token: string;
  auth: { Authorization: string };
}

export async function createUser(email: string, role: Role = 'USER', password = 'password123'): Promise<TestUser> {
  const user = await prisma.user.create({
    data: { email, passwordHash: await bcrypt.hash(password, 4), role, createdAt: nowLocal() },
  });
  const token = signToken({ email, userId: Number(user.id), role });
  return { id: user.id, email, token, auth: { Authorization: `Bearer ${token}` } };
}

export const validOpening = {
  companyName: 'Acme Corp',
  jobRole: 'Frontend Developer Intern',
  jobType: 'Internship',
  location: 'Pune',
  workMode: 'Hybrid',
  packageDetails: '30k/month',
  degreeTypes: 'B.Tech / B.E., MCA',
  eligibleBranches: 'CSE, IT',
  graduationYearStart: 2026,
  graduationYearEnd: 2027,
  minCgpa: 7,
  maxBacklogs: 0,
  description: 'Build React components with TypeScript and REST APIs.',
  applicationLink: 'acme.example.com/careers/123',
};

export const isoDate = (offsetDays: number) => {
  const d = nowLocal();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};
