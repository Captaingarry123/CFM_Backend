/**
 * Crew employment contracts and job offer letters (HR & Crewing).
 *
 * Who sees what:
 * - HR & Crewing staff: documents for the vessels they may see (fleet roles: all;
 *   crewing officers: their portfolio; superintendents: their team's).
 * - The crew member named on a document: their own documents only.
 * - Client administrators and Risk & Compliance (read-only): all. Other departments: none,
 *   because documents carry wages.
 *
 * Who does what: see workflow.ts. Every create, edit and action is written to the
 * audit trail in the same transaction; GET /:id returns that trail as `history`.
 *
 * Also: a minimal crew register (POST/GET /api/v2/crew) so documents can name a
 * person. The full crew module (documents, sign-on/off, planner) builds on it.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { badRequest, forbidden, HttpError, notFound } from '../../shared/errors.js';
import { visibleVesselIds } from '../../shared/permissions.js';
import { pageQuery, parse, uuid } from '../../shared/validation.js';
import { listAudit, recordAudit } from '../audit/audit.service.js';
import { nextReference } from '../references/reference.service.js';
import { ACTION_IDS, ACTIONS, decide, OTHER_LABELS, STAGES, type Actor, type Stage } from './workflow.js';

const CREW_DEPT = 'CRW';
const CREATORS = new Set(['crewing-officer']);
const CREW_REGISTER_WRITERS = new Set(['crewing-officer', 'crewing-asst', 'crew-supt', 'crewing-manager']);

/** May READ crewing records. Writes are checked per action by role, so Risk & Compliance stays read-only. */
function isCrewingStaff(who: RequestIdentity) {
  return who.departmentCode === CREW_DEPT || who.isClientAdmin || who.readsAllDepartments;
}

// ------------------------------------------------------------------ mapping
const SELECT = `select d.*, c.full_name as crew_name, c.user_id as crew_user_id, v.name as vessel_name, v.code as vessel_code,
    u.full_name as updated_by_name
  from contract_documents d
  join crew_members c on c.id = d.crew_id
  join vessels v on v.id = d.vessel_id
  join users u on u.id = d.updated_by`;

function toDoc(r: Record<string, any>) {
  return {
    id: r.id, ref: r.ref, kind: r.kind,
    crewId: r.crew_id, crewName: r.crew_name,
    rank: r.rank_code, vesselId: r.vessel_id, vesselName: r.vessel_name,
    joiningPort: r.joining_port,
    startDate: r.start_date ? toDay(r.start_date) : null,
    durationMonths: r.duration_months,
    wage: r.wage === null ? null : Number(r.wage),
    currency: r.currency, agreement: r.agreement, notes: r.notes,
    stage: r.stage as Stage,
    updatedAt: r.updated_at.toISOString(),
    updatedBy: { id: r.updated_by, name: r.updated_by_name },
  };
}

/** A date column comes back as a local-midnight Date; format it without shifting the day. */
function toDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Fields compared in history entries and stored as the audit snapshot. */
function snapshot(doc: ReturnType<typeof toDoc>) {
  const { updatedAt: _u, updatedBy: _b, ...rest } = doc;
  return rest;
}

// ------------------------------------------------------------------ access
/** Loads a document the user may see, or 404 (never 403, so ids can't be probed). */
async function loadVisible(tx: Tx, who: RequestIdentity, id: string) {
  const { rows } = await tx.query(`${SELECT} where d.id = $1`, [id]);
  const r = rows[0];
  if (!r) throw notFound('Document not found');
  if (r.crew_user_id === who.userId) return r;
  if (!isCrewingStaff(who)) throw notFound('Document not found');
  const visible = await visibleVesselIds(tx, who);
  if (visible && !visible.includes(r.vessel_id)) throw notFound('Document not found');
  return r;
}

