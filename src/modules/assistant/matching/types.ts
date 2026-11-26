/**
 * Shapes of the deterministic assessment and of the guidance payload that is
 * streamed to the client and stored in chat_messages.metadata.
 * Keep in sync with frontend/src/assistant/guidance/.
 */

export type CriterionStatus = 'MET' | 'NOT_MET' | 'UNKNOWN';
export type EligibilityVerdict = 'ELIGIBLE' | 'NOT_ELIGIBLE' | 'UNCONFIRMED';
export type SkillStatus = 'MET' | 'PARTIAL' | 'GAP' | 'UNKNOWN';
export type SkillImportance = 'REQUIRED' | 'PREFERRED' | 'DESCRIBED';
export type ReadinessLevel = 'READY' | 'NEARLY_READY' | 'NOT_YET' | 'NOT_ELIGIBLE' | 'NEEDS_INFO';
export type Availability = 'OPEN' | 'CLOSED' | 'EXPIRED';
export type GuidanceIntent = 'DISCOVER' | 'READINESS' | 'UPSKILL' | 'COMPARE' | 'GENERAL';

export interface EligibilityCriterion {
  key: 'degree' | 'branch' | 'yearOfStudy' | 'graduationYear' | 'cgpa' | 'backlogs';
  label: string;
  requirement: string;
  studentValue: string | null;
  status: CriterionStatus;
}

export interface SkillAssessment {
  skill: string;
  importance: SkillImportance;
  status: SkillStatus;
  evidence: string;
}

export interface OpeningSummary {
  id: number;
  companyName: string;
  jobRole: string;
  jobType: string | null;
  location: string | null;
  workMode: string | null;
  packageDetails: string | null;
  deadline: string | null;
  availability: Availability;
  tracked: boolean;
  applicationId: number | null;
  applicationLink: string;
  description: string | null;
}

export interface OpeningAssessment {
  opening: OpeningSummary;
  eligibility: { verdict: EligibilityVerdict; criteria: EligibilityCriterion[] };
  skills: SkillAssessment[];
  skillSource: 'STRUCTURED' | 'DESCRIPTION' | 'NONE';
  readiness: { level: ReadinessLevel; reasons: string[] };
  counts: { required: number; met: number; partial: number; gaps: number; unknown: number };
}

export interface LearningPlanItem {
  skill: string;
  openingIds: number[];
  why: string;
  steps: string[];
  projectIdea: string | null;
}

export interface ProfileCompleteness {
  missing: string[]; // human labels of profile fields that would improve matching
}

/** Stored per assistant message; also sent in the `context` and `guidance` SSE events. */
export interface GuidancePayload {
  version: 1;
  intent: GuidanceIntent;
  /** Openings shown as cards, in display order (all verified HireTrack openings). */
  openings: OpeningAssessment[];
  /** Openings the user asked about directly (subset of `openings` ids). */
  focusIds: number[];
  /** Ordered references for follow-ups such as "the second one" (validated ids). */
  referencedOpeningIds: number[];
  learningPlan: LearningPlanItem[];
  suggestedQuestions: string[];
  profile: ProfileCompleteness;
  notices: string[];
  /** False until the AI part has been parsed and validated (context event). */
  complete: boolean;
}
