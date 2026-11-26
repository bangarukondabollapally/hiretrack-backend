import type { Profile } from '../../../generated/prisma/client.js';
import { readSkillList } from '../../../lib/skills.js';
import { readProjects, type ProfileProject } from '../../profile/profile.routes.js';
import { normalizeSkill, type NormalizedSkill } from './skillCatalog.js';

/** Everything the matcher knows about the student, derived only from their own profile. */
export interface StudentSnapshot {
  name: string | null;
  targetRole: string | null;
  yearsOfExperience: number | null;
  skills: NormalizedSkill[];
  projects: ProfileProject[];
  education: {
    degreeType: string | null;
    branch: string | null;
    yearOfStudy: string | null;
    graduationYear: number | null;
    cgpa: number | null;
    activeBacklogs: number | null;
  };
  resumeText: string;
  experienceSummary: string;
  /** True when the profile holds any skill evidence at all (skills, projects, resume or summary). */
  hasSkillEvidence: boolean;
  missing: string[];
}

export function buildStudentSnapshot(profile: Profile | null): StudentSnapshot {
  const skills = readSkillList(profile?.skills).map(normalizeSkill);
  const projects = readProjects(profile?.projects);
  const resumeText = profile?.resumeText?.trim() ?? '';
  const experienceSummary = profile?.experienceSummary?.trim() ?? '';
  const education = {
    degreeType: profile?.degreeType ?? null,
    branch: profile?.branch ?? null,
    yearOfStudy: profile?.yearOfStudy ?? null,
    graduationYear: profile?.graduationYear ?? null,
    cgpa: profile?.cgpa ?? null,
    activeBacklogs: profile?.activeBacklogs ?? null,
  };

  const missing: string[] = [];
  if (skills.length === 0) missing.push('skills');
  if (!education.degreeType) missing.push('degree');
  if (!education.branch) missing.push('branch');
  if (!education.yearOfStudy) missing.push('year of study');
  if (education.cgpa == null) missing.push('CGPA');
  if (education.activeBacklogs == null) missing.push('active backlogs');
  if (projects.length === 0) missing.push('projects');
  if (!resumeText) missing.push('resume');

  return {
    name: profile?.name?.trim() || null,
    targetRole: profile?.targetRole?.trim() || null,
    yearsOfExperience: profile?.yearsOfExperience ?? null,
    skills,
    projects,
    education,
    resumeText,
    experienceSummary,
    hasSkillEvidence: skills.length > 0 || projects.length > 0 || !!resumeText || !!experienceSummary,
    missing,
  };
}
