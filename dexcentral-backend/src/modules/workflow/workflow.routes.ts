/**
 * Shared workflow engine and the Live Inbox, for every portal.
 *
 *   GET  /api/v2/workflows                      the workflow definitions (steps, actions, form fields)
 *   POST /api/v2/workflow-records               raise a record: { workflow, title, vesselId?, data }
 *   GET  /api/v2/workflow-records               records I may see (?workflow=GFT&status=open)
 *   GET  /api/v2/workflow-records/:id           one record with its full history and my next actions
 *   POST /api/v2/workflow-records/:id/actions   { action, note?, values?, evidence? }
 *   GET  /api/v2/inbox                          waiting for me (workflows and forms), and raised by me and still open
 *   GET  /api/v2/admin/approval-rules           the client's limits (client admin, Risk & Compliance)
 *   PUT  /api/v2/admin/approval-rules/:key      set a limit and approver (client admin)
 *
 * Who sees a record: the person who raised it, people who own its current step,
 * anyone who acted on it, positions the workflow names as readers, Risk & Compliance (read-only everywhere) and client
 * administrators. Anyone else gets 404, so ids can't be probed.
 *
 * Every create and action is written to workflow_events and to the audit trail in
 * the same transaction.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, forbidden, HttpError, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { requireClientAdmin, visibleVesselIds } from '../../shared/permissions.js';
import { parse, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';
import { nextReference } from '../references/reference.service.js';
import { applyApprovedLimitChange, assertRegisterCodes } from '../risk/risk.routes.js';
import { formsWaitingFor } from '../forms/review.js';
import { loadReportingLine } from '../management/reporting-line.js';
import {
  actionsAt, ASSIGNEE_FIELD, decideStep, dueAt, SENIOR_TO_RAISER, WORKFLOWS,
  type ApprovalRule, type Ctx, type Owner, type WorkflowDef,
} from './definitions.js';

const ENTITY = 'workflow_record';

interface Person { id: string; role: string; level: number; department: string }

function defOf(code: string): WorkflowDef {
  const def = WORKFLOWS[code];
  if (!def) throw badRequest(`Unknown workflow: ${code}`);
  return def;
}

async function ruleFor(tx: Tx, def: WorkflowDef): Promise<ApprovalRule | null> {
  if (!def.ruleKey) return null;
  const { rows } = await tx.query(
    'select limit_amount, currency, approver_role from approval_rules where rule_key = $1', [def.ruleKey]);
  const r = rows[0];
  return r ? { limitAmount: r.limit_amount === null ? null : Number(r.limit_amount), currency: r.currency, approverRole: r.approver_role } : null;
}

/** An active user of this client (RLS) with their role, or null. */
async function person(tx: Tx, id: unknown): Promise<Person | null> {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { rows } = await tx.query(
    `select u.id, u.role_key, r.level, r.department_code from users u join roles r on r.key = u.role_key
      where u.id = $1 and u.status = 'active' and now() >= u.access_valid_from
        and (u.access_valid_until is null or now() < u.access_valid_until)`, [id]);
  const u = rows[0];
  return u ? { id: u.id, role: u.role_key, level: u.level, department: u.department_code } : null;
}

async function assertShoreRole(tx: Tx, role: unknown) {
  const r = await tx.query(`select department_code from roles where key = $1`, [role]);
  if (!r.rows[0] || ['EXT', 'VSL', 'ADM'].includes(r.rows[0].department_code)) throw badRequest('Choose a shore role as the action owner');
}

/**
 * The owner of a step. A role-owned step whose role the raiser holds themselves
 * (e.g. a Compliance Officer declaring their own gift) goes one level up, to the role
 * it reports to, so nobody reviews their own declaration.
 */
