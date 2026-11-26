import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';
import type { Role } from '../../generated/prisma/enums.js';

/**
 * Token format (unchanged, so existing sessions stay valid and the frontend's
 * payload decoding keeps working):  { sub: email, userId, role, iat, exp }
 * Signed with HMAC using the UTF-8 bytes of JWT_SECRET. Tokens issued by the
 * previous backend may use HS384/HS512 (chosen by key length), so all three
 * HMAC variants are accepted on verification.
 */
export interface TokenClaims {
  email: string;
  userId: number;
  role: Role;
}

export function signToken(claims: TokenClaims): string {
  return jwt.sign({ userId: claims.userId, role: claims.role }, env.JWT_SECRET, {
    algorithm: 'HS256',
    subject: claims.email,
    expiresIn: Math.floor(env.JWT_EXPIRATION_MS / 1000),
  });
}

/** Returns the token subject (email), or null when the token is invalid or expired. */
export function verifyToken(token: string): string | null {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256', 'HS384', 'HS512'] });
    return typeof payload === 'object' && typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}
