import { Router, type Response } from 'express';
import { currentUser } from '../../middleware/auth.js';
import { assistantRateLimit } from '../../middleware/rateLimit.js';
import { AiServiceError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { toId } from '../../lib/validation.js';
import {
  auditAssistantUse,
  chatRequestSchema,
  finalizeGuidance,
  prepareChat,
  rollbackTurn,
  saveAssistantReply,
} from './chat.service.js';
import { groqClient } from './groq.client.js';
import { GuidanceStreamFilter, splitReply } from './structured.js';

const STREAM_TIMEOUT_MS = 120_000;
const COMPLETE_TIMEOUT_MS = 60_000;
const EMPTY_REPLY = 'The AI assistant returned an empty response. Please try again.';

/** Mounted at /api/assistant (students only) */
export const chatRouter = Router();

chatRouter.post('/chat', assistantRateLimit, async (req, res) => {
  const request = chatRequestSchema.parse(req.body ?? {});
  const userId = currentUser(req).id;
  const prepared = await prepareChat(request, userId);

  let raw: string;
  try {
    raw = await groqClient.complete(prepared.llmMessages, AbortSignal.timeout(COMPLETE_TIMEOUT_MS));
  } catch (err) {
    await rollbackTurn(prepared);
    throw err;
  }
  const { prose, block } = splitReply(raw);
  if (!prose.trim()) {
    await rollbackTurn(prepared);
    throw new AiServiceError(EMPTY_REPLY, 'Groq returned no visible text');
  }
  const { guidance, structuredOutcome } = finalizeGuidance(prepared, prose, block);
  await saveAssistantReply(prepared.conversation.id, prose, guidance);
  auditAssistantUse(userId, prepared.conversation.id, request, 'ok', { intent: guidance.intent, structured: structuredOutcome });
  res.json({ reply: prose, conversationId: toId(prepared.conversation.id), guidance });
});

/**
 * Server-Sent Events stream:
 *   status    {"phase": "retrieving" | "thinking" | "generating"}
 *   context   GuidancePayload (verified HireTrack data, complete=false) — sent before the AI answers
 *   reasoning {"text": "..."}   (models that expose reasoning)
 *   token     {"text": "..."}   (prose only; the hidden guidance block is never streamed)
 *   guidance  GuidancePayload (complete=true, AI references validated)
 *   done      {"conversationId": 1}
 *   error     {"status": 502, "message": "...", "conversationId": 1 | null}
 * Validation/ownership errors are returned as JSON before the stream opens.
 */
chatRouter.post('/chat/stream', assistantRateLimit, async (req, res) => {
  const request = chatRequestSchema.parse(req.body ?? {});
  const userId = currentUser(req).id;

  const send = (r: Response, event: string, data: unknown) => {
    if (!r.writableEnded) r.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const prepared = await prepareChat(request, userId);

  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(new Error('timeout')), STREAM_TIMEOUT_MS);
  res.on('close', () => {
    if (!res.writableEnded) abort.abort(new Error('client disconnected'));
  });

  const filter = new GuidanceStreamFilter();
  let prose = '';
  let generating = false;
  const emit = (text: string) => {
    if (!text) return;
    if (!generating) {
      generating = true;
      send(res, 'status', { phase: 'generating' });
    }
    prose += text;
    send(res, 'token', { text });
  };

  try {
    send(res, 'status', { phase: 'retrieving' });
    send(res, 'context', prepared.context.guidance);
    send(res, 'status', { phase: 'thinking' });
    await groqClient.stream(
      prepared.llmMessages,
      { onToken: (text) => emit(filter.push(text)), onReasoning: (text) => send(res, 'reasoning', { text }) },
      abort.signal,
    );
    const tail = filter.end();
    emit(tail.visible);
    if (!prose.trim()) throw new AiServiceError(EMPTY_REPLY, 'Groq stream produced no visible text');

    const { guidance, structuredOutcome } = finalizeGuidance(prepared, prose, tail.block);
    await saveAssistantReply(prepared.conversation.id, prose.trimEnd(), guidance);
    send(res, 'guidance', guidance);
    send(res, 'done', { conversationId: toId(prepared.conversation.id) });
    auditAssistantUse(userId, prepared.conversation.id, request, 'ok', { intent: guidance.intent, structured: structuredOutcome });
  } catch (err) {
    // Keep a partial answer (with verified context) so history stays coherent;
    // with no answer at all, undo the turn so a retry does not duplicate the question.
    let kept = false;
    if (prose.trim()) {
      const { guidance } = finalizeGuidance(prepared, prose, null);
      kept = await saveAssistantReply(prepared.conversation.id, prose.trimEnd(), guidance).then(() => true, () => false);
    } else {
      await rollbackTurn(prepared).catch(() => undefined);
    }

    if (abort.signal.aborted && res.destroyed) {
      auditAssistantUse(userId, prepared.conversation.id, request, 'client_aborted');
    } else {
      const status = err instanceof AiServiceError ? err.status : 500;
      const message =
        err instanceof AiServiceError
          ? err.message
          : abort.signal.aborted
            ? 'The AI response took too long. Please try again.'
            : 'Something went wrong while generating the response.';
      logger.error('assistant.stream_failed', {
        detail: err instanceof AiServiceError ? err.detail : err instanceof Error ? err.message : String(err),
      });
      const conversationKept = kept || !prepared.createdConversation;
      send(res, 'error', { status, message, conversationId: conversationKept ? toId(prepared.conversation.id) : null });
      auditAssistantUse(userId, prepared.conversation.id, request, 'error');
    }
  } finally {
    clearTimeout(timeout);
    if (!res.writableEnded) res.end();
  }
});
