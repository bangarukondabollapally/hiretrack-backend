import { z } from 'zod';
import { registerSchema, loginSchema } from '../modules/auth/auth.service.js';
import { applicationSchema } from '../modules/applications/applications.service.js';
import { interviewSchema } from '../modules/interviews/interviews.service.js';
import { openingSchema } from '../modules/openings/openings.service.js';
import { chatRequestSchema } from '../modules/assistant/chat.service.js';

/**
 * OpenAPI 3.1 document. Request-body schemas are generated from the same Zod
 * schemas the routes validate with, so the docs cannot drift from validation.
 * Full response shapes are documented in docs/API.md.
 */

const jsonSchema = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'draft-2020-12' });

const body = (schema: z.ZodType) => ({
  required: true,
  content: { 'application/json': { schema: jsonSchema(schema) } },
});

const tagSchema = z.object({ name: z.string() });
const titleSchema = z.object({ title: z.string().optional() });
const profileSchema = z.object({
  name: z.string().optional(),
  resumeText: z.string().optional(),
  targetRole: z.string().optional(),
  yearsOfExperience: z.number().int().min(0).max(60).nullable().optional(),
  experienceSummary: z.string().max(3000).optional(),
  avatarPreset: z.string().optional(),
  avatarDataUrl: z.string().optional(),
  skills: z.array(z.string().max(50)).max(60).optional(),
  projects: z
    .array(z.object({ title: z.string().max(100), techStack: z.array(z.string()).max(15).optional(), description: z.string().max(1000).optional() }))
    .max(10)
    .optional(),
  degreeType: z.string().optional(),
  branch: z.string().max(50).optional(),
  yearOfStudy: z.enum(['1st Year', '2nd Year', '3rd Year', '4th Year', '5th Year', 'Graduated']).optional(),
  graduationYear: z.number().int().min(2000).max(2100).nullable().optional(),
  cgpa: z.number().min(0).max(10).nullable().optional(),
  activeBacklogs: z.number().int().min(0).max(50).nullable().optional(),
});

const idParam = (name: string) => ({ name, in: 'path', required: true, schema: { type: 'integer', minimum: 1 } });

type Op = {
  summary: string;
  tag: string;
  status?: number;
  body?: ReturnType<typeof body>;
  params?: object[];
  query?: object[];
  public?: boolean;
  admin?: boolean;
};

