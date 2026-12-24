/**
 * Vessel hub: splitting a client's fleet between staff, following the org chart.
 *
 * Example: 100 vessels split across 5 crewing officers (area CRW), 3 technical
 * superintendents (TEC), 2 marine superintendents (MAR), safety (QHS) and so on.
 *
 * Rules:
 * - Each vessel has exactly one owner per area at any moment. The database
 *   enforces it (exclusion constraint), so a vessel can never have two crewing
 *   officers, and the hub shows any vessel with none.
 * - Ownership has dates. Moving vessels to someone else ends the old ownership
 *   and starts the new one in one step, with a reason; history keeps both.
 * - Leave cover hands a person's vessels to a colleague for fixed dates and
 *   switches back automatically.
 * - Directors, managers and QHSE leadership have fleet scope and see every vessel;
 *   team leads see their team's vessels; officers see their own.
 * - Nothing is deleted. Ending an assignment records who ended it and why.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { requireAreaManager, requireClientAdmin } from '../../shared/permissions.js';
import { isoDateTime, parse, reason, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';

const area = z.string().regex(/^[A-Z]{3}$/, 'Area code is 3 capital letters, e.g. CRW');

function toAssignment(r: Record<string, any>) {
  return {
    id: r.id, vesselId: r.vessel_id, vesselCode: r.vessel_code, vesselName: r.vessel_name,
    areaCode: r.area_code, userId: r.user_id, userName: r.user_name, kind: r.kind,
    coveringForUserId: r.covering_for_user_id, validFrom: r.valid_from.toISOString(),
    validUntil: r.valid_until?.toISOString() ?? null, reason: r.reason,
    endedAt: r.ended_at?.toISOString() ?? null, endReason: r.end_reason,
  };
}

const SELECT = `select a.*, v.code as vessel_code, v.name as vessel_name, u.full_name as user_name
  from vessel_assignments a join vessels v on v.id = a.vessel_id join users u on u.id = a.user_id`;

async function loadAssignment(tx: Tx, id: string) {
  const { rows } = await tx.query(`${SELECT} where a.id = $1`, [id]);
  if (!rows[0]) throw notFound('Assignment not found');
  return toAssignment(rows[0]);
}

/** The user must exist in this client, be active, and have a role that owns vessels in this area. */
async function assertUserCanOwnArea(tx: Tx, userId: string, areaCode: string) {
  const { rows } = await tx.query<{ assignment_area: string | null; status: string }>(
    'select r.assignment_area, u.status from users u join roles r on r.key = u.role_key where u.id = $1', [userId],
  );
  if (!rows[0]) throw notFound('User not found');
  if (rows[0].status !== 'active') throw badRequest('This user is suspended');
  if (rows[0].assignment_area !== areaCode) throw badRequest(`This user's role does not own vessels in area ${areaCode}`);
}

async function assertVesselsExist(tx: Tx, vesselIds: string[]) {
  const { rows } = await tx.query<{ n: number }>('select count(*)::int as n from vessels where id = any($1::uuid[])', [vesselIds]);
  if (rows[0]!.n !== new Set(vesselIds).size) throw notFound('One or more vessels not found');
}

async function createPrimary(tx: Tx, who: RequestIdentity, vesselId: string, areaCode: string, userId: string,
  validFrom: string, validUntil: string | null, why: string | null) {
  const { rows } = await tx.query<{ id: string }>(
    `insert into vessel_assignments (client_id, vessel_id, area_code, user_id, kind, valid_from, valid_until, reason, created_by)
     values ($1, $2, $3, $4, 'primary', $5, $6, $7, $8) returning id`,
    [who.clientId, vesselId, areaCode, userId, validFrom, validUntil, why, who.userId],
  );
  const a = await loadAssignment(tx, rows[0]!.id);
  await recordAudit(tx, who, { entityType: 'vessel_assignment', entityId: a.id, action: 'assign', reason: why, after: a });
  await recordAudit(tx, who, { entityType: 'vessel', entityId: a.vesselId, action: 'owner_assigned', reason: why, after: a });
  return a;
}

const primarySchema = z.object({
  vesselId: uuid, userId: uuid, areaCode: area,
  validFrom: isoDateTime, validUntil: isoDateTime.nullable().optional(),
});

const bulkSchema = z.object({
  userId: uuid, areaCode: area,
  vesselIds: z.array(uuid).min(1).max(1500),
  validFrom: isoDateTime,
});

const transferSchema = z.object({
  areaCode: area,
  vesselIds: z.array(uuid).min(1).max(1500),
  toUserId: uuid,
  effectiveFrom: isoDateTime,
  reason,
});

const coverSchema = z.object({
  userId: uuid,                 // the person going on leave
  coverUserId: uuid,            // the colleague covering
  validFrom: isoDateTime,
  validUntil: isoDateTime,      // cover always has an end date: it must switch back
  reason,
  vesselIds: z.array(uuid).min(1).optional(), // default: every vessel the person owns during the period
});

