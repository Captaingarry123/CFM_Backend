/**
 * X-Device-Time: when a queued write was made on the device, sent by the
 * offline outbox. ISO 8601 with an offset. The server keeps it as sent, next to
 * its own received time; it never replaces it.
 *
 * A time without an offset is a client bug and is refused. A time ahead of the
 * server is accepted, because ship computers drift and refusing would leave real
 * work stuck in the outbox; more than five minutes ahead is marked as a suspect
 * clock so reviewers and the DPA can see it.
 */
import type { FastifyRequest } from 'fastify';
import { badRequest } from './errors.js';

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
export const CLOCK_TOLERANCE_SECONDS = 300;

export interface DeviceTime {
  at: string;
  /** Seconds the device clock was ahead of the server, when beyond the tolerance; otherwise null. */
  aheadSeconds: number | null;
}

export function deviceTimeOf(req: FastifyRequest): DeviceTime | null {
  const raw = req.headers['x-device-time'];
  if (raw === undefined) return null;
  const value = Array.isArray(raw) ? raw[0]! : raw;
  const ms = Date.parse(value);
  if (!ISO_WITH_OFFSET.test(value) || Number.isNaN(ms)) throw badRequest('X-Device-Time must be an ISO date and time with an offset');
  const ahead = Math.round((ms - Date.now()) / 1000);
  return { at: new Date(ms).toISOString(), aheadSeconds: ahead > CLOCK_TOLERANCE_SECONDS ? ahead : null };
}
