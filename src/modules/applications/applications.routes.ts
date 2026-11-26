import { Router } from 'express';
import { currentUser } from '../../middleware/auth.js';
import { parseId } from '../../lib/validation.js';
import {
  applicationSchema,
  createApplication,
  deleteApplication,
  getApplication,
  listApplications,
  updateApplication,
} from './applications.service.js';

export const applicationsRouter = Router();

applicationsRouter.get('/', async (req, res) => {
  res.json(await listApplications(currentUser(req).id));
});

applicationsRouter.post('/', async (req, res) => {
  res.status(201).json(await createApplication(applicationSchema.parse(req.body ?? {}), currentUser(req).id));
});

applicationsRouter.get('/:id', async (req, res) => {
  res.json(await getApplication(parseId(req.params.id), currentUser(req).id));
});

applicationsRouter.put('/:id', async (req, res) => {
  const input = applicationSchema.parse(req.body ?? {});
  res.json(await updateApplication(parseId(req.params.id), input, currentUser(req).id));
});

applicationsRouter.delete('/:id', async (req, res) => {
  await deleteApplication(parseId(req.params.id), currentUser(req).id);
  res.status(204).end();
});
