/**
 * Skill normalisation and free-text skill detection.
 *
 * - `normalizeSkill` maps user/admin-entered names onto a canonical key
 *   ("ReactJS", "react.js" → "react"), so lists can be compared reliably.
 * - `findSkillMentions` scans free text (resume, descriptions) for known skills.
 *   Only unambiguous aliases are used for text scanning ("C", "Go", "R", "ML" are
 *   matched in skill lists but not in prose) to avoid false positives.
 */

interface CatalogEntry {
  name: string;
  aliases?: string[]; // extra spellings accepted in skill lists AND in text
  listOnly?: string[]; // ambiguous spellings accepted only in explicit skill lists
  text?: RegExp[]; // stricter patterns for prose (any may match) when the plain words are common English
}

const CATALOG: CatalogEntry[] = [
  { name: 'JavaScript', aliases: ['javascript', 'es6', 'ecmascript'], listOnly: ['js'] },
  { name: 'TypeScript', aliases: ['typescript'], listOnly: ['ts'] },
  { name: 'React', aliases: ['react', 'react.js', 'reactjs'] },
  { name: 'Next.js', aliases: ['next.js', 'nextjs'] },
  { name: 'Angular', aliases: ['angular', 'angularjs'] },
  { name: 'Vue.js', aliases: ['vue', 'vue.js', 'vuejs'] },
  { name: 'Node.js', aliases: ['node.js', 'nodejs'], listOnly: ['node'] },
  { name: 'Express', aliases: ['express.js', 'expressjs'], listOnly: ['express'] },
  { name: 'HTML', aliases: ['html', 'html5'] },
  { name: 'CSS', aliases: ['css', 'css3'] },
  { name: 'Tailwind CSS', aliases: ['tailwind', 'tailwind css', 'tailwindcss'] },
  { name: 'Sass', aliases: ['sass', 'scss'] },
  { name: 'Redux', aliases: ['redux'] },
  { name: 'Java', aliases: ['java'] },
  { name: 'Spring Boot', aliases: ['spring boot', 'springboot'], listOnly: ['spring'] },
  { name: 'Python', aliases: ['python'] },
  { name: 'Django', aliases: ['django'] },
  { name: 'Flask', aliases: ['flask'] },
  { name: 'FastAPI', aliases: ['fastapi'] },
  { name: 'C', aliases: ['c programming', 'c language'], listOnly: ['c'] },
  { name: 'C++', aliases: ['c++', 'cpp'] },
  { name: 'C#', aliases: ['c#', 'csharp'] },
  { name: '.NET', aliases: ['.net', 'dotnet', 'asp.net'] },
  { name: 'Go', aliases: ['golang'], listOnly: ['go'] },
  { name: 'Rust', aliases: ['rust'] },
  { name: 'Kotlin', aliases: ['kotlin'] },
  { name: 'Swift', aliases: ['swift'] },
  { name: 'PHP', aliases: ['php'] },
  { name: 'R', aliases: ['r programming', 'rstudio'], listOnly: ['r'] },
  { name: 'SQL', aliases: ['sql'] },
  { name: 'MySQL', aliases: ['mysql'] },
  { name: 'PostgreSQL', aliases: ['postgresql', 'postgres'] },
  { name: 'MongoDB', aliases: ['mongodb', 'mongo'] },
  { name: 'Redis', aliases: ['redis'] },
  { name: 'Firebase', aliases: ['firebase'] },
  { name: 'Prisma', aliases: ['prisma'] },
  { name: 'REST APIs', aliases: ['rest api', 'rest apis', 'restful', 'restful api', 'restful apis'], listOnly: ['rest'], text: [/(?<![a-z0-9])(?:rest(?:ful)?\s*apis?|restful)(?![a-z0-9])/i, /(?<![A-Za-z0-9])REST(?![A-Za-z0-9])/] },
  { name: 'GraphQL', aliases: ['graphql'] },
  { name: 'Git', aliases: ['git', 'github', 'gitlab', 'version control'] },
  { name: 'Docker', aliases: ['docker'] },
  { name: 'Kubernetes', aliases: ['kubernetes', 'k8s'] },
  { name: 'AWS', aliases: ['aws', 'amazon web services'] },
  { name: 'Azure', aliases: ['azure', 'microsoft azure'] },
  { name: 'Google Cloud', aliases: ['gcp', 'google cloud', 'google cloud platform'] },
  { name: 'Linux', aliases: ['linux', 'unix'] },
  { name: 'CI/CD', aliases: ['ci/cd', 'cicd', 'continuous integration', 'github actions', 'jenkins'] },
  { name: 'Jest', aliases: ['jest'] },
  { name: 'Unit Testing', aliases: ['unit testing', 'unit tests', 'test automation', 'automated testing'] },
  { name: 'Selenium', aliases: ['selenium'] },
  { name: 'Machine Learning', aliases: ['machine learning'], listOnly: ['ml'] },
  { name: 'Deep Learning', aliases: ['deep learning'], listOnly: ['dl'] },
  { name: 'NLP', aliases: ['nlp', 'natural language processing'] },
  { name: 'Computer Vision', aliases: ['computer vision', 'opencv'] },
  { name: 'TensorFlow', aliases: ['tensorflow'] },
  { name: 'PyTorch', aliases: ['pytorch'] },
  { name: 'Pandas', aliases: ['pandas'] },
  { name: 'NumPy', aliases: ['numpy'] },
  { name: 'scikit-learn', aliases: ['scikit-learn', 'sklearn', 'scikit learn'] },
  { name: 'Data Analysis', aliases: ['data analysis', 'data analytics'] },
  { name: 'Excel', aliases: ['excel', 'ms excel', 'microsoft excel'], text: [/(?<![A-Za-z0-9])Excel(?![A-Za-z0-9])/, /\b(?:ms|microsoft) excel\b/i] },
  { name: 'Power BI', aliases: ['power bi', 'powerbi'] },
  { name: 'Tableau', aliases: ['tableau'] },
  { name: 'Statistics', aliases: ['statistics'] },
  { name: 'Data Structures & Algorithms', aliases: ['data structures', 'algorithms', 'data structures and algorithms', 'data structures & algorithms'], listOnly: ['dsa'] },
  { name: 'OOP', aliases: ['oop', 'oops', 'object oriented programming', 'object-oriented programming'] },
  { name: 'DBMS', aliases: ['dbms', 'database management'] },
  { name: 'Operating Systems', aliases: ['operating systems'] },
  { name: 'Computer Networks', aliases: ['computer networks', 'computer networking'], listOnly: ['networking', 'cn'] },
  { name: 'System Design', aliases: ['system design'] },
  { name: 'Figma', aliases: ['figma'] },
  { name: 'UI/UX Design', aliases: ['ui/ux', 'ux design', 'ui design', 'user experience'] },
  { name: 'Android', aliases: ['android'] },
  { name: 'Flutter', aliases: ['flutter'] },
  { name: 'React Native', aliases: ['react native'] },
  { name: 'Communication', aliases: ['communication skills', 'verbal communication', 'written communication'] },
  { name: 'Problem Solving', aliases: ['problem solving', 'problem-solving'] },
];

