/**
 * Date handling.
 *
 * The database stores timezone-less values (DATE and DATETIME(6)), written by the
 * previous backend as server-local wall-clock time. To keep those semantics, a
 * wall-clock value is represented in JS as a Date whose *UTC fields* equal the
 * wall-clock fields (the driver stores/reads UTC fields verbatim).
 *
 * API formats (unchanged from the previous backend):
 *   date      "YYYY-MM-DD"
 *   date-time "YYYY-MM-DDTHH:mm:ss[.SSS]"  (no timezone suffix)
 */

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?Z?$/;

export function formatDate(value: Date | null | undefined): string | null {
  if (!value) return null;
  return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
}

export function formatDateTime(value: Date | null | undefined): string | null {
  if (!value) return null;
  const base =
    `${formatDate(value)}T${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`;
  const ms = value.getUTCMilliseconds();
  return ms ? `${base}.${pad(ms, 3)}` : base;
}

/** Parses "YYYY-MM-DD"; returns null for an invalid calendar date. */
export function parseDate(value: string): Date | null {
  const m = DATE_RE.exec(value.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d ? date : null;
}

/** Parses "YYYY-MM-DDTHH:mm[:ss[.fff]]" as wall-clock time; returns null when invalid. */
export function parseDateTime(value: string): Date | null {
  const m = DATE_TIME_RE.exec(value.trim());
  if (!m) return null;
  const day = parseDate(`${m[1]}-${m[2]}-${m[3]}`);
  const [h, mi, s] = [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)];
  if (!day || h > 23 || mi > 59 || s > 59) return null;
  const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, '0')) : 0;
  return new Date(day.getTime() + ((h * 60 + mi) * 60 + s) * 1000 + ms);
}

/** Current server-local wall-clock time, in the representation described above. */
export function nowLocal(): Date {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
}

/** Today's server-local date at midnight, in the representation described above. */
export function todayLocal(): Date {
  const now = nowLocal();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
