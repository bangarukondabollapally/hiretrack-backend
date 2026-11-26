import { env } from '../../config/env.js';
import { AiServiceError } from '../../lib/errors.js';

/** OpenAI-compatible chat message as accepted by the Groq API. */
export type LlmContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | LlmContentPart[];
}

export interface StreamHandlers {
  onToken: (text: string) => void;
  onReasoning?: (text: string) => void;
}

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const UNAVAILABLE = 'The AI assistant is temporarily unavailable. Please try again shortly.';

function resolveModel(hasImages: boolean): string {
  if (!env.GROQ_API_KEY) throw new AiServiceError('The AI assistant is not configured on the server.', 'GROQ_API_KEY is missing');
  if (hasImages) {
    if (!env.GROQ_VISION_MODEL) throw new AiServiceError('Image analysis is not enabled');
    return env.GROQ_VISION_MODEL;
  }
  if (!env.GROQ_MODEL) throw new AiServiceError('The AI assistant is not configured on the server.', 'GROQ_MODEL is missing');
  return env.GROQ_MODEL;
}

const containsImages = (messages: LlmMessage[]) =>
  messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'));

async function post(messages: LlmMessage[], stream: boolean, signal?: AbortSignal): Promise<Response> {
  const model = resolveModel(containsImages(messages));
  let response: Response;
  try {
    response = await fetch(GROQ_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, temperature: env.GROQ_TEMPERATURE, stream }),
      signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError' || (err as Error).name === 'TimeoutError') throw err;
    throw new AiServiceError(UNAVAILABLE, `Network error calling Groq: ${(err as Error).message}`);
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 500);
    const message = response.status === 429 ? 'The AI assistant is busy right now. Please try again in a moment.' : UNAVAILABLE;
    throw new AiServiceError(message, `Groq HTTP ${response.status}: ${detail}`);
  }
  return response;
}

export const groqClient = {
  async complete(messages: LlmMessage[], signal?: AbortSignal): Promise<string> {
    const response = await post(messages, false, signal);
    const json = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new AiServiceError(UNAVAILABLE, 'Unexpected Groq response format');
    return content;
  },

  /** Streams completion deltas; resolves when the provider signals completion. */
  async stream(messages: LlmMessage[], handlers: StreamHandlers, signal?: AbortSignal): Promise<void> {
    const response = await post(messages, true, signal);
    if (!response.body) throw new AiServiceError(UNAVAILABLE, 'Groq returned an empty stream');

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let delta: { content?: string | null; reasoning?: string | null; thinking?: string | null } | undefined;
        try {
          delta = JSON.parse(data).choices?.[0]?.delta;
        } catch {
          continue; // ignore keep-alive or malformed fragments
        }
        const reasoning = delta?.reasoning ?? delta?.thinking;
        if (reasoning) handlers.onReasoning?.(reasoning);
        if (delta?.content) handlers.onToken(delta.content);
      }
    }
  },
};
