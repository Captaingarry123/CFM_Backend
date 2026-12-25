/** What the PMS shows next to the jobs: the ship's particulars, the dry dock project, and the orders of its requisitions. */
import { z } from 'zod';
import type { Tx } from '../../db/pool.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { parse, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';
import { assertMayPlan, assertVesselReadable, isTechnicalAshore, type Department } from './access.js';
import { realDay } from './plans.js';

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export const PARTICULARS = ['classSociety', 'callSign', 'mmsi', 'yearBuilt', 'grossTonnage', 'deadweight', 'loa', 'beam', 'mouldedDepth', 'summerDraft', 'mainEngine', 'mainEnginePower',
  'serviceSpeed', 'classNotation', 'classSurveyor', 'classSurveyorEmail', 'classSurveyorPhone'] as const;
const text = z.string().trim().max(300);
const shipBody = z.object({
  particulars: z.object(Object.fromEntries(PARTICULARS.map((k) => [k, text.optional()]))).strict().optional(),
  dock: z.object({ project: z.string().trim().min(2).max(80), startOn: realDay, days: z.number().int().min(1).max(400), currency: z.string().regex(/^[A-Z]{3}$/, 'Three capital letters, such as EUR') }).strict().optional(),
}).strict();

export async function readShip(tx: Tx, who: RequestIdentity, vesselId: string) {
  await assertVesselReadable(tx, who, vesselId);
  const { rows } = await tx.query(
    `select v.id, v.name, v.imo, v.code, v.flag, v.vessel_type, s.particulars, s.dock_project, s.dock_start_on::text as start_on, s.dock_days, coalesce(s.currency, 'USD') as currency
       from vessels v left join pms_ship s on s.vessel_id = v.id where v.id = $1`, [vesselId]);
  const s = rows[0];
  return { id: s.id, name: s.name, imo: s.imo, code: s.code, flag: s.flag, vesselType: s.vessel_type, particulars: s.particulars ?? {}, currency: s.currency,
    dock: s.dock_project ? { project: s.dock_project, startOn: s.start_on, days: s.dock_days } : null };
}

export async function changeShip(tx: Tx, who: RequestIdentity, vesselId: string, input: unknown): Promise<void> {
  const b = parse(shipBody, input);
  assertMayPlan(who);
  const before = await readShip(tx, who, vesselId);
  const particulars = b.particulars ? Object.fromEntries(Object.entries({ ...before.particulars, ...b.particulars }).filter(([, v]) => v)) : null;
  await tx.query(
    `insert into pms_ship (vessel_id, client_id, particulars, dock_project, dock_start_on, dock_days, currency, updated_by) values ($1, $2, coalesce($3, '{}'::jsonb), $4, $5, $6, coalesce($7, 'USD'), $8)
     on conflict (vessel_id) do update set particulars = coalesce($3, pms_ship.particulars), dock_project = coalesce($4, pms_ship.dock_project), dock_start_on = coalesce($5, pms_ship.dock_start_on),
       dock_days = coalesce($6, pms_ship.dock_days), currency = coalesce($7, pms_ship.currency), updated_at = now(), updated_by = $8`,
    [vesselId, who.clientId, particulars && JSON.stringify(particulars), b.dock?.project ?? null, b.dock?.startOn ?? null, b.dock?.days ?? null, b.dock?.currency ?? null, who.userId]);
  await recordAudit(tx, who, { entityType: 'vessel', entityId: vesselId, action: 'pms_ship', before: { particulars: before.particulars, dock: before.dock }, after: b });
}

// --- Dry dock --------------------------------------------------------------------
const DOCK_ITEMS = `select j.id, j.ref, j.title, j.plan_id, j.statutory, j.defect_no, j.defect_ref, j.dock_lane, j.dock_start, j.dock_days, j.dock_cost, j.dock_status, e.code, e.name
  from pms_jobs j join pms_equipment e on e.id = j.equipment_id where j.vessel_id = $1 and j.dry_dock and j.status = 'open' order by j.dock_lane nulls last, j.dock_start nulls last, j.ref`;

export async function dockItems(tx: Tx, who: RequestIdentity, vesselId: string) {
  await assertVesselReadable(tx, who, vesselId);
  const { rows } = await tx.query(DOCK_ITEMS, [vesselId]);
  return rows.map((j) => ({
    id: j.id, ref: j.ref, kind: j.plan_id ? 'dmo' : 'dwo', title: j.title, equipment: { code: j.code, name: j.name },
    source: j.statutory ? 'Class / statutory' : j.plan_id ? 'PM task' : 'Defect', lane: j.dock_lane, start: j.dock_start, days: j.dock_days, cost: num(j.dock_cost), status: j.dock_status,
  }));
}

export async function scopeDockItem(tx: Tx, who: RequestIdentity, id: string, input: unknown): Promise<void> {
  const b = parse(z.object({
    lane: z.string().trim().min(2).max(60), start: z.number().int().min(1).max(400), days: z.number().int().min(1).max(400),
    cost: z.number().min(0).max(999_999_999).nullable(), status: z.enum(['Scoped', 'Quoted', 'Approved']),
  }).strict(), input);
  const { rows } = await tx.query('select * from pms_jobs where id = $1 for update', [id]);
  const j = rows[0];
  if (!j) throw notFound('Job not found');
  await assertVesselReadable(tx, who, j.vessel_id);
  assertMayPlan(who, j.department as Department);
  if (!j.dry_dock || j.status !== 'open') throw badRequest('This job is not in the dry dock pool');
  await tx.query('update pms_jobs set dock_lane = $2, dock_start = $3, dock_days = $4, dock_cost = $5, dock_status = $6, updated_at = now() where id = $1', [id, b.lane, b.start, b.days, b.cost, b.status]);
  await recordAudit(tx, who, { entityType: 'maintenance_job', entityId: id, entityRef: j.ref, action: 'dry_dock_scope',
    before: { lane: j.dock_lane, start: j.dock_start, days: j.dock_days, cost: num(j.dock_cost), status: j.dock_status }, after: b });
}