function actorsFor(who: RequestIdentity, row: Record<string, any>): Actor[] {
  const out: Actor[] = [];
  if (['crewing-officer', 'crew-supt', 'crewing-manager'].includes(who.roleKey)) out.push(who.roleKey as Actor);
  if (row.crew_user_id && row.crew_user_id === who.userId) out.push('crew');
  return out;
}

async function history(tx: Tx, id: string) {
  const rows = await listAudit(tx, 'contract', id);
  return rows.map((h) => {
    const before = h.before as { stage?: string } | null;
    const after = h.after as { stage?: string } | null;
    return {
      action: h.action,
      label: ACTIONS[h.action]?.label ?? OTHER_LABELS[h.action] ?? h.action,
      fromStage: before?.stage ?? null,
      toStage: after?.stage ?? null,
      by: { id: h.actorUserId, name: h.actorName, role: h.actorRole },
      at: h.occurredAt,
      reason: h.reason,
    };
  });
}

async function loadWithHistory(tx: Tx, who: RequestIdentity, id: string) {
  const row = await loadVisible(tx, who, id);
  return { ...toDoc(row), history: await history(tx, id) };
}

// ------------------------------------------------------------------ schemas
const fields = {
  joiningPort: z.string().trim().max(120).nullable().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullable().optional(),
  durationMonths: z.number().int().min(1, 'At least 1 month').max(11, 'At most 11 months (MLC Standard A2.5.1)').nullable().optional(),
  wage: z.number().nonnegative().max(1_000_000).nullable().optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Currency is a 3-letter code, e.g. USD').nullable().optional(),
  agreement: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  rank: z.string().trim().min(2).max(60).optional(),
};

const createSchema = z.object({
  kind: z.enum(['contract', 'offer-letter']),
  crewId: uuid,
  vesselId: uuid,
  ...fields,
});

const editSchema = z.object({ ...fields, vesselId: uuid.optional(), reason: z.string().trim().max(1000).optional() });

const listSchema = pageQuery.extend({
  kind: z.enum(['contract', 'offer-letter']).optional(),
  // stage=a,b
  stage: z.string().optional().transform((s, ctx) => {
    if (!s) return undefined;
    const list = s.split(',').map((x) => x.trim()).filter(Boolean);
    for (const x of list) {
      if (!(STAGES as readonly string[]).includes(x)) {
        ctx.addIssue({ code: 'custom', message: `Unknown stage: ${x}` });
        return z.NEVER;
      }
    }
    return list;
  }),
  q: z.string().trim().max(100).optional(),
});

const COLUMNS: Record<string, string> = {
  joiningPort: 'joining_port', startDate: 'start_date', durationMonths: 'duration_months', wage: 'wage',
  currency: 'currency', agreement: 'agreement', notes: 'notes', rank: 'rank_code', vesselId: 'vessel_id',
};

async function assertVesselUsable(tx: Tx, who: RequestIdentity, vesselId: string) {
  const v = await tx.query(`select 1 from vessels where id = $1 and status = 'active'`, [vesselId]);
  const visible = await visibleVesselIds(tx, who);
  if (!v.rowCount || (visible && !visible.includes(vesselId))) throw badRequest('This vessel is not one of yours, or is not active');
}

