/** Minimal structured logger (JSON lines in production, readable in development). Silent in tests. */
type Level = 'info' | 'warn' | 'error';

const isTest = process.env.NODE_ENV === 'test';
const isProd = process.env.NODE_ENV === 'production';

function log(level: Level, message: string, meta?: Record<string, unknown>) {
  if (isTest) return;
  const entry = { level, time: new Date().toISOString(), message, ...meta };
  const line = isProd ? JSON.stringify(entry) : `[${entry.time}] ${level.toUpperCase()} ${message}${meta ? ' ' + JSON.stringify(meta) : ''}`;
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
}

export const logger = {
  info: (message: string, meta?: Record<string, unknown>) => log('info', message, meta),
  warn: (message: string, meta?: Record<string, unknown>) => log('warn', message, meta),
  error: (message: string, meta?: Record<string, unknown>) => log('error', message, meta),
};
