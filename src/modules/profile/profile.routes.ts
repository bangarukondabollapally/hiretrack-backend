import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { currentUser } from '../../middleware/auth.js';
import { badRequest } from '../../lib/errors.js';
import { nowLocal } from '../../lib/dates.js';
import { DEGREE_TYPES, STUDY_YEARS } from '../../lib/academics.js';
import { cleanSkillList, readSkillList, skillListSchema } from '../../lib/skills.js';
import type { Prisma, Profile } from '../../generated/prisma/client.js';

const AVATAR_MAX_LENGTH = 270_000;
const AVATAR_PREFIXES = ['data:image/jpeg;base64,', 'data:image/png;base64,', 'data:image/webp;base64,'];
const MAX_PROJECTS = 10;

const optionalNumberField = <T extends z.ZodType<number, unknown>>(schema: T) =>
  z.preprocess((v) => (v === '' ? null : v), schema.nullish());

const projectSchema = z.object({
  title: z
    .string({ error: 'Each project needs a title' })
    .trim()
    .min(1, 'Each project needs a title')
    .max(100, 'Project title must not exceed 100 characters'),
  techStack: skillListSchema('Project tech stack', 15).optional().default([]),
  description: z.string().max(1000, 'Project description must not exceed 1000 characters').nullish().transform((v) => v?.trim() || ''),
});
export type ProfileProject = z.infer<typeof projectSchema>;

/**
 * PUT /api/profile is a partial update:
 *  - absent (or null) text/list fields are left unchanged; '' or [] clears them;
 *  - numeric fields (yearsOfExperience, graduationYear, cgpa, activeBacklogs) are
 *    updated whenever the key is present, so an explicit null clears them.
 */
const profileSchema = z.object({
  name: z.string().max(100, 'name must not exceed 100 characters').nullish(),
  resumeText: z.string().max(60_000, 'resumeText must not exceed 60000 characters').nullish(),
  targetRole: z.string().max(255, 'targetRole must not exceed 255 characters').nullish(),
  yearsOfExperience: optionalNumberField(
    z.coerce
      .number({ error: 'yearsOfExperience must be a number' })
      .int('yearsOfExperience must be a whole number')
      .min(0, 'yearsOfExperience must be at least 0')
      .max(60, 'yearsOfExperience must be at most 60'),
  ),
  experienceSummary: z.string().max(3000, 'experienceSummary must not exceed 3000 characters').nullish(),
  avatarPreset: z.string().nullish(),
  avatarDataUrl: z.string().max(AVATAR_MAX_LENGTH, 'avatarDataUrl must not exceed 270KB').nullish(),

  skills: skillListSchema('skills', 60).nullish(),
  projects: z.array(projectSchema).max(MAX_PROJECTS, `projects must not contain more than ${MAX_PROJECTS} entries`).nullish(),
  degreeType: z
    .string()
    .nullish()
    .refine((v) => !v || DEGREE_TYPES.includes(v), { message: `degreeType must be one of: ${DEGREE_TYPES.join(', ')}` }),
  branch: z.string().max(50, 'branch must not exceed 50 characters').nullish(),
  yearOfStudy: z
    .string()
    .nullish()
    .refine((v) => !v || STUDY_YEARS.includes(v), { message: `yearOfStudy must be one of: ${STUDY_YEARS.join(', ')}` }),
  graduationYear: optionalNumberField(
    z.coerce
      .number({ error: 'graduationYear must be a number' })
      .int('graduationYear must be a whole number')
      .min(2000, 'graduationYear must be between 2000 and 2100')
      .max(2100, 'graduationYear must be between 2000 and 2100'),
  ),
  cgpa: optionalNumberField(
    z.coerce.number({ error: 'cgpa must be a number' }).min(0, 'cgpa must be between 0 and 10').max(10, 'cgpa must be between 0 and 10'),
  ),
  activeBacklogs: optionalNumberField(
    z.coerce
      .number({ error: 'activeBacklogs must be a number' })
      .int('activeBacklogs must be a whole number')
      .min(0, 'activeBacklogs cannot be negative')
      .max(50, 'activeBacklogs must be at most 50'),
  ),
});

