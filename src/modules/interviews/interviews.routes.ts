import { Router, type Request } from 'express';
import { currentUser } from '../../middleware/auth.js';
import { parseId } from '../../lib/validation.js';
import {
  createInterview,
  deleteInterview,
  interviewQuerySchema,
  interviewSchema,
  listApplicationInterviews,
  listUserInterviews,
  updateInterview,
} from './interviews.service.js';

/** Mounted at /api/applications/:applicationId/interviews */
export const applicationInterviewsRouter = Router({ mergeParams: true });

// :applicationId comes from the parent mount path (mergeParams), which Express's types cannot see.
const applicationIdOf = (req: Request) =>
  parseId((req.params as Record<string, string>).applicationId, 'applicationId');

applicationInterviewsRouter.get('/', async (req, res) => {
  res.json(await listApplicationInterviews(applicationIdOf(req), currentUser(req).id));
});

applicationInterviewsRouter.post('/', async (req, res) => {
  const input = interviewSchema.parse(req.body ?? {});
  res.status(201).json(await createInterview(applicationIdOf(req), input, currentUser(req).id));
});

applicationInterviewsRouter.put('/:id', async (req, res) => {
  const input = interviewSchema.parse(req.body ?? {});
  res.json(await updateInterview(applicationIdOf(req), parseId(req.params.id), input, currentUser(req).id));
});

applicationInterviewsRouter.delete('/:id', async (req, res) => {
  await deleteInterview(applicationIdOf(req), parseId(req.params.id), currentUser(req).id);
  res.status(204).end();
});

/** Mounted at /api/interviews */
export const interviewsRouter = Router();

interviewsRouter.get('/', async (req, res) => {
  res.json(await listUserInterviews(interviewQuerySchema.parse(req.query), currentUser(req).id));
});
