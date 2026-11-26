import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { badRequest } from '../../lib/errors.js';
import { nowLocal } from '../../lib/dates.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../config/env.js';
import type { ChatMessage, Conversation, Prisma } from '../../generated/prisma/client.js';
import { buildAssistantContext, type AssistantContext } from './context.js';
import { DEFAULT_TITLE, getOwnedConversation } from './history.routes.js';
import { buildMessages, type ImageAttachment, type TextAttachment } from './prompt.js';
import type { LlmMessage } from './groq.client.js';
import { INTENTS } from './intent.js';
import { idsCitedInProse, parseAiGuidance, validateAiGuidance } from './structured.js';
import type { GuidancePayload } from './matching/types.js';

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
  /** Set by UI actions (e.g. "Check readiness"); otherwise detected from the message. */
  intent: z.enum(INTENTS, { error: `intent must be one of: ${INTENTS.join(', ')}` }).nullish(),
  /** Openings the action refers to; validated against what the student may see. */
  openingIds: z.array(z.coerce.number().int().positive()).max(5, 'At most 5 openings can be referenced').nullish(),
  /** Regenerate the answer to the conversation's last question without saving it again. */
  regenerate: z.boolean().nullish(),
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

/** Opening references stored with an assistant reply (defensive: metadata is JSON). */
export function referencesOf(message: Pick<ChatMessage, 'metadata'> | undefined): number[] {
  const refs = (message?.metadata as { referencedOpeningIds?: unknown } | null | undefined)?.referencedOpeningIds;
  return Array.isArray(refs) ? refs.filter((id): id is number => Number.isInteger(id) && id > 0).slice(0, 10) : [];
}

export interface PreparedChat {
  conversation: Conversation;
  createdConversation: boolean;
  /** Id of the user message saved for this turn (null when a regenerate reused the existing one). */
  userMessageId: bigint | null;
  llmMessages: LlmMessage[];
  context: AssistantContext;
}

/**
 * Validates and loads everything for one assistant turn, then records the user's
 * message. Validation and ownership errors are thrown before anything is saved.
 */
export async function prepareChat(request: ChatRequest, userId: bigint): Promise<PreparedChat> {
  const { text, images } = splitAttachments(request.attachments);
  const applicationId = request.applicationId ? BigInt(request.applicationId) : null;

  const existing = request.conversationId ? await getOwnedConversation(BigInt(request.conversationId), userId) : null;
  const recent = existing
    ? await prisma.chatMessage.findMany({
        where: { conversationId: existing.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: HISTORY_TURNS + 2,
      })
    : [];

  // Regenerate: reuse the last question instead of saving it a second time.
  const lastUser = recent.find((m) => m.role === 'USER');
  const reuse = !!(request.regenerate && lastUser && lastUser.content === request.message);
  const before = reuse ? recent.filter((m) => m.id < lastUser!.id) : recent;
  const previousRefs = referencesOf(before.find((m) => m.role === 'ASSISTANT'));

  const context = await buildAssistantContext({
    userId,
    message: request.message,
    intent: request.intent ?? null,
    openingIds: request.openingIds ?? null,
    applicationId,
    previousRefs,
  });

  let conversation: Conversation;
  if (existing) {
    const isPlaceholder = ['new chat', 'new conversation'].includes(existing.title.toLowerCase());
    const derived = deriveTitleFromQuestion(request.message);
    conversation =
      isPlaceholder && derived !== DEFAULT_TITLE
        ? await prisma.conversation.update({ where: { id: existing.id }, data: { title: derived } })
        : existing;
  } else {
    const now = nowLocal();
    conversation = await prisma.conversation.create({
      data: { userId, title: deriveTitleFromQuestion(request.message), createdAt: now, updatedAt: now },
    });
  }

  let userMessageId: bigint | null = null;
  if (reuse) {
    await prisma.chatMessage.deleteMany({ where: { conversationId: conversation.id, role: 'ASSISTANT', id: { gt: lastUser!.id } } });
  } else {
    const saved = await prisma.chatMessage.create({
      data: { conversationId: conversation.id, role: 'USER', content: request.message, createdAt: nowLocal() },
    });
    userMessageId = saved.id;
  }

  const history = before.slice(0, HISTORY_TURNS).reverse();
  return {
    conversation,
    createdConversation: !existing,
    userMessageId,
    context,
    llmMessages: buildMessages({
      contextText: context.promptText,
      history,
      message: request.message,
      textAttachments: text,
      imageAttachments: images,
    }),
  };
}

/**
 * Combines the verified context with the model's hidden guidance block. Only
 * references to openings the model was given survive; malformed output falls back
 * to the openings cited in the prose, then to the deterministic selection.
 */
export function finalizeGuidance(prepared: PreparedChat, prose: string, block: string | null) {
  const { context } = prepared;
  const base = context.guidance;
  const ai = parseAiGuidance(block);
  const validated = ai ? validateAiGuidance(ai, context.allowedIds, context.assessments) : null;

  const cited = idsCitedInProse(prose).filter((id) => context.allowedIds.has(id));
  const referencedOpeningIds = validated?.openingIds.length ? validated.openingIds : cited.length ? cited : base.referencedOpeningIds;

  // Keep cards consistent with the answer: add discussed openings that are not shown yet (max 5 cards).
  const openings = [...base.openings];
  const byId = new Map(context.assessments.map((a) => [a.opening.id, a]));
  for (const id of referencedOpeningIds) {
    const a = byId.get(id);
    if (a && openings.length < 5 && !openings.some((o) => o.opening.id === id)) openings.push(a);
  }

  const guidance: GuidancePayload = {
    ...base,
    openings,
    referencedOpeningIds,
    learningPlan: validated?.learningPlan ?? [],
    suggestedQuestions: validated?.suggestedQuestions.length ? validated.suggestedQuestions : base.suggestedQuestions,
    complete: true,
  };
  const structuredOutcome = !block ? 'missing' : !ai ? 'malformed' : 'valid';
  return { guidance, structuredOutcome };
}

/** Persists the assistant reply (prose only) with its guidance and bumps the conversation. */
export async function saveAssistantReply(conversationId: bigint, reply: string, guidance: GuidancePayload | null) {
  if (!reply.trim()) return;
  const now = nowLocal();
  await prisma.$transaction([
    prisma.chatMessage.create({
      data: {
        conversationId,
        role: 'ASSISTANT',
        content: reply.slice(0, MAX_MESSAGE_LENGTH),
        createdAt: now,
        metadata: (guidance ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    }),
    prisma.conversation.update({ where: { id: conversationId }, data: { updatedAt: now } }),
  ]);
}

/**
 * Undo a turn that produced no answer, so a retry does not leave a duplicate,
 * unanswered question (and no empty conversation) behind.
 */
export async function rollbackTurn(prepared: PreparedChat) {
  if (prepared.userMessageId) await prisma.chatMessage.deleteMany({ where: { id: prepared.userMessageId } });
  if (prepared.createdConversation && (await prisma.chatMessage.count({ where: { conversationId: prepared.conversation.id } })) === 0) {
    await prisma.conversation.deleteMany({ where: { id: prepared.conversation.id } });
  }
}

/** Audit trail without message content or personal identifiers beyond the internal user id. */
export function auditAssistantUse(userId: bigint, conversationId: bigint, request: ChatRequest, outcome: string, extra: Record<string, unknown> = {}) {
  logger.info('assistant.chat', {
    userId: String(userId),
    conversationId: String(conversationId),
    applicationId: request.applicationId ?? null,
    messageLength: request.message.length,
    attachments: request.attachments?.length ?? 0,
    outcome,
    ...extra,
  });
}