// ------------------------------------------------------------------ routes
export function registerContractRoutes(app: FastifyInstance, db: Db): void {
  // --- Crew register (minimal) ---
  app.post('/api/v2/crew', async (req, reply) => {
    const who = req.identity();
    if (!CREW_REGISTER_WRITERS.has(who.roleKey) && !who.isClientAdmin) throw forbidden('Only HR & Crewing staff can add crew');
    const body = parse(z.object({
      fullName: z.string().trim().min(2).max(200),
      rank: z.string().trim().min(2).max(60),
      nationality: z.string().trim().max(60).optional(),
      userId: uuid.optional(),
    }), req.body);
    const crew = await withContext(db, who, async (tx) => {
      const { rows } = await tx.query(
        `insert into crew_members (client_id, full_name, rank_code, nationality, user_id, created_by)
         values ($1, $2, $3, $4, $5, $6)
         returning id, full_name as "fullName", rank_code as rank, nationality, user_id as "userId", status`,
        [who.clientId, body.fullName, body.rank, body.nationality ?? null, body.userId ?? null, who.userId]);
      await recordAudit(tx, who, { entityType: 'crew_member', entityId: rows[0].id, action: 'create', after: rows[0] });
      return rows[0];
    });
    reply.code(201);
    return crew;
  });

  app.get('/api/v2/crew', async (req) => {
    const who = req.identity();
    if (!isCrewingStaff(who)) throw forbidden();
    const q = parse(pageQuery, req.query);
    return withContext(db, who, async (tx) => {
      const params: unknown[] = [q.search ? `%${q.search}%` : null, q.pageSize, (q.page - 1) * q.pageSize];
      const where = `where ($1::text is null or full_name ilike $1)`;
      const total = await tx.query<{ n: number }>(`select count(*)::int as n from crew_members ${where}`, [params[0]]);
      const { rows } = await tx.query(
        `select id, full_name as "fullName", rank_code as rank, nationality, status from crew_members ${where}
          order by full_name limit $2 offset $3`, params);
      return { items: rows, total: total.rows[0]!.n, page: q.page, pageSize: q.pageSize };
    });
  });

  // --- Contracts and offer letters ---
  app.get('/api/v2/contracts', async (req) => {
    const who = req.identity();
    const q = parse(listSchema, req.query);
    return withContext(db, who, async (tx) => {
      const where: string[] = [];
      const params: unknown[] = [];
      // `$?` in a condition stands for the value just added (it may appear more than once).
      const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replaceAll('$?', `$${params.length}`)); };
      if (isCrewingStaff(who)) {
        const visible = await visibleVesselIds(tx, who);
        if (visible) add('d.vessel_id = any($?::uuid[])', visible);
      } else {
        add('c.user_id = $?', who.userId); // a crew member sees only their own documents
      }
      if (q.kind) add('d.kind = $?', q.kind);
      if (q.stage) add('d.stage = any($?::text[])', q.stage);
      const term = q.q ?? q.search;
      if (term) add('(c.full_name ilike $? or d.ref ilike $? or v.name ilike $?)', `%${term}%`);
      const whereSql = where.length ? `where ${where.join(' and ')}` : '';
      const total = await tx.query<{ n: number }>(
        `select count(*)::int as n from contract_documents d join crew_members c on c.id = d.crew_id
           join vessels v on v.id = d.vessel_id ${whereSql}`, params);
      const { rows } = await tx.query(
        `${SELECT} ${whereSql} order by d.updated_at desc limit $${params.length + 1} offset $${params.length + 2}`,
        [...params, q.pageSize, (q.page - 1) * q.pageSize]);
      return { items: rows.map(toDoc), total: total.rows[0]!.n, page: q.page, pageSize: q.pageSize };
    });
  });

  app.get('/api/v2/contracts/:id', async (req) => {
    const who = req.identity();
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withContext(db, who, (tx) => loadWithHistory(tx, who, id));
  });

  app.post('/api/v2/contracts', async (req, reply) => {
    const who = req.identity();
    if (!CREATORS.has(who.roleKey)) throw forbidden('Only a Crewing Officer can draft contracts and offer letters');
    const body = parse(createSchema, req.body);
    const doc = await withContext(db, who, async (tx) => {
      await assertVesselUsable(tx, who, body.vesselId);
      const crew = await tx.query<{ rank_code: string; status: string }>('select rank_code, status from crew_members where id = $1', [body.crewId]);
      if (!crew.rows[0]) throw notFound('Crew member not found');
      if (crew.rows[0].status !== 'active') throw badRequest('This crew member is inactive');
      const ref = await nextReference(tx, who.clientId, { kind: 'shore', department: CREW_DEPT, type: body.kind === 'contract' ? 'SEA' : 'OFR' });
      const { rows } = await tx.query<{ id: string }>(
        `insert into contract_documents
           (client_id, ref, kind, crew_id, vessel_id, rank_code, joining_port, start_date, duration_months,
            wage, currency, agreement, notes, created_by, updated_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14) returning id`,
        [who.clientId, ref, body.kind, body.crewId, body.vesselId, body.rank ?? crew.rows[0].rank_code,
          body.joiningPort ?? null, body.startDate ?? null, body.durationMonths ?? null, body.wage ?? null,
          body.currency ?? null, body.agreement ?? null, body.notes ?? null, who.userId]);
      const created = toDoc(await loadVisible(tx, who, rows[0]!.id));
      await recordAudit(tx, who, { entityType: 'contract', entityId: created.id, entityRef: ref, action: 'create', after: snapshot(created) });
      return loadWithHistory(tx, who, created.id);
    });
    reply.code(201);
    return doc;
  });

  app.put('/api/v2/contracts/:id', async (req) => {
    const who = req.identity();
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(editSchema, req.body);
    return withContext(db, who, async (tx) => {
      const row = await loadVisible(tx, who, id);
      if (who.roleKey !== 'crewing-officer') throw forbidden('Only a Crewing Officer can edit a draft');
      if (row.stage !== 'draft') throw new HttpError(409, 'Only a draft can be edited. Ask for it to be returned for changes.', 'conflict');
      if (body.vesselId) await assertVesselUsable(tx, who, body.vesselId);
      const before = toDoc(row);
      const sets: string[] = [];
      const params: unknown[] = [id];
      for (const [k, col] of Object.entries(COLUMNS)) {
        const v = (body as Record<string, unknown>)[k];
        if (v !== undefined) { params.push(v); sets.push(`${col} = $${params.length}`); }
      }
      if (!sets.length) throw badRequest('Nothing to change');
      params.push(who.userId);
      await tx.query(`update contract_documents set ${sets.join(', ')}, updated_by = $${params.length}, updated_at = now() where id = $1`, params);
      const after = toDoc(await loadVisible(tx, who, id));
      await recordAudit(tx, who, { entityType: 'contract', entityId: id, entityRef: row.ref, action: 'edit', reason: body.reason || null,
        before: snapshot(before), after: snapshot(after) });
      return loadWithHistory(tx, who, id);
    });
  });

  app.post('/api/v2/contracts/:id/actions', async (req) => {
    const who = req.identity();
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ action: z.enum(ACTION_IDS), reason: z.string().trim().max(1000).optional() }), req.body);
    return withContext(db, who, async (tx) => {
      // Lock the row so two people acting at once can't both move it.
      await tx.query('select 1 from contract_documents where id = $1 for update', [id]);
      const row = await loadVisible(tx, who, id);
      const verdict = decide(body.action, row.stage, actorsFor(who, row), body.reason);
      if (!verdict.ok) {
        const code = verdict.status === 403 ? 'forbidden' : verdict.status === 409 ? 'conflict' : 'bad_request';
        throw new HttpError(verdict.status, verdict.message, code);
      }
      const before = toDoc(row);
      await tx.query('update contract_documents set stage = $2, updated_by = $3, updated_at = now() where id = $1', [id, verdict.to, who.userId]);
      const after = toDoc(await loadVisible(tx, who, id));
      await recordAudit(tx, who, { entityType: 'contract', entityId: id, entityRef: row.ref, action: body.action,
        reason: body.reason || null, before: snapshot(before), after: snapshot(after) });
      return loadWithHistory(tx, who, id);
    });
  });
}

/** For the audit route: may this user read the history of this contract? Throws 404 if not. */
export async function assertContractAuditVisible(tx: Tx, who: RequestIdentity, id: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  await loadVisible(tx, who, id);
}
