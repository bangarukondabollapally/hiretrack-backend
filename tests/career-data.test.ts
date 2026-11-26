import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma.js';
import { ADDITIVE_COLUMNS, upgradeSchema } from '../src/db/schemaUpgrade.js';
import { api, createUser, resetDb, validOpening, type TestUser } from './helpers.js';

let student: TestUser;
let admin: TestUser;

beforeEach(async () => {
  await resetDb();
  student = await createUser('student@test.local');
  admin = await createUser('cell@test.local', 'ADMIN');
});

describe('career profile fields', () => {
  it('saves skills, education and projects with partial-update semantics', async () => {
    const saved = await api()
      .put('/api/profile')
      .set(student.auth)
      .send({
        skills: [' React ', 'react', 'Node.js', ''],
        degreeType: 'B.Tech / B.E.',
        branch: 'CSE',
        yearOfStudy: '3rd Year',
        graduationYear: '2027',
        cgpa: '8.4',
        activeBacklogs: 0,
        projects: [{ title: 'Movie search', techStack: ['React', 'REST'], description: 'Uses a public API' }],
      });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      skills: ['React', 'Node.js'],
      degreeType: 'B.Tech / B.E.',
      branch: 'CSE',
      yearOfStudy: '3rd Year',
      graduationYear: 2027,
      cgpa: 8.4,
      activeBacklogs: 0,
      projects: [{ title: 'Movie search', techStack: ['React', 'REST'], description: 'Uses a public API' }],
    });

    const untouched = await api().put('/api/profile').set(student.auth).send({ targetRole: 'Frontend Developer' });
    expect(untouched.body).toMatchObject({ skills: ['React', 'Node.js'], cgpa: 8.4, degreeType: 'B.Tech / B.E.' });

    const cleared = await api().put('/api/profile').set(student.auth).send({ skills: [], cgpa: null, branch: '', projects: [] });
    expect(cleared.body).toMatchObject({ skills: [], cgpa: null, branch: null, projects: [], degreeType: 'B.Tech / B.E.' });
  });

  it('validates the new fields', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ degreeType: 'PhD' }, 'degreeType must be one of'],
      [{ yearOfStudy: '7th Year' }, 'yearOfStudy must be one of'],
      [{ cgpa: 11 }, 'cgpa must be between 0 and 10'],
      [{ activeBacklogs: -1 }, 'activeBacklogs cannot be negative'],
      [{ graduationYear: 1990 }, 'graduationYear must be between 2000 and 2100'],
      [{ skills: 'React' }, 'skills must be a list of skills'],
      [{ skills: ['x'.repeat(51)] }, 'each skill must not exceed 50 characters'],
      [{ projects: [{ title: '' }] }, 'Each project needs a title'],
      [{ projects: Array.from({ length: 11 }, (_, i) => ({ title: `P${i}` })) }, 'projects must not contain more than 10 entries'],
    ];
    for (const [body, message] of cases) {
      const res = await api().put('/api/profile').set(student.auth).send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.message).toContain(message);
    }
  });
});

describe('opening skill requirements', () => {
  it('stores required/preferred skills and keeps them when an update omits them', async () => {
    const created = await api()
      .post('/api/admin/openings')
      .set(admin.auth)
      .send({ ...validOpening, requiredSkills: ['React', ' react ', 'TypeScript'], preferredSkills: ['Jest'] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ requiredSkills: ['React', 'TypeScript'], preferredSkills: ['Jest'] });

    const legacyUpdate = await api().put(`/api/admin/openings/${created.body.id}`).set(admin.auth).send({ ...validOpening, jobRole: 'Renamed' });
    expect(legacyUpdate.body).toMatchObject({ jobRole: 'Renamed', requiredSkills: ['React', 'TypeScript'], preferredSkills: ['Jest'] });

    const cleared = await api().put(`/api/admin/openings/${created.body.id}`).set(admin.auth).send({ ...validOpening, requiredSkills: [] });
    expect(cleared.body.requiredSkills).toEqual([]);

    const student_view = await api().get(`/api/openings/${created.body.id}`).set(student.auth);
    expect(student_view.body.preferredSkills).toEqual(['Jest']);

    const tooMany = await api()
      .post('/api/admin/openings')
      .set(admin.auth)
      .send({ ...validOpening, requiredSkills: Array.from({ length: 31 }, (_, i) => `Skill ${i}`) });
    expect(tooMany.status).toBe(400);
  });
});

describe('additive schema upgrade', () => {
  it('adds only missing nullable columns and is idempotent', async () => {
    expect(process.env.DB_NAME).toMatch(/_test$/); // destructive setup below is test-DB only
    await prisma.$executeRawUnsafe('ALTER TABLE `profiles` DROP COLUMN `branch`');
    await prisma.$executeRawUnsafe('ALTER TABLE `chat_messages` DROP COLUMN `metadata`');

    expect(await upgradeSchema()).toEqual(['profiles.branch', 'chat_messages.metadata']);
    expect(await upgradeSchema()).toEqual([]);

    const cols = await prisma.$queryRaw<{ c: string; n: string }[]>`
      SELECT COLUMN_NAME AS c, IS_NULLABLE AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'profiles' AND COLUMN_NAME = 'branch'`;
    expect(cols).toEqual([{ c: 'branch', n: 'YES' }]);
    expect(ADDITIVE_COLUMNS.every((c) => /NULL$/.test(c.definition) && !/NOT NULL/.test(c.definition))).toBe(true);
  });
});