const routes: Record<string, Partial<Record<'get' | 'post' | 'put' | 'delete', Op>>> = {
  '/api/health': { get: { summary: 'Liveness check', tag: 'System', public: true } },
  '/api/auth/register': { post: { summary: 'Register an account', tag: 'Auth', status: 201, body: body(registerSchema), public: true } },
  '/api/auth/login': { post: { summary: 'Log in and receive a JWT', tag: 'Auth', body: body(loginSchema), public: true } },

  '/api/applications': {
    get: { summary: "List the current user's applications", tag: 'Applications' },
    post: { summary: 'Create an application', tag: 'Applications', status: 201, body: body(applicationSchema) },
  },
  '/api/applications/{id}': {
    get: { summary: 'Get an application with tags and interviews', tag: 'Applications', params: [idParam('id')] },
    put: { summary: 'Update an application', tag: 'Applications', params: [idParam('id')], body: body(applicationSchema) },
    delete: { summary: 'Delete an application and its interviews', tag: 'Applications', status: 204, params: [idParam('id')] },
  },
  '/api/applications/{applicationId}/interviews': {
    get: { summary: 'List interviews for an application', tag: 'Interviews', params: [idParam('applicationId')] },
    post: { summary: 'Add an interview round', tag: 'Interviews', status: 201, params: [idParam('applicationId')], body: body(interviewSchema) },
  },
  '/api/applications/{applicationId}/interviews/{id}': {
    put: { summary: 'Update an interview round', tag: 'Interviews', params: [idParam('applicationId'), idParam('id')], body: body(interviewSchema) },
    delete: { summary: 'Delete an interview round', tag: 'Interviews', status: 204, params: [idParam('applicationId'), idParam('id')] },
  },
  '/api/interviews': {
    get: {
      summary: "List all of the user's interviews",
      tag: 'Interviews',
      query: [
        { name: 'scope', in: 'query', schema: { type: 'string', enum: ['all', 'upcoming', 'past'] } },
        { name: 'applicationId', in: 'query', schema: { type: 'integer' } },
        { name: 'outcome', in: 'query', schema: { type: 'string', enum: ['PENDING', 'PASSED', 'FAILED', 'CANCELLED'] } },
      ],
    },
  },
  '/api/tags': {
    get: { summary: "List the user's tags", tag: 'Tags' },
    post: { summary: 'Create (or reuse) a tag', tag: 'Tags', status: 201, body: body(tagSchema) },
  },
  '/api/applications/{applicationId}/tags/{tagId}': {
    post: { summary: 'Attach a tag to an application', tag: 'Tags', params: [idParam('applicationId'), idParam('tagId')] },
    delete: { summary: 'Detach a tag from an application', tag: 'Tags', status: 204, params: [idParam('applicationId'), idParam('tagId')] },
  },
  '/api/dashboard': { get: { summary: 'Status counts, upcoming interviews and follow-ups', tag: 'Dashboard' } },

  '/api/openings': {
    get: {
      summary: 'List placement openings (open and not expired by default)',
      tag: 'Openings',
      query: [{ name: 'includeClosed', in: 'query', schema: { type: 'boolean' } }],
    },
  },
  '/api/openings/tracked': { get: { summary: 'Openings tracked by the current user', tag: 'Openings' } },
  '/api/openings/{id}': { get: { summary: 'Get a placement opening', tag: 'Openings', params: [idParam('id')] } },
  '/api/openings/{id}/track': {
    post: { summary: 'Track an opening', tag: 'Openings', params: [idParam('id')] },
    delete: { summary: 'Stop tracking an opening', tag: 'Openings', params: [idParam('id')] },
  },
  '/api/admin/openings': {
    get: { summary: 'List all openings (admin)', tag: 'Admin', admin: true },
    post: { summary: 'Create an opening (admin)', tag: 'Admin', status: 201, body: body(openingSchema), admin: true },
  },
  '/api/admin/openings/{id}': {
    put: { summary: 'Update an opening (admin)', tag: 'Admin', params: [idParam('id')], body: body(openingSchema), admin: true },
    delete: { summary: 'Delete an opening (admin)', tag: 'Admin', status: 204, params: [idParam('id')], admin: true },
  },
  '/api/admin/openings/{id}/close': { put: { summary: 'Close an opening (admin)', tag: 'Admin', params: [idParam('id')], admin: true } },

  '/api/profile': {
    get: { summary: "Get the current user's profile", tag: 'Profile' },
    put: { summary: 'Partially update the profile', tag: 'Profile', body: body(profileSchema) },
  },

  '/api/assistant/chat': { post: { summary: 'Ask the AI career assistant (single response)', tag: 'Assistant', body: body(chatRequestSchema) } },
  '/api/assistant/chat/stream': {
    post: { summary: 'Ask the AI career assistant (Server-Sent Events stream)', tag: 'Assistant', body: body(chatRequestSchema) },
  },
  '/api/assistant/conversations': {
    get: { summary: 'List conversations', tag: 'Assistant' },
    post: { summary: 'Create a conversation', tag: 'Assistant', status: 201, body: body(titleSchema) },
  },
  '/api/assistant/conversations/{id}': {
    put: { summary: 'Rename a conversation', tag: 'Assistant', params: [idParam('id')], body: body(titleSchema) },
    delete: { summary: 'Delete a conversation and its messages', tag: 'Assistant', status: 204, params: [idParam('id')] },
  },
  '/api/assistant/conversations/{id}/messages': {
    get: { summary: 'List messages in a conversation', tag: 'Assistant', params: [idParam('id')] },
  },
};

const errorRef = { $ref: '#/components/schemas/Error' };

export function buildOpenApiDocument() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [path, ops] of Object.entries(routes)) {
    paths[path] = {};
    for (const [method, op] of Object.entries(ops)) {
      const status = String(op.status ?? 200);
      const responses: Record<string, unknown> = {
        [status]: { description: status === '204' ? 'No content' : 'Success' },
        '400': { description: 'Validation error', content: { 'application/json': { schema: errorRef } } },
      };
      if (!op.public) responses['401'] = { description: 'Missing or invalid token' };
      if (op.admin) responses['403'] = { description: 'Admin role required' };
      paths[path][method] = {
        summary: op.summary,
        tags: [op.tag],
        ...(op.public ? { security: [] } : {}),
        ...(op.params || op.query ? { parameters: [...(op.params ?? []), ...(op.query ?? [])] } : {}),
        ...(op.body ? { requestBody: op.body } : {}),
        responses,
      };
    }
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'HireTrack API',
      version: '2.0.0',
      description: 'HireTrack — AI-powered job application management. Full response shapes: docs/API.md.',
    },
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: {
        Error: {
          type: 'object',
          properties: { status: { type: 'integer' }, message: { type: 'string' }, timestamp: { type: 'string', format: 'date-time' } },
        },
      },
    },
    paths,
  };
}
