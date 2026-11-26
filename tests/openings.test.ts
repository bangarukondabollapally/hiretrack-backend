import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma.js';
import { api, createUser, isoDate, resetDb, validOpening, type TestUser } from './helpers.js';

let admin: TestUser;
let student: TestUser;

beforeEach(async () => {
  await resetDb();
  admin = await createUser('cell@test.local', 'ADMIN');
  student = await createUser('student@test.local', 'USER');
});

const createOpening = (overrides: Record<string, unknown> = {}) =>
  api().post('/api/admin/openings').set(admin.auth).send({ ...validOpening, ...overrides });

describe('admin openings', () => {
  it('creates an opening with normalised link, derived eligibility and defaults', async () => {
    await api().put('/api/profile').set(admin.auth).send({ name: 'XYZ Placement Cell' });
    const res = await createOpening({ deadline: isoDate(10) });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      companyName: 'Acme Corp',
      applicationLink: 'https://acme.example.com/careers/123',
      eligibility: 'B.Tech / B.E., MCA — CSE, IT — 2026 to 2027',
      yearOfStudy: 'All Years',
      status: 'OPEN',
      publishedBy: 'XYZ Placement Cell',
      isTracked: false,
      deadline: isoDate(10),
      minCgpa: 7,
    });
    expect(res.body.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it('validates degree types, years, CGPA and links', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ degreeTypes: '' }, 'At least one degree type must be selected'],
      [{ degreeTypes: 'B.Tech / B.E., PhD' }, 'Unknown or invalid degree type: PhD'],
      [{ graduationYearStart: 2028, graduationYearEnd: 2026 }, 'Graduation start year cannot be greater than end year'],
      [{ minCgpa: 11 }, 'Minimum CGPA must be between 0.0 and 10.0'],
      [{ applicationLink: 'javascript:alert(1)' }, 'Invalid application link scheme'],
      [{ applicationLink: '' }, 'Application link is required'],
    ];
    for (const [override, message] of cases) {
      const res = await createOpening(override);
      expect(res.status, message).toBe(400);
      expect(res.body.message).toBe(message);
    }
  });

  it('accepts numeric fields sent as strings by HTML forms', async () => {
    const res = await createOpening({ minCgpa: '6.5', maxBacklogs: '', graduationYearStart: '2026', graduationYearEnd: '2026' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ minCgpa: 6.5, maxBacklogs: null, graduationYearStart: 2026 });
  });

  it('updates, closes and deletes (even when students track the opening)', async () => {
    const { body } = await createOpening();
    const updated = await api().put(`/api/admin/openings/${body.id}`).set(admin.auth).send({ ...validOpening, jobRole: 'React Intern' });
    expect(updated.body.jobRole).toBe('React Intern');

    const closed = await api().put(`/api/admin/openings/${body.id}/close`).set(admin.auth);
    expect(closed.body.status).toBe('CLOSED');

    await api().post(`/api/openings/${body.id}/track`).set(student.auth);
    expect((await api().delete(`/api/admin/openings/${body.id}`).set(admin.auth)).status).toBe(204);
    expect(await prisma.userTrackedOpening.count()).toBe(0);
    expect((await api().get(`/api/openings/${body.id}`).set(student.auth)).status).toBe(404);
  });

  it('is restricted to admins', async () => {
    for (const req of [
      api().get('/api/admin/openings'),
      api().post('/api/admin/openings').send(validOpening),
      api().put('/api/admin/openings/1/close'),
      api().delete('/api/admin/openings/1'),
    ]) {
      const res = await req.set(student.auth);
      expect(res.status).toBe(403);
    }
  });
});

describe('student openings', () => {
  it('lists only open, non-expired openings by default (deadline inclusive)', async () => {
    await createOpening({ companyName: 'Open Co', deadline: isoDate(0) });
    await createOpening({ companyName: 'No Deadline Co' });
    await createOpening({ companyName: 'Expired Co', deadline: isoDate(-1) });
    await createOpening({ companyName: 'Closed Co', status: 'CLOSED' });

    const names = async (q = '') =>
      (await api().get(`/api/openings${q}`).set(student.auth)).body.map((o: { companyName: string }) => o.companyName).sort();
    expect(await names()).toEqual(['No Deadline Co', 'Open Co']);
    expect(await names('?includeClosed=true')).toEqual(['Closed Co', 'Expired Co', 'No Deadline Co', 'Open Co']);
    expect((await api().get('/api/admin/openings').set(admin.auth)).body).toHaveLength(4);
  });

  it('tracks and untracks per student', async () => {
    const { body } = await createOpening();
    const tracked = await api().post(`/api/openings/${body.id}/track`).set(student.auth);
    expect(tracked.body).toEqual({ openingId: body.id, isTracked: true, message: 'Opening tracked successfully' });
    await api().post(`/api/openings/${body.id}/track`).set(student.auth); // idempotent

    const list = await api().get('/api/openings/tracked').set(student.auth);
    expect(list.body.map((o: { id: number; isTracked: boolean }) => [o.id, o.isTracked])).toEqual([[body.id, true]]);
    expect((await api().get(`/api/openings/${body.id}`).set(student.auth)).body.isTracked).toBe(true);
    expect((await api().get(`/api/openings/${body.id}`).set(admin.auth)).body.isTracked).toBe(false);

    const untracked = await api().delete(`/api/openings/${body.id}/track`).set(student.auth);
    expect(untracked.body.isTracked).toBe(false);
    expect((await api().get('/api/openings/tracked').set(student.auth)).body).toEqual([]);
    expect((await api().post('/api/openings/999999/track').set(student.auth)).status).toBe(404);
  });
});
