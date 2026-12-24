/**
 * X-Device-Time: when a queued write was made on the device, sent by the
 * offline outbox. ISO 8601 with an offset. The server keeps it next to its own
 * received time; it never replaces it. A time more than five minutes ahead of
 * the server clock is refused, since no device can have acted in the future.
 */
import type { FastifyRequest } from 'fastify';
import { badRequest } from './errors.js';

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const MAX_AHEAD_MS = 5 * 60 * 1000;

export function deviceTimeOf(req: FastifyRequest): string | null {
  const raw = req.headers['x-device-time'];
  if (raw === undefined) return null;
  const value = Array.isArray(raw) ? raw[0]! : raw;
  const ms = Date.parse(value);
  if (!ISO_WITH_OFFSET.test(value) || Number.isNaN(ms)) throw badRequest('X-Device-Time must be an ISO date and time with an offset');
  if (ms - Date.now() > MAX_AHEAD_MS) throw badRequest('X-Device-Time is in the future');
  return new Date(ms).toISOString();
}