const clean = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

const LIST_INDEX = new Map<string, string>(); // any accepted spelling → canonical name
const TEXT_PATTERNS: { name: string; patterns: RegExp[] }[] = [];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const textPattern = (alias: string) => new RegExp(`(?<![a-z0-9])${escape(alias)}(?![a-z0-9+#])`, 'i');

for (const entry of CATALOG) {
  for (const s of [entry.name, ...(entry.aliases ?? []), ...(entry.listOnly ?? [])].map(clean)) LIST_INDEX.set(s, entry.name);
  // One- and two-letter names ("C", "Go", "R") are too ambiguous for prose; they match only in skill lists.
  const spellings = [...(entry.name.length >= 3 ? [entry.name] : []), ...(entry.aliases ?? [])].map(clean);
  // "React" must not also match inside "React Native"; handled by preferring longer matches below.
  const textAliases = [...new Set(spellings)].sort((a, b) => b.length - a.length);
  TEXT_PATTERNS.push({
    name: entry.name,
    patterns: entry.text ?? [new RegExp(textAliases.map((a) => textPattern(a).source).join('|'), 'i')],
  });
}

export interface NormalizedSkill {
  key: string; // stable comparison key (lower-case canonical name)
  label: string; // display name
}

export function normalizeSkill(raw: string): NormalizedSkill {
  const cleaned = clean(raw);
  const canonical = LIST_INDEX.get(cleaned) ?? LIST_INDEX.get(cleaned.replace(/\.js$/, '')) ?? null;
  if (canonical) return { key: canonical.toLowerCase(), label: canonical };
  return { key: cleaned, label: raw.replace(/\s+/g, ' ').trim() };
}

/** Does `text` mention the skill? Works for catalogue skills and custom ones (≥3 chars). */
export function textMentionsSkill(text: string, skill: NormalizedSkill): boolean {
  if (!text) return false;
  const entry = TEXT_PATTERNS.find((p) => p.name.toLowerCase() === skill.key);
  if (entry) {
    if (skill.key === 'react') return /(?<![a-z0-9])react(?:\.js|js)?(?![a-z0-9+#])(?!\s+native)/i.test(text);
    return entry.patterns.some((p) => p.test(text));
  }
  return skill.key.length >= 3 && textPattern(skill.key).test(text);
}

/** Known catalogue skills mentioned in free text, in catalogue order (deterministic). */
export function findSkillMentions(text: string | null | undefined): NormalizedSkill[] {
  if (!text?.trim()) return [];
  return TEXT_PATTERNS.map((p) => normalizeSkill(p.name)).filter((s) => textMentionsSkill(text, s));
}
