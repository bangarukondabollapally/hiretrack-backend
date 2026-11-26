import express, { Router } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env.js';
import { prisma } from './db/prisma.js';
import { authenticate, requireStudent } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { buildOpenApiDocument } from './docs/openapi.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { applicationsRouter } from './modules/applications/applications.routes.js';
import { applicationInterviewsRouter, interviewsRouter } from './modules/interviews/interviews.routes.js';
import { tagsRouter } from './modules/tags/tags.routes.js';
import { dashboardRouter } from './modules/dashboard/dashboard.routes.js';
import { adminOpeningsRouter, openingsRouter } from './modules/openings/openings.routes.js';
import { profileRouter } from './modules/profile/profile.routes.js';
import { chatRouter } from './modules/assistant/chat.routes.js';
import { conversationsRouter } from './modules/assistant/history.routes.js';

function allowedOrigins(): string[] {
  const origins = ['http://localhost:5173'];
  const configured = env.FRONTEND_URL?.replace(/\/+$/, '');
  if (configured && !origins.includes(configured)) origins.push(configured);
  return origins;
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind Render/Docker proxies: use X-Forwarded-For for rate limiting

  app.use(helmet());
  app.use(
    cors({
      origin: allowedOrigins(),
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      credentials: true,
    }),
  );
  // Profile avatars (≤270 KB) and chat image attachments are sent as base64 JSON.
  app.use(express.json({ limit: '10mb' }));

  // ---- Public
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'UP' });
  });
  app.get('/actuator/health', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: 'UP' });
    } catch {
      res.status(503).json({ status: 'DOWN' });
    }
  });
  const openApi = buildOpenApiDocument();
  app.get('/v3/api-docs', (_req, res) => {
    res.json(openApi);
  });
  app.use('/swagger-ui', swaggerUi.serve, swaggerUi.setup(openApi));
  app.get('/swagger-ui.html', (_req, res) => res.redirect('/swagger-ui/'));
  app.use('/api/auth', authRouter);

  // ---- Authenticated (role checks are applied per router)
  const api = Router();
  api.use(authenticate);
  api.use('/applications/:applicationId/interviews', applicationInterviewsRouter);
  api.use('/applications', applicationsRouter);
  api.use('/interviews', interviewsRouter);
  api.use('/', tagsRouter);
  api.use('/dashboard', dashboardRouter);
  api.use('/openings', openingsRouter);
  api.use('/admin/openings', adminOpeningsRouter);
  api.use('/profile', profileRouter);
  api.use('/assistant', requireStudent);
  api.use('/assistant/conversations', conversationsRouter);
  api.use('/assistant', chatRouter);
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
