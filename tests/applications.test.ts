import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma.js';
import { api, createUser, isoDate, resetDb, validOpening, type TestUser } from './helpers.js';

let alice: TestUser;
let bob: TestUser;

beforeEach(async () => {
  await resetDb();
  alice = await createUser('alice@test.local');
  bob = await createUser('bob@test.local');
});

const createApp = (user: TestUser, overrides: Record<string, unknown> = {}) =>
  api()
    .post('/api/applications')
    .set(user.auth)
    .send({ companyName: 'Globex', jobRole: 'Backend Intern', status: 'APPLIED', appliedDate: '2026-10-01', ...overrides });

describe('applications', () => {
  it('creates, reads, lists, updates and deletes with the existing response shapes', async () => {
    const created = await createApp(alice, { jobDescription: 'Node.js', followUpDate: '2026-10-08' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      id: expect.any(Number),
      userId: Number(alice.id),
      companyName: 'Globex',
      status: 'APPLIED',
      appliedDate: '2026-10-01',
      followUpDate: '2026-10-08',
      jobDescription: 'Node.js',
      placementOpeningId: null,
      tags: [],
      interviews: [],
    });
    const id = created.body.id;

    const list = await api().get('/api/applications').set(alice.auth);
    expect(list.body).toEqual([
      { id, companyName: 'Globex', jobRole: 'Backend Intern', status: 'APPLIED', appliedDate: '2026-10-01', followUpDate: '2026-10-08', placementOpeningId: null, tags: [] },
    ]);

    const updated = await api()
      .put(`/api/applications/${id}`)
      .set(alice.auth)
      .send({ companyName: 'Globex', jobRole: 'Backend Intern', status: 'INTERVIEW', appliedDate: '2026-10-01' });
    expect(updated.status).toBe(200);
    expect(updated.body.status).toBe('INTERVIEW');
    expect(updated.body.followUpDate).toBeNull(); // omitted field is cleared (unchanged behaviour)
    expect(updated.body.jobDescription).toBe('Node.js'); // only overwritten when provided

    expect((await api().delete(`/api/applications/${id}`).set(alice.auth)).status).toBe(204);
    expect((await api().get(`/api/applications/${id}`).set(alice.auth)).status).toBe(404);
  });

  it('lists newest applied first, then by id', async () => {
    await createApp(alice, { companyName: 'Old', appliedDate: '2026-01-01' });
    await createApp(alice, { companyName: 'New', appliedDate: '2026-06-01' });
    await createApp(alice, { companyName: 'Undated', appliedDate: null });
    const names = (await api().get('/api/applications').set(alice.auth)).body.map((a: { companyName: string }) => a.companyName);
    expect(names).toEqual(['New', 'Old', 'Undated']);
  });

  it('enforces ownership: 403 for another user, 404 when missing', async () => {
    const { body } = await createApp(alice);
    for (const req of [
      api().get(`/api/applications/${body.id}`),
      api().put(`/api/applications/${body.id}`).send({ companyName: 'X', jobRole: 'Y', status: 'APPLIED' }),
      api().delete(`/api/applications/${body.id}`),
    ]) {
      const res = await req.set(bob.auth);
      expect(res.status).toBe(403);
    }
    expect((await api().get('/api/applications').set(bob.auth)).body).toEqual([]);
    expect((await api().get('/api/applications/999999').set(alice.auth)).status).toBe(404);
    expect((await api().get('/api/applications/abc').set(alice.auth)).status).toBe(400);
  });

  it('validates input with the existing messages', async () => {
    const res = await api().post('/api/applications').set(alice.auth).send({ companyName: '  ', status: 'NOPE' });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('Company name is required');
    expect(res.body.message).toContain('Job role is required');
    expect(res.body.message).toContain('Status must be one of');

    const missingStatus = await api().post('/api/applications').set(alice.auth).send({ companyName: 'A', jobRole: 'B' });
    expect(missingStatus.body.message).toBe('Status is required');

    const badDate = await createApp(alice, { appliedDate: '2026-02-30' });
    expect(badDate.status).toBe(400);
  });

  it('deleting an application also removes its interviews and tag links', async () => {
    const { body } = await createApp(alice);
    await api().post(`/api/applications/${body.id}/interviews`).set(alice.auth).send({ round: 'HR', interviewDate: '2026-12-01T10:00' });
    const tag = await api().post('/api/tags').set(alice.auth).send({ name: 'remote' });
    await api().post(`/api/applications/${body.id}/tags/${tag.body.id}`).set(alice.auth);

    expect((await api().delete(`/api/applications/${body.id}`).set(alice.auth)).status).toBe(204);
    expect(await prisma.interview.count()).toBe(0);
    expect(await prisma.applicationTag.count()).toBe(0);
    expect(await prisma.tag.count()).toBe(1); // the tag itself remains
  });
});