async function resolveOwner(tx: Tx, def: WorkflowDef, owner: Owner, raiser: Person, data: Record<string, any>, vesselId: string | null) {
  if (typeof owner === 'object' && 'raiser' in owner) return { role: raiser.role, userId: raiser.id };
  if (typeof owner === 'object' && 'managerOfRaiser' in owner) {
    return someone((await loadReportingLine(tx, vesselId)).managerOf(raiser.role, raiser.id));
  }
  if (typeof owner === 'object') {
    const p = await person(tx, data[owner.userFromData]);
    if (!p) throw badRequest('The person this goes to does not have an active login');
    return { role: p.role, userId: p.id };
  }
  const { rows } = await tx.query<{ reports_to: string | null }>('select reports_to from roles where key = $1', [owner]);
  if (!rows[0]) throw badRequest(`Unknown role: ${owner}`);
  const role = def.ownRequest && owner === raiser.role && rows[0].reports_to ? rows[0].reports_to : owner;
  if (def.skipVacant) return someone((await loadReportingLine(tx, vesselId)).filled(role, raiser.id));
  return { role, userId: null };
}

function someone<T>(destination: T | null): T {
  if (!destination) throw badRequest('Nobody more senior has an active login to receive this; ask a client administrator');
  return destination;
}

function toRecord(r: Record<string, any>) {
  return {
    id: r.id, ref: r.ref, workflow: r.workflow, workflowName: WORKFLOWS[r.workflow]?.name ?? r.workflow,
    step: r.step, stepLabel: WORKFLOWS[r.workflow]?.steps[r.step]?.label ?? null,
    status: r.status, outcome: r.outcome, title: r.title,
    vesselId: r.vessel_id, vesselName: r.vessel_name ?? null,
    raisedBy: { id: r.raised_by, name: r.raised_by_name },
    owner: r.owner_role
      ? { role: r.owner_role, roleName: r.owner_role_name, userId: r.owner_user_id, name: r.owner_user_name ?? null }
      : null,
    dueAt: r.due_at ? r.due_at.toISOString() : null,
    overdue: r.status === 'open' && !!r.due_at && r.due_at.getTime() < Date.now(),
    data: r.data, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
  };
}

const SELECT = `select w.*, u.full_name as raised_by_name, v.name as vessel_name, ro.name as owner_role_name,
    ou.full_name as owner_user_name
  from workflow_records w
  join users u on u.id = w.raised_by
  left join users ou on ou.id = w.owner_user_id
  left join vessels v on v.id = w.vessel_id
  left join roles ro on ro.key = w.owner_role`;

/**
 * A role-owned step on a vessel goes only to role holders who may see that vessel:
 * fleet roles see all, portfolio roles their vessels (and records with no vessel),
 * shipboard roles only the vessel they are on board now. Without this every Master
 * would get every ship's items.
 */
const vesselOk = (user: string, role: string) => `(case (select scope from roles where key = ${role})
  when 'fleet' then true
  when 'own_vessel' then w.vessel_id in (select app_visible_vessel_ids(${user}))
  else (w.vessel_id is null or w.vessel_id in (select app_visible_vessel_ids(${user}))) end)`;

/** Records the user may see, as a SQL condition on alias w with the user id as $1 and role as $2. */
export const VISIBLE_SQL = `(w.raised_by = $1 or w.owner_user_id = $1
  or (w.status = 'open' and w.owner_role = $2 and w.owner_user_id is null and ${vesselOk('$1', '$2')})
  or ($2 = any(w.reader_roles) and ${vesselOk('$1', '$2')})
  or exists (select 1 from workflow_events e where e.record_id = w.id and e.by_user = $1))`;

function seesAll(who: RequestIdentity) {
  return who.isClientAdmin || who.readsAllDepartments;
}

async function loadVisible(tx: Tx, who: RequestIdentity, id: string, lock = false) {
  const { rows } = await tx.query(
    `${SELECT} where w.id = $3 and ($4::boolean or ${VISIBLE_SQL})${lock ? ' for update of w' : ''}`,
    [who.userId, who.roleKey, id, seesAll(who)]);
  if (!rows[0]) throw notFound('Record not found');
  return rows[0];
}

