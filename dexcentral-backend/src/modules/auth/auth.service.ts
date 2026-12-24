/**
 * Sign-in and per-request identity.
 *
 * Rules (see plan, section 3):
 *  - Login is refused outside the user's access window (access_valid_from/until)
 *    and for suspended users. The error does not say which, so it cannot be used
 *    to probe accounts.
 *  - A token never outlives the session, and never outlives access_valid_until.
 *  - Every request re-checks session and user in the database, so suspending a
 *    user or ending their access takes effect on their next click, not when the
 *    token happens to expire.
 */
import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
import type { Db } from '../../db/pool.js';
import { withContext } from '../../db/context.js';
import { HttpError, unauthorized } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { recordAudit } from '../audit/audit.service.js';

export interface AuthSettings {
  jwtSecret: string;
  accessTokenMinutes: number;
  sessionHours: number;
}

const INVALID = 'Email or password is incorrect, or this account has no access at this time';

// Used when the email is unknown, so a wrong email takes as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 12);
}

export class AuthService {
  private readonly key: Uint8Array;

  constructor(private readonly db: Db, private readonly settings: AuthSettings) {
    this.key = new TextEncoder().encode(settings.jwtSecret);
  }

  async login(email: string, password: string, meta: { ip?: string; userAgent?: string; requestId: string }) {
    const found = await this.db.query<{ id: string; client_id: string; password_hash: string; locked: boolean }>(
      'select * from auth_find_user_for_login($1)', [email],
    );
    const row = found.rows[0];
    const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
    if (row?.locked) throw new HttpError(429, 'Too many failed attempts. Try again in 15 minutes.', 'locked');
    if (!row || !ok) {
      await this.db.query('select auth_record_failed_login($1)', [email]);
      throw unauthorized(INVALID);
    }

    return withContext(this.db, { clientId: row.client_id, userId: row.id }, async (tx) => {
      const { rows } = await tx.query(
        `select u.id, u.client_id, u.full_name, u.role_key, u.status, u.access_valid_until,
                (u.status = 'active' and now() >= u.access_valid_from
                  and (u.access_valid_until is null or now() < u.access_valid_until)) as has_access,
                r.department_code, r.scope, r.is_client_admin, r.reads_all_departments
           from users u join roles r on r.key = u.role_key
          where u.id = $1`,
        [row.id],
      );
      const u = rows[0];
      if (!u || !u.has_access) throw unauthorized(INVALID);

      await tx.query('update users set failed_logins = 0, locked_until = null where id = $1', [u.id]);
      const sessionExpires = new Date(Date.now() + this.settings.sessionHours * 3600_000);
      const capped = u.access_valid_until && u.access_valid_until < sessionExpires ? u.access_valid_until : sessionExpires;
      const s = await tx.query<{ id: string }>(
        `insert into sessions (client_id, user_id, expires_at, user_agent, ip) values ($1, $2, $3, $4, $5) returning id`,
        [u.client_id, u.id, capped, meta.userAgent ?? null, meta.ip ?? null],
      );
      const sessionId = s.rows[0]!.id;
      const identity: RequestIdentity = {
        clientId: u.client_id, userId: u.id, roleKey: u.role_key, departmentCode: u.department_code,
        scope: u.scope, isClientAdmin: u.is_client_admin, readsAllDepartments: u.reads_all_departments, fullName: u.full_name, sessionId, requestId: meta.requestId,
      };
      await recordAudit(tx, identity, { entityType: 'user', entityId: u.id, action: 'login', after: { ip: meta.ip ?? null } });
      const token = await this.issueToken(identity, capped);
      return { token, identity, sessionExpiresAt: capped as Date };
    });
  }

  private async issueToken(who: RequestIdentity, sessionExpires: Date): Promise<string> {
    const exp = Math.min(Date.now() + this.settings.accessTokenMinutes * 60_000, sessionExpires.getTime());
    return new SignJWT({ cid: who.clientId, sid: who.sessionId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(who.userId)
      .setIssuedAt()
      .setExpirationTime(Math.floor(exp / 1000))
      .sign(this.key);
  }

  /**
   * The user id in a valid token, or null. Used only to key the rate limit per person,
   * so offices sharing one IP address are not limited together. It does not check the
   * session; authenticate() does that for every request.
   */
  async userIdOf(token: string): Promise<string | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'] });
      return typeof payload.sub === 'string' ? payload.sub : null;
    } catch {
      return null;
    }
  }

  /** Verify a bearer token and re-check session and user. Throws 401 if anything is off. */
  async authenticate(token: string, requestId: string): Promise<RequestIdentity> {
    let claims: { sub?: string; cid?: unknown; sid?: unknown };
    try {
      ({ payload: claims } = await jwtVerify(token, this.key, { algorithms: ['HS256'] }));
    } catch {
      throw unauthorized('Session expired, please sign in again');
    }
    const userId = claims.sub, clientId = String(claims.cid ?? ''), sessionId = String(claims.sid ?? '');
    if (!userId || !clientId || !sessionId) throw unauthorized();

    return withContext(this.db, { clientId, userId }, async (tx) => {
      const { rows } = await tx.query(
        `select u.id, u.client_id, u.full_name, u.role_key, r.department_code, r.scope, r.is_client_admin, r.reads_all_departments
           from sessions s
           join users u on u.id = s.user_id
           join roles r on r.key = u.role_key
          where s.id = $1 and s.user_id = $2
            and s.revoked_at is null and now() < s.expires_at
            and u.status = 'active' and now() >= u.access_valid_from
            and (u.access_valid_until is null or now() < u.access_valid_until)`,
        [sessionId, userId],
      );
      const u = rows[0];
      if (!u) throw unauthorized('Session ended, please sign in again');
      return {
        clientId: u.client_id, userId: u.id, roleKey: u.role_key, departmentCode: u.department_code,
        scope: u.scope, isClientAdmin: u.is_client_admin, readsAllDepartments: u.reads_all_departments, fullName: u.full_name, sessionId, requestId,
      };
    });
  }

  async refresh(who: RequestIdentity): Promise<string> {
    return withContext(this.db, { clientId: who.clientId, userId: who.userId }, async (tx) => {
      const { rows } = await tx.query<{ expires_at: Date }>('select expires_at from sessions where id = $1', [who.sessionId]);
      if (!rows[0]) throw unauthorized();
      return this.issueToken(who, rows[0].expires_at);
    });
  }

  async logout(who: RequestIdentity): Promise<void> {
    await withContext(this.db, { clientId: who.clientId, userId: who.userId }, async (tx) => {
      await tx.query('update sessions set revoked_at = now() where id = $1 and revoked_at is null', [who.sessionId]);
      await recordAudit(tx, who, { entityType: 'user', entityId: who.userId, action: 'logout' });
    });
  }
}
