import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, parseDate, parseDateTime } from '../src/lib/dates.js';
import { buildDatabaseUrl, resolveDatabaseSettings } from '../src/config/database.js';

describe('date helpers', () => {
  it('parses and formats wall-clock values without timezone shifts', () => {
    expect(formatDateTime(parseDateTime('2026-12-01T10:30'))).toBe('2026-12-01T10:30:00');
    expect(formatDateTime(parseDateTime('2026-12-01T10:30:15.250'))).toBe('2026-12-01T10:30:15.250');
    expect(formatDate(parseDate('2026-02-28'))).toBe('2026-02-28');
  });

  it('rejects invalid values', () => {
    for (const v of ['2026-02-30', '2026-13-01', '01/02/2026', '']) expect(parseDate(v)).toBeNull();
    for (const v of ['2026-12-01T24:00', '2026-12-01', 'tomorrow']) expect(parseDateTime(v)).toBeNull();
  });
});

describe('database settings', () => {
  it('supports the existing JDBC DB_URL format and DB_* variables', () => {
    const jdbc = resolveDatabaseSettings({
      DB_URL: 'jdbc:mysql://db.example.com:12345/hiretrack?sslMode=REQUIRED&allowPublicKeyRetrieval=true',
      DB_USERNAME: 'app',
      DB_PASSWORD: 'p@ss:word',
    });
    expect(jdbc).toEqual({ host: 'db.example.com', port: 12345, database: 'hiretrack', user: 'app', password: 'p@ss:word', sslMode: 'REQUIRED' });
    expect(buildDatabaseUrl(jdbc)).toBe('mysql://app:p%40ss%3Aword@db.example.com:12345/hiretrack?sslaccept=accept_invalid_certs');

    const parts = resolveDatabaseSettings({ DB_HOST: 'localhost', DB_PORT: '3307', DB_NAME: 'hiretrack', DB_USERNAME: 'u', DB_PASSWORD: 'p' });
    expect(buildDatabaseUrl(parts)).toBe('mysql://u:p@localhost:3307/hiretrack');
  });
});
