/**
 * Sign-on and sign-off: links a crew member to the vessel they are on board.
 *
 *   POST /api/v2/crew/:id/sign-on    { vesselId, contractId, signedOnAt, port? }
 *   POST /api/v2/crew/:id/sign-off   { signedOffAt, port?, reason }
 *   GET  /api/v2/crew/:id/service    the person's sign-on history
 *   GET  /api/v2/crew/on-board       who is on board now, for the ship's heads of department and Crewing
 *
 * Why it matters beyond Crewing: a shipboard login sees only the vessel its holder
 * is on board now (app_visible_vessel_ids in 006), so vessel portals and their Live
 * Inbox fill in only after sign-on.
 *
 * Rules:
 *   - Done by HR & Crewing (Crewing Officer, Crew Superintendent, Crewing Manager)
 *     for vessels they may see.
 *   - No sign-on without a signed employment agreement for that person and vessel
 *     (MLC 2006, Standard A2.1: the seafarer holds a signed agreement before boarding).
 *   - One vessel at a time; a sign-off needs a reason. Every change is audited.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { visibleVesselIds } from '../../shared/permissions.js';
import { isoDateTime, parse, reason, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';

const WRITERS = new Set(['crewing-officer', 'crew-supt', 'crewing-manager']);

/** On board, the crew list is for those who lead a department. It has no wages. */
const READS_CREW_LIST = ['master', 'chief-officer', 'chief-engineer', 'second-engineer'];

function requireWriter(who: RequestIdentity) {
  if (!WRITERS.has(who.roleKey)) throw forbidden('Only HR & Crewing staff can sign crew on or off');
}

async function assertVesselMine(tx: Tx, who: RequestIdentity, vesselId: string) {
  const visible = await visibleVesselIds(tx, who);
  if (visible && !visible.includes(vesselId)) throw forbidden('This vessel is not one of yours');
}

const SELECT = `select s.id, s.crew_id as "crewId", s.vessel_id as "vesselId", v.name as "vesselName", s.contract_id as "contractId",
    d.ref as "contractRef", s.signed_on_at as "signedOnAt", s.sign_on_port as "signOnPort",
    s.signed_off_at as "signedOffAt", s.sign_off_port as "signOffPort", s.sign_off_reason as "signOffReason"
  from crew_service s join vessels v on v.id = s.vessel_id join contract_documents d on d.id = s.contract_id`;

const toService = (r: Record<string, any>) => ({
  ...r, signedOnAt: r.signedOnAt.toISOString(), signedOffAt: r.signedOffAt ? r.signedOffAt.toISOString() : null,
});

export function registerCrewServiceRoutes(app: FastifyInstance, db: Db): void {
  app.post('/api/v2/crew/:id/sign-on', async (req, reply) => {
    const who = req.identity();
    requireWriter(who);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({
      vesselId: uuid, contractId: uuid, signedOnAt: isoDateTime, port: z.string().trim().max(120).optional(),
    }).strict(), req.body);
    const service = await withContext(db, who, async (tx) => {
      const crew = await tx.query('select id from crew_members where id = $1', [id]);
      if (!crew.rowCount) throw notFound('Crew member not found');
      await assertVesselMine(tx, who, body.vesselId);
      const c = await tx.query(
        `select 1 from contract_documents where id = $1 and crew_id = $2 and vessel_id = $3 and kind = 'contract' and stage = 'signed'`,
        [body.contractId, id, body.vesselId]);
      if (!c.rowCount) throw badRequest('Sign-on needs a signed employment agreement for this person and vessel');
      const { rows } = await tx.query(
        `insert into crew_service (client_id, crew_id, vessel_id, contract_id, signed_on_at, sign_on_port, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $7) returning id`,
        [who.clientId, id, body.vesselId, body.contractId, body.signedOnAt, body.port ?? null, who.userId]);
      const row = toService((await tx.query(`${SELECT} where s.id = $1`, [rows[0].id])).rows[0]);
      await recordAudit(tx, who, { entityType: 'crew_member', entityId: id, action: 'sign-on', after: row });
      return row;
    });
    reply.code(201);
    return service;
  });

  app.post('/api/v2/crew/:id/sign-off', async (req) => {
    const who = req.identity();
    requireWriter(who);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ signedOffAt: isoDateTime, port: z.string().trim().max(120).optional(), reason }).strict(), req.body);
    return withContext(db, who, async (tx) => {
      const open = await tx.query(`${SELECT} where s.crew_id = $1 and s.signed_off_at is null for update of s`, [id]);
      const before = open.rows[0];
      if (!before) throw conflict('This person is not signed on to any vessel');
      await assertVesselMine(tx, who, before.vesselId);
      await tx.query(
        `update crew_service set signed_off_at = $2, sign_off_port = $3, sign_off_reason = $4, updated_at = now(), updated_by = $5 where id = $1`,
        [before.id, body.signedOffAt, body.port ?? null, body.reason, who.userId]);
      const after = toService((await tx.query(`${SELECT} where s.id = $1`, [before.id])).rows[0]);
      await recordAudit(tx, who, { entityType: 'crew_member', entityId: id, action: 'sign-off', reason: body.reason, before: toService(before), after });
      return after;
    });
  });

  app.get('/api/v2/crew/on-board', async (req) => {
    const who = req.identity();
    if (who.departmentCode !== 'CRW' && !who.isClientAdmin && !who.readsAllDepartments && !READS_CREW_LIST.includes(who.roleKey)) throw forbidden();
    return withContext(db, who, async (tx) => {
      const { rows } = await tx.query(
        `select c.id, c.full_name as "fullName", c.nationality, d.rank_code as rank, coalesce(rl.name, d.rank_code) as "rankName",
                v.id as "vesselId", v.name as "vesselName", s.signed_on_at as "signedOnAt", s.sign_on_port as "signOnPort", d.ref as "contractRef",
                to_char(s.signed_on_at + make_interval(months => d.duration_months), 'YYYY-MM-DD') as "contractEndsOn"
           from crew_service s
           join crew_members c on c.id = s.crew_id
           join vessels v on v.id = s.vessel_id
           join contract_documents d on d.id = s.contract_id
           left join roles rl on rl.key = d.rank_code
          where s.signed_on_at <= now() and (s.signed_off_at is null or s.signed_off_at > now())
            and ($1::uuid[] is null or s.vessel_id = any($1::uuid[]))
          order by v.name, rl.level nulls last, "rankName", c.full_name`, [await visibleVesselIds(tx, who)]);
      return { items: rows.map((r) => ({ ...r, signedOnAt: r.signedOnAt.toISOString() })) };
    });
  });

  app.get('/api/v2/crew/:id/service', async (req) => {
    const who = req.identity();
    if (who.departmentCode !== 'CRW' && !who.isClientAdmin && !who.readsAllDepartments) throw forbidden();
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withContext(db, who, async (tx) => {
      const { rows } = await tx.query(`${SELECT} where s.crew_id = $1 order by s.signed_on_at desc`, [id]);
      return { items: rows.map(toService) };
    });
  });
}
