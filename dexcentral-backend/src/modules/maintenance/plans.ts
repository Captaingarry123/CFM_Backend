/** Equipment, running hours and maintenance plans of a ship. The jobs they lead to are in jobs.ts. */
import { z } from 'zod';
import type { Tx } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { parse, reason, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';
import { assertMayPlan, assertRank, assertVesselReadable, DEPARTMENTS, isAboard, isTechnicalAshore, planDepartments, type Department } from './access.js';
import { cancelOpenJobOf, openNextJob, refreshOpenJobOf } from './jobs.js';

const optionalText = (max: number) => z.string().trim().max(max).nullable().transform((v) => v || null);
export const realDay = z.string().date('Use a real date, YYYY-MM-DD');
export const hours = z.number().min(0).max(9_999_999);
/** The date line: a ship can be a day ahead of the server. */
export const notInFuture = (day: string) => new Date(`${day}T00:00:00Z`).getTime() <= Date.now() + 14 * 3600_000;

/** An item this ship has, or one of the catalogue that it now starts to use. */
export const equipmentRef = z.union([
  z.object({ id: uuid }).strict(),
  z.object({
    code: z.string().trim().regex(/^[0-9A-Za-z][0-9A-Za-z./-]{0,29}$/, 'A code has letters, digits, dots and dashes only'),
    name: z.string().trim().min(2).max(200),
  }).strict(),
]);

export async function loadEquipment(tx: Tx, who: RequestIdentity, id: string, lock = false) {
  const { rows } = await tx.query(`select * from pms_equipment where id = $1${lock ? ' for update' : ''}`, [id]);
  if (!rows[0]) throw notFound('Equipment not found');
  await assertVesselReadable(tx, who, rows[0].vessel_id);
  return rows[0];
}

/** The equipment row of the vessel, made now if the ship uses this catalogue item for the first time. */
export async function useEquipment(tx: Tx, who: RequestIdentity, vesselId: string, ref: z.infer<typeof equipmentRef>) {
  if ('id' in ref) {
    const e = await loadEquipment(tx, who, ref.id);
    if (e.vessel_id !== vesselId) throw badRequest('This equipment is on another vessel');
    if (e.status !== 'active') throw badRequest('This equipment is no longer in use');
    return e;
  }
  const added = await tx.query(
    `insert into pms_equipment (client_id, vessel_id, code, name, created_by, updated_by) values ($1, $2, $3, $4, $5, $5)
     on conflict (vessel_id, lower(code), lower(name)) do nothing returning *`,
    [who.clientId, vesselId, ref.code, ref.name, who.userId]);
  if (added.rows[0]) {
    await recordAudit(tx, who, { entityType: 'pms_equipment', entityId: added.rows[0].id, entityRef: ref.code, action: 'create', after: { vesselId, ...ref } });
    return added.rows[0];
  }
  const { rows } = await tx.query('select * from pms_equipment where vessel_id = $1 and lower(code) = lower($2) and lower(name) = lower($3)', [vesselId, ref.code, ref.name]);
  if (rows[0].status !== 'active') throw badRequest('This equipment is no longer in use');
  return rows[0];
}

const details = z.object({ maker: optionalText(120), model: optionalText(120), serialNo: optionalText(120), uid: optionalText(60), isoTag: optionalText(120), critical: z.boolean() });

export async function addEquipment(tx: Tx, who: RequestIdentity, input: unknown): Promise<string> {
  const b = parse(details.partial().extend({ vesselId: uuid, code: z.string(), name: z.string() }).strict(), input);
  assertMayPlan(who);
  await assertVesselReadable(tx, who, b.vesselId);
  const ref = parse(equipmentRef, { code: b.code, name: b.name });
  const before = await tx.query('select 1 from pms_equipment where vessel_id = $1 and lower(code) = lower($2) and lower(name) = lower($3)', [b.vesselId, b.code.trim(), b.name.trim()]);
  if (before.rowCount) throw conflict('The ship already has this equipment');
  const e = await useEquipment(tx, who, b.vesselId, ref);
  await tx.query('update pms_equipment set maker = $2, model = $3, serial_no = $4, critical = $5, uid = $6, iso_tag = $7 where id = $1',
    [e.id, b.maker ?? null, b.model ?? null, b.serialNo ?? null, b.critical ?? false, b.uid ?? null, b.isoTag ?? null]);
  if (b.maker || b.model || b.serialNo || b.critical || b.uid || b.isoTag) {
    await recordAudit(tx, who, { entityType: 'pms_equipment', entityId: e.id, entityRef: e.code, action: 'update',
      after: { maker: b.maker, model: b.model, serialNo: b.serialNo, critical: b.critical, uid: b.uid, isoTag: b.isoTag } });
  }
  return e.id;
}

export async function changeEquipment(tx: Tx, who: RequestIdentity, id: string, input: unknown): Promise<void> {
  const b = parse(details.partial().extend({ name: z.string().trim().min(2).max(200).optional(), status: z.enum(['active', 'retired']).optional(), reason }).strict(), input);
  assertMayPlan(who);
  const e = await loadEquipment(tx, who, id, true);
  if (e.critical && (b.critical === false || b.status === 'retired') && !isTechnicalAshore(who)) {
    throw forbidden('Critical equipment is changed to not critical, or taken out of use, by Technical ashore');
  }
  if (b.status === 'retired') {
    const busy = await tx.query(
      `select 1 from pms_plans where equipment_id = $1 and status = 'active'
       union all select 1 from pms_jobs where equipment_id = $1 and status in ('open', 'awaiting_verification') limit 1`, [id]);
    if (busy.rowCount) throw conflict('Retire its maintenance plans and finish its open jobs first');
  }
  const pick = <T>(v: T | undefined, old: T) => (v === undefined ? old : v);
  const after = { name: pick(b.name, e.name), maker: pick(b.maker, e.maker), model: pick(b.model, e.model), serialNo: pick(b.serialNo, e.serial_no), uid: pick(b.uid, e.uid), isoTag: pick(b.isoTag, e.iso_tag),
    critical: pick(b.critical, e.critical), status: pick(b.status, e.status) };
  await tx.query(
    `update pms_equipment set name = $2, maker = $3, model = $4, serial_no = $5, critical = $6, status = $7, updated_at = now(), updated_by = $8, uid = $9, iso_tag = $10 where id = $1`,
    [id, after.name, after.maker, after.model, after.serialNo, after.critical, after.status, who.userId, after.uid, after.isoTag]);
  await recordAudit(tx, who, { entityType: 'pms_equipment', entityId: id, entityRef: e.code, action: 'update', reason: b.reason,
    before: { name: e.name, maker: e.maker, model: e.model, serialNo: e.serial_no, uid: e.uid, isoTag: e.iso_tag, critical: e.critical, status: e.status }, after });
}

// --- Running hours -----------------------------------------------------------
export interface Reading { id: string; read_on: string; counter_hours: string; total_hours: string }
/** The latest valid reading of a machine. Lock the equipment row first when adding one. */
export async function latestReading(tx: Tx, equipmentId: string): Promise<{ id: string; readOn: string; counter: number; total: number } | null> {
  const { rows } = await tx.query<Reading>(
    `select id::text, read_on::text, counter_hours, total_hours from pms_readings where equipment_id = $1 and voided_at is null order by id desc limit 1`, [equipmentId]);
  const r = rows[0];
  return r ? { id: r.id, readOn: r.read_on, counter: Number(r.counter_hours), total: Number(r.total_hours) } : null;
}

export async function addReading(tx: Tx, who: RequestIdentity, equipment: Record<string, any>,
  b: { readOn: string; counterHours: number; counterReplaced?: boolean; remarks?: string | null }): Promise<number> {
  if (!notInFuture(b.readOn)) throw badRequest('The date of the reading is in the future');
  const last = await latestReading(tx, equipment.id);
  let total = b.counterHours;
  if (last) {
    if (b.readOn < last.readOn) throw badRequest(`The last reading is of ${last.readOn}. Give one of that day or later`);
    if (b.counterReplaced) {
      if (!b.remarks) throw badRequest('Write why the counter was replaced and what the old one showed');
      total = last.total + b.counterHours;
    } else {
      const ran = b.counterHours - last.counter;
      if (ran < 0) throw badRequest(`The counter showed ${last.counter} h on ${last.readOn}, so it cannot show less now. If it was replaced, say so`);
      const days = (Date.parse(b.readOn) - Date.parse(last.readOn)) / 86_400_000;
      // A machine cannot run more than 24 hours a day. This catches a digit too many.
      if (ran > 24 * (days + 1)) throw badRequest(`${ran} hours since ${last.readOn} is more than that machine can have run. Check the number`);
      total = last.total + ran;
    }
  }
  total = Math.round(total * 10) / 10;
  await tx.query(
    `insert into pms_readings (client_id, equipment_id, read_on, counter_hours, total_hours, counter_replaced, remarks, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [who.clientId, equipment.id, b.readOn, b.counterHours, total, !!last && !!b.counterReplaced, b.remarks ?? null, who.userId]);
  await recordAudit(tx, who, { entityType: 'pms_equipment', entityId: equipment.id, entityRef: equipment.code, action: 'running_hours',
    before: last && { readOn: last.readOn, counterHours: last.counter, totalHours: last.total }, after: { ...b, totalHours: total } });
  return total;
}

export async function reportHours(tx: Tx, who: RequestIdentity, input: unknown): Promise<void> {
  const b = parse(z.object({
    vesselId: uuid, equipment: equipmentRef, readOn: realDay, counterHours: hours, counterReplaced: z.boolean().default(false), remarks: optionalText(500).optional(),
  }).strict(), input);
  if (!isAboard(who)) throw forbidden('Running hours are read on board');
  await assertVesselReadable(tx, who, b.vesselId);
  const e = await useEquipment(tx, who, b.vesselId, b.equipment);
  await tx.query('select 1 from pms_equipment where id = $1 for update', [e.id]);
  await addReading(tx, who, e, b);
}

/** Temperatures, pressures and consumption. The running hours are reported with reportHours. */
export async function reportDailyReading(tx: Tx, who: RequestIdentity, input: unknown): Promise<void> {
  const b = parse(z.object({
    vesselId: uuid, equipment: equipmentRef, readOn: realDay, kind: z.enum(['temperature', 'pressure', 'fuel', 'oil']),
    value: z.number().min(-9_999_999).max(9_999_999), unit: z.string().trim().min(1).max(20), remarks: optionalText(500).optional(),
  }).strict(), input);
  if (!isAboard(who)) throw forbidden('Readings are taken on board');
  if (!notInFuture(b.readOn)) throw badRequest('The date of the reading is in the future');
  await assertVesselReadable(tx, who, b.vesselId);
  const e = await useEquipment(tx, who, b.vesselId, b.equipment);
  await tx.query(
    `insert into pms_daily_readings (client_id, equipment_id, read_on, kind, value, unit, remarks, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [who.clientId, e.id, b.readOn, b.kind, b.value, b.unit, b.remarks ?? null, who.userId]);
  await recordAudit(tx, who, { entityType: 'pms_equipment', entityId: e.id, entityRef: e.code, action: 'daily_reading',
    after: { readOn: b.readOn, kind: b.kind, value: b.value, unit: b.unit, remarks: b.remarks } });
}

/** Only the last reading, because the ones after it were checked against it. */
export async function voidReading(tx: Tx, who: RequestIdentity, equipmentId: string, readingId: string, input: unknown): Promise<void> {
  const b = parse(z.object({ reason }).strict(), input);
  assertMayPlan(who);
  const e = await loadEquipment(tx, who, equipmentId, true);
  const last = await latestReading(tx, equipmentId);
  if (last?.id !== readingId) throw conflict('Only the last reading can be taken back');
  await tx.query('update pms_readings set voided_at = now(), voided_by = $2, void_reason = $3 where id = $1', [readingId, who.userId, b.reason]);
  await recordAudit(tx, who, { entityType: 'pms_equipment', entityId: equipmentId, entityRef: e.code, action: 'running_hours_void', reason: b.reason, before: last });
}

// --- Plans -------------------------------------------------------------------
const planFields = z.object({
  taskCode: optionalText(40),
  task: z.string().trim().min(3).max(300),
  procedure: optionalText(8000),
  everyCount: z.number().int().min(1).max(1000).nullable(),
  everyUnit: z.enum(['days', 'months', 'years']).nullable(),
  everyHours: z.number().int().min(1).max(200_000).nullable(),
  department: z.enum(DEPARTMENTS),
  roleKey: z.string().max(60),
  priority: z.enum(['A', 'B', 'C']),
  statutory: z.boolean(),
  regulation: optionalText(200),
  estHours: z.number().min(0).max(10_000).nullable(),
  parts: optionalText(1000),
  lastDoneOn: realDay,
  lastDoneHours: hours.nullable(),
});
type PlanFields = z.infer<typeof planFields>;

const newPlan = planFields.partial({ taskCode: true, procedure: true, everyCount: true, everyUnit: true, everyHours: true, statutory: true, regulation: true, estHours: true, parts: true, lastDoneHours: true })
  .extend({ vesselId: uuid, equipment: equipmentRef }).strict();

async function checkPlan(tx: Tx, p: PlanFields, equipmentId: string): Promise<void> {
  if ((p.everyCount === null) !== (p.everyUnit === null)) throw badRequest('Give both the number and the unit of the interval');
  if (p.everyCount === null && p.everyHours === null) throw badRequest('Give an interval: by calendar, by running hours, or both');
  if (p.statutory && !p.regulation) throw badRequest('Name the rule that requires this statutory job');
  if (!notInFuture(p.lastDoneOn)) throw badRequest('The date it was last done is in the future');
  await assertRank(tx, p.roleKey);
  if (p.everyHours === null) return;
  const now = await latestReading(tx, equipmentId);
  if (!now) throw badRequest('Record the running hours of this machine first. Without them nobody can say when the job is due');
  if (p.lastDoneHours === null) throw badRequest('Give the running hours at which it was last done');
  if (p.lastDoneHours > now.total) throw badRequest(`The machine has run ${now.total} hours, so it cannot have been done at ${p.lastDoneHours}`);
}

const COLUMNS: Record<keyof PlanFields, string> = {
  taskCode: 'task_code', task: 'task', procedure: 'procedure', everyCount: 'every_count', everyUnit: 'every_unit', everyHours: 'every_hours', department: 'department',
  roleKey: 'role_key', priority: 'priority', statutory: 'statutory', regulation: 'regulation', estHours: 'est_hours', parts: 'parts',
  lastDoneOn: 'last_done_on', lastDoneHours: 'last_done_hours',
};
const KEYS = Object.keys(COLUMNS) as (keyof PlanFields)[];

export async function addPlan(tx: Tx, who: RequestIdentity, input: unknown): Promise<string> {
  const { vesselId, equipment, ...given } = parse(newPlan, input);
  assertMayPlan(who, given.department);
  await assertVesselReadable(tx, who, vesselId);
  const e = await useEquipment(tx, who, vesselId, equipment);
  const p: PlanFields = { ...given, taskCode: given.taskCode ?? null, procedure: given.procedure ?? null, everyCount: given.everyCount ?? null, everyUnit: given.everyUnit ?? null,
    everyHours: given.everyHours ?? null, statutory: given.statutory ?? false, regulation: given.regulation ?? null, estHours: given.estHours ?? null,
    parts: given.parts ?? null, lastDoneHours: given.lastDoneHours ?? null };
  await checkPlan(tx, p, e.id);
  const { rows } = await tx.query(
    `insert into pms_plans (client_id, vessel_id, equipment_id, created_by, updated_by, ${KEYS.map((k) => COLUMNS[k]).join(', ')})
     values ($1, $2, $3, $4, $4, ${KEYS.map((_, i) => `$${i + 5}`).join(', ')}) returning id`,
    [who.clientId, vesselId, e.id, who.userId, ...KEYS.map((k) => p[k])]);
  await recordAudit(tx, who, { entityType: 'pms_plan', entityId: rows[0].id, entityRef: e.code, action: 'create', after: { vesselId, equipment: e.name, ...p } });
  await openNextJob(tx, who, rows[0].id);
  return rows[0].id;
}

/** Roughly how many days a calendar interval is, to tell longer from shorter. */
const inDays = (count: number | null, unit: string | null) => (count === null ? Infinity : count * ({ days: 1, months: 30.4, years: 365 }[unit!] ?? 1));

function isEased(before: PlanFields, after: PlanFields): boolean {
  return inDays(after.everyCount, after.everyUnit) > inDays(before.everyCount, before.everyUnit)
    || (after.everyHours ?? Infinity) > (before.everyHours ?? Infinity)
    || after.priority > before.priority
    || (before.statutory && !after.statutory)
    // Moving the last date moves the due date.
    || after.lastDoneOn > before.lastDoneOn || (before.lastDoneHours !== null && (after.lastDoneHours ?? Infinity) > before.lastDoneHours);
}

export async function changePlan(tx: Tx, who: RequestIdentity, id: string, input: unknown): Promise<void> {
  const { reason: why, status, ...changes } = parse(planFields.partial().extend({ status: z.literal('retired').optional(), reason }).strict(), input);
  const { rows } = await tx.query('select *, last_done_on::text from pms_plans where id = $1 for update', [id]);
  const old = rows[0];
  if (!old) throw notFound('Maintenance plan not found');
  await assertVesselReadable(tx, who, old.vessel_id);
  assertMayPlan(who, old.department as Department);
  if (changes.department) assertMayPlan(who, changes.department);
  if (old.status !== 'active') throw conflict('This plan is retired. Make a new one');
  const before = Object.fromEntries(KEYS.map((k) => {
    const v = old[COLUMNS[k]];
    return [k, v !== null && (k === 'estHours' || k === 'lastDoneHours') ? Number(v) : v];
  })) as PlanFields;
  const after = { ...before, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) } as PlanFields;
  if ((old.statutory || old.priority === 'A') && !isTechnicalAshore(who) && (status === 'retired' || isEased(before, after))) {
    throw forbidden('A statutory or priority A plan is made easier or retired only by Technical ashore');
  }
  if (status !== 'retired') await checkPlan(tx, after, old.equipment_id);
  await tx.query(
    `update pms_plans set status = $2, updated_by = $3, updated_at = now(), ${KEYS.map((k, i) => `${COLUMNS[k]} = $${i + 4}`).join(', ')} where id = $1`,
    [id, status ?? 'active', who.userId, ...KEYS.map((k) => after[k])]);
  const changed = KEYS.filter((k) => before[k] !== after[k]);
  await recordAudit(tx, who, { entityType: 'pms_plan', entityId: id, action: status === 'retired' ? 'retire' : 'update', reason: why,
    before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])) });
  if (status === 'retired') await cancelOpenJobOf(tx, who, id, `Plan retired: ${why}`);
  else await refreshOpenJobOf(tx, who, id);
}

export const planRights = (who: RequestIdentity) => ({
  aboard: isAboard(who), technicalAshore: isTechnicalAshore(who), planDepartments: planDepartments(who),
});
