/** `npm run db:upgrade` — applies the additive schema upgrade once and exits. */
import { prisma } from './prisma.js';
import { upgradeSchema } from './schemaUpgrade.js';

try {
  const added = await upgradeSchema();
  console.log(added.length ? `Added columns: ${added.join(', ')}` : 'Schema already up to date.');
} finally {
  await prisma.$disconnect();
}
