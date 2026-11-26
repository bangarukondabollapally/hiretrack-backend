import type { GuidanceIntent } from './matching/types.js';

/**
 * Deterministic intent detection and opening-reference resolution. The UI sends
 * an explicit intent/openingIds for button actions; free text is interpreted here
 * so that follow-ups ("the second one", "both", "#12", "Acme") resolve against
 * the openings the previous answer actually referenced.
 */

export const INTENTS = ['DISCOVER', 'READINESS', 'UPSKILL', 'COMPARE', 'GENERAL'] as const;

const PATTERNS: [GuidanceIntent, RegExp][] = [
  ['COMPARE', /\b(compare|comparison|versus|vs\.?|difference between|better fit|which (one|of (these|them|the two)) (is|should))\b/i],
  ['UPSKILL', /\b(learn|learning|upskill|upskilling|improve|skill ?gaps?|gaps?|roadmap|study plan|courses?|what should i (study|focus on|work on)|prepare (myself )?for)\b/i],
  ['READINESS', /\b(ready|readiness|eligible|eligibility|qualify|qualified|my chances?|good fit|fit for|am i a (good )?(fit|match)|can i apply|should i apply)\b/i],
  ['DISCOVER', /\b(openings?|internships?|jobs?|roles?|opportunit(y|ies)|positions?|suit(able|s)?|recommend|available|hiring|vacanc(y|ies)|prioriti[sz]e)\b/i],
];

export function detectIntent(message: string, explicit?: GuidanceIntent | null): GuidanceIntent {
  if (explicit) return explicit;
  return PATTERNS.find(([, re]) => re.test(message))?.[0] ?? 'GENERAL';
}

const ORDINALS: Record<string, number> = {
  first: 0, '1st': 0, second: 1, '2nd': 1, third: 2, '3rd': 2, fourth: 3, '4th': 3, fifth: 4, '5th': 4,
};
const NOUN = '(?:one|opening|option|role|job|internship|company|position|listing|recommendation)';

export interface ReferenceCandidate {
  id: number;
  companyName: string;
}

/** Returns referenced opening ids in the order they were referred to (unvalidated against access). */
export function resolveOpeningReferences(
  message: string,
  opts: { explicitIds?: number[] | null; previousRefs: number[]; candidates: ReferenceCandidate[] },
): number[] {
  const out: number[] = [];
  const add = (id: number | undefined) => {
    if (id != null && Number.isInteger(id) && id > 0 && !out.includes(id)) out.push(id);
  };
  const text = message.toLowerCase();
  const prev = opts.previousRefs;

  for (const id of opts.explicitIds ?? []) add(id);

  // "#12", "opening 12", "opening #12"
  for (const m of text.matchAll(/(?:opening\s*#?\s*|#)(\d{1,9})\b/g)) add(Number(m[1]));

  if (prev.length) {
    // "the second one", "second opening", "the 2nd", "option 2", "number 3"
    const ordinalRe = new RegExp(`\\b(?:the\\s+(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|last)\\b|(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|last)\\s+${NOUN}s?\\b)`, 'g');
    for (const m of text.matchAll(ordinalRe)) {
      const word = m[1] ?? m[2];
      add(word === 'last' ? prev[prev.length - 1] : prev[ORDINALS[word]]);
    }
    for (const m of text.matchAll(/\b(?:option|number|no\.)\s*(\d)\b/g)) add(prev[Number(m[1]) - 1]);

    if (/\b(both|all of them|each of them|these|those|them all|all three|the two)\b/.test(text)) {
      prev.slice(0, 4).forEach(add);
    } else if (prev.length === 1 && /\b(it|this one|that one|this opening|that opening|this role|that role)\b/.test(text)) {
      add(prev[0]);
    }
  }

  // Company names (whole-word, ≥3 chars) of openings the student can see
  for (const c of opts.candidates) {
    const name = c.companyName.trim().toLowerCase();
    if (name.length >= 3 && new RegExp(`(?<![a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(text)) add(c.id);
  }
  return out;
}
