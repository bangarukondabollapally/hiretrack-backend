import { z } from 'zod';
import { badRequest } from './errors.js';
import { parseDate, parseDateTime } from './dates.js';

/**
 * Zod building blocks that mirror the previous API's lenient JSON handling:
 * unknown properties are ignored, `null` and missing are equivalent for
 * optional fields, empty strings become null for numbers/dates, and numeric
 * strings are accepted for numbers.
 */

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

/** Required string: must contain non-whitespace (like @NotBlank). Value is kept as sent. */
export const requiredString = (message: string, max?: number, maxMessage?: string) => {
  let schema = z.string({ error: message }).refine((v) => v.trim().length > 0, { message });
  if (max !== undefined) {
    schema = schema.refine((v) => v.length <= max, { message: maxMessage ?? `Must not exceed ${max} characters` });
  }
  return schema;
};

export const optionalString = (max?: number, maxMessage?: string) => {
  const base = z.string();
  const limited = max !== undefined ? base.max(max, { message: maxMessage ?? `Must not exceed ${max} characters` }) : base;
  return limited.nullish().transform((v) => v ?? null);
};

export const optionalInt = (message = 'Must be a whole number') =>
  z.preprocess(emptyToNull, z.coerce.number({ error: message }).int({ message }).nullish()).transform((v) => v ?? null);

export const optionalNumber = (message = 'Must be a number') =>
  z.preprocess(emptyToNull, z.coerce.number({ error: message }).nullish()).transform((v) => v ?? null);

export const optionalDate = (field: string) =>
  z.preprocess(
    emptyToNull,
    z
      .string()
      .nullish()
      .transform((v, ctx) => {
        if (v == null) return null;
        const parsed = parseDate(v);
        if (!parsed) {
          ctx.addIssue({ code: 'custom', message: `${field} must be a valid date (YYYY-MM-DD)` });
          return z.NEVER;
        }
        return parsed;
      }),
  );

export const requiredDateTime = (message: string, field: string) =>
  z.string({ error: message }).transform((v, ctx) => {
    const parsed = parseDateTime(v);
    if (!parsed) {
      ctx.addIssue({ code: 'custom', message: `${field} must be a valid date-time (YYYY-MM-DDTHH:mm)` });
      return z.NEVER;
    }
    return parsed;
  });

export const enumValue = <T extends readonly [string, ...string[]]>(values: T, label: string, requiredMessage?: string) =>
  z.enum(values, {
    error: (issue) =>
      issue.input == null && requiredMessage ? requiredMessage : `${label} must be one of: ${values.join(', ')}`,
  });

/** Parses a positive integer route/query id; 400 when malformed. */
export function parseId(raw: unknown, label = 'id'): bigint {
  const value = String(raw ?? '');
  if (!/^[1-9]\d{0,17}$/.test(value)) throw badRequest(`Invalid ${label}: ${value}`);
  return BigInt(value);
}

/** Converts a database BigInt id to a JSON number (ids are well within safe range). */
export const toId = (value: bigint | null | undefined): number | null => (value == null ? null : Number(value));
