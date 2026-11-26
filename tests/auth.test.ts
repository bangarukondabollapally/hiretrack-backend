import { beforeEach, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { prisma } from '../src/db/prisma.js';
import { provisionAdmins } from '../src/modules/auth/auth.service.js';
import { api, createUser, resetDb } from './helpers.js';

const SECRET = process.env.JWT_SECRET!;

beforeEach(resetDb);

describe('POST /api/auth/register', () => {
  it('creates a USER with a lower-cased email', async () => {
    const res = await api().post('/api/auth/register').send({ email: 'New.Student@Test.local', password: 'password123' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: expect.any(Number), email: 'new.student@test.local', role: 'USER' });
  });

  it.each([
    ['ADMIN', { role: 'ADMIN' }],
    ['lower-case admin', { role: 'admin' }],
    ['PLACEMENT_CELL', { role: 'PLACEMENT_CELL' }],
    ['role array', { role: ['ADMIN'] }],
    ['role object', { role: { name: 'ADMIN' } }],
    ['extra privilege fields', { isAdmin: true, authorities: ['ROLE_ADMIN'], roles: ['ADMIN'] }],
  ])('ignores role escalation attempts (%s): always creates a student', async (_label, extra) => {
    const email = `escalate.${Math.random().toString(36).slice(2)}@test.local`;
    const res = await api().post('/api/auth/register').send({ email, password: 'password123', ...extra });
    expect(res.status).toBe(201);
    expect(res.body.role).toBe('USER');

    const stored = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(stored.role).toBe('USER');

    const login = await api().post('/api/auth/login').send({ email, password: 'password123' });
    expect(login.body.role).toBe('USER');
    const admin = await api().get('/api/admin/openings').set('Authorization', `Bearer ${login.body.token}`);
    expect(admin.status).toBe(403);
  });

  it('still makes configured ADMIN_EMAIL accounts admins (case-insensitive)', async () => {
    const res = await api().post('/api/auth/register').send({ email: 'Placement.Admin@test.local', password: 'password123', role: 'USER' });
    expect(res.status).toBe(201);
    expect(res.body.role).toBe('ADMIN');
    const login = await api().post('/api/auth/login').send({ email: 'placement.admin@test.local', password: 'password123' });
    expect((await api().get('/api/admin/openings').set('Authorization', `Bearer ${login.body.token}`)).status).toBe(200);
  });

  it('rejects duplicates, short passwords and invalid emails', async () => {
    await api().post('/api/auth/register').send({ email: 'dup@test.local', password: 'password123' });
    const dup = await api().post('/api/auth/register').send({ email: 'DUP@test.local', password: 'password123' });
    expect(dup.status).toBe(409);
    expect(dup.body).toMatchObject({ status: 409, message: 'Email already registered: dup@test.local' });

    const short = await api().post('/api/auth/register').send({ email: 'a@test.local', password: 'short' });
    expect(short.status).toBe(400);
    expect(short.body.message).toBe('Password must be at least 8 characters');

    const bad = await api().post('/api/auth/register').send({ email: 'not-an-email', password: 'password123' });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe('Email must be a valid email address');
  });
});

describe('POST /api/auth/login', () => {
  it('returns a token with the claims the frontend decodes', async () => {
    await api().post('/api/auth/register').send({ email: 'login@test.local', password: 'password123' });
    const res = await api().post('/api/auth/login').send({ email: 'Login@test.local', password: 'password123' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ userId: expect.any(Number), email: 'login@test.local', role: 'USER' });
    const claims = jwt.verify(res.body.token, SECRET) as jwt.JwtPayload;
    expect(claims).toMatchObject({ sub: 'login@test.local', userId: res.body.userId, role: 'USER' });
    expect(claims.exp! - claims.iat!).toBe(3600);
  });

  it('rejects a wrong password or unknown email with the same 401', async () => {
    await api().post('/api/auth/register').send({ email: 'login2@test.local', password: 'password123' });
    const wrong = await api().post('/api/auth/login').send({ email: 'login2@test.local', password: 'nope-nope' });
    const unknown = await api().post('/api/auth/login').send({ email: 'ghost@test.local', password: 'password123' });
    for (const res of [wrong, unknown]) {
      expect(res.status).toBe(401);
      expect(res.body.message).toBe('Invalid email or password');
    }
  });
});

describe('authentication middleware', () => {
  it('rejects missing, malformed, tampered and expired tokens', async () => {
    const user = await createUser('mw@test.local');
    expect((await api().get('/api/applications')).status).toBe(401);
    expect((await api().get('/api/applications').set('Authorization', 'Bearer garbage')).status).toBe(401);
    const tampered = jwt.sign({ userId: Number(user.id), role: 'ADMIN' }, 'some-other-secret-that-is-long-enough!!', { subject: user.email });
    expect((await api().get('/api/applications').set('Authorization', `Bearer ${tampered}`)).status).toBe(401);
    const expired = jwt.sign({ userId: Number(user.id), role: 'USER' }, SECRET, { subject: user.email, expiresIn: -10 });
    expect((await api().get('/api/applications').set('Authorization', `Bearer ${expired}`)).status).toBe(401);
  });

  it('accepts HS512 tokens issued by the previous backend (sessions survive the migration)', async () => {
    const user = await createUser('legacy@test.local');
    const legacy = jwt.sign({ userId: Number(user.id), role: 'USER' }, SECRET, { subject: user.email, algorithm: 'HS512' });
    expect((await api().get('/api/applications').set('Authorization', `Bearer ${legacy}`)).status).toBe(200);
  });

  it('rejects tokens for deleted accounts and reads the role from the database, not the token', async () => {
    const user = await createUser('student@test.local', 'USER');
    const forgedRole = jwt.sign({ userId: Number(user.id), role: 'ADMIN' }, SECRET, { subject: user.email });
    const res = await api().get('/api/admin/openings').set('Authorization', `Bearer ${forgedRole}`);
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('Access Denied: Admin role required');

    await prisma.user.delete({ where: { id: user.id } });
    expect((await api().get('/api/applications').set(user.auth)).status).toBe(401);
  });

  it('keeps health and docs public', async () => {
    expect((await api().get('/api/health')).body).toEqual({ status: 'UP' });
    expect((await api().get('/actuator/health')).body).toEqual({ status: 'UP' });
    const docs = await api().get('/v3/api-docs');
    expect(docs.status).toBe(200);
    expect(docs.body.paths['/api/applications']).toBeDefined();
  });
});

describe('admin provisioning', () => {
  it('creates configured admins and promotes existing accounts', async () => {
    await createUser('placement.admin@test.local', 'USER');
    await provisionAdmins();
    const admin = await prisma.user.findUnique({ where: { email: 'placement.admin@test.local' } });
    expect(admin?.role).toBe('ADMIN');
  });
});
