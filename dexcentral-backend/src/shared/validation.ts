import { z } from 'zod';
import { badRequest } from './errors.js';

/** Parse request input with a zod schema; any problem becomes a 400 listing every field at once. */
export function parse<S extends z.ZodTypeAny>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input);
  if (!r.success) {
    throw badRequest('Some fields are missing or invalid', r.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })));
  }
  return r.data;
}

export const isoDateTime = z.string().datetime({ offset: true });
export const uuid = z.string().uuid();
/** A required reason: at least a few real characters, so "ok" and "." are rejected. */
export const reason = z.string().trim().min(5, 'Please give a reason (at least 5 characters)').max(1000);
export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  search: z.string().trim().max(100).optional(),
});