/** Why this user may not act on the record's current step, or null if they may. */
async function refusalFor(tx: Tx, who: RequestIdentity, r: Record<string, any>): Promise<string | null> {
  if (r.status !== 'open') return 'This record is closed';
  const def = WORKFLOWS[r.workflow]!;
  const mineByName = r.owner_user_id === who.userId;
  if (r.owner_user_id ? !mineByName : r.owner_role !== who.roleKey) return 'This step is not yours';
  if (!r.owner_user_id) {
    const ok = await tx.query(`select ${vesselOk('$1', '$2')} as ok from workflow_records w where w.id = $3`, [who.userId, who.roleKey, r.id]);
    if (!ok.rows[0]?.ok) return 'This step is for the people responsible for that vessel';
  }
  // A step given back to the raiser by name is theirs; any other step is never decided by the raiser.
  if (r.raised_by === who.userId && def.ownRequest && !mineByName) return 'You cannot decide on your own request or declaration';
  if (!mineByName && (r.excluded_deciders as string[]).includes(who.userId)) return 'You manage this party, so someone else must decide';
  const last = await tx.query<{ by_user: string; action: string }>(
    'select by_user, action from workflow_events where record_id = $1 order by id desc limit 1', [r.id]);
  const prev = last.rows[0];
  if (prev && prev.action !== 'raise' && prev.by_user === who.userId && !def.steps[r.step]?.continuesPrevious) {
    return 'You took the previous step, so someone else must take this one';
  }
  return null;
}

async function history(tx: Tx, id: string) {
  const { rows } = await tx.query(
    `select e.*, u.full_name from workflow_events e join users u on u.id = e.by_user where e.record_id = $1 order by e.id`, [id]);
  return rows.map((e) => ({
    action: e.action, fromStep: e.from_step, toStep: e.to_step,
    by: { id: e.by_user, name: e.full_name, role: e.by_role },
    note: e.note, values: e.answers, evidence: e.evidence, at: e.at.toISOString(),
  }));
}

async function withDetail(tx: Tx, who: RequestIdentity, r: Record<string, any>) {
  const def = WORKFLOWS[r.workflow]!;
  const ctx: Ctx = { data: r.data, rule: await ruleFor(tx, def), ownerRole: r.owner_role };
  const refusal = await refusalFor(tx, who, r);
  const ownsStep = r.status === 'open' && (r.owner_user_id ? r.owner_user_id === who.userId : r.owner_role === who.roleKey);
  return {
    ...toRecord(r),
    history: await history(tx, r.id),
    myActions: refusal ? [] : actionsAt(def, r.step, ctx),
    whyNotMine: ownsStep ? refusal : null,
  };
}

/** Escalations go up: the person named must be more senior than the one passing it on. */
async function assertSenior(tx: Tx, targetId: unknown, than: Person) {
  const target = await person(tx, targetId);
  if (!target) throw badRequest('The person this goes to does not have an active login');
  if (target.id === than.id || target.level >= than.level) throw badRequest('Escalate to someone more senior');
}

const evidence = z.array(z.object({
  name: z.string().trim().min(1).max(200),
  documentId: z.string().max(100).optional(),
})).max(20);

const createSchema = z.object({
  workflow: z.string().regex(/^[A-Z]{2,4}$/),
  title: z.string().trim().min(3).max(300),
  vesselId: uuid.optional(),
  data: z.record(z.string(), z.unknown()),
});

const actionSchema = z.object({
  action: z.string().regex(/^[a-z_]{2,40}$/),
  note: z.string().trim().max(4000).optional(),
  values: z.record(z.string(), z.unknown()).optional(),
  evidence: evidence.optional(),
});

