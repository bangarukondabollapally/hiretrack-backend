import { describe, expect, it } from 'vitest';
import type { PlacementOpening, Profile } from '../src/generated/prisma/client.js';
import { findSkillMentions, normalizeSkill, textMentionsSkill } from '../src/modules/assistant/matching/skillCatalog.js';
import { buildStudentSnapshot } from '../src/modules/assistant/matching/student.js';
import { assessOpening, evaluateEligibility } from '../src/modules/assistant/matching/assess.js';

const today = new Date(Date.UTC(2026, 10, 26));
const ctx = { today, trackedIds: new Set<bigint>(), applicationByOpening: new Map<bigint, bigint>() };

function opening(overrides: Partial<PlacementOpening> = {}): PlacementOpening {
  return {
    id: 1n,
    companyName: 'Acme',
    jobRole: 'Frontend Intern',
    jobType: 'Internship',
    location: null,
    workMode: null,
    packageDetails: null,
    eligibility: null,
    degree: null,
    degreeTypes: null,
    eligibleBranches: null,
    graduationYearStart: null,
    graduationYearEnd: null,
    yearOfStudy: 'All Years',
    minCgpa: null,
    maxBacklogs: null,
    createdByUserId: null,
    deadline: null,
    description: null,
    applicationLink: 'https://acme.example',
    status: 'OPEN',
    createdAt: today,
    updatedAt: today,
    requiredSkills: null,
    preferredSkills: null,
    ...overrides,
  };
}

function profile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: 1n,
    userId: 1n,
    name: 'Riya',
    resumeText: null,
    targetRole: null,
    yearsOfExperience: null,
    experienceSummary: null,
    avatarPreset: null,
    avatarDataUrl: null,
    createdAt: today,
    updatedAt: today,
    skills: null,
    projects: null,
    degreeType: null,
    branch: null,
    yearOfStudy: null,
    graduationYear: null,
    cgpa: null,
    activeBacklogs: null,
    ...overrides,
  };
}

const completeEducation = { degreeType: 'B.Tech / B.E.', branch: 'CSE', yearOfStudy: '3rd Year', cgpa: 8.1, activeBacklogs: 0 };

describe('skill normalisation', () => {
  it('maps common spellings onto one canonical skill', () => {
    expect(normalizeSkill('ReactJS')).toEqual({ key: 'react', label: 'React' });
    expect(normalizeSkill('react.js').key).toBe('react');
    expect(normalizeSkill('Node').key).toBe('node.js');
    expect(normalizeSkill(' JS ').key).toBe('javascript');
    expect(normalizeSkill('Salesforce')).toEqual({ key: 'salesforce', label: 'Salesforce' });
  });

  it('detects skills in prose without ambiguous false positives', () => {
    expect(textMentionsSkill('Built apps with React Native', normalizeSkill('React'))).toBe(false);
    expect(textMentionsSkill('Built a React.js dashboard', normalizeSkill('React'))).toBe(true);
    expect(textMentionsSkill('Got a C grade in maths', normalizeSkill('C'))).toBe(false);
    expect(textMentionsSkill('Backend services in golang', normalizeSkill('Go'))).toBe(true);
    expect(textMentionsSkill('Collaborate with the rest of the team', normalizeSkill('REST APIs'))).toBe(false);
    expect(textMentionsSkill('Design REST endpoints', normalizeSkill('REST APIs'))).toBe(true);
    expect(textMentionsSkill('You will excel at teamwork', normalizeSkill('Excel'))).toBe(false);
    expect(textMentionsSkill('Advanced Excel and SQL', normalizeSkill('Excel'))).toBe(true);
    expect(textMentionsSkill('Attend networking events', normalizeSkill('Computer Networks'))).toBe(false);
    expect(findSkillMentions('Required: React, TypeScript and REST APIs. Nice to have: Docker.').map((s) => s.label)).toEqual([
      'TypeScript',
      'React',
      'REST APIs',
      'Docker',
    ]);
  });
});

describe('student snapshot', () => {
  it('lists missing profile fields without inventing values', () => {
    const s = buildStudentSnapshot(null);
    expect(s.hasSkillEvidence).toBe(false);
    expect(s.missing).toEqual(['skills', 'degree', 'branch', 'year of study', 'CGPA', 'active backlogs', 'projects', 'resume']);

    const full = buildStudentSnapshot(profile({ ...completeEducation, skills: ['React'], projects: [{ title: 'Portfolio', techStack: ['CSS'] }], resumeText: 'x' }));
    expect(full.missing).toEqual([]);
  });

  it('ignores malformed JSON column values', () => {
    const s = buildStudentSnapshot(profile({ skills: { not: 'a list' }, projects: [{ nope: true }, 'x'] }));
    expect(s.skills).toEqual([]);
    expect(s.projects).toEqual([]);
  });
});

