import { env } from './config/env.js';
import { createApp } from './app.js';
import { prisma } from './db/prisma.js';
import { logger } from './lib/logger.js';
import { provisionAdmins } from './modules/auth/auth.service.js';
import { upgradeSchema } from './db/schemaUpgrade.js';

async function main() {
  await prisma.$connect();
  if (env.DB_AUTO_UPGRADE) await upgradeSchema();
  await provisionAdmins();

  if (!env.GROQ_API_KEY || !env.GROQ_MODEL) {
    logger.warn('GROQ_API_KEY/GROQ_MODEL not set: the AI assistant will return an error until configured.');
  }

  const server = createApp().listen(env.PORT, () => {
    logger.info(`HireTrack API listening on port ${env.PORT}`);
  });

  const shutdown = (signal: string) => {
    logger.info(`${signal} received, shutting down`);
    server.close(() => {
      void prisma.$disconnect().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error('Failed to start server', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
