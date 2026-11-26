import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { prisma } from '../../db/prisma.js';
import { conflict, unauthorized } from '../../lib/errors.js';
import { nowLocal } from '../../lib/dates.js';
import { toId } from '../../lib/validation.js';
import { logger } from '../../lib/logger.js';
import type { Role } from '../../generated/prisma/enums.js';
import { signToken } from './jwt.js';

const BCRYPT_ROUNDS = 10;
const TIMING_EQUALIZER_HASH = bcrypt.hashSync('hiretrack-timing-equalizer', BCRYPT_ROUNDS);

const emailField = z
  .string({ error: 'Email is required' })
  .trim()
  .min(1, 'Email is required')
  .pipe(z.email({ error: 'Email must be a valid email address' }));

export const registerSchema = z.object({
  email: emailField,
  password: z.string({ error: 'Password is required' }).min(1, 'Password is required').min(8, 'Password must be at least 8 characters'),
  role: z.string().nullish(),
});

export const loginSchema = z.object({
  email: emailField,
  password: z.string({ error: 'Password is required' }).min(1, 'Password is required'),
});

const configuredAdminEmails = (): string[] =>
  (env.ADMIN_EMAIL ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

/**
 * Role assignment preserves the existing registration flow: the register page lets
 * a placement cell choose ADMIN. Emails listed in ADMIN_EMAIL are always ADMIN.
 */
function resolveRole(requested: string | null | undefined, email: string): Role {
  if (configuredAdminEmails().includes(email)) return 'ADMIN';
  const normalized = requested?.trim().toUpperCase();
  return normalized === 'ADMIN' || normalized === 'PLACEMENT_CELL' ? 'ADMIN' : 'USER';
}

export async function register(input: z.infer<typeof registerSchema>) {
  const email = input.email.toLowerCase();
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    throw conflict(`Email already registered: ${email}`);
  }
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await bcrypt.hash(input.password, BCRYPT_ROUNDS),
      role: resolveRole(input.role, email),
      createdAt: nowLocal(),
    },
  });
  return { id: toId(user.id), email: user.email, role: user.role };
}

export async function login(input: z.infer<typeof loginSchema>) {
  const user = await prisma.user.findUnique({ where: { email: input.email.toLowerCase() } });
  // Compare even when the user is missing so response timing does not reveal registered emails.
  const valid = await bcrypt.compare(input.password, user?.passwordHash ?? TIMING_EQUALIZER_HASH);
  if (!user || !valid) throw unauthorized('Invalid email or password');

  const userId = Number(user.id);
  return {
    token: signToken({ email: user.email, userId, role: user.role }),
    userId,
    email: user.email,
    role: user.role,
  };
}

/** Creates or promotes the accounts listed in ADMIN_EMAIL. Runs once at startup. */
export async function provisionAdmins() {
  const emails = configuredAdminEmails();
  if (emails.length === 0 || !env.ADMIN_PASSWORD) return;

  for (const email of emails) {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      if (existing.role !== 'ADMIN') {
        await prisma.user.update({ where: { id: existing.id }, data: { role: 'ADMIN' } });
        logger.info('Promoted configured admin account', { email });
      }
    } else {
      await prisma.user.create({
        data: {
          email,
          passwordHash: await bcrypt.hash(env.ADMIN_PASSWORD, BCRYPT_ROUNDS),
          role: 'ADMIN',
          createdAt: nowLocal(),
        },
      });
      logger.info('Provisioned configured admin account', { email });
    }
  }
}
