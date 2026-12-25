/**
 * Maintenance jobs: opening the next one of a plan, raising a corrective one, closing,
 * verifying and postponing.
 *
 * A plan always has exactly one open job. When it is closed, the next due date is counted
 * from the day it was done, not from the day it was due.
 */
import { z } from 'zod';
import type { Tx } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { parse, reason, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';
import { attachFiles, fileRefs } from '../files/files.service.js';
import { nextReference } from '../references/reference.service.js';
import { raiseRecord } from '../workflow/workflow.routes.js';
import { assertMaintenanceAuditVisible, assertMayPlan, assertMayRaise, assertRank, assertVesselReadable, DEPARTMENTS, mayCloseJob, verifierFor, type Department } from './access.js';
import { policy } from './policy.js';
import { addReading, equipmentRef, hours, latestReading, notInFuture, realDay, useEquipment } from './plans.js';

const JOB = 'maintenance_job';
const words = (max: number) => z.string().trim().min(5, 'Write at least 5 characters').max(max);
const maybe = (max: number) => z.string().trim().max(max).optional().transform((v) => v || null);

async function jobReference(tx: Tx, who: RequestIdentity, vesselId: string, roleKey: string, type = 'PMS'): Promise<string> {
  const { rows } = await tx.query<{ code: string; rank_code: string }>(
    'select v.code, r.rank_code from vessels v, roles r where v.id = $1 and r.key = $2', [vesselId, roleKey]);
  return nextReference(tx, who.clientId, { kind: 'vessel', vesselCode: rows[0]!.code, rank: rows[0]!.rank_code, type });
}

/** What the open job of a plan copies from it. The due date is the last time plus the interval; PostgreSQL knows the month ends. */
const FROM_PLAN = `select p.*, e.code as equipment_code, e.name as equipment_name,
    case when p.every_count is null then null else
      (p.last_done_on + make_interval(days => case p.every_unit when 'days' then p.every_count else 0 end,
        months => case p.every_unit when 'months' then p.every_count when 'years' then p.every_count * 12 else 0 end))::date::text end as due_on,
    p.last_done_hours + p.every_hours as due_hours
  from pms_plans p join pms_equipment e on e.id = p.equipment_id where p.id = $1`;

export async function openNextJob(tx: Tx, who: RequestIdentity, planId: string): Promise<void> {
  const p = (await tx.query(FROM_PLAN, [planId])).rows[0];
  if (p.status !== 'active') return;
  const ref = await jobReference(tx, who, p.vessel_id, p.role_key);
  const { rows } = await tx.query(
    `insert into pms_jobs (client_id, vessel_id, equipment_id, plan_id, ref, title, instructions, department, role_key, priority, statutory, regulation, parts, due_on, due_hours, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) returning id`,
    [who.clientId, p.vessel_id, p.equipment_id, planId, ref, p.task, p.procedure, p.department, p.role_key, p.priority, p.statutory, p.regulation, p.parts,
      p.due_on, p.due_hours, who.userId]);
  await recordAudit(tx, who, { entityType: JOB, entityId: rows[0].id, entityRef: ref, action: 'open', after: { planId, dueOn: p.due_on, dueHours: p.due_hours && Number(p.due_hours) } });
}

/** After a plan was changed. A due date that Technical approved stays. */
export async function refreshOpenJobOf(tx: Tx, who: RequestIdentity, planId: string): Promise<void> {
  const p = (await tx.query(FROM_PLAN, [planId])).rows[0];
  const { rows } = await tx.query(
    `update pms_jobs set title = $2, instructions = $3, department = $4, role_key = $5, priority = $6, statutory = $7, regulation = $8, parts = $9,
            due_on = case when postponed_at is null then $10 else due_on end, due_hours = case when postponed_at is null then $11 else due_hours end, updated_at = now()
      where plan_id = $1 and status = 'open' returning id, ref, due_on::text, due_hours`,
    [planId, p.task, p.procedure, p.department, p.role_key, p.priority, p.statutory, p.regulation, p.parts, p.due_on, p.due_hours]);
  if (rows[0]) {
    await recordAudit(tx, who, { entityType: JOB, entityId: rows[0].id, entityRef: rows[0].ref, action: 'plan_changed',
      after: { title: p.task, dueOn: rows[0].due_on, dueHours: rows[0].due_hours && Number(rows[0].due_hours) } });
  }
}

export async function cancelOpenJobOf(tx: Tx, who: RequestIdentity, planId: string, why: string): Promise<void> {
  const { rows } = await tx.query(`select * from pms_jobs where plan_id = $1 and status in ('open', 'awaiting_verification') for update`, [planId]);
  if (!rows[0]) return;
  if (rows[0].status === 'awaiting_verification') throw conflict(`${rows[0].ref} still waits for verification. Finish that first`);
  await cancel(tx, who, rows[0], why);
}

async function cancel(tx: Tx, who: RequestIdentity, job: Record<string, any>, why: string): Promise<void> {
  await tx.query(`update pms_jobs set status = 'cancelled', cancel_reason = $2, closed_at = now(), updated_at = now() where id = $1`, [job.id, why]);
  await recordAudit(tx, who, { entityType: JOB, entityId: job.id, entityRef: job.ref, action: 'cancel', reason: why });
}

/** The job, locked, with its equipment. 404 unless the person may read the ship. */
async function lockJob(tx: Tx, who: RequestIdentity, id: string): Promise<Record<string, any>> {
  const { rows } = await tx.query(
    `select j.*, j.due_on::text, e.code as equipment_code, e.name as equipment_name
       from pms_jobs j join pms_equipment e on e.id = j.equipment_id where j.id = $1 for update of j`, [id]);
  if (!rows[0]) throw notFound('Job not found');
  await assertVesselReadable(tx, who, rows[0].vessel_id);
  return rows[0];
}
const equipmentLabel = (j: Record<string, any>) => `${j.equipment_code} ${j.equipment_name}`;

/** For its page and its files. */
export const assertJobReadable = (tx: Tx, who: RequestIdentity, id: string) => assertMaintenanceAuditVisible(tx, who, JOB, id);

/** A requisition or defect report is written in its own form. The job only names it, and it has to exist on this ship. */
async function assertFormReference(tx: Tx, vesselId: string, starterKey: string, ref: string | null, name: string): Promise<void> {
  if (!ref) return;
  const { rowCount } = await tx.query(
    `select 1 from form_records r join form_templates t on t.id = r.template_id
      where r.vessel_id = $1 and t.starter_key = $2 and r.reference = $3 and r.status <> 'void'`, [vesselId, starterKey, ref]);
  if (!rowCount) throw badRequest(`No ${name} ${ref} was sent from this ship`);
}

export async function raiseJob(tx: Tx, who: RequestIdentity, input: unknown): Promise<string> {
  const b = parse(z.object({
    vesselId: uuid, equipment: equipmentRef, title: words(300), instructions: maybe(8000), department: z.enum(DEPARTMENTS), roleKey: z.string().max(60),
    priority: z.enum(['A', 'B', 'C']), severity: z.enum(['critical', 'high', 'medium', 'low']).optional(), dueOn: realDay, dryDock: z.boolean().default(false), defectRef: maybe(40), parts: maybe(1000),
  }).strict(), input);
  assertMayRaise(who);
  await assertVesselReadable(tx, who, b.vesselId);
  await assertRank(tx, b.roleKey);
  await assertFormReference(tx, b.vesselId, 'defect-report', b.defectRef, 'defect report');
  const e = await useEquipment(tx, who, b.vesselId, b.equipment);
  const ref = await jobReference(tx, who, b.vesselId, b.roleKey);
  const defectNo = b.severity ? await jobReference(tx, who, b.vesselId, b.roleKey, 'PDF') : null;
  const { rows } = await tx.query(
    `insert into pms_jobs (client_id, vessel_id, equipment_id, ref, title, instructions, department, role_key, priority, due_on, dry_dock, defect_ref, parts, created_by, severity, defect_no)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) returning id`,
    [who.clientId, b.vesselId, e.id, ref, b.title, b.instructions, b.department, b.roleKey, b.priority, b.dueOn, b.dryDock, b.defectRef, b.parts, who.userId, b.severity ?? null, defectNo]);
  await recordAudit(tx, who, { entityType: JOB, entityId: rows[0].id, entityRef: ref, action: 'raise', after: { ...b, equipment: `${e.code} ${e.name}` } });
  return rows[0].id;
}

/** Work goes on: what was done so far, and what it waits for. */
export async function noteProgress(tx: Tx, who: RequestIdentity, id: string, input: unknown): Promise<void> {
  const b = parse(z.object({ note: words(4000), requisitionRef: maybe(40) }).strict(), input);
  const j = await lockJob(tx, who, id);
  if (j.status !== 'open') throw conflict('This job is not open');
  if (!(await mayCloseJob(tx, who, j.role_key))) throw forbidden('This job is for another rank');
  await assertFormReference(tx, j.vessel_id, 'stores-requisition', b.requisitionRef, 'requisition');
  await tx.query('update pms_jobs set progress_note = $2, requisition_ref = coalesce($3, requisition_ref), updated_at = now() where id = $1', [id, b.note, b.requisitionRef]);
  await recordAudit(tx, who, { entityType: JOB, entityId: id, entityRef: j.ref, action: 'progress', after: b });
}

const closeOut = z.object({
  doneOn: realDay, counterHours: hours.optional(), result: z.enum(['good', 'remarks', 'defect']), findings: words(4000),
  partsUsed: maybe(2000), helpers: maybe(500), requisitionRef: maybe(40), defectRef: maybe(40), evidence: fileRefs.default([]),
  crewName: maybe(120), crewNo: maybe(40), confirmed: z.boolean().default(false), disposition: z.enum(['close', 'partial', 'defer']).default('close'),
}).strict();

export async function closeJob(tx: Tx, who: RequestIdentity, id: string, input: unknown): Promise<void> {
  const b = parse(closeOut, input);
  const j = await lockJob(tx, who, id);
  if (j.status !== 'open') throw conflict(j.status === 'awaiting_verification' ? 'This job already waits for verification' : 'This job is closed');
  if (!(await mayCloseJob(tx, who, j.role_key))) throw forbidden('This job is closed by the rank it is for, or a rank above it on board');
  if (!policy.nameFromLogin && (!b.crewName || !b.crewNo)) throw badRequest('Give the crew name and crew UID');
  if (!policy.secondPersonVerifies && !b.confirmed) throw badRequest('Confirm that the work was performed as described');
  if (!notInFuture(b.doneOn)) throw badRequest('The job cannot be done in the future');
  if (j.statutory && !b.evidence.length) throw badRequest('Add a photo or document. A statutory job needs proof');
  if (b.result === 'defect' && !b.defectRef) throw badRequest('Send a defect report first and give its number, so the defect is followed up');
  await assertFormReference(tx, j.vessel_id, 'defect-report', b.defectRef, 'defect report');
  await assertFormReference(tx, j.vessel_id, 'stores-requisition', b.requisitionRef, 'requisition');
  if (b.disposition !== 'close') return leaveOpen(tx, who, j, b);
  const plan = j.plan_id ? (await tx.query('select every_hours, last_done_on::text from pms_plans where id = $1', [j.plan_id])).rows[0] : null;
  if (plan && b.doneOn < plan.last_done_on) throw badRequest(`The job before this one was done on ${plan.last_done_on}`);
  const doneHours = await hoursAtClosing(tx, who, j, !!plan?.every_hours, b);
  const onTime = (!j.due_on || b.doneOn <= j.due_on) && (j.due_hours === null || doneHours === null || doneHours <= Number(j.due_hours));
  const files = await attachFiles(tx, who, b.evidence.map((f) => f.fileId), JOB, id);
  await tx.query(
    `update pms_jobs set status = 'awaiting_verification', done_on = $2, done_hours = $3, done_by = $4, result = $5, findings = $6, parts_used = $7, helpers = $8,
            requisition_ref = coalesce($9, requisition_ref), defect_ref = coalesce($10, defect_ref), on_time = $11, crew_name = $12, crew_no = $13, returned_note = null, updated_at = now() where id = $1`,
    [id, b.doneOn, doneHours, who.userId, b.result, b.findings, b.partsUsed, b.helpers, b.requisitionRef, b.defectRef, onTime, b.crewName, b.crewNo]);
  const { evidence: _, result: __, ...said } = b;
  await recordAudit(tx, who, { entityType: JOB, entityId: id, entityRef: j.ref, action: 'close_out', after: { ...said, totalHours: doneHours, onTime, files } });
  if (!policy.secondPersonVerifies || (!j.statutory && j.priority !== 'A')) return finish(tx, who, id, null);
  const verifierRole = await verifierFor(tx, who, j.vessel_id, j.department as Department);
  const record = await raiseRecord(tx, who, { workflow: 'PMV', title: `${j.title}: ${equipmentLabel(j)}`.slice(0, 300), vesselId: j.vessel_id,
    data: { jobId: id, jobRef: j.ref, equipment: equipmentLabel(j), verifierRole, doneOn: b.doneOn, findings: b.findings, statutory: j.statutory } }, { internal: true, documents: files });
  await tx.query('update pms_jobs set verification_id = $2 where id = $1', [id, record.id]);
}

/** Not finished: the job stays open with what was done, or is carried forward to the next dry dock. */
async function leaveOpen(tx: Tx, who: RequestIdentity, j: Record<string, any>, b: z.infer<typeof closeOut>): Promise<void> {
  if (b.disposition === 'partial' && !b.requisitionRef) throw badRequest('A partial close needs the requisition number');
  let dock: string | null = null;
  if (b.disposition === 'defer') {
    if (policy.deferralNeedsApproval) throw badRequest('Ask Technical for a postponement to dry dock');
    dock = (await tx.query('select dock_start_on::text as day from pms_ship where vessel_id = $1', [j.vessel_id])).rows[0]?.day ?? null;
    if (!dock) throw badRequest('Fill in the start of the dry dock project first, on the Dry Dock page');
    if (dock < b.doneOn) throw badRequest(`The dry dock project started on ${dock}. Fill in the next one first`);
  }
  const files = await attachFiles(tx, who, b.evidence.map((f) => f.fileId), JOB, j.id);
  await tx.query(
    `update pms_jobs set progress_note = $2, requisition_ref = coalesce($3, requisition_ref), defect_ref = coalesce($4, defect_ref), crew_name = $5, crew_no = $6, updated_at = now(),
            due_on = coalesce($7::date, due_on), due_hours = case when $7::date is null then due_hours end,
            dry_dock = dry_dock or $7::date is not null, postponed_at = case when $7::date is null then postponed_at else now() end where id = $1`,
    [j.id, b.findings, b.requisitionRef, b.defectRef, b.crewName, b.crewNo, dock]);
  const { evidence: _, result: __, ...said } = b;
  await recordAudit(tx, who, { entityType: JOB, entityId: j.id, entityRef: j.ref, action: b.disposition === 'defer' ? 'defer_to_dry_dock' : 'partial_close',
    before: { dueOn: j.due_on, dueHours: j.due_hours && Number(j.due_hours) }, after: { ...said, dueOn: dock ?? j.due_on, files } });
}

/** Total hours of the machine when the job was done. A counter read today is also kept as a reading. */
async function hoursAtClosing(tx: Tx, who: RequestIdentity, j: Record<string, any>, needed: boolean, b: z.infer<typeof closeOut>): Promise<number | null> {
  if (b.counterHours === undefined) {
    if (needed) throw badRequest('Give the running hours when the job was done');
    return null;
  }
  const equipment = (await tx.query('select * from pms_equipment where id = $1 for update', [j.equipment_id])).rows[0];
  const last = await latestReading(tx, j.equipment_id);
  if (last && b.counterHours === last.counter && b.doneOn >= last.readOn) return last.total;
  if (!last || b.doneOn >= last.readOn) return addReading(tx, who, equipment, { readOn: b.doneOn, counterHours: b.counterHours, remarks: j.ref });
  // Written up later: between the readings before and after that day.
  const { rows } = await tx.query(
    `select read_on::text, counter_hours, total_hours from pms_readings where equipment_id = $1 and voided_at is null and read_on > $2 order by id limit 1`, [j.equipment_id, b.doneOn]);
  const total = Number(rows[0].total_hours) - (Number(rows[0].counter_hours) - b.counterHours);
  const before = await tx.query(
    `select max(total_hours) as total from pms_readings where equipment_id = $1 and voided_at is null and read_on < $2`, [j.equipment_id, b.doneOn]);
  if (total > Number(rows[0].total_hours) || total < Number(before.rows[0].total ?? 0)) {
    throw badRequest(`This does not fit the readings around ${b.doneOn}. On ${rows[0].read_on} the counter showed ${Number(rows[0].counter_hours)} h`);
  }
  return total;
}

/** The job is done for good: the plan starts counting again and its next job opens. */
async function finish(tx: Tx, who: RequestIdentity, id: string, verifiedBy: string | null): Promise<void> {
  const { rows } = await tx.query(
    `update pms_jobs set status = 'done', verified_by = $2, closed_at = now(), updated_at = now() where id = $1 returning plan_id, done_on::text, done_hours, ref`, [id, verifiedBy]);
  const j = rows[0];
  if (!j.plan_id) return;
  await tx.query(
    'update pms_plans set last_done_on = $2, last_done_hours = coalesce($3, last_done_hours), updated_at = now(), updated_by = $4 where id = $1',
    [j.plan_id, j.done_on, j.done_hours, who.userId]);
  await recordAudit(tx, who, { entityType: 'pms_plan', entityId: j.plan_id, action: 'done', after: { job: j.ref, lastDoneOn: j.done_on, lastDoneHours: j.done_hours && Number(j.done_hours) } });
  await openNextJob(tx, who, j.plan_id);
}

export async function cancelJob(tx: Tx, who: RequestIdentity, id: string, input: unknown): Promise<void> {
  const b = parse(z.object({ reason }).strict(), input);
  const j = await lockJob(tx, who, id);
  assertMayPlan(who, j.department as Department);
  if (j.status !== 'open') throw conflict('This job is not open');
  if (j.plan_id) throw badRequest('A planned job is not cancelled. Postpone it, or change its maintenance plan');
  await cancel(tx, who, j, b.reason);
}

export async function askPostponement(tx: Tx, who: RequestIdentity, id: string, input: unknown): Promise<void> {
  const b = parse(z.object({
    newDate: realDay.optional(), newHours: hours.optional(), dryDock: z.boolean().default(false), reason: words(2000), precautions: words(2000),
  }).strict(), input);
  const j = await lockJob(tx, who, id);
  if (who.departmentCode !== 'VSL') throw forbidden('The ship asks for a postponement');
  assertMayPlan(who, j.department as Department);
  if (j.status !== 'open') throw conflict('This job is not open');
  const dueHours = j.due_hours === null ? null : Number(j.due_hours);
  if (j.due_on && !b.newDate) throw badRequest('Give the new date');
  if (dueHours !== null && b.newHours === undefined) throw badRequest('Give the new running hours at which it is due');
  if (!j.due_on && b.newDate) throw badRequest('This job is due by running hours only');
  if (dueHours === null && b.newHours !== undefined) throw badRequest('This job is due by date only');
  if ((b.newDate && b.newDate < j.due_on) || (b.newHours !== undefined && b.newHours < dueHours!)) throw badRequest('A postponement is to a later time');
  if ((b.newDate ?? null) === j.due_on && (b.newHours ?? null) === dueHours) throw badRequest('A postponement is to a later time');
  const open = await tx.query(`select ref from workflow_records where id = $1 and status = 'open'`, [j.postponement_id]);
  if (open.rows[0]) throw conflict(`A postponement is already asked for: ${open.rows[0].ref}`);
  const dueNow = [j.due_on, dueHours === null ? null : `${dueHours} running hours`].filter(Boolean).join(' or ');
  const record = await raiseRecord(tx, who, { workflow: 'PMP', title: `Postpone ${j.title}: ${equipmentLabel(j)}`.slice(0, 300), vesselId: j.vessel_id,
    data: { jobId: id, jobRef: j.ref, equipment: equipmentLabel(j), statutory: j.statutory, dueNow, ...b } }, { internal: true });
  await tx.query('update pms_jobs set postponement_id = $2, updated_at = now() where id = $1', [id, record.id]);
  await recordAudit(tx, who, { entityType: JOB, entityId: id, entityRef: j.ref, action: 'ask_postponement', reason: b.reason, after: { ...b, request: record.ref } });
}

/** Called by the workflow engine when a PMV or PMP record ends, in the transaction of the decision. */
export async function applyDecision(tx: Tx, who: RequestIdentity, record: { id: string; ref: string; workflow: string }, approved: boolean,
  data: Record<string, any>, note: string | null): Promise<void> {
  const { rows } = await tx.query('select * from pms_jobs where id = $1 for update', [data.jobId]);
  const j = rows[0];
  if (record.workflow === 'PMV') {
    if (j.status !== 'awaiting_verification' || j.verification_id !== record.id) throw conflict('This job no longer waits for verification');
    if (approved) {
      await recordAudit(tx, who, { entityType: JOB, entityId: j.id, entityRef: j.ref, action: 'verify', reason: note, after: { record: record.ref } });
      return finish(tx, who, j.id, who.userId);
    }
    await tx.query(`update pms_jobs set status = 'open', returned_note = $2, on_time = null, updated_at = now() where id = $1`, [j.id, note]);
    return recordAudit(tx, who, { entityType: JOB, entityId: j.id, entityRef: j.ref, action: 'return', reason: note, after: { record: record.ref } });
  }
  if (approved) {
    if (j.status !== 'open') throw conflict('The job is closed already, so it cannot be postponed. Reject the request');
    await tx.query(
      `update pms_jobs set due_on = coalesce($2, due_on), due_hours = coalesce($3, due_hours), dry_dock = dry_dock or $4, postponed_at = now(), updated_at = now() where id = $1`,
      [j.id, data.newDate ?? null, data.newHours ?? null, data.dryDock]);
  }
  await recordAudit(tx, who, { entityType: JOB, entityId: j.id, entityRef: j.ref, action: approved ? 'postpone' : 'postponement_refused', reason: note,
    after: { record: record.ref, newDate: data.newDate, newHours: data.newHours, dryDock: data.dryDock } });
}