describe('eligibility (deterministic)', () => {
  const restricted = opening({
    degreeTypes: 'B.Tech / B.E., MCA',
    eligibleBranches: 'Computer Science, IT',
    yearOfStudy: '3rd Year - 4th Year',
    minCgpa: 7,
    maxBacklogs: 0,
  });

  it('is ELIGIBLE when every criterion is met (legacy branch names map to abbreviations)', () => {
    const result = evaluateEligibility(restricted, buildStudentSnapshot(profile(completeEducation)));
    expect(result.verdict).toBe('ELIGIBLE');
    expect(result.criteria.map((c) => [c.key, c.status])).toEqual([
      ['degree', 'MET'],
      ['branch', 'MET'],
      ['yearOfStudy', 'MET'],
      ['cgpa', 'MET'],
      ['backlogs', 'MET'],
    ]);
  });

  it('marks missing profile data UNKNOWN (UNCONFIRMED), never as a failure', () => {
    const result = evaluateEligibility(restricted, buildStudentSnapshot(profile({ degreeType: 'MCA' })));
    expect(result.verdict).toBe('UNCONFIRMED');
    expect(result.criteria.filter((c) => c.status === 'UNKNOWN').map((c) => c.key)).toEqual(['branch', 'yearOfStudy', 'cgpa', 'backlogs']);
    expect(result.criteria.some((c) => c.status === 'NOT_MET')).toBe(false);
  });

  it('is NOT_ELIGIBLE when a known value fails a criterion', () => {
    const cases: Partial<Profile>[] = [{ cgpa: 6.9 }, { activeBacklogs: 1 }, { yearOfStudy: '1st Year' }, { yearOfStudy: 'Graduated' }, { branch: 'ME' }, { degreeType: 'MBA' }];
    for (const change of cases) {
      const result = evaluateEligibility(restricted, buildStudentSnapshot(profile({ ...completeEducation, ...change })));
      expect(result.verdict, JSON.stringify(change)).toBe('NOT_ELIGIBLE');
    }
  });

  it('skips unrestricted criteria ("ALL" branches, all years, no CGPA rule)', () => {
    const result = evaluateEligibility(opening({ eligibleBranches: 'ALL', yearOfStudy: 'All Years' }), buildStudentSnapshot(null));
    expect(result).toEqual({ verdict: 'ELIGIBLE', criteria: [] });
  });
});

describe('opening assessment and readiness', () => {
  const structured = opening({ requiredSkills: ['React', 'TypeScript', 'CSS', 'Git'], preferredSkills: ['Jest', 'react'] });

  it('distinguishes MET, PARTIAL, GAP and preferred skills', () => {
    const student = buildStudentSnapshot(
      profile({
        ...completeEducation,
        skills: ['ReactJS', 'git'],
        projects: [{ title: 'Portfolio site', techStack: ['CSS'], description: '' }],
        resumeText: 'Learning TypeScript on weekends.',
      }),
    );
    const a = assessOpening(structured, student, ctx);
    expect(a.skills.map((s) => [s.skill, s.importance, s.status])).toEqual([
      ['React', 'REQUIRED', 'MET'],
      ['TypeScript', 'REQUIRED', 'PARTIAL'],
      ['CSS', 'REQUIRED', 'MET'],
      ['Git', 'REQUIRED', 'MET'],
      ['Jest', 'PREFERRED', 'GAP'], // duplicate "react" preferred entry is dropped
    ]);
    expect(a.skills[2].evidence).toBe('Used in your project "Portfolio site"');
    expect(a.counts).toEqual({ required: 4, met: 3, partial: 1, gaps: 0, unknown: 0 });
    expect(a.readiness.level).toBe('NEARLY_READY');
  });

  it('READY when all required skills are shown; NOT_YET with several gaps', () => {
    const all = buildStudentSnapshot(profile({ ...completeEducation, skills: ['React', 'TypeScript', 'CSS', 'Git'] }));
    expect(assessOpening(structured, all, ctx).readiness.level).toBe('READY');
    const few = buildStudentSnapshot(profile({ ...completeEducation, skills: ['React'] }));
    const a = assessOpening(structured, few, ctx);
    expect(a.counts.gaps).toBe(3);
    expect(a.readiness.level).toBe('NOT_YET');
  });

  it('never turns an empty profile into gaps: skills are UNKNOWN and readiness NEEDS_INFO', () => {
    const a = assessOpening(structured, buildStudentSnapshot(null), ctx);
    expect(new Set(a.skills.map((s) => s.status))).toEqual(new Set(['UNKNOWN']));
    expect(a.readiness.level).toBe('NEEDS_INFO');
  });

  it('NOT_ELIGIBLE overrides skills', () => {
    const student = buildStudentSnapshot(profile({ ...completeEducation, cgpa: 5, skills: ['React', 'TypeScript', 'CSS', 'Git'] }));
    expect(assessOpening(opening({ ...structured, minCgpa: 7 }), student, ctx).readiness.level).toBe('NOT_ELIGIBLE');
  });

  it('uses description skills (labelled DESCRIBED) for legacy openings, and eligibility only when none are found', () => {
    const legacy = assessOpening(
      opening({ description: 'You will build REST APIs in Node.js with SQL.' }),
      buildStudentSnapshot(profile({ skills: ['SQL'] })),
      ctx,
    );
    expect(legacy.skillSource).toBe('DESCRIPTION');
    expect(legacy.skills.map((s) => [s.skill, s.importance, s.status])).toEqual([
      ['Node.js', 'DESCRIBED', 'GAP'],
      ['SQL', 'DESCRIBED', 'MET'],
      ['REST APIs', 'DESCRIBED', 'GAP'],
    ]);

    const none = assessOpening(opening({ description: 'Great culture.' }), buildStudentSnapshot(null), ctx);
    expect(none.skillSource).toBe('NONE');
    expect(none.readiness.level).toBe('READY'); // no requirements and no eligibility restrictions
  });

  it('reports availability and the student\'s own relationship to the opening', () => {
    const tracked = { ...ctx, trackedIds: new Set([1n]), applicationByOpening: new Map([[1n, 42n]]) };
    const expired = assessOpening(opening({ deadline: new Date(Date.UTC(2026, 10, 25)) }), buildStudentSnapshot(null), tracked);
    expect(expired.opening).toMatchObject({ availability: 'EXPIRED', tracked: true, applicationId: 42, deadline: '2026-11-25' });
    expect(assessOpening(opening({ status: 'CLOSED' }), buildStudentSnapshot(null), ctx).opening.availability).toBe('CLOSED');
  });
});
