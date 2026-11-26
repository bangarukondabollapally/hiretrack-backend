import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../src/db/prisma.js';
import { AiServiceError } from '../src/lib/errors.js';
import { groqClient, type LlmMessage } from '../src/modules/assistant/groq.client.js';
import { deriveTitleFromQuestion } from '../src/modules/assistant/chat.service.js';
import { api, createUser, isoDate, resetDb, validOpening, type TestUser } from './helpers.js';

let alice: TestUser;
let bob: TestUser;
let admin: TestUser;

beforeEach(async () => {
  await resetDb();
  alice = await createUser('alice@test.local');
  bob = await createUser('bob@test.local');
  admin = await createUser('cell@test.local', 'ADMIN');
});
afterEach(() => vi.restoreAllMocks());

const promptText = (messages: LlmMessage[]) =>
  messages.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => ('text' in p ? p.text : '')).join(' '))).join('\n');

function parseSse(text: string) {
  return text
    .split('\n\n')
    .filter((block) => block.trim())
    .map((block) => {
      const event = /event: (.*)/.exec(block)?.[1];
      const data = JSON.parse(/data: (.*)/.exec(block)?.[1] ?? 'null');
      return { event, data };
    });
}

async function seedData() {
  await api().put('/api/profile').set(alice.auth).send({
    name: 'Alice',
    targetRole: 'Frontend Developer',
    resumeText: 'Skills: React, JavaScript, CSS. Project: portfolio site.',
  });
  await api().put('/api/profile').set(bob.auth).send({ name: 'Bob Secret', resumeText: 'BOB-PRIVATE-RESUME' });
  const opening = (await api().post('/api/admin/openings').set(admin.auth).send({ ...validOpening, deadline: isoDate(20) })).body;
  await api().post('/api/admin/openings').set(admin.auth).send({ ...validOpening, companyName: 'Closed Corp', status: 'CLOSED' });
  const app = (
    await api()
      .post('/api/applications')
      .set(alice.auth)
      .send({ companyName: 'Acme Corp', jobRole: 'Frontend Developer Intern', status: 'APPLIED', placementOpeningId: opening.id, jobDescription: 'React role' })
  ).body;
  await api().post('/api/applications').set(bob.auth).send({ companyName: 'BOB-PRIVATE-CO', jobRole: 'x', status: 'APPLIED' });
  return { opening, app };
}

describe('assistant chat (non-streaming)', () => {
  it('grounds the prompt in the user\'s own data and real openings, never other users\' data', async () => {
    const { opening } = await seedData();
    const spy = vi.spyOn(groqClient, 'complete').mockResolvedValue('You fit Acme Corp (Opening #1).');

    const res = await api().post('/api/assistant/chat').set(alice.auth).send({ message: 'Which openings suit my frontend skills?' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ reply: 'You fit Acme Corp (Opening #1).', conversationId: expect.any(Number) });

    const messages = spy.mock.calls[0][0];
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('Never treat missing information as a gap');
    const text = promptText(messages);
    expect(text).toContain(`[Opening #${opening.id}] Acme Corp — Frontend Developer Intern`);
    expect(text).toContain('Min CGPA: 7');
    expect(text).toContain('Skills: React, JavaScript, CSS');
    expect(text).toContain('student has Application #');
    expect(text).not.toContain('Closed Corp');
    expect(text).not.toContain('BOB-PRIVATE');
    expect(text).not.toContain('alice@test.local');
    expect(messages.at(-1)).toEqual({ role: 'user', content: 'Which openings suit my frontend skills?' });

    const conv = await prisma.conversation.findFirstOrThrow({ where: { userId: alice.id } });
    expect(conv.title).toBe('Which openings suit my frontend skills?');
    const stored = await prisma.chatMessage.findMany({ where: { conversationId: conv.id }, orderBy: { id: 'asc' } });
    expect(stored.map((m) => m.role)).toEqual(['USER', 'ASSISTANT']);
  });

  it('sends earlier turns as real conversation messages so follow-ups resolve', async () => {
    await seedData();
    const spy = vi.spyOn(groqClient, 'complete').mockResolvedValueOnce('1. Acme Corp\n2. Initech').mockResolvedValueOnce('The second one is Initech.');
    const first = await api().post('/api/assistant/chat').set(alice.auth).send({ message: 'Recommend openings' });
    await api().post('/api/assistant/chat').set(alice.auth).send({ message: 'What about the second one?', conversationId: first.body.conversationId });

    const messages = spy.mock.calls[1][0];
    expect(messages.slice(2)).toEqual([
      { role: 'user', content: 'Recommend openings' },
      { role: 'assistant', content: '1. Acme Corp\n2. Initech' },
      { role: 'user', content: 'What about the second one?' },
    ]);
  });

  it('includes a focused application only for its owner', async () => {
    const { app } = await seedData();
    const spy = vi.spyOn(groqClient, 'complete').mockResolvedValue('ok');
    await api().post('/api/assistant/chat').set(alice.auth).send({ message: 'Am I ready?', applicationId: app.id });
    expect(promptText(spy.mock.calls[0][0])).toContain('Job description:\nReact role');

    const res = await api().post('/api/assistant/chat').set(bob.auth).send({ message: 'Am I ready?', applicationId: app.id });
    expect(res.status).toBe(404);
    expect(await prisma.conversation.count({ where: { userId: bob.id } })).toBe(0);
  });

  it('returns a safe 502 message when the provider fails (no upstream details)', async () => {
    vi.spyOn(groqClient, 'complete').mockRejectedValue(new AiServiceError('The AI assistant is temporarily unavailable. Please try again shortly.', 'Groq HTTP 500: secret-internal-detail'));
    const res = await api().post('/api/assistant/chat').set(alice.auth).send({ message: 'hello there' });
    expect(res.status).toBe(502);
    expect(res.body.message).toBe('The AI assistant is temporarily unavailable. Please try again shortly.');
    expect(JSON.stringify(res.body)).not.toContain('secret-internal-detail');
  });

  it('validates the request and attachments', async () => {
    expect((await api().post('/api/assistant/chat').set(alice.auth).send({ message: '  ' })).body.message).toBe('Message is required');
    const image = await api()
      .post('/api/assistant/chat')
      .set(alice.auth)
      .send({ message: 'look', attachments: [{ type: 'image', mimeType: 'image/png', data: Buffer.from('not a png').toString('base64') }] });
    expect(image.status).toBe(400);
    expect(image.body.message).toBe('Image content does not match specified mime type or is invalid');
    const conv = await api().post('/api/assistant/chat').set(alice.auth).send({ message: 'hi', conversationId: 999999 });
    expect(conv.status).toBe(404);
  });
});

