/**
 * Teams follow the org chart: e.g. "Crewing Team 1" led by a Crew Superintendent
 * with 5 crewing officers. A team lead sees every vessel their members own or
 * cover, with full detail. Members see only their own vessels.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { requireClientAdmin } from '../../shared/permissions.js';
import { parse, reason, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';

async function loadTeam(tx: Tx, id: string) {
  const t = await tx.query(
    `select t.id, t.name, t.department_code, t.lead_user_id, lu.full_name as lead_name
       from teams t left join users lu on lu.id = t.lead_user_id where t.id = $1`, [id]);
  if (!t.rows[0]) throw notFound('Team not found');
  const m = await tx.query(
    `select u.id, u.full_name, u.role_key from team_members tm join users u on u.id = tm.user_id
      where tm.team_id = $1 order by u.full_name`, [id]);
  const r = t.rows[0];
  return {
    id: r.id, name: r.name, departmentCode: r.department_code,
    lead: r.lead_user_id ? { userId: r.lead_user_id, name: r.lead_name } : null,
    members: m.rows.map((x) => ({ userId: x.id, name: x.full_name, roleKey: x.role_key })),
  };
}

async function assertUsersInDepartment(tx: Tx, userIds: string[], departmentCode: string) {
  const { rows } = await tx.query<{ n: number }>(
    `select count(*)::int as n from users u join roles r on r.key = u.role_key
      where u.id = any($1::uuid[]) and r.department_code = $2`, [userIds, departmentCode]);
  if (rows[0]!.n !== new Set(userIds).size) throw badRequest('Every team member and the lead must work in the team\'s department');
}

export function registerTeamRoutes(app: FastifyInstance, db: Db): void {
  app.post('/api/v2/admin/teams', async (req, reply) => {
    const who = req.identity();
    requireClientAdmin(who);
    const body = parse(z.object({
      name: z.string().trim().min(2).max(100),
      departmentCode: z.string().regex(/^[A-Z]{3}$/),
      leadUserId: uuid,
      memberIds: z.array(uuid).max(100).default([]),
    }), req.body);
    const team = await withContext(db, who, async (tx) => {
      await assertUsersInDepartment(tx, [body.leadUserId, ...body.memberIds], body.departmentCode);
      const { rows } = await tx.query<{ id: string }>(
        `insert into teams (client_id, department_code, name, lead_user_id) values ($1, $2, $3, $4) returning id`,
        [who.clientId, body.departmentCode, body.name, body.leadUserId]);
      const id = rows[0]!.id;
      for (const m of new Set(body.memberIds)) {
        await tx.query('insert into team_members (team_id, user_id, client_id) values ($1, $2, $3)', [id, m, who.clientId]);
      }
      const t = await loadTeam(tx, id);
      await recordAudit(tx, who, { entityType: 'team', entityId: id, action: 'create', after: t });
      return t;
    });
    reply.code(201);
    return team;
  });

  app.get('/api/v2/admin/teams', async (req) => {
    const who = req.identity();
    requireClientAdmin(who);
    return withContext(db, who, async (tx) => {
      const ids = (await tx.query<{ id: string }>('select id from teams order by department_code, name')).rows;
      return { items: await Promise.all(ids.map((r) => loadTeam(tx, r.id))) };
    });
  });

  /** Replace the member list and/or the lead. Reason required: it changes who sees which vessels. */
  app.put('/api/v2/admin/teams/:id', async (req) => {
    const who = req.identity();
    requireClientAdmin(who);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ leadUserId: uuid, memberIds: z.array(uuid).max(100), reason }), req.body);
    return withContext(db, who, async (tx) => {
      const before = await loadTeam(tx, id);
      await assertUsersInDepartment(tx, [body.leadUserId, ...body.memberIds], before.departmentCode);
      await tx.query('update teams set lead_user_id = $2 where id = $1', [id, body.leadUserId]);
      // Membership rows are the one place where removal is a real removal: the
      // audit entry below keeps the before and after lists.
      await tx.query('delete from team_members where team_id = $1', [id]);
      for (const m of new Set(body.memberIds)) {
        await tx.query('insert into team_members (team_id, user_id, client_id) values ($1, $2, $3)', [id, m, who.clientId]);
      }
      const after = await loadTeam(tx, id);
      await recordAudit(tx, who, { entityType: 'team', entityId: id, action: 'update', reason: body.reason, before, after });
      return after;
    });
  });
}
