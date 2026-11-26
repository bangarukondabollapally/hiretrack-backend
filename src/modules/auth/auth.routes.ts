import { Router } from 'express';
import { authRateLimit } from '../../middleware/rateLimit.js';
import { login, loginSchema, register, registerSchema } from './auth.service.js';

export const authRouter = Router();

authRouter.post('/register', authRateLimit, async (req, res) => {
  res.status(201).json(await register(registerSchema.parse(req.body ?? {})));
});

authRouter.post('/login', authRateLimit, async (req, res) => {
  res.json(await login(loginSchema.parse(req.body ?? {})));
});