describe('tags', () => {
  it('creates tags idempotently per user and lists them sorted', async () => {
    const first = await api().post('/api/tags').set(alice.auth).send({ name: ' remote ' });
    const again = await api().post('/api/tags').set(alice.auth).send({ name: 'remote' });
    expect(first.status).toBe(201);
    expect(again.body.id).toBe(first.body.id);
    await api().post('/api/tags').set(alice.auth).send({ name: 'faang' });
    expect((await api().get('/api/tags').set(alice.auth)).body.map((t: { name: string }) => t.name)).toEqual(['faang', 'remote']);
    expect((await api().get('/api/tags').set(bob.auth)).body).toEqual([]);
  });

  it('attaches/detaches tags and blocks using another user\'s tag', async () => {
    const app = (await createApp(alice)).body;
    const tag = (await api().post('/api/tags').set(alice.auth).send({ name: 'priority' })).body;
    const bobTag = (await api().post('/api/tags').set(bob.auth).send({ name: 'bob-only' })).body;

    expect((await api().post(`/api/applications/${app.id}/tags/${tag.id}`).set(alice.auth)).status).toBe(200);
    expect((await api().post(`/api/applications/${app.id}/tags/${tag.id}`).set(alice.auth)).status).toBe(200); // idempotent
    expect((await api().get('/api/applications').set(alice.auth)).body[0].tags).toEqual(['priority']);

    expect((await api().post(`/api/applications/${app.id}/tags/${bobTag.id}`).set(alice.auth)).status).toBe(403);
    expect((await api().post(`/api/applications/${app.id}/tags/${tag.id}`).set(bob.auth)).status).toBe(403);

    expect((await api().delete(`/api/applications/${app.id}/tags/${tag.id}`).set(alice.auth)).status).toBe(204);
    expect((await api().get(`/api/applications/${app.id}`).set(alice.auth)).body.tags).toEqual([]);
  });
});

describe('dashboard', () => {
  it('returns counts for every status, due and upcoming follow-ups, and upcoming pending interviews', async () => {
    const due = (await createApp(alice, { companyName: 'Due Co', followUpDate: isoDate(-1) })).body;
    await createApp(alice, { companyName: 'Later Co', status: 'SCREENING', followUpDate: isoDate(3) });
    await createApp(alice, { companyName: 'Closed Co', status: 'REJECTED', followUpDate: isoDate(-2) });
    await createApp(bob, { companyName: 'Bob Co', followUpDate: isoDate(-1) });
    await api().post(`/api/applications/${due.id}/interviews`).set(alice.auth).send({ round: 'Tech', interviewDate: `${isoDate(2)}T09:30` });
    await api().post(`/api/applications/${due.id}/interviews`).set(alice.auth).send({ round: 'Old', interviewDate: `${isoDate(-5)}T09:30` });

    const { body } = await api().get('/api/dashboard').set(alice.auth);
    expect(body.statusCounts).toEqual({ APPLIED: 1, SCREENING: 1, INTERVIEW: 0, OFFER: 0, REJECTED: 1, WITHDRAWN: 0 });
    expect(body.followUpsDue).toEqual([{ applicationId: due.id, companyName: 'Due Co', followUpDate: isoDate(-1) }]);
    expect(body.upcomingFollowUps.map((f: { companyName: string }) => f.companyName)).toEqual(['Later Co']);
    expect(body.upcomingInterviews).toEqual([
      { applicationId: due.id, companyName: 'Due Co', jobRole: 'Backend Intern', interviewDate: `${isoDate(2)}T09:30:00` },
    ]);
  });
});

describe('applications linked to HireTrack openings', () => {
  const openingFor = async () => {
    const admin = await createUser(`cell.${Math.random().toString(36).slice(2)}@test.local`, 'ADMIN');
    return (await api().post('/api/admin/openings').set(admin.auth).send(validOpening)).body as { id: number };
  };

  it('links an application to an opening and exposes the link in the list', async () => {
    const opening = await openingFor();
    const res = await createApp(alice, { companyName: 'Acme Corp', placementOpeningId: opening.id });
    expect(res.status).toBe(201);
    expect(res.body.placementOpeningId).toBe(opening.id);
    const list = (await api().get('/api/applications').set(alice.auth)).body;
    expect(list[0].placementOpeningId).toBe(opening.id);
  });

  it('rejects a second application for the same opening, per student only', async () => {
    const opening = await openingFor();
    await createApp(alice, { placementOpeningId: opening.id });
    const dup = await createApp(alice, { placementOpeningId: opening.id });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toMatch(/^You already have an application for this opening/);
    expect((await createApp(bob, { placementOpeningId: opening.id })).status).toBe(201); // other students unaffected
    expect((await createApp(alice, {})).status).toBe(201); // manual applications are never duplicates
  });

  it('rejects links to missing openings and duplicate links on update', async () => {
    expect((await createApp(alice, { placementOpeningId: 999999 })).status).toBe(404);
    const opening = await openingFor();
    const linked = (await createApp(alice, { placementOpeningId: opening.id })).body;
    const manual = (await createApp(alice, {})).body;
    const update = (id: number, placementOpeningId: number) =>
      api().put(`/api/applications/${id}`).set(alice.auth).send({ companyName: 'X', jobRole: 'Y', status: 'APPLIED', placementOpeningId });
    expect((await update(manual.id, opening.id)).status).toBe(409);
    expect((await update(linked.id, opening.id)).status).toBe(200); // re-saving its own link is fine
  });
});
