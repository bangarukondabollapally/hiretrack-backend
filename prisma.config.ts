import 'dotenv/config';
import { defineConfig } from 'prisma/config';
import { buildDatabaseUrl, resolveDatabaseSettings } from './src/config/database';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: buildDatabaseUrl(resolveDatabaseSettings()),
  },
});