/** Within each lane, a job that overlaps the one before it moves to the day after that one ends. */
export async function sequenceLanes(tx: Tx, who: RequestIdentity, vesselId: string): Promise<void> {
  assertMayPlan(who);
  await assertVesselReadable(tx, who, vesselId);
  await tx.query(`select 1 from pms_jobs where vessel_id = $1 and dry_dock and status = 'open' for update`, [vesselId]);
  const free = new Map<string, number>();
  for (const i of await dockItems(tx, who, vesselId)) {
    if (!i.lane || !i.start || !i.days) continue;
    const start = Math.max(i.start, free.get(i.lane) ?? 1);
    free.set(i.lane, start + i.days);
    if (start === i.start) continue;
    if (start > 400) throw badRequest(`Lane ${i.lane} is longer than 400 days`);
    await tx.query('update pms_jobs set dock_start = $2, updated_at = now() where id = $1', [i.id, start]);
    await recordAudit(tx, who, { entityType: 'maintenance_job', entityId: i.id, entityRef: i.ref, action: 'dry_dock_sequence', before: { start: i.start }, after: { start } });
  }
}

// --- Orders ------------------------------------------------------------------------
export async function listPurchases(tx: Tx, who: RequestIdentity, vesselId: string) {
  await assertVesselReadable(tx, who, vesselId);
  const { rows } = await tx.query(
    `select r.id, r.reference, r.status, r.submitted_at, r."values" as v, u.full_name, ro.name as role_name, p.amount, p.po_number, p.vendor, p.eta::text as eta, p.status as order_status,
            (select json_agg(json_build_object('ref', j.ref, 'code', e.code)) from pms_jobs j join pms_equipment e on e.id = j.equipment_id
              where j.vessel_id = $1 and j.requisition_ref = r.reference) as jobs
       from form_records r join form_templates t on t.id = r.template_id join users u on u.id = r.created_by join roles ro on ro.key = u.role_key
       left join pms_purchases p on p.requisition_id = r.id
      where r.vessel_id = $1 and t.starter_key = 'stores-requisition' and r.status in ('submitted', 'under_review', 'closed') order by r.submitted_at desc limit 500`, [vesselId]);
  return rows.map((r) => ({
    id: r.id, ref: r.reference, raisedBy: r.role_name, name: r.full_name, date: r.submitted_at?.toISOString() ?? null, title: r.v.title ?? '',
    jobs: r.jobs ?? [], amount: num(r.amount), status: r.order_status === 'delivered' ? 'delivered' : r.po_number ? 'ordered' : r.status === 'closed' ? 'approved' : 'submitted',
    order: r.po_number ? { number: r.po_number, vendor: r.vendor, eta: r.eta, status: r.order_status } : null,
  }));
}

export async function savePurchase(tx: Tx, who: RequestIdentity, requisitionId: string, input: unknown): Promise<void> {
  const b = parse(z.object({
    amount: z.number().min(0).max(999_999_999).nullable(), poNumber: z.string().trim().max(60).nullable(), vendor: z.string().trim().max(160).nullable(),
    eta: realDay.nullable(), status: z.enum(['confirmed', 'in transit', 'delivered']).nullable(),
  }).strict(), input);
  if (!isTechnicalAshore(who)) throw forbidden('Amounts and purchase orders are filled in by Technical ashore');
  const { rows } = await tx.query(
    `select r.id, r.vessel_id, r.reference, r.status from form_records r join form_templates t on t.id = r.template_id where r.id = $1 and t.starter_key = 'stores-requisition'`, [requisitionId]);
  const r = rows[0];
  if (!r?.vessel_id) throw notFound('Requisition not found');
  await assertVesselReadable(tx, who, r.vessel_id);
  if (b.poNumber && (!b.vendor || !b.status)) throw badRequest('A purchase order needs a vendor and a status');
  if (b.poNumber && r.status !== 'closed') throw badRequest('This requisition is not approved yet');
  const before = (await tx.query('select amount, po_number, vendor, eta::text, status from pms_purchases where requisition_id = $1', [r.id])).rows[0] ?? null;
  await tx.query(
    `insert into pms_purchases (requisition_id, client_id, vessel_id, amount, po_number, vendor, eta, status, updated_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict (requisition_id) do update set amount = $4, po_number = $5, vendor = $6, eta = $7, status = $8, updated_at = now(), updated_by = $9`,
    [r.id, who.clientId, r.vessel_id, b.amount, b.poNumber || null, b.vendor || null, b.eta, b.status, who.userId]);
  await recordAudit(tx, who, { entityType: 'form_record', entityId: r.id, entityRef: r.reference, action: 'purchase', before, after: b });
}

export const vesselBody = z.object({ vesselId: uuid }).strict();
