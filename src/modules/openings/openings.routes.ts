import { Router } from 'express';
import { currentUser, requireAdmin } from '../../middleware/auth.js';
import { parseId } from '../../lib/validation.js';
import {
  closeOpening,
  createOpening,
  deleteOpening,
  getOpening,
  listOpenings,
  listTrackedOpenings,
  openingSchema,
  trackOpening,
  untrackOpening,
  updateOpening,
} from './openings.service.js';

/** Mounted at /api/openings (any authenticated user) */
export const openingsRouter = Router();

openingsRouter.get('/', async (req, res) => {
  res.json(await listOpenings(req.query.includeClosed === 'true', currentUser(req).id));
});

openingsRouter.get('/tracked', async (req, res) => {
  res.json(await listTrackedOpenings(currentUser(req).id));
});

openingsRouter.get('/:id', async (req, res) => {
  res.json(await getOpening(parseId(req.params.id), currentUser(req).id));
});

openingsRouter.post('/:id/track', async (req, res) => {
  res.json(await trackOpening(parseId(req.params.id), currentUser(req).id));
});

openingsRouter.delete('/:id/track', async (req, res) => {
  res.json(await untrackOpening(parseId(req.params.id), currentUser(req).id));
});

/** Mounted at /api/admin/openings (ADMIN only) */
export const adminOpeningsRouter = Router();
adminOpeningsRouter.use(requireAdmin);

adminOpeningsRouter.get('/', async (req, res) => {
  res.json(await listOpenings(true, currentUser(req).id));
});

adminOpeningsRouter.post('/', async (req, res) => {
  res.status(201).json(await createOpening(openingSchema.parse(req.body ?? {}), currentUser(req).id));
});

adminOpeningsRouter.put('/:id', async (req, res) => {
  const input = openingSchema.parse(req.body ?? {});
  res.json(await updateOpening(parseId(req.params.id), input));
});

adminOpeningsRouter.put('/:id/close', async (req, res) => {
  res.json(await closeOpening(parseId(req.params.id)));
});

adminOpeningsRouter.delete('/:id', async (req, res) => {
  await deleteOpening(parseId(req.params.id));
  res.status(204).end();
});
