import { Router, type Response } from 'express';
import { currentUser } from '../../middleware/auth.js';
import { assistantRateLimit } from '../../middleware/rateLimit.js';
import { AiServiceError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { toId } from '../../lib/validation.js';
import { auditAssistantUse, chatRequestSchema, prepareChat, saveAssistantReply } from './chat.service.js';
import { groqClient } from './groq.client.js';

const STREAM_TIMEOUT_MS = 120_000;
const COMPLETE_TIMEOUT_MS = 60_000;

/** Mounted at /api/assistant */
export const chatRouter = Router();

chatRouter.post('/chat', assistantRateLimit, async (req, res) => {
  const request = chatRequestSchema.parse(req.body ?? {});
  const userId = currentUser(req).id;
  const prepared = await prepareChat(request, userId);

  const reply = await groqClient.complete(prepared.llmMessages, AbortSignal.timeout(COMPLETE_TIMEOUT_MS));
  await saveAssistantReply(prepared.conversation.id, reply);
  auditAssistantUse(userId, prepared.conversation.id, request, 'ok');
  res.json({ reply, conversationId: toId(prepared.conversation.id) });
});

/**
 * Server-Sent Events stream. Event contract (unchanged):
 *   status    {"phase": "retrieving" | "thinking" | "generating"}
 *   reasoning {"text": "..."}   (models that expose reasoning)
 *   token     {"text": "..."}
 *   done      {"conversationId": 1}
 *   error     {"status": 502, "message": "..."}
 * Validation/ownership errors are returned as normal JSON errors before the stream opens.
 */
chatRouter.post('/chat/stream', assistantRateLimit, async (req, res) => {
  const request = chatRequestSchema.parse(req.body ?? {});
  const userId = currentUser(req).id;

  const send = (r: Response, event: string, data: unknown) => {
    if (!r.writableEnded) r.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // Prepare before opening the stream so 4xx errors are returned as normal JSON bodies.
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

  let reply = '';
  let generating = false;
  try {
    send(res, 'status', { phase: 'retrieving' });
    send(res, 'status', { phase: 'thinking' });
    await groqClient.stream(
      prepared.llmMessages,
      {
        onToken: (text) => {
          if (!generating) {
            generating = true;
            send(res, 'status', { phase: 'generating' });
          }
          reply += text;
          send(res, 'token', { text });
        },
        onReasoning: (text) => send(res, 'reasoning', { text }),
      },
      abort.signal,
    );
    await saveAssistantReply(prepared.conversation.id, reply);
    send(res, 'done', { conversationId: toId(prepared.conversation.id) });
    auditAssistantUse(userId, prepared.conversation.id, request, 'ok');
  } catch (err) {
    // Keep whatever was generated so the conversation history stays coherent.
    await saveAssistantReply(prepared.conversation.id, reply).catch(() => undefined);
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
      send(res, 'error', { status, message });
      auditAssistantUse(userId, prepared.conversation.id, request, 'error');
    }
  } finally {
    clearTimeout(timeout);
    if (!res.writableEnded) res.end();
  }
});