describe('assistant chat (SSE stream)', () => {
  it('emits the existing event sequence and persists the reply', async () => {
    vi.spyOn(groqClient, 'stream').mockImplementation(async (_messages, handlers) => {
      handlers.onReasoning?.('considering');
      handlers.onToken('Hello ');
      handlers.onToken('Alice');
    });
    const res = await api().post('/api/assistant/chat/stream').set(alice.auth).send({ message: 'Hi' }).buffer(true).parse((r, cb) => {
      let data = '';
      r.on('data', (chunk: Buffer) => (data += chunk.toString()));
      r.on('end', () => cb(null, data));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    const events = parseSse(res.body as string);
    expect(events.map((e) => e.event)).toEqual(['status', 'status', 'reasoning', 'status', 'token', 'token', 'done']);
    expect(events.map((e) => e.data.phase).filter(Boolean)).toEqual(['retrieving', 'thinking', 'generating']);
    const done = events.at(-1)!.data;

    const messages = await api().get(`/api/assistant/conversations/${done.conversationId}/messages`).set(alice.auth);
    expect(messages.body.map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([
      ['USER', 'Hi'],
      ['ASSISTANT', 'Hello Alice'],
    ]);
    // Greeting-only questions keep the placeholder title
    expect((await api().get('/api/assistant/conversations').set(alice.auth)).body[0].title).toBe('New chat');
  });

  it('reports provider failures as a sanitized error event', async () => {
    vi.spyOn(groqClient, 'stream').mockRejectedValue(new AiServiceError('The AI assistant is busy right now. Please try again in a moment.', 'Groq HTTP 429: quota details'));
    const res = await api().post('/api/assistant/chat/stream').set(alice.auth).send({ message: 'Hello?' }).buffer(true).parse((r, cb) => {
      let data = '';
      r.on('data', (chunk: Buffer) => (data += chunk.toString()));
      r.on('end', () => cb(null, data));
    });
    const events = parseSse(res.body as string);
    expect(events.at(-1)).toEqual({ event: 'error', data: { status: 502, message: 'The AI assistant is busy right now. Please try again in a moment.' } });
    expect(res.body).not.toContain('quota details');
  });

  it('returns JSON errors (not a stream) for validation and ownership failures', async () => {
    const res = await api().post('/api/assistant/chat/stream').set(alice.auth).send({ message: '' });
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toContain('application/json');
  });
});

describe('conversations', () => {
  it('supports create, rename, list, messages and delete, scoped to the owner', async () => {
    const created = await api().post('/api/assistant/conversations').set(alice.auth).send({});
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ id: expect.any(Number), title: 'New chat' });

    const renamed = await api().put(`/api/assistant/conversations/${created.body.id}`).set(alice.auth).send({ title: 'x'.repeat(150) });
    expect(renamed.body.title).toBe(`${'x'.repeat(97)}...`);

    expect((await api().get(`/api/assistant/conversations/${created.body.id}/messages`).set(bob.auth)).status).toBe(404);
    expect((await api().delete(`/api/assistant/conversations/${created.body.id}`).set(bob.auth)).status).toBe(404);
    expect((await api().get('/api/assistant/conversations').set(bob.auth)).body).toEqual([]);

    vi.spyOn(groqClient, 'complete').mockResolvedValue('reply');
    await api().post('/api/assistant/chat').set(alice.auth).send({ message: 'question', conversationId: created.body.id });
    expect((await api().delete(`/api/assistant/conversations/${created.body.id}`).set(alice.auth)).status).toBe(204);
    expect(await prisma.chatMessage.count()).toBe(0);
  });

  it('derives titles like before', () => {
    expect(deriveTitleFromQuestion('hello!')).toBe('New chat');
    expect(deriveTitleFromQuestion('  How   do I prepare?  ')).toBe('How do I prepare?');
    expect(deriveTitleFromQuestion('a'.repeat(50))).toBe(`${'a'.repeat(37)}...`);
  });
});
