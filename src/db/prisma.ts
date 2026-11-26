import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '../generated/prisma/client.js';
import { buildAdapterConfig, resolveDatabaseSettings } from '../config/database.js';

export const prisma = new PrismaClient({
  adapter: new PrismaMariaDb(buildAdapterConfig(resolveDatabaseSettings())),
});

export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
