import { prisma } from './prisma.js';
import { logger } from '../lib/logger.js';

/**
 * Additive, idempotent schema upgrade.
 *
 * The production database predates Prisma and has no migration history, so new
 * columns are added here instead of through `prisma migrate`. Rules:
 *  - only ADD COLUMN, always nullable, never ALTER/DROP/RENAME;
 *  - a column is added only when information_schema says it is missing;
 *  - safe to run on every start (and re-run after a partial failure).
 * Keep this list in sync with prisma/schema.prisma.
 */
export const ADDITIVE_COLUMNS: { table: string; column: string; definition: string }[] = [
  { table: 'profiles', column: 'skills', definition: 'JSON NULL' },
  { table: 'profiles', column: 'projects', definition: 'JSON NULL' },
  { table: 'profiles', column: 'degree_type', definition: 'VARCHAR(50) NULL' },
  { table: 'profiles', column: 'branch', definition: 'VARCHAR(50) NULL' },
  { table: 'profiles', column: 'year_of_study', definition: 'VARCHAR(20) NULL' },
  { table: 'profiles', column: 'graduation_year', definition: 'INT NULL' },
  { table: 'profiles', column: 'cgpa', definition: 'DOUBLE NULL' },
  { table: 'profiles', column: 'active_backlogs', definition: 'INT NULL' },
  { table: 'placement_openings', column: 'required_skills', definition: 'JSON NULL' },
  { table: 'placement_openings', column: 'preferred_skills', definition: 'JSON NULL' },
  { table: 'chat_messages', column: 'metadata', definition: 'JSON NULL' },
];

const IDENTIFIER = /^[a-z_]+$/;

/** Adds any missing columns; returns the `table.column` names that were added. */
export async function upgradeSchema(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ table_name: string; column_name: string }[]>`
    SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()`;
  const existing = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`.toLowerCase()));
  const tables = new Set(rows.map((r) => r.table_name.toLowerCase()));

  const added: string[] = [];
  for (const { table, column, definition } of ADDITIVE_COLUMNS) {
    if (!IDENTIFIER.test(table) || !IDENTIFIER.test(column)) throw new Error(`Invalid identifier ${table}.${column}`);
    if (!tables.has(table)) {
      logger.warn('Schema upgrade skipped: table missing', { table });
      continue;
    }
    if (existing.has(`${table}.${column}`)) continue;
    // Identifiers are fixed constants validated above; DDL cannot be parameterised.
    await prisma.$executeRawUnsafe(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
    added.push(`${table}.${column}`);
  }
  if (added.length) logger.info('Schema upgrade added columns', { added });
  return added;
}