export function registerAssignmentRoutes(app: FastifyInstance, db: Db): void {
  /** Assign one vessel to one person in one area. */
  app.post('/api/v2/admin/vessel-assignments', async (req, reply) => {
    const who = req.identity();
    requireClientAdmin(who);
    const body = parse(primarySchema, req.body);
    const created = await withContext(db, who, async (tx) => {
      await assertUserCanOwnArea(tx, body.userId, body.areaCode);
      return createPrimary(tx, who, body.vesselId, body.areaCode, body.userId, body.validFrom, body.validUntil ?? null, null);
    });
    reply.code(201);
    return created;
  });

  /** Assign many vessels to one person at once (splitting the fleet). All or nothing. */
  app.post('/api/v2/admin/vessel-assignments/bulk', async (req, reply) => {
    const who = req.identity();
    requireClientAdmin(who);
    const body = parse(bulkSchema, req.body);
    const items = await withContext(db, who, async (tx) => {
      await assertUserCanOwnArea(tx, body.userId, body.areaCode);
      await assertVesselsExist(tx, body.vesselIds);
      const out = [];
      for (const v of new Set(body.vesselIds)) out.push(await createPrimary(tx, who, v, body.areaCode, body.userId, body.validFrom, null, null));
      return out;
    });
    reply.code(201);
    return { items };
  });

  /**
   * Move vessels to another person from a date: the current owner's assignment
   * ends at effectiveFrom and the new one starts then. Used for reorganisation
   * or when someone leaves. Reason required.
   */
  app.post('/api/v2/admin/vessel-assignments/transfer', async (req) => {
    const who = req.identity();
    const body = parse(transferSchema, req.body);
    return withContext(db, who, async (tx) => {
      await requireAreaManager(tx, who, body.areaCode);
      await assertUserCanOwnArea(tx, body.toUserId, body.areaCode);
      await assertVesselsExist(tx, body.vesselIds);
      const out = [];
      for (const vesselId of new Set(body.vesselIds)) {
        const { rows } = await tx.query(
          `${SELECT} where a.vessel_id = $1 and a.area_code = $2 and a.kind = 'primary' and a.ended_at is null
             and a.valid_from <= $3 and (a.valid_until is null or a.valid_until > $3)`,
          [vesselId, body.areaCode, body.effectiveFrom],
        );
        const current = rows[0] ? toAssignment(rows[0]) : null;
        if (current?.userId === body.toUserId) continue;
        if (current) {
          // Normal case: the old owner held the vessel until the transfer date.
          // Same-start case (assigned and moved on the same date, e.g. a correction):
          // the old ownership never really ran, so it is ended (cancelled) rather than
          // shortened to a zero-length period, which the database would reject.
          await tx.query(
            `update vessel_assignments
                set valid_until = case when valid_from < $2 then $2 else valid_until end,
                    ended_at    = case when valid_from < $2 then ended_at else now() end,
                    ended_by = $3, end_reason = $4
              where id = $1`,
            [current.id, body.effectiveFrom, who.userId, body.reason]);
          await recordAudit(tx, who, {
            entityType: 'vessel_assignment', entityId: current.id, action: 'transfer_out', reason: body.reason,
            before: current, after: await loadAssignment(tx, current.id),
          });
        }
        out.push(await createPrimary(tx, who, vesselId, body.areaCode, body.toUserId, body.effectiveFrom, null, body.reason));
      }
      return { items: out };
    });
  });

  app.post('/api/v2/admin/vessel-assignments/:id/end', async (req) => {
    const who = req.identity();
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ reason }), req.body);
    return withContext(db, who, async (tx) => {
      const before = await loadAssignment(tx, id);
      await requireAreaManager(tx, who, before.areaCode);
      if (before.endedAt || (before.validUntil && new Date(before.validUntil) <= new Date())) {
        throw badRequest('This assignment has already ended');
      }
      // Not started yet: cancel it. Already started: it ends now.
      await tx.query(
        `update vessel_assignments set
           valid_until = case when valid_from < now() then now() else valid_until end,
           ended_at = case when valid_from >= now() then now() else ended_at end,
           ended_by = $2, end_reason = $3
         where id = $1`,
        [id, who.userId, body.reason],
      );
      const after = await loadAssignment(tx, id);
      await recordAudit(tx, who, { entityType: 'vessel_assignment', entityId: id, action: 'end', reason: body.reason, before, after });
      return after;
    });
  });

  app.post('/api/v2/admin/leave-cover', async (req, reply) => {
    const who = req.identity();
    const body = parse(coverSchema, req.body);
    if (new Date(body.validUntil) <= new Date(body.validFrom)) throw badRequest('Cover end date must be after the start date');
    if (body.userId === body.coverUserId) throw badRequest('A person cannot cover for themselves');

    const covers = await withContext(db, who, async (tx) => {
      const { rows: owned } = await tx.query<{ vessel_id: string; area_code: string }>(
        `select vessel_id, area_code from vessel_assignments
          where user_id = $1 and kind = 'primary' and ended_at is null
            and tstzrange(valid_from, coalesce(valid_until, 'infinity')) && tstzrange($2::timestamptz, $3::timestamptz)
            and ($4::uuid[] is null or vessel_id = any($4::uuid[]))`,
        [body.userId, body.validFrom, body.validUntil, body.vesselIds ?? null],
      );
      if (owned.length === 0) throw badRequest('This person owns no vessels in that period, so there is nothing to cover');
      if (body.vesselIds && new Set(owned.map((o) => o.vessel_id)).size !== new Set(body.vesselIds).size) {
        throw badRequest('Some of the selected vessels are not owned by this person in that period');
      }
      for (const a of new Set(owned.map((o) => o.area_code))) {
        await requireAreaManager(tx, who, a);
        await assertUserCanOwnArea(tx, body.coverUserId, a);
      }
      const created = [];
      for (const o of owned) {
        const { rows } = await tx.query<{ id: string }>(
          `insert into vessel_assignments
             (client_id, vessel_id, area_code, user_id, kind, covering_for_user_id, valid_from, valid_until, reason, created_by)
           values ($1, $2, $3, $4, 'cover', $5, $6, $7, $8, $9) returning id`,
          [who.clientId, o.vessel_id, o.area_code, body.coverUserId, body.userId, body.validFrom, body.validUntil, body.reason, who.userId],
        );
        const a = await loadAssignment(tx, rows[0]!.id);
        await recordAudit(tx, who, { entityType: 'vessel_assignment', entityId: a.id, action: 'cover_set', reason: body.reason, after: a });
        created.push(a);
      }
      return created;
    });
    reply.code(201);
    return { items: covers };
  });

  app.get('/api/v2/admin/users/:id/portfolio', async (req) => {
    const who = req.identity();
    requireClientAdmin(who);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withContext(db, who, async (tx) => {
      const { rows } = await tx.query(
        `${SELECT} where (a.user_id = $1 or a.covering_for_user_id = $1) order by a.valid_from desc`, [id],
      );
      return { items: rows.map(toAssignment) };
    });
  });

  /**
   * The vessel hub: every vessel with today's owner per area (and cover, if any),
   * plus how many vessels each person holds and which vessels have no owner.
   * Paged, because clients have 1,000+ vessels.
   */
  app.get('/api/v2/admin/vessel-hub', async (req) => {
    const who = req.identity();
    requireClientAdmin(who);
    const q = parse(z.object({
      areaCode: area.optional(),
      unassignedOnly: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'), // z.coerce.boolean would read "false" as true
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(200).default(50),
    }), req.query);
    return withContext(db, who, async (tx) => {
      const areas = (await tx.query<{ code: string; name: string }>(
        `select code, name from assignment_areas where ($1::text is null or code = $1) order by code`, [q.areaCode ?? null],
      )).rows;
      const areaCodes = areas.map((a) => a.code);
      const current = `select a.vessel_id, a.area_code, a.kind, a.user_id, u.full_name, a.covering_for_user_id
          from vessel_assignments a join users u on u.id = a.user_id
         where a.ended_at is null and now() >= a.valid_from and (a.valid_until is null or now() < a.valid_until)
           and a.area_code = any($1::text[])`;
      // $1 is always the area list; when not filtering, the condition is simply true.
      const missingFilter = `and ($4::boolean = false or exists (select 1 from unnest($1::text[]) ac where not exists (
             select 1 from (${current}) c where c.vessel_id = v.id and c.area_code = ac and c.kind = 'primary')))`;
      const total = await tx.query<{ n: number }>(
        `select count(*)::int as n from vessels v where v.status = 'active' and $2::int > 0 and $3::int >= 0 ${missingFilter}`,
        [areaCodes, q.pageSize, 0, q.unassignedOnly]);
      const vessels = (await tx.query(
        `select v.id, v.code, v.name, v.imo from vessels v where v.status = 'active' ${missingFilter}
          order by v.name limit $2 offset $3`, [areaCodes, q.pageSize, (q.page - 1) * q.pageSize, q.unassignedOnly],
      )).rows;
      const owners = (await tx.query(`${current} and a.vessel_id = any($2::uuid[])`, [areaCodes, vessels.map((v) => v.id)])).rows;
      const workload = (await tx.query(
        `select c.area_code, c.user_id, c.full_name, count(*)::int as vessels
           from (${current}) c where c.kind = 'primary' group by 1, 2, 3 order by 1, 3`, [areaCodes],
      )).rows;
      return {
        areas,
        items: vessels.map((v) => ({
          id: v.id, code: v.code, name: v.name, imo: v.imo,
          owners: Object.fromEntries(areaCodes.map((ac) => {
            const p = owners.find((o) => o.vessel_id === v.id && o.area_code === ac && o.kind === 'primary');
            const c = owners.find((o) => o.vessel_id === v.id && o.area_code === ac && o.kind === 'cover');
            return [ac, {
              owner: p ? { userId: p.user_id, name: p.full_name } : null,
              cover: c ? { userId: c.user_id, name: c.full_name, coveringForUserId: c.covering_for_user_id } : null,
            }];
          })),
        })),
        workload: workload.map((w) => ({ areaCode: w.area_code, userId: w.user_id, name: w.full_name, vessels: w.vessels })),
        page: q.page, pageSize: q.pageSize, total: total.rows[0]!.n,
      };
    });
  });
}
