import { z } from 'zod';
import { normalizeSkill } from './matching/skillCatalog.js';
import type { LearningPlanItem, OpeningAssessment } from './matching/types.js';

/**
 * The model answers in prose and may append ONE fenced block:
 *
 *   ```hiretrack
 *   {"openingIds":[12,7],"learningPlan":[...],"suggestedQuestions":[...]}
 *   ```
 *
 * The block is never shown to the user: `GuidanceStreamFilter` withholds it from
 * the token stream, and `parseAiGuidance` + `validateAiGuidance` accept only
 * well-formed data that refers to openings and skills the server provided.
 */

export const GUIDANCE_FENCE = '```hiretrack';

/** Splits a token stream into visible prose and the hidden guidance block (marker may span chunks). */
export class GuidanceStreamFilter {
  private pending = '';
  private block: string | null = null;

  /** Returns the text that is safe to show now. */
  push(chunk: string): string {
    if (this.block !== null) {
      this.block += chunk;
      return '';
    }
    this.pending += chunk;
    const idx = this.pending.indexOf(GUIDANCE_FENCE);
    if (idx >= 0) {
      const visible = this.pending.slice(0, idx);
      this.block = this.pending.slice(idx + GUIDANCE_FENCE.length);
      this.pending = '';
      return visible;
    }
    // Hold back a suffix that could be the start of the fence.
    let hold = 0;
    for (let n = Math.min(GUIDANCE_FENCE.length - 1, this.pending.length); n > 0; n--) {
      if (GUIDANCE_FENCE.startsWith(this.pending.slice(-n))) {
        hold = n;
        break;
      }
    }
    const visible = this.pending.slice(0, this.pending.length - hold);
    this.pending = this.pending.slice(this.pending.length - hold);
    return visible;
  }

  /** Flushes held-back text; returns it plus the raw guidance block (if any). */
  end(): { visible: string; block: string | null } {
    const visible = this.pending;
    this.pending = '';
    return { visible, block: this.block };
  }
}

/** Separates prose from a trailing guidance block in a complete (non-streamed) reply. */
export function splitReply(reply: string): { prose: string; block: string | null } {
  const filter = new GuidanceStreamFilter();
  const head = filter.push(reply);
  const { visible, block } = filter.end();
  return { prose: (head + visible).trimEnd(), block };
}

const shortText = (max: number) => z.string().trim().min(1).max(max);

const aiGuidanceSchema = z.object({
  openingIds: z.array(z.coerce.number().int().positive()).max(10).optional().default([]),
  learningPlan: z
    .array(
      z.object({
        skill: shortText(60),
        openingIds: z.array(z.coerce.number().int().positive()).max(5).optional().default([]),
        why: shortText(400),
        steps: z.array(shortText(300)).min(1).max(6),
        projectIdea: shortText(400).nullish(),
      }),
    )
    .max(6)
    .optional()
    .default([]),
  suggestedQuestions: z.array(shortText(140)).max(4).optional().default([]),
});
export type AiGuidance = z.infer<typeof aiGuidanceSchema>;

/** Parses the hidden block; returns null for missing or malformed output (never throws). */
export function parseAiGuidance(block: string | null): AiGuidance | null {
  if (!block) return null;
  const body = block.replace(/```\s*$/, '').trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = aiGuidanceSchema.safeParse(JSON.parse(body.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Opening ids cited in prose as "Opening #12", in order of first appearance. */
export function idsCitedInProse(prose: string): number[] {
  const ids: number[] = [];
  for (const m of prose.matchAll(/Opening\s*#(\d{1,9})/gi)) {
    const id = Number(m[1]);
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Skill statuses that justify upskilling advice. MET needs none; UNKNOWN is missing profile data, not a gap. */
const LEARNABLE = new Set(['GAP', 'PARTIAL']);

/**
 * Keeps only references to openings the server gave the model, and learning-plan
 * items for skills that one of those openings requires AND the student has not
 * shown (GAP) or only mentioned (PARTIAL).
 */
export function validateAiGuidance(ai: AiGuidance, allowedIds: Set<number>, assessments: OpeningAssessment[]) {
  const openingIds = ai.openingIds.filter((id) => allowedIds.has(id)).filter((id, i, arr) => arr.indexOf(id) === i);

  const learnableByOpening = new Map(
    assessments.map((a) => [a.opening.id, new Set(a.skills.filter((s) => LEARNABLE.has(s.status)).map((s) => normalizeSkill(s.skill).key))]),
  );
  const allLearnable = new Set([...learnableByOpening.values()].flatMap((set) => [...set]));

  const learningPlan: LearningPlanItem[] = [];
  for (const item of ai.learningPlan) {
    const key = normalizeSkill(item.skill).key;
    if (!allLearnable.has(key)) continue; // not an unmet requirement of any opening we discussed
    const ids = item.openingIds.filter((id) => allowedIds.has(id) && learnableByOpening.get(id)?.has(key));
    learningPlan.push({ skill: item.skill, openingIds: ids, why: item.why, steps: item.steps, projectIdea: item.projectIdea ?? null });
  }

  return { openingIds, learningPlan, suggestedQuestions: ai.suggestedQuestions };
}
