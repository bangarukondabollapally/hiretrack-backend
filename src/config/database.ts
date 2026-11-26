/**
 * Database connection settings, derived from the same DB_* variables the
 * previous backend used, so existing .env files and hosting secrets keep working.
 *
 *   DB_URL       optional; JDBC (jdbc:mysql://host:port/db?sslMode=...) or mysql:// URL
 *   DB_HOST / DB_PORT / DB_NAME / DB_SSL_MODE   used when DB_URL is absent
 *   DB_USERNAME / DB_PASSWORD                   credentials
 */

export interface DatabaseSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  sslMode: string; // DISABLED | PREFERRED | REQUIRED | VERIFY_CA | VERIFY_IDENTITY
}

type Env = Record<string, string | undefined>;

export function resolveDatabaseSettings(env: Env = process.env): DatabaseSettings {
  const user = env.DB_USERNAME ?? '';
  const password = env.DB_PASSWORD ?? '';
  const rawUrl = env.DB_URL?.trim();

  if (rawUrl) {
    const url = new URL(rawUrl.replace(/^jdbc:/i, ''));
    const sslParam = url.searchParams.get('sslMode') ?? url.searchParams.get('ssl-mode');
    return {
      host: url.hostname,
      port: url.port ? Number(url.port) : 3306,
      database: decodeURIComponent(url.pathname.replace(/^\//, '')),
      user: user || decodeURIComponent(url.username),
      password: password || decodeURIComponent(url.password),
      sslMode: (sslParam ?? env.DB_SSL_MODE ?? 'DISABLED').toUpperCase(),
    };
  }

  return {
    host: env.DB_HOST ?? 'localhost',
    port: Number(env.DB_PORT ?? 3306),
    database: env.DB_NAME ?? 'hiretrack',
    user,
    password,
    sslMode: (env.DB_SSL_MODE ?? 'DISABLED').toUpperCase(),
  };
}

/** Connection URL for the Prisma CLI (schema introspection / diff checks). */
export function buildDatabaseUrl(settings: DatabaseSettings): string {
  const auth = `${encodeURIComponent(settings.user)}:${encodeURIComponent(settings.password)}`;
  const url = `mysql://${auth}@${settings.host}:${settings.port}/${encodeURIComponent(settings.database)}`;
  if (settings.sslMode === 'DISABLED') return url;
  const strict = settings.sslMode === 'VERIFY_CA' || settings.sslMode === 'VERIFY_IDENTITY';
  return `${url}?sslaccept=${strict ? 'strict' : 'accept_invalid_certs'}`;
}

/** Options for the MariaDB/MySQL driver adapter used by Prisma Client at runtime. */
export function buildAdapterConfig(settings: DatabaseSettings) {
  const ssl =
    settings.sslMode === 'DISABLED'
      ? undefined
      : settings.sslMode === 'VERIFY_CA' || settings.sslMode === 'VERIFY_IDENTITY'
        ? { rejectUnauthorized: true }
        : { rejectUnauthorized: false }; // REQUIRED/PREFERRED: encrypt without CA verification (matches JDBC sslMode=REQUIRED)

  return {
    host: settings.host,
    port: settings.port,
    user: settings.user,
    password: settings.password,
    database: settings.database,
    allowPublicKeyRetrieval: true,
    connectionLimit: 10,
    ...(ssl ? { ssl } : {}),
  };
}
