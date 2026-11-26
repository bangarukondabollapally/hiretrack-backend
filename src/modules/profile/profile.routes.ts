import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { currentUser } from '../../middleware/auth.js';
import { badRequest } from '../../lib/errors.js';
import { nowLocal } from '../../lib/dates.js';
import type { Profile } from '../../generated/prisma/client.js';

const AVATAR_MAX_LENGTH = 270_000;
const AVATAR_PREFIXES = ['data:image/jpeg;base64,', 'data:image/png;base64,', 'data:image/webp;base64,'];

/**
 * PUT /api/profile is a partial update: a field that is absent (or null) is left
 * unchanged. yearsOfExperience is the exception: sending it explicitly as null clears it.
 */
const profileSchema = z.object({
  name: z.string().max(100, 'name must not exceed 100 characters').nullish(),
  resumeText: z.string().max(60_000, 'resumeText must not exceed 60000 characters').nullish(),
  targetRole: z.string().max(255, 'targetRole must not exceed 255 characters').nullish(),
  yearsOfExperience: z.preprocess(
    (v) => (v === '' ? null : v),
    z.coerce
      .number({ error: 'yearsOfExperience must be a number' })
      .int('yearsOfExperience must be a whole number')
      .min(0, 'yearsOfExperience must be at least 0')
      .max(60, 'yearsOfExperience must be at most 60')
      .nullish(),
  ),
  experienceSummary: z.string().max(3000, 'experienceSummary must not exceed 3000 characters').nullish(),
  avatarPreset: z.string().nullish(),
  avatarDataUrl: z.string().max(AVATAR_MAX_LENGTH, 'avatarDataUrl must not exceed 270KB').nullish(),
});

function toProfileDto(profile: Profile | null) {
  return {
    name: profile?.name ?? '',
    resumeText: profile?.resumeText ?? '',
    targetRole: profile?.targetRole ?? '',
    yearsOfExperience: profile?.yearsOfExperience ?? null,
    experienceSummary: profile?.experienceSummary ?? '',
    avatarPreset: profile?.avatarPreset ?? null,
    avatarDataUrl: profile?.avatarDataUrl ?? null,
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

  const changes = {
    ...(input.name != null ? { name: input.name } : {}),
    ...(input.resumeText != null ? { resumeText: input.resumeText } : {}),
    ...(input.targetRole != null ? { targetRole: input.targetRole } : {}),
    ...(input.experienceSummary != null ? { experienceSummary: input.experienceSummary } : {}),
    ...(input.avatarPreset != null ? { avatarPreset: blankToNull(input.avatarPreset) } : {}),
    ...(input.avatarDataUrl != null ? { avatarDataUrl: blankToNull(input.avatarDataUrl) } : {}),
    ...('yearsOfExperience' in body ? { yearsOfExperience: input.yearsOfExperience ?? null } : {}),
  };

  const userId = currentUser(req).id;
  const now = nowLocal();
  const profile = await prisma.profile.upsert({
    where: { userId },
    update: { ...changes, updatedAt: now },
    create: { ...changes, userId, createdAt: now, updatedAt: now },
  });
  res.json(toProfileDto(profile));
});
