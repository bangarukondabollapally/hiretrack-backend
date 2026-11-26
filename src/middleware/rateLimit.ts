import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { errorBody } from '../lib/errors.js';

const skip = () => process.env.NODE_ENV === 'test';

/** Brute-force protection for login/register: 20 attempts per IP per 15 minutes. */
export const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip,
  handler: (_req, res) => {
    res.status(429).json(errorBody(429, 'Too many attempts. Please wait a few minutes and try again.'));
  },
});

/** Cost protection for AI calls: 20 messages per user per minute. */
export const assistantRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip,
  keyGenerator: (req) => (req.user ? `user:${req.user.id}` : `ip:${ipKeyGenerator(req.ip ?? '')}`),
  handler: (_req, res) => {
    res.status(429).json(errorBody(429, 'Too many assistant requests. Please wait a moment and try again.'));
  },
});