const listSchema = z.object({
  workflow: z.string().regex(/^[A-Z]{2,4}$/).optional(),
  status: z.enum(['open', 'done', 'rejected', 'cancelled']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

/** For the History panel (GET /api/v2/audit): 404 unless the user may see the record. */
export async function assertWorkflowAuditVisible(tx: Tx, who: RequestIdentity, id: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  await loadVisible(tx, who, id);
}

export function registerWorkflowRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/v2/workflows', async () => ({
    items: Object.values(WORKFLOWS).map((w) => ({
      code: w.code, name: w.name, raisers: w.raisers,
      steps: Object.entries(w.steps).map(([key, s]) => ({
        key, label: s.label,
        actions: Object.entries(s.actions).map(([id, a]) => ({
          id, label: a.label, needsNote: !!a.needsNote, needsEvidence: !!a.needsEvidence,
          fields: a.values ? Object.keys(a.values.shape) : [],
        })),
      })),
    })),
  }));

  // People a task or escalation can go to: active shore staff of this client, names and roles only.
  app.get('/api/v2/people', async (req) => {
    const who = req.identity();
    if (['VSL', 'EXT'].includes(who.departmentCode)) throw forbidden();
    const q = parse(z.object({ search: z.string().trim().max(100).optional(), departmentCode: z.string().regex(/^[A-Z]{3}$/).optional() }), req.query);
    return withContext(db, who, async (tx) => {
      const { rows } = await tx.query(
        `select u.id, u.full_name as "fullName", u.role_key as "roleKey", r.name as "roleName", r.department_code as "departmentCode", r.level
           from users u join roles r on r.key = u.role_key
          where u.status = 'active' and now() >= u.access_valid_from and (u.access_valid_until is null or now() < u.access_valid_until)
            and r.department_code not in ('VSL', 'EXT') and not r.is_client_admin
            and ($1::text is null or u.full_name ilike $1) and ($2::text is null or r.department_code = $2)
          order by r.department_code, r.level, u.full_name limit 500`,
        [q.search ? `%${q.search}%` : null, q.departmentCode ?? null]);
      return { items: rows };
    });
  });

  app.post('/api/v2/workflow-records', async (req, reply) => {
    const who = req.identity();
    const body = parse(createSchema, req.body);
    const def = defOf(body.workflow);
    if (def.raisers && !def.raisers.includes(who.roleKey)) throw forbidden(`Your role cannot raise a ${def.name}`);
    const prepared = def.prepare?.(parse(def.data, body.data) as Record<string, any>, { id: who.userId, role: who.roleKey, scope: who.scope });
    if (prepared && 'error' in prepared) throw badRequest(prepared.error);
    const data = prepared?.data ?? (parse(def.data, body.data) as Record<string, any>);
    if (def.vessel === 'required' && !body.vesselId) throw badRequest('Choose the vessel');
    const record = await withContext(db, who, async (tx) => {
      const raiser = (await person(tx, who.userId))!;
      if (def.code === 'RTA') await assertShoreRole(tx, data.ownerRole);
      if (data.ownerRole && def.code === 'RRC') await assertShoreRole(tx, data.ownerRole);
      await assertRegisterCodes(tx, data);
      if (SENIOR_TO_RAISER[def.code]) await assertSenior(tx, data[SENIOR_TO_RAISER[def.code]!], raiser);
      if (ASSIGNEE_FIELD[def.code]) {
        const a = await person(tx, data[ASSIGNEE_FIELD[def.code]!]);
        if (!a || a.id === raiser.id) throw badRequest('Assign the task to another person with an active login');
        if (raiser.department !== 'RSK' && !who.isClientAdmin && (a.department !== raiser.department || a.level < raiser.level)) {
          throw badRequest('You can assign tasks only to people in your department at your level or below');
        }
      }
      if (body.vesselId) {
        const v = await tx.query('select 1 from vessels where id = $1', [body.vesselId]);
        if (!v.rowCount) throw badRequest('Vessel not found');
        const mine = def.vessel ? await visibleVesselIds(tx, who) : null;
        if (mine && !mine.includes(body.vesselId)) throw badRequest('Choose a vessel you are responsible for');
      }
      const ctx: Ctx = { data, rule: await ruleFor(tx, def) };
      const step = def.first(ctx);
      const owner = await resolveOwner(tx, def, def.steps[step]!.owner(ctx), raiser, data, body.vesselId ?? null);
      const due = dueAt(def.firstDue?.(ctx) ?? def.steps[step]!.due, data, null);
      const excluded = [...(def.ownRequest ? [who.userId] : []), ...(def.excludeFromData ?? []).map((k) => data[k]).filter(Boolean)];
      const ref = await nextReference(tx, who.clientId, { kind: 'shore', department: def.refDepartment ? who.departmentCode : 'RSK', type: def.code });
      const { rows } = await tx.query(
        `insert into workflow_records (client_id, ref, workflow, step, title, vessel_id, raised_by, owner_role, owner_user_id, due_at, excluded_deciders, data,
                                       reader_roles, dedupe_key)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id`,
        [who.clientId, ref, def.code, step, body.title, body.vesselId ?? null, who.userId, owner.role, owner.userId, due, excluded, data,
          def.readers?.when === 'raised' ? def.readers.roles(ctx) : [], prepared?.dedupeKey ?? null]);
      const id = rows[0].id;
      await tx.query(
        `insert into workflow_events (client_id, record_id, from_step, to_step, action, by_user, by_role, answers)
         values ($1, $2, null, $3, 'raise', $4, $5, $6)`,
        [who.clientId, id, step, who.userId, who.roleKey, data]);
      await recordAudit(tx, who, { entityType: ENTITY, entityId: id, entityRef: ref, action: 'raise', after: { workflow: def.code, step, owner, data } });
      return withDetail(tx, who, await loadVisible(tx, who, id));
    });
    reply.code(201);
    return record;
  });

  app.get('/api/v2/workflow-records', async (req) => {
    const who = req.identity();
    const q = parse(listSchema, req.query);
    return withContext(db, who, async (tx) => {
      const params: unknown[] = [who.userId, who.roleKey, seesAll(who), q.workflow ?? null, q.status ?? null];
      const where = `where ($3::boolean or ${VISIBLE_SQL}) and ($4::text is null or w.workflow = $4) and ($5::text is null or w.status = $5)`;
      const total = await tx.query(`select count(*)::int as n from workflow_records w ${where}`, params);
      const { rows } = await tx.query(`${SELECT} ${where} order by w.updated_at desc limit $6 offset $7`,
        [...params, q.pageSize, (q.page - 1) * q.pageSize]);
      return { items: rows.map(toRecord), total: total.rows[0].n, page: q.page, pageSize: q.pageSize };
    });
  });

  app.get('/api/v2/workflow-records/:id', async (req) => {
    const who = req.identity();
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withContext(db, who, async (tx) => withDetail(tx, who, await loadVisible(tx, who, id)));
  });

  app.post('/api/v2/workflow-records/:id/actions', async (req) => {
    const who = req.identity();
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(actionSchema, req.body);
    return withContext(db, who, async (tx) => {
      const r = await loadVisible(tx, who, id, true);
      const refusal = await refusalFor(tx, who, r);
      if (refusal) throw r.status !== 'open' ? new HttpError(409, refusal, 'conflict') : forbidden(refusal);
      const def = WORKFLOWS[r.workflow]!;
      const ctx: Ctx = { data: r.data, rule: await ruleFor(tx, def), ownerRole: r.owner_role };
      const verdict = decideStep(def, r.step, body.action, ctx, { note: body.note, evidence: body.evidence, values: body.values });
      if (!verdict.ok) throw new HttpError(verdict.status, verdict.message, verdict.status === 409 ? 'conflict' : 'bad_request', verdict.details);
      const data = verdict.data;
      if (def.code === 'RTA' && 'ownerRole' in verdict.answers) await assertShoreRole(tx, data.ownerRole);
      const seniorField = SENIOR_TO_RAISER[def.code];
      if (seniorField && seniorField in verdict.answers) await assertSenior(tx, data[seniorField], (await person(tx, who.userId))!);
      let owner: { role: string | null; userId: string | null } = { role: null, userId: null };
      let due: Date | null = null;
      if (!verdict.ended) {
        const raiser = await person(tx, r.raised_by);
        if (!raiser) throw badRequest('The person who raised this no longer has an active login; ask a client administrator');
        const next = def.steps[verdict.to]!;
        owner = await resolveOwner(tx, def, next.owner({ ...ctx, data }), raiser, data, r.vessel_id);
        due = dueAt(next.due, data, r.due_at);
      }
      // Side effects of a finished workflow, in the same transaction as the decision.
      if (def.code === 'KCH' && verdict.ended === 'done' && verdict.outcome === 'approved') {
        await applyApprovedLimitChange(tx, who, data, r.ref);
      }
      await tx.query(
        `update workflow_records set step = $2, status = $3, outcome = coalesce($4, outcome), owner_role = $5, owner_user_id = $6,
                due_at = $7, data = $8, reader_roles = coalesce($9, reader_roles), updated_at = now() where id = $1`,
        [id, verdict.ended ? r.step : verdict.to, verdict.ended ?? 'open', verdict.outcome, owner.role, owner.userId, due, data,
          verdict.ended === 'done' && def.readers?.when === 'done' ? def.readers.roles({ ...ctx, data }) : null]);
      await tx.query(
        `insert into workflow_events (client_id, record_id, from_step, to_step, action, by_user, by_role, note, answers, evidence)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [who.clientId, id, r.step, verdict.ended ?? verdict.to, body.action, who.userId, who.roleKey, body.note ?? null,
          JSON.stringify(verdict.answers), JSON.stringify(body.evidence ?? [])]);
      await recordAudit(tx, who, {
        entityType: ENTITY, entityId: id, entityRef: r.ref, action: body.action, reason: body.note ?? null,
        before: { step: r.step, status: r.status, owner: r.owner_role, ownerUserId: r.owner_user_id },
        after: { step: verdict.ended ? r.step : verdict.to, status: verdict.ended ?? 'open', owner: owner.role, ownerUserId: owner.userId,
          outcome: verdict.outcome, values: verdict.answers },
      });
      return withDetail(tx, who, await loadVisible(tx, who, id));
    });
  });

  app.get('/api/v2/inbox', async (req) => {
    const who = req.identity();
    return withContext(db, who, async (tx) => {
      const mine = await tx.query(
        `${SELECT} where w.status = 'open'
            and (w.owner_user_id = $2 or (w.owner_user_id is null and w.owner_role = $1 and not ($2 = any(w.excluded_deciders))
                 and ${vesselOk('$2', '$1')}))
          order by w.due_at nulls last, w.created_at limit 200`, [who.roleKey, who.userId]);
      const raised = await tx.query(
        `${SELECT} where w.status = 'open' and w.raised_by = $1 and w.owner_user_id is distinct from $1
          order by w.updated_at desc limit 200`, [who.userId]);
      const waiting = mine.rows.map(toRecord);
      // Forms hub records waiting on this user, so each portal needs one inbox call.
      const waitingForms = await formsWaitingFor(tx, who);
      return {
        waitingForMe: waiting,
        waitingForms,
        raisedByMe: raised.rows.map(toRecord),
        counts: {
          waiting: waiting.length + waitingForms.length,
          overdue: waiting.filter((r) => r.overdue).length + waitingForms.filter((f) => f.overdue).length,
        },
      };
    });
  });

  // --- Approval rules: the client's own limits ---
  app.get('/api/v2/admin/approval-rules', async (req) => {
    const who = req.identity();
    if (!who.isClientAdmin && !who.readsAllDepartments) throw forbidden();
    return withContext(db, who, async (tx) => {
      const { rows } = await tx.query(
        `select rule_key as "key", limit_amount as "limitAmount", currency, approver_role as "approverRole", updated_at as "updatedAt"
           from approval_rules order by rule_key`);
      return { items: rows.map((r) => ({ ...r, limitAmount: r.limitAmount === null ? null : Number(r.limitAmount) })) };
    });
  });

  app.put('/api/v2/admin/approval-rules/:key', async (req) => {
    const who = req.identity();
    requireClientAdmin(who);
    const { key } = parse(z.object({ key: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/) }), req.params);
    const body = parse(z.object({
      limitAmount: z.number().nonnegative().max(100_000_000).nullable(),
      currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default('USD'),
      approverRole: z.string().min(2).max(60).nullable().default(null),
      reason: z.string().trim().min(5, 'Please give a reason (at least 5 characters)').max(1000),
    }), req.body);
    return withContext(db, who, async (tx) => {
      const before = await tx.query('select limit_amount, currency, approver_role from approval_rules where rule_key = $1', [key]);
      const { rows } = await tx.query(
        `insert into approval_rules (client_id, rule_key, limit_amount, currency, approver_role, updated_by)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (client_id, rule_key) do update set limit_amount = excluded.limit_amount, currency = excluded.currency,
           approver_role = excluded.approver_role, updated_by = excluded.updated_by, updated_at = now()
         returning rule_key as "key", limit_amount as "limitAmount", currency, approver_role as "approverRole"`,
        [who.clientId, key, body.limitAmount, body.currency, body.approverRole, who.userId]);
      await recordAudit(tx, who, { entityType: 'approval_rule', entityId: key, action: 'set', reason: body.reason, before: before.rows[0] ?? null, after: rows[0] });
      return { ...rows[0], limitAmount: rows[0].limitAmount === null ? null : Number(rows[0].limitAmount) };
    });
  });
}
