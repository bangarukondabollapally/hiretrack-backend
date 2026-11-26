import 'dotenv/config';
import { z } from 'zod';

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(8080),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters (256 bits)'),
  JWT_EXPIRATION_MS: z.coerce.number().int().positive().default(86_400_000),

  FRONTEND_URL: optionalString,

  // Admin provisioning: comma-separated emails. Only runs when BOTH are set;
  // there is deliberately no built-in default password.
  ADMIN_EMAIL: optionalString,
  ADMIN_PASSWORD: optionalString,

  GROQ_API_KEY: optionalString,
  GROQ_MODEL: optionalString,
  GROQ_VISION_MODEL: optionalString,
  GROQ_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.4),

  // Add missing nullable columns on startup (see src/db/schemaUpgrade.ts). Set to "false" to manage manually.
  DB_AUTO_UPGRADE: z
    .string()
    .optional()
    .transform((v) => v?.trim().toLowerCase() !== 'false'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
  throw new Error(`Invalid environment configuration: ${details}`);
}

export const env = parsed.data;
export type Env = typeof env;
