/**
 * The personal sign-off PIN: a person proves with it that they sign themselves, also
 * on the computer of somebody else.
 *
 *   GET  /api/v2/me/pin                            { isSet, changedAt, lockedUntil }
 *   POST /api/v2/me/pin  { currentPassword, pin }  set, change or unlock it
 *
 * There is no endpoint that only checks a PIN, because it would be a place to guess.
 * The module that takes a signature calls checkPin in its own transaction.
 *
 * Rules:
 *   - at least six digits, and not an obvious one;
 *   - five wrong PINs lock it for 15 minutes. The count belongs to the person who
 *     signs, whoever is signed in, and a wrong password here counts as a failed login;
 *   - a new PIN, set with the password, also ends the lock;
 *   - it is never logged or audited; only that it changed is.
 */
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, HttpError } from '../../shared/errors.js';
import { parse } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';

const MOST_MISTAKES = 5;
const LOCK_MINUTES = 15;

const isObvious = (pin: string) =>
  /^(\d{1,3})\1+$/.test(pin) || '01234567890123456789'.includes(pin) || '98765432109876543210'.includes(pin);

const pinSchema = z.string().regex(/^\d{6,12}$/, 'Use 6 to 12 digits')
  .refine((pin) => !isObvious(pin), 'This PIN is too easy to guess, choose another one');

const locked = (until: Date) =>
  new HttpError(429, `This PIN is locked after ${MOST_MISTAKES} mistakes until ${until.toISOString().slice(11, 16)} UTC. A new PIN, set with the password, unlocks it.`, 'pin_locked');

/**
 * Null when the PIN is right, otherwise the error to answer with. The caller must let
 * its transaction commit before it throws that error, or the mistake is not counted.
 */
export async function checkPin(tx: Tx, userId: string, name: string, pin: string): Promise<HttpError | null> {
  const { rows } = await tx.query('select pin_hash, failed, locked_until from sign_off_pins where user_id = $1 for update', [userId]);
  const row = rows[0];
  if (!row) return new HttpError(409, `${name} has no sign-off PIN yet. It is set in their own portal, on the Permit to Work page`, 'pin_not_set');
  if (row.locked_until && row.locked_until > new Date()) return locked(row.locked_until);
  if (await bcrypt.compare(pin, row.pin_hash)) {
    if (row.failed) await tx.query('update sign_off_pins set failed = 0, locked_until = null where user_id = $1', [userId]);
    return null;
  }
  const failed = row.failed + 1;
  const isLast = failed >= MOST_MISTAKES;
  const { rows: after } = await tx.query(
    `update sign_off_pins set failed = $2, locked_until = case when $3::boolean then now() + make_interval(mins => $4) end
      where user_id = $1 returning locked_until`, [userId, isLast ? 0 : failed, isLast, LOCK_MINUTES]);
  if (isLast) return locked(after[0].locked_until);
  const left = MOST_MISTAKES - failed;
  return new HttpError(403, `Wrong PIN. Nothing was signed. ${left} ${left === 1 ? 'try' : 'tries'} left`, 'wrong_pin');
}

export function registerSignOffPinRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/v2/me/pin', async (req) => {
    const who = req.identity();
    return withContext(db, who, async (tx) => {
      const { rows } = await tx.query('select changed_at, locked_until from sign_off_pins where user_id = $1', [who.userId]);
      const until = rows[0]?.locked_until as Date | null | undefined;
      return {
        isSet: rows.length > 0,
        changedAt: rows[0]?.changed_at.toISOString() ?? null,
        lockedUntil: until && until > new Date() ? until.toISOString() : null,
      };
    });
  });

  app.post('/api/v2/me/pin', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req) => {
    const who = req.identity();
    const { currentPassword, pin } = parse(z.object({ currentPassword: z.string().min(1).max(200), pin: pinSchema }).strict(), req.body);
    const { rows } = await withContext(db, who, (tx) =>
      tx.query('select email, password_hash, coalesce(locked_until > now(), false) as locked from users where id = $1', [who.userId]));
    if (rows[0].locked) throw new HttpError(429, 'Too many failed attempts. Try again in 15 minutes.', 'locked');
    if (!(await bcrypt.compare(currentPassword, rows[0].password_hash))) {
      await db.query('select auth_record_failed_login($1)', [rows[0].email]);
      throw badRequest('The password is not right');
    }
    const hash = await bcrypt.hash(pin, 12);
    return withContext(db, who, async (tx) => {
      const { rows: saved } = await tx.query(
        `insert into sign_off_pins (user_id, client_id, pin_hash) values ($1, $2, $3)
         on conflict (user_id) do update set pin_hash = excluded.pin_hash, changed_at = now(), failed = 0, locked_until = null
         returning changed_at`, [who.userId, who.clientId, hash]);
      const changedAt = saved[0].changed_at.toISOString();
      await recordAudit(tx, who, { entityType: 'user', entityId: who.userId, action: 'pin_change', after: { changedAt } });
      return { isSet: true, changedAt, lockedUntil: null };
    });
  });
}
