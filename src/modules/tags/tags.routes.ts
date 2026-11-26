import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { currentUser } from '../../middleware/auth.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { parseId, requiredString, toId } from '../../lib/validation.js';
import { getOwnedApplication } from '../applications/applications.service.js';

const tagSchema = z.object({
  name: requiredString('Tag name is required').transform((v) => v.trim()).pipe(z.string().max(50, 'Tag name must not exceed 50 characters')),
});

const toTagDto = (tag: { id: bigint; name: string }) => ({ id: toId(tag.id), name: tag.name });

async function getOwnedTag(tagId: bigint, userId: bigint) {
  const tag = await prisma.tag.findUnique({ where: { id: tagId } });
  if (!tag) throw notFound(`Tag not found with id: ${tagId}`);
  if (tag.userId !== userId) throw forbidden('You do not have permission to use this tag');
  return tag;
}

/** Mounted at /api: owns /tags and /applications/:applicationId/tags/:tagId */
export const tagsRouter = Router();

tagsRouter.get('/tags', async (req, res) => {
  const tags = await prisma.tag.findMany({ where: { userId: currentUser(req).id }, orderBy: { name: 'asc' } });
  res.json(tags.map(toTagDto));
});

/** Idempotent per user: returns the existing tag when the name is already used. */
tagsRouter.post('/tags', async (req, res) => {
  const { name } = tagSchema.parse(req.body ?? {});
  const userId = currentUser(req).id;
  const tag = await prisma.tag.upsert({
    where: { userId_name: { userId, name } },
    update: {},
    create: { name, userId },
  });
  res.status(201).json(toTagDto(tag));
});

tagsRouter.post('/applications/:applicationId/tags/:tagId', async (req, res) => {
  const userId = currentUser(req).id;
  const applicationId = parseId(req.params.applicationId, 'applicationId');
  const tagId = parseId(req.params.tagId, 'tagId');
  await getOwnedApplication(applicationId, userId, 'modify this application');
  await getOwnedTag(tagId, userId);
  await prisma.applicationTag.upsert({
    where: { applicationId_tagId: { applicationId, tagId } },
    update: {},
    create: { applicationId, tagId },
  });
  res.status(200).end();
});

tagsRouter.delete('/applications/:applicationId/tags/:tagId', async (req, res) => {
  const userId = currentUser(req).id;
  const applicationId = parseId(req.params.applicationId, 'applicationId');
  const tagId = parseId(req.params.tagId, 'tagId');
  await getOwnedApplication(applicationId, userId, 'modify this application');
  if (!(await prisma.tag.findUnique({ where: { id: tagId }, select: { id: true } }))) {
    throw notFound(`Tag not found with id: ${tagId}`);
  }
  await prisma.applicationTag.deleteMany({ where: { applicationId, tagId } });
  res.status(204).end();
});
