import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { badRequest } from '../../lib/errors.js';
import { nowLocal } from '../../lib/dates.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../config/env.js';
import type { Conversation } from '../../generated/prisma/client.js';
import { buildAssistantContext } from './context.js';
import { DEFAULT_TITLE, getOwnedConversation } from './history.routes.js';
import { buildMessages, type ImageAttachment, type TextAttachment } from './prompt.js';
import type { LlmMessage } from './groq.client.js';

/** chat_messages.content is TEXT (64 KB); keep stored messages within it. */
const MAX_MESSAGE_LENGTH = 60_000;
const HISTORY_TURNS = 10;
const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

const attachmentSchema = z.object({
  type: z.enum(['text', 'image'], { error: 'Unsupported attachment type' }),
  name: z.string().max(255).nullish(),
  content: z.string().nullish(),
  mimeType: z.string().nullish(),
  data: z.string().nullish(),
});

export const chatRequestSchema = z.object({
  message: z
    .string({ error: 'Message is required' })
    .refine((v) => v.trim().length > 0, 'Message is required')
    .refine((v) => v.length <= MAX_MESSAGE_LENGTH, `Message must not exceed ${MAX_MESSAGE_LENGTH} characters`),
  applicationId: z.coerce.number().int().positive().nullish(),
  conversationId: z.coerce.number().int().positive().nullish(),
  attachments: z.array(attachmentSchema).max(5, 'Maximum 5 attachments allowed').nullish(),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

function hasImageSignature(bytes: Buffer, mimeType: string): boolean {
  if (bytes.length < 4) return false;
  switch (mimeType) {
    case 'image/jpeg':
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/png':
      return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    case 'image/gif':
      return bytes.subarray(0, 3).toString('ascii') === 'GIF';
    case 'image/webp':
      return bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
    default:
      return false;
  }
}

function splitAttachments(attachments: ChatRequest['attachments']) {
  const text: TextAttachment[] = [];
  const images: ImageAttachment[] = [];
  for (const att of attachments ?? []) {
    const name = att.name?.trim() || 'attachment';
    if (att.type === 'text') {
      if (!att.content || att.content.length > 20_000) {
        throw badRequest('Text attachment content exceeds maximum size of 20,000 characters');
      }
      text.push({ name, content: att.content });
      continue;
    }
    if (!att.mimeType || !IMAGE_MIME_TYPES.includes(att.mimeType)) {
      throw badRequest(`Unsupported image type: ${att.mimeType ?? 'unknown'}`);
    }
    if (!att.data) throw badRequest('Image data is required');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(att.data)) throw badRequest('Invalid base64 encoding in image data');
    if (!hasImageSignature(Buffer.from(att.data.slice(0, 64), 'base64'), att.mimeType)) {
      throw badRequest('Image content does not match specified mime type or is invalid');
    }
    images.push({ name, mimeType: att.mimeType, data: att.data });
  }
  if (images.length && !env.GROQ_VISION_MODEL) throw badRequest('Image analysis is not enabled');
  return { text, images };
}

const GREETINGS = new Set(['hi', 'hello', 'hey', 'greetings', 'yo', 'sup', 'hola', 'goodmorning', 'goodafternoon', 'goodevening']);

export function deriveTitleFromQuestion(text: string | null | undefined): string {
  if (!text?.trim()) return DEFAULT_TITLE;
  const clean = text.trim();
  if (GREETINGS.has(clean.toLowerCase().replace(/[^a-z0-9]/g, ''))) return DEFAULT_TITLE;
  const normalized = clean.replace(/\s+/g, ' ');
  return normalized.length <= 40 ? normalized : `${normalized.slice(0, 37)}...`;
}

async function resolveConversation(request: ChatRequest, userId: bigint): Promise<Conversation> {
  if (request.conversationId) {
    const conversation = await getOwnedConversation(BigInt(request.conversationId), userId);
    const isPlaceholder = ['new chat', 'new conversation'].includes(conversation.title.toLowerCase());
    const derived = deriveTitleFromQuestion(request.message);
    if (isPlaceholder && derived !== DEFAULT_TITLE) {
      return prisma.conversation.update({ where: { id: conversation.id }, data: { title: derived } });
    }
    return conversation;
  }
  const now = nowLocal();
  return prisma.conversation.create({
    data: { userId, title: deriveTitleFromQuestion(request.message), createdAt: now, updatedAt: now },
  });
}

export interface PreparedChat {
  conversation: Conversation;
  llmMessages: LlmMessage[];
  openingCount: number;
}

/**
 * Validates and loads everything needed for one assistant turn, then records the
 * user's message. Throws (before anything is persisted) on validation/ownership errors.
 */
export async function prepareChat(request: ChatRequest, userId: bigint): Promise<PreparedChat> {
  const { text, images } = splitAttachments(request.attachments);
  const applicationId = request.applicationId ? BigInt(request.applicationId) : null;

  const context = await buildAssistantContext(userId, request.message, applicationId);
  const conversation = await resolveConversation(request, userId);

  const history = (
    await prisma.chatMessage.findMany({
      where: { conversationId: conversation.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: HISTORY_TURNS,
    })
  ).reverse();

  await prisma.chatMessage.create({
    data: { conversationId: conversation.id, role: 'USER', content: request.message, createdAt: nowLocal() },
  });

  return {
    conversation,
    openingCount: context.openingCount,
    llmMessages: buildMessages({
      contextText: context.text,
      history,
      message: request.message,
      textAttachments: text,
      imageAttachments: images,
    }),
  };
}

/** Persists the assistant reply and bumps the conversation's activity time. */
export async function saveAssistantReply(conversationId: bigint, reply: string) {
  if (!reply.trim()) return;
  const now = nowLocal();
  await prisma.$transaction([
    prisma.chatMessage.create({
      data: { conversationId, role: 'ASSISTANT', content: reply.slice(0, MAX_MESSAGE_LENGTH), createdAt: now },
    }),
    prisma.conversation.update({ where: { id: conversationId }, data: { updatedAt: now } }),
  ]);
}

/** Audit trail without message content or personal identifiers beyond the internal user id. */
export function auditAssistantUse(userId: bigint, conversationId: bigint, request: ChatRequest, outcome: string) {
  logger.info('assistant.chat', {
    userId: String(userId),
    conversationId: String(conversationId),
    applicationId: request.applicationId ?? null,
    messageLength: request.message.length,
    attachments: request.attachments?.length ?? 0,
    outcome,
  });
}
