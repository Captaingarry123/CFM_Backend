/**
 * Admin panel: users.
 *
 * Every user has an access window (access_valid_from, optional access_valid_until).
 * Changing someone's role, status or access dates is an access change and needs a
 * reason, which goes into the audit trail. Suspending a user or ending their access
 * also ends their open sessions immediately.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { requireClientAdmin } from '../../shared/permissions.js';
import { isoDateTime, pageQuery, parse, reason, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';
import { hashPassword } from '../auth/auth.service.js';

const USER_COLUMNS = `u.id, u.email, u.full_name, u.role_key, r.name as role_name, r.department_code,
  u.status, u.access_valid_from, u.access_valid_until, u.mfa_enabled, u.created_at, u.updated_at`;

function toUser(r: Record<string, any>) {
  return {
    id: r.id,
    email: r.email,
    fullName: r.full_name,
    roleKey: r.role_key,
    roleName: r.role_name,
    departmentCode: r.department_code,
    status: r.status,
    accessValidFrom: r.access_valid_from?.toISOString() ?? null,
    accessValidUntil: r.access_valid_until?.toISOString() ?? null,
    mfaEnabled: r.mfa_enabled,
    createdAt: r.created_at?.toISOString() ?? null,
    updatedAt: r.updated_at?.toISOString() ?? null,
  };
}

async function loadUser(tx: Tx, id: string) {
  const { rows } = await tx.query(`select ${USER_COLUMNS} from users u join roles r on r.key = u.role_key where u.id = $1`, [id]);
  if (!rows[0]) throw notFound('User not found');
  return toUser(rows[0]);
}

const createSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  fullName: z.string().trim().min(2).max(200),
  roleKey: z.string().min(2),
  temporaryPassword: z.string().min(12, 'Temporary password must be at least 12 characters'),
  accessValidFrom: isoDateTime,
  accessValidUntil: isoDateTime.nullable().optional(),
});

const updateSchema = z.object({
  fullName: z.string().trim().min(2).max(200).optional(),
  roleKey: z.string().min(2).optional(),
  status: z.enum(['active', 'suspended']).optional(),
  accessValidFrom: isoDateTime.optional(),
  accessValidUntil: isoDateTime.nullable().optional(),
  reason: reason.optional(),
});

export function registerAdminUserRoutes(app: FastifyInstance, db: Db): void {
  app.post('/api/v2/admin/users', async (req, reply) => {
    const who = req.identity();
    requireClientAdmin(who);
    const body = parse(createSchema, req.body);
    if (body.accessValidUntil && new Date(body.accessValidUntil) <= new Date(body.accessValidFrom)) {
      throw badRequest('Access end date must be after the start date');
    }
    const passwordHash = await hashPassword(body.temporaryPassword);
    const user = await withContext(db, who, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `insert into users (client_id, email, full_name, role_key, password_hash, access_valid_from, access_valid_until, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8) returning id`,
        [who.clientId, body.email, body.fullName, body.roleKey, passwordHash, body.accessValidFrom, body.accessValidUntil ?? null, who.userId],
      );
      const created = await loadUser(tx, rows[0]!.id);
      await recordAudit(tx, who, { entityType: 'user', entityId: created.id, action: 'create', after: created });
      return created;
    });
    reply.code(201);
    return user;
  });

  app.get('/api/v2/admin/users', async (req) => {
    const who = req.identity();
    requireClientAdmin(who);
    const q = parse(pageQuery.extend({
      roleKey: z.string().optional(),
      status: z.enum(['active', 'suspended']).optional(),
      // Used by the vessel hub ("who can own crewing vessels?") and the team form.
      assignmentArea: z.string().regex(/^[A-Z]{3}$/).optional(),
      departmentCode: z.string().regex(/^[A-Z]{3}$/).optional(),
    }), req.query);
    return withContext(db, who, async (tx) => {
      const where: string[] = [];
      const params: unknown[] = [];
      if (q.search) { params.push(`%${q.search}%`); where.push(`(u.full_name ilike $${params.length} or u.email ilike $${params.length})`); }
      if (q.roleKey) { params.push(q.roleKey); where.push(`u.role_key = $${params.length}`); }
      if (q.status) { params.push(q.status); where.push(`u.status = $${params.length}`); }
      if (q.assignmentArea) { params.push(q.assignmentArea); where.push(`r.assignment_area = $${params.length}`); }
      if (q.departmentCode) { params.push(q.departmentCode); where.push(`r.department_code = $${params.length}`); }
      const whereSql = where.length ? `where ${where.join(' and ')}` : '';
      const total = await tx.query<{ n: string }>(
        `select count(*) as n from users u join roles r on r.key = u.role_key ${whereSql}`, params);
      params.push(q.pageSize, (q.page - 1) * q.pageSize);
      const { rows } = await tx.query(
        `select ${USER_COLUMNS} from users u join roles r on r.key = u.role_key ${whereSql}
          order by u.full_name limit $${params.length - 1} offset $${params.length}`,
        params,
      );
      return { items: rows.map(toUser), page: q.page, pageSize: q.pageSize, total: Number(total.rows[0]!.n) };
    });
  });

  app.get('/api/v2/admin/users/:id', async (req) => {
    const who = req.identity();
    requireClientAdmin(who);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withContext(db, who, (tx) => loadUser(tx, id));
  });

  app.patch('/api/v2/admin/users/:id', async (req) => {
    const who = req.identity();
    requireClientAdmin(who);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(updateSchema, req.body);
    const accessChange = body.roleKey !== undefined || body.status !== undefined
      || body.accessValidFrom !== undefined || body.accessValidUntil !== undefined;
    if (accessChange && !body.reason) throw badRequest('A reason is required when changing role, status or access dates');

    return withContext(db, who, async (tx) => {
      const before = await loadUser(tx, id);
      await tx.query(
        `update users set
           full_name = coalesce($2, full_name),
           role_key = coalesce($3, role_key),
           status = coalesce($4, status),
           access_valid_from = coalesce($5, access_valid_from),
           access_valid_until = case when $6::boolean then $7::timestamptz else access_valid_until end,
           updated_at = now(), updated_by = $8
         where id = $1`,
        [id, body.fullName ?? null, body.roleKey ?? null, body.status ?? null, body.accessValidFrom ?? null,
          body.accessValidUntil !== undefined, body.accessValidUntil ?? null, who.userId],
      );
      const after = await loadUser(tx, id);
      // End open sessions if the user no longer has access right now.
      const revoked = await tx.query(
        `update sessions set revoked_at = now()
          where user_id = $1 and revoked_at is null
            and exists (select 1 from users u where u.id = $1 and (u.status <> 'active' or now() < u.access_valid_from
                        or (u.access_valid_until is not null and now() >= u.access_valid_until)))`,
        [id],
      );
      await recordAudit(tx, who, {
        entityType: 'user', entityId: id, action: accessChange ? 'access_change' : 'update',
        reason: body.reason ?? null, before, after: { ...after, sessionsEnded: revoked.rowCount ?? 0 },
      });
      return after;
    });
  });
}
