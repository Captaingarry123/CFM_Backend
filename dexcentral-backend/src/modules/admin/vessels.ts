/**
 * Admin panel: vessels.
 *
 * A vessel has a 4-character code (used in reference numbers, e.g. NORD-CE-PMS-27-0153)
 * and an IMO number, unique across the whole platform. Changing the code or IMO
 * needs a reason, because printed references and external records point to them.
 *
 * Reading vessels is open to every signed-in user, filtered by what they may see:
 * fleet-scope roles see all, portfolio roles see their assigned and covered vessels.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { requireClientAdmin, visibleVesselIds } from '../../shared/permissions.js';
import { pageQuery, parse, reason, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';

const COLUMNS = 'v.id, v.code, v.imo, v.name, v.flag, v.vessel_type, v.status, v.created_at, v.updated_at';

function toVessel(r: Record<string, any>) {
  return {
    id: r.id, code: r.code, imo: r.imo, name: r.name, flag: r.flag, vesselType: r.vessel_type, status: r.status,
    createdAt: r.created_at?.toISOString() ?? null, updatedAt: r.updated_at?.toISOString() ?? null,
  };
}

async function loadVessel(tx: Tx, id: string) {
  const { rows } = await tx.query(`select ${COLUMNS} from vessels v where v.id = $1`, [id]);
  if (!rows[0]) throw notFound('Vessel not found');
  return toVessel(rows[0]);
}

const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4}$/, 'Vessel code must be 4 letters or digits');
const imo = z.string().trim().regex(/^[0-9]{7}$/, 'IMO number must be 7 digits');

const createSchema = z.object({
  code, imo,
  name: z.string().trim().min(2).max(120),
  flag: z.string().trim().max(60).optional(),
  vesselType: z.string().trim().max(60).optional(),
});

const updateSchema = z.object({
  code: code.optional(),
  imo: imo.optional(),
  name: z.string().trim().min(2).max(120).optional(),
  flag: z.string().trim().max(60).nullable().optional(),
  vesselType: z.string().trim().max(60).nullable().optional(),
  status: z.enum(['active', 'laid_up', 'sold']).optional(),
  reason: reason.optional(),
});

export function registerAdminVesselRoutes(app: FastifyInstance, db: Db): void {
  app.post('/api/v2/admin/vessels', async (req, reply) => {
    const who = req.identity();
    requireClientAdmin(who);
    const body = parse(createSchema, req.body);
    const vessel = await withContext(db, who, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `insert into vessels (client_id, code, imo, name, flag, vessel_type, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $7) returning id`,
        [who.clientId, body.code, body.imo, body.name, body.flag ?? null, body.vesselType ?? null, who.userId],
      );
      const created = await loadVessel(tx, rows[0]!.id);
      await recordAudit(tx, who, { entityType: 'vessel', entityId: created.id, action: 'create', after: created });
      return created;
    });
    reply.code(201);
    return vessel;
  });

  app.get('/api/v2/vessels', async (req) => {
    const who = req.identity();
    const q = parse(pageQuery.extend({ status: z.enum(['active', 'laid_up', 'sold']).optional() }), req.query);
    return withContext(db, who, async (tx) => {
      const visible = await visibleVesselIds(tx, who);
      const where: string[] = [];
      const params: unknown[] = [];
      if (visible) { params.push(visible); where.push(`v.id = any($${params.length}::uuid[])`); }
      if (q.search) { params.push(`%${q.search}%`); where.push(`(v.name ilike $${params.length} or v.code ilike $${params.length} or v.imo like $${params.length})`); }
      if (q.status) { params.push(q.status); where.push(`v.status = $${params.length}`); }
      const whereSql = where.length ? `where ${where.join(' and ')}` : '';
      const total = await tx.query<{ n: string }>(`select count(*) as n from vessels v ${whereSql}`, params);
      params.push(q.pageSize, (q.page - 1) * q.pageSize);
      const { rows } = await tx.query(
        `select ${COLUMNS} from vessels v ${whereSql} order by v.name limit $${params.length - 1} offset $${params.length}`, params,
      );
      return { items: rows.map(toVessel), page: q.page, pageSize: q.pageSize, total: Number(total.rows[0]!.n) };
    });
  });

  app.get('/api/v2/vessels/:id', async (req) => {
    const who = req.identity();
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withContext(db, who, async (tx) => {
      const visible = await visibleVesselIds(tx, who);
      if (visible && !visible.includes(id)) throw notFound('Vessel not found');
      return loadVessel(tx, id);
    });
  });

  app.patch('/api/v2/admin/vessels/:id', async (req) => {
    const who = req.identity();
    requireClientAdmin(who);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(updateSchema, req.body);
    const identityChange = body.code !== undefined || body.imo !== undefined || body.status !== undefined;
    if (identityChange && !body.reason) throw badRequest('A reason is required when changing vessel code, IMO number or status');
    return withContext(db, who, async (tx) => {
      const before = await loadVessel(tx, id);
      await tx.query(
        `update vessels set
           code = coalesce($2, code), imo = coalesce($3, imo), name = coalesce($4, name),
           flag = case when $5::boolean then $6 else flag end,
           vessel_type = case when $7::boolean then $8 else vessel_type end,
           status = coalesce($9, status), updated_at = now(), updated_by = $10
         where id = $1`,
        [id, body.code ?? null, body.imo ?? null, body.name ?? null,
          body.flag !== undefined, body.flag ?? null, body.vesselType !== undefined, body.vesselType ?? null,
          body.status ?? null, who.userId],
      );
      const after = await loadVessel(tx, id);
      await recordAudit(tx, who, { entityType: 'vessel', entityId: id, action: 'update', reason: body.reason ?? null, before, after });
      return after;
    });
  });
}
