import { z } from 'zod';

const MAX_SKILL_LENGTH = 50;

/** Trims, collapses whitespace and removes case-insensitive duplicates, keeping first spelling. */
export function cleanSkillList(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const skill = raw.replace(/\s+/g, ' ').trim();
    if (!skill) continue;
    const key = skill.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(skill);
  }
  return out;
}

/** Zod schema for a user-entered skill list (array of short strings). */
export const skillListSchema = (field: string, maxItems: number) =>
  z
    .array(z.string().max(MAX_SKILL_LENGTH, `${field}: each skill must not exceed ${MAX_SKILL_LENGTH} characters`), {
      error: `${field} must be a list of skills`,
    })
    .max(maxItems, `${field} must not contain more than ${maxItems} skills`)
    .transform(cleanSkillList);

/** Reads a JSON column that should hold string[]; tolerates null or malformed legacy values. */
export function readSkillList(value: unknown): string[] {
  return Array.isArray(value) ? cleanSkillList(value.filter((v): v is string => typeof v === 'string')) : [];
}
