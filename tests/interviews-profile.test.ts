import { beforeEach, describe, expect, it } from 'vitest';
import { api, createUser, isoDate, resetDb, type TestUser } from './helpers.js';

let alice: TestUser;
let bob: TestUser;
let appId: number;

beforeEach(async () => {
  await resetDb();
  alice = await createUser('alice@test.local');
  bob = await createUser('bob@test.local');
  appId = (
    await api().post('/api/applications').set(alice.auth).send({ companyName: 'Initech', jobRole: 'SDE Intern', status: 'INTERVIEW' })
  ).body.id;
});

describe('interviews', () => {
  it('creates with PENDING by default and round-trips wall-clock times without timezone shifts', async () => {
    const res = await api()
      .post(`/api/applications/${appId}/interviews`)
      .set(alice.auth)
      .send({ round: 'Technical 1', interviewDate: '2026-12-01T10:30', interviewType: 'Video' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      applicationId: appId,
      companyName: 'Initech',
      round: 'Technical 1',
      interviewDate: '2026-12-01T10:30:00',
      outcome: 'PENDING',
    });

    const updated = await api()
      .put(`/api/applications/${appId}/interviews/${res.body.id}`)
      .set(alice.auth)
      .send({ round: 'Technical 1', interviewDate: '2026-12-01T11:45:00', outcome: 'PASSED', notes: 'went well' });
    expect(updated.body).toMatchObject({ interviewDate: '2026-12-01T11:45:00', outcome: 'PASSED', notes: 'went well' });

    const app = await api().get(`/api/applications/${appId}`).set(alice.auth);
    expect(app.body.interviews).toHaveLength(1);
  });

  it('filters global interviews by scope and outcome, ordered as before', async () => {
    const add = (round: string, interviewDate: string, outcome?: string) =>
      api().post(`/api/applications/${appId}/interviews`).set(alice.auth).send({ round, interviewDate, outcome });
    await add('Past A', `${isoDate(-10)}T10:00`, 'FAILED');
    await add('Past B', `${isoDate(-2)}T10:00`, 'PASSED');
    await add('Future', `${isoDate(5)}T10:00`);

    const rounds = async (query: string) =>
      (await api().get(`/api/interviews${query}`).set(alice.auth)).body.map((i: { round: string }) => i.round);
    expect(await rounds('')).toEqual(['Past A', 'Past B', 'Future']);
    expect(await rounds('?scope=upcoming')).toEqual(['Future']);
    expect(await rounds('?scope=past')).toEqual(['Past B', 'Past A']);
    expect(await rounds('?outcome=PASSED')).toEqual(['Past B']);
    expect(await rounds(`?applicationId=${appId}&scope=PAST`)).toEqual(['Past B', 'Past A']);
    expect((await api().get('/api/interviews').set(bob.auth)).body).toEqual([]);
    expect((await api().get('/api/interviews?outcome=MAYBE').set(alice.auth)).status).toBe(400);
  });

  it('validates input and enforces application ownership', async () => {
    const invalid = await api().post(`/api/applications/${appId}/interviews`).set(alice.auth).send({ interviewDate: 'tomorrow' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.message).toContain('Round is required');
    expect(invalid.body.message).toContain('interviewDate must be a valid date-time');

    const ok = await api().post(`/api/applications/${appId}/interviews`).set(alice.auth).send({ round: 'HR', interviewDate: '2026-12-02T09:00' });
    expect((await api().get(`/api/applications/${appId}/interviews`).set(bob.auth)).status).toBe(403);
    expect((await api().delete(`/api/applications/${appId}/interviews/${ok.body.id}`).set(bob.auth)).status).toBe(403);
    expect((await api().delete(`/api/applications/${appId}/interviews/999999`).set(alice.auth)).status).toBe(404);
    expect((await api().delete(`/api/applications/${appId}/interviews/${ok.body.id}`).set(alice.auth)).status).toBe(204);
  });
});

describe('profile', () => {
  it('returns empty defaults before a profile exists', async () => {
    expect((await api().get('/api/profile').set(alice.auth)).body).toEqual({
      name: '',
      resumeText: '',
      targetRole: '',
      yearsOfExperience: null,
      experienceSummary: '',
      avatarPreset: null,
      avatarDataUrl: null,
      skills: [],
      projects: [],
      degreeType: null,
      branch: null,
      yearOfStudy: null,
      graduationYear: null,
      cgpa: null,
      activeBacklogs: null,
    });
  });

  it('applies partial updates; yearsOfExperience is cleared only when sent as null', async () => {
    await api().put('/api/profile').set(alice.auth).send({ name: 'Alice', targetRole: 'Frontend Developer', yearsOfExperience: 2 });
    const partial = await api().put('/api/profile').set(alice.auth).send({ resumeText: 'React, TypeScript' });
    expect(partial.body).toMatchObject({ name: 'Alice', targetRole: 'Frontend Developer', yearsOfExperience: 2, resumeText: 'React, TypeScript' });

    const cleared = await api().put('/api/profile').set(alice.auth).send({ yearsOfExperience: null });
    expect(cleared.body.yearsOfExperience).toBeNull();
    expect(cleared.body.name).toBe('Alice');
    expect((await api().get('/api/profile').set(bob.auth)).body.name).toBe('');
  });

  it('validates avatar and experience fields', async () => {
    const preset = await api().put('/api/profile').set(alice.auth).send({ avatarPreset: 'preset-13' });
    expect(preset.status).toBe(400);
    expect(preset.body.message).toBe('Invalid avatar preset key: preset-13');
    expect((await api().put('/api/profile').set(alice.auth).send({ avatarPreset: 'preset-12' })).body.avatarPreset).toBe('preset-12');
    expect((await api().put('/api/profile').set(alice.auth).send({ avatarPreset: '' })).body.avatarPreset).toBeNull();

    const svg = await api().put('/api/profile').set(alice.auth).send({ avatarDataUrl: 'data:image/svg+xml;base64,AAAA' });
    expect(svg.status).toBe(400);
    const years = await api().put('/api/profile').set(alice.auth).send({ yearsOfExperience: 61 });
    expect(years.body.message).toBe('yearsOfExperience must be at most 60');
  });
});