/** Reads the projects JSON column defensively (legacy/malformed values become []). */
export function readProjects(value: unknown): ProfileProject[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((p) => projectSchema.safeParse(p))
    .filter((r) => r.success)
    .map((r) => r.data);
}

export function toProfileDto(profile: Profile | null) {
  return {
    name: profile?.name ?? '',
    resumeText: profile?.resumeText ?? '',
    targetRole: profile?.targetRole ?? '',
    yearsOfExperience: profile?.yearsOfExperience ?? null,
    experienceSummary: profile?.experienceSummary ?? '',
    avatarPreset: profile?.avatarPreset ?? null,
    avatarDataUrl: profile?.avatarDataUrl ?? null,
    skills: readSkillList(profile?.skills),
    projects: readProjects(profile?.projects),
    degreeType: profile?.degreeType ?? null,
    branch: profile?.branch ?? null,
    yearOfStudy: profile?.yearOfStudy ?? null,
    graduationYear: profile?.graduationYear ?? null,
    cgpa: profile?.cgpa ?? null,
    activeBacklogs: profile?.activeBacklogs ?? null,
  };
}

const blankToNull = (v: string) => (v.trim() ? v.trim() : null);

export const profileRouter = Router();

profileRouter.get('/', async (req, res) => {
  res.json(toProfileDto(await prisma.profile.findUnique({ where: { userId: currentUser(req).id } })));
});

profileRouter.put('/', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const input = profileSchema.parse(body);

  const preset = input.avatarPreset?.trim();
  if (preset && !/^preset-(1[0-2]|[1-9])$/.test(preset)) {
    throw badRequest(`Invalid avatar preset key: ${preset}`);
  }
  const dataUrl = input.avatarDataUrl?.trim();
  if (dataUrl && !AVATAR_PREFIXES.some((p) => dataUrl.startsWith(p))) {
    throw badRequest('avatarDataUrl must be a JPEG, PNG, or WebP base64 data URL');
  }

  const has = (key: string) => key in body;
  const changes: Prisma.ProfileUncheckedUpdateInput = {
    ...(input.name != null ? { name: input.name } : {}),
    ...(input.resumeText != null ? { resumeText: input.resumeText } : {}),
    ...(input.targetRole != null ? { targetRole: input.targetRole } : {}),
    ...(input.experienceSummary != null ? { experienceSummary: input.experienceSummary } : {}),
    ...(input.avatarPreset != null ? { avatarPreset: blankToNull(input.avatarPreset) } : {}),
    ...(input.avatarDataUrl != null ? { avatarDataUrl: blankToNull(input.avatarDataUrl) } : {}),
    ...(input.skills != null ? { skills: cleanSkillList(input.skills) } : {}),
    ...(input.projects != null ? { projects: input.projects } : {}),
    ...(input.degreeType != null ? { degreeType: blankToNull(input.degreeType) } : {}),
    ...(input.branch != null ? { branch: blankToNull(input.branch) } : {}),
    ...(input.yearOfStudy != null ? { yearOfStudy: blankToNull(input.yearOfStudy) } : {}),
    ...(has('yearsOfExperience') ? { yearsOfExperience: input.yearsOfExperience ?? null } : {}),
    ...(has('graduationYear') ? { graduationYear: input.graduationYear ?? null } : {}),
    ...(has('cgpa') ? { cgpa: input.cgpa ?? null } : {}),
    ...(has('activeBacklogs') ? { activeBacklogs: input.activeBacklogs ?? null } : {}),
  };

  const userId = currentUser(req).id;
  const now = nowLocal();
  const profile = await prisma.profile.upsert({
    where: { userId },
    update: { ...changes, updatedAt: now },
    create: { ...(changes as Prisma.ProfileUncheckedCreateInput), userId, createdAt: now, updatedAt: now },
  });
  res.json(toProfileDto(profile));
});
