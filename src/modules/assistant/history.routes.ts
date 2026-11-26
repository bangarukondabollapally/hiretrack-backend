import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { currentUser } from '../../middleware/auth.js';
import { notFound } from '../../lib/errors.js';
import { formatDateTime, nowLocal } from '../../lib/dates.js';
import { parseId, toId } from '../../lib/validation.js';
import type { ChatMessage, Conversation } from '../../generated/prisma/client.js';

export const DEFAULT_TITLE = 'New chat';

const titleSchema = z.object({ title: z.string().nullish() }).nullish();

export function normalizeTitle(raw: string | null | undefined): string {
  const title = raw?.trim() || DEFAULT_TITLE;
  return title.length > 100 ? `${title.slice(0, 97)}...` : title;
}

export const toConversationDto = (c: Conversation) => ({
  id: toId(c.id),
  title: c.title,
  createdAt: formatDateTime(c.createdAt),
  updatedAt: formatDateTime(c.updatedAt),
});

export const toMessageDto = (m: ChatMessage) => ({
  id: toId(m.id),
  conversationId: toId(m.conversationId),
  role: m.role,
  content: m.content,
  createdAt: formatDateTime(m.createdAt),
  /** Structured career guidance saved with assistant replies (null for older messages). */
  guidance: m.role === 'ASSISTANT' && m.metadata && typeof m.metadata === 'object' ? m.metadata : null,
});

export async function getOwnedConversation(id: bigint, userId: bigint) {
  const conversation = await prisma.conversation.findFirst({ where: { id, userId } });
  if (!conversation) throw notFound(`Conversation not found with id: ${id}`);
  return conversation;
}

/** Mounted at /api/assistant/conversations */
export const conversationsRouter = Router();

conversationsRouter.get('/', async (req, res) => {
  const conversations = await prisma.conversation.findMany({
    where: { userId: currentUser(req).id },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
  });
  res.json(conversations.map(toConversationDto));
});

conversationsRouter.post('/', async (req, res) => {
  const body = titleSchema.parse(req.body);
  const now = nowLocal();
  const conversation = await prisma.conversation.create({
    data: { userId: currentUser(req).id, title: normalizeTitle(body?.title), createdAt: now, updatedAt: now },
  });
  res.status(201).json(toConversationDto(conversation));
});

conversationsRouter.get('/:id/messages', async (req, res) => {
  const conversation = await getOwnedConversation(parseId(req.params.id), currentUser(req).id);
  const messages = await prisma.chatMessage.findMany({
    where: { conversationId: conversation.id },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  res.json(messages.map(toMessageDto));
});

conversationsRouter.put('/:id', async (req, res) => {
  const conversation = await getOwnedConversation(parseId(req.params.id), currentUser(req).id);
  const body = titleSchema.parse(req.body);
  const updated = await prisma.conversation.update({
    where: { id: conversation.id },
    data: { title: normalizeTitle(body?.title), updatedAt: nowLocal() },
  });
  res.json(toConversationDto(updated));
});

conversationsRouter.delete('/:id', async (req, res) => {
  const conversation = await getOwnedConversation(parseId(req.params.id), currentUser(req).id);
  await prisma.$transaction([
    prisma.chatMessage.deleteMany({ where: { conversationId: conversation.id } }),
    prisma.conversation.delete({ where: { id: conversation.id } }),
  ]);
  res.status(204).end();
});
