import { execSync } from 'node:child_process';
import type { TestProject } from 'vitest/node';

/**
 * Prepares the disposable test database schema. Hard safety guard: only a
 * database whose name ends in "_test" on a local host is ever touched.
 */
export default function setup(project: TestProject) {
  // Global setup runs in the main process, where `test.env` is not applied yet.
  const env = { ...process.env, ...project.config.env } as NodeJS.ProcessEnv;
  const name = env.DB_NAME ?? '';
  const host = env.DB_HOST ?? '';
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to run tests against database "${name}": test database names must end with "_test".`);
  }
  if (!['127.0.0.1', 'localhost'].includes(host)) {
    throw new Error(`Refusing to run tests against non-local database host "${host}".`);
  }
  // Non-destructive sync of the schema into the (empty or already-synced) test database.
  execSync('npx prisma db push', { stdio: 'pipe', env });
}
