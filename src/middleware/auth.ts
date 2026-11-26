import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../db/prisma.js';
import { errorBody } from '../lib/errors.js';
import { verifyToken } from '../modules/auth/jwt.js';
import type { Role } from '../generated/prisma/enums.js';

export interface AuthUser {
  id: bigint;
  email: string;
  role: Role;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

/**
 * Requires a valid Bearer token for an existing account. The role is always read
 * from the database (never trusted from the token), so role changes apply immediately.
 */
export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const email = header?.startsWith('Bearer ') ? verifyToken(header.slice(7)) : null;
  if (!email) {
    res.status(401).json(errorBody(401, 'Authentication required'));
    return;
  }
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, role: true } });
  if (!user) {
    res.status(401).json(errorBody(401, 'Authentication required'));
    return;
  }
  req.user = user;
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== 'ADMIN') {
    res.status(403).json(errorBody(403, 'Access Denied: Admin role required'));
    return;
  }
  next();
}

/** Student-only features (the career assistant works on a student's own profile and applications). */
export function requireStudent(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== 'USER') {
    res.status(403).json(errorBody(403, 'The career assistant is available to student accounts only'));
    return;
  }
  next();
}

/** For handlers mounted behind `authenticate`. */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new Error('currentUser() used on an unauthenticated route');
  return req.user;
}
