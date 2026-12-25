/**
 * Form records: every saved form, its review chain and its history thread.
 *
 * Life of a record
 *   draft --submit--> submitted --accept--> under_review --accept (last step)--> closed
 *                         \__________return__________/
 *                                    v
 *                                 returned --submit--> ...
 *   draft / returned --void (with reason)--> void
 *
 * The review chain comes from the template version the record was started on.
 * A step whose role is the author's own role is skipped, so a Master filing a
 * report is not asked to review it. Nobody decides on a form they submitted or
 * whose previous step they took (review.ts).
 *
 * Every step writes one line to the record's history (form_record_events) and
 * one entry to the audit trail, in the same transaction as the change.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { deviceTimeOf, type DeviceTime } from '../../shared/device-time.js';
import { isoDateTime, pageQuery, parse, reason, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';
import { nextReference } from '../references/reference.service.js';
import { canStart, loadViewer, requireTemplateOwner, visibleRecordsSql, type Viewer } from './access.js';
import { type FileAnswer, checkValues, type FieldDef } from './fields.js';
import { canSign, CIRCULAR, isShipCopy, loadReceipts, sendToShips, SIGNS_ON_BOARD, signOnBoard } from './circulars.js';
import { checkNotRepeated, differentFromSchema, firstHeldStep, isIncidentForm, lockIncidents } from './incidents.js';
import { checkOfficeForm, needsVessel, passesOverVacant } from './office-forms.js';
import { checkPostedList } from './posted-lists.js';
import { checkRestHours } from './rest-hours.js';
import { checkBridgeForm } from './bridge-forms.js';
import { checkEquipment } from './equipment-checks.js';
import { checkMachineryForm } from './machinery-forms.js';
import { checkLivingForm } from './living-forms.js';
import { checkMonthlyReport } from './monthly-reports.js';
import { checkInspectionForm, checkInspectionNotRepeated, isInspection } from './inspection-forms.js';
import { reviewRefusal } from './review.js';
import { isOrder, loadSignatures, signsOrders } from './orders.js';
import { checkOperationsForm } from './ship-operations-forms.js';
import { checkShipCertificate } from './ship-certificates.js';
import { checkStockCount } from './stock-counts.js';
import { checkShipForm } from './ship-forms.js';
import { attachFiles } from '../files/files.service.js';
import { checkVoyageForm } from './voyage-forms.js';

const STATUSES = ['draft', 'submitted', 'under_review', 'returned', 'closed', 'void'] as const;
const values = z.record(z.string(), z.unknown()).default({});
const comment = z.string().trim().min(2).max(4000);

const SELECT = `
  select r.id, r.reference, r.status, r."values", r.waiting_step, r.waiting_role, r.vessel_id, r.raised_from_record_id,
         r.created_at, r.created_by, r.created_role, r.updated_at, r.submitted_at, r.closed_at, r.void_reason, r.filled_at, r.clock_suspect,
         t.id as template_id, t.starter_key, t.code, t.title, t.side, t.department_code, t.category,
         v.id as version_id, v.version, v.fields, v.review_chain,
         ves.name as vessel_name, ves.code as vessel_code,
         cu.full_name as created_by_name, cr.name as waiting_role_name
    from form_records r
    join form_templates t on t.id = r.template_id
    join form_template_versions v on v.id = r.template_version_id
    left join vessels ves on ves.id = r.vessel_id
    left join users cu on cu.id = r.created_by
    left join roles cr on cr.key = r.waiting_role`;

function toRecord(r: Record<string, any>) {
  return {
    id: r.id, reference: r.reference, status: r.status, values: r.values,
    template: { id: r.template_id, code: r.code, starterKey: r.starter_key as string | null, title: r.title, side: r.side, departmentCode: r.department_code, category: r.category },
    templateVersion: { id: r.version_id, number: r.version },
    vessel: r.vessel_id ? { id: r.vessel_id, name: r.vessel_name, code: r.vessel_code } : null,
    waitingOn: r.waiting_role ? { roleKey: r.waiting_role, roleName: r.waiting_role_name, step: r.waiting_step + 1, of: r.review_chain.length } : null,
    reviewChain: r.review_chain as string[],
    raisedFromRecordId: r.raised_from_record_id,
    createdBy: { id: r.created_by, name: r.created_by_name, roleKey: r.created_role },
    createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
    submittedAt: r.submitted_at?.toISOString() ?? null, closedAt: r.closed_at?.toISOString() ?? null, voidReason: r.void_reason,
    filledAt: r.filled_at?.toISOString() ?? null, clockSuspect: r.clock_suspect as boolean,
  };
}
type FormRecord = ReturnType<typeof toRecord> & { fields: FieldDef[] };

async function loadVisible(tx: Tx, viewer: Viewer, id: string): Promise<FormRecord> {
  const params: unknown[] = [id];
  const vis = visibleRecordsSql(viewer, params);
  const { rows } = await tx.query(`${SELECT} where r.id = $1 and ${vis}`, params);
  // Not found and not allowed look the same, so ids cannot be probed.
  if (!rows[0]) throw notFound('Form record not found');
  return { ...toRecord(rows[0]), fields: rows[0].fields };
}

/** Index of the next review step after `from`, skipping steps that are the author's own role. -1 when none is left. */
export function nextStep(chain: string[], from: number, authorRole: string): number {
  for (let i = from + 1; i < chain.length; i++) if (chain[i] !== authorRole) return i;
  return -1;
}

/** The next review step. QHSE forms also pass over positions that nobody holds. */
async function stepAfter(tx: Tx, rec: FormRecord, from: number): Promise<{ step: number; skipped: string[] }> {
  const step = nextStep(rec.reviewChain, from, rec.createdBy.roleKey);
  if (step === -1 || !passesOverVacant(rec.template.starterKey)) return { step, skipped: [] };
  return firstHeldStep(tx, rec.reviewChain, step, rec.createdBy.roleKey);
}

/** Ties the files in the answers to the record, so whoever reads the record can open them. */
async function attachAnswers(tx: Tx, who: RequestIdentity, rec: FormRecord): Promise<void> {
  const answers = rec.fields.filter((x) => x.type === 'file' && Array.isArray(rec.values[x.key]));
  if (!answers.length) return;
  const values: Record<string, unknown> = { ...rec.values };
  for (const { key } of answers) {
    values[key] = await attachFiles(tx, who, (rec.values[key] as FileAnswer).map((x) => x.fileId), 'form_record', rec.id);
  }
  await tx.query('update form_records set "values" = $2 where id = $1', [rec.id, JSON.stringify(values)]);
}

/** The caller, plus the device clock when the write came from the offline outbox. */
type Actor = RequestIdentity & { device: DeviceTime | null; deviceTime: string | null };
function actor(req: { identity(): RequestIdentity } & Parameters<typeof deviceTimeOf>[0]): Actor {
  const device = deviceTimeOf(req);
  return { ...req.identity(), device, deviceTime: device?.at ?? null };
}

async function addEvent(tx: Tx, who: Actor, recordId: string, action: string,
  extra: { comment?: string | null; toUserId?: string; linkedRecordId?: string } = {}) {
  await tx.query(
    `insert into form_record_events
       (client_id, record_id, actor_user_id, actor_role, action, comment, to_user_id, linked_record_id, device_time, device_ahead_seconds)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [who.clientId, recordId, who.userId, who.roleKey, action, extra.comment ?? null, extra.toUserId ?? null,
      extra.linkedRecordId ?? null, who.deviceTime, who.device?.aheadSeconds ?? null],
  );
  if (who.device?.aheadSeconds) await tx.query('update form_records set clock_suspect = true where id = $1', [recordId]);
}

async function noteSkipped(tx: Tx, who: Actor, recordId: string, skipped: string[]) {
  if (skipped.length) await addEvent(tx, who, recordId, 'commented', { comment: `Nobody holds this position, so it was passed over: ${skipped.join(', ')}` });
}

/** A circular goes to the ships at the moment it is approved, in the same transaction. */
async function publish(tx: Tx, who: Actor, rec: FormRecord) {
  if (rec.template.starterKey !== CIRCULAR) return;
  const ships = await sendToShips(tx, who, rec.id, rec.vessel?.id ?? null);
  await addEvent(tx, who, rec.id, 'sent', { comment: `Sent to ${ships} ${ships === 1 ? 'ship' : 'ships'}` });
}

/** The office talks about a circular in its own history; a ship answers by signing, or with a form of its own. */
function officeOnly(viewer: Viewer, rec: FormRecord) {
  if (isShipCopy(viewer, rec.template.starterKey)) throw forbidden('A circular can only be read and signed on board');
}

async function loadHistory(tx: Tx, recordId: string) {
  const { rows } = await tx.query(
    `select e.id::text, e.occurred_at, e.device_time, e.device_ahead_seconds, e.action, e.comment, e.actor_role, ro.name as actor_role_name,
            u.full_name as actor_name, tu.full_name as to_name, e.linked_record_id, lr.reference as linked_reference
       from form_record_events e
       join users u on u.id = e.actor_user_id
       left join roles ro on ro.key = e.actor_role
       left join users tu on tu.id = e.to_user_id
       left join form_records lr on lr.id = e.linked_record_id
      where e.record_id = $1 order by e.id`, [recordId],
  );
  return rows.map((e) => ({
    id: e.id, at: e.occurred_at.toISOString(), deviceAt: e.device_time?.toISOString() ?? null, deviceAheadSeconds: e.device_ahead_seconds, action: e.action, comment: e.comment,
    by: { name: e.actor_name, roleKey: e.actor_role, roleName: e.actor_role_name },
    forwardedTo: e.to_name, linkedRecord: e.linked_record_id ? { id: e.linked_record_id, reference: e.linked_reference } : null,
  }));
}

function audit(tx: Tx, who: Actor, rec: FormRecord, action: string, before: unknown, after: unknown, why?: string | null) {
  return recordAudit(tx, who, {
    entityType: 'form_record', entityId: rec.id, entityRef: rec.reference, action, reason: why ?? null,
    before: before === undefined ? undefined : before, after, deviceTime: who.deviceTime,
  });
}

const strip = (r: FormRecord) => { const { fields: _f, ...rest } = r; return rest; };

export function registerFormRecordRoutes(app: FastifyInstance, db: Db): void {
  /** Start a form. Saved as a draft; nothing is sent until it is submitted. */
  app.post('/api/v2/forms/records', async (req, reply) => {
    const who = actor(req);
    const body = parse(z.object({
      /** Made on the device when filled offline, so a repeated send finds the same record. */
      id: uuid.optional(),
      templateId: uuid, vesselId: uuid.optional(), values, raisedFromRecordId: uuid.optional(),
    }), req.body);
    let replayed = false;
    const created = await withContext(db, who, async (tx) => {
      const viewer = await loadViewer(tx, who);
      if (body.id) {
        const prior = await tx.query<{ created_by: string }>('select created_by from form_records where id = $1', [body.id]);
        if (prior.rows[0]) {
          if (prior.rows[0].created_by !== who.userId) throw conflict('A form with this id already exists');
          replayed = true;
          return strip(await loadVisible(tx, viewer, body.id));
        }
      }
      const { rows } = await tx.query(
        `select t.id, t.side, t.status, t.title, t.starter_key, v.id as version_id, v.fields, v.filled_by
           from form_templates t
           join lateral (select * from form_template_versions x where x.template_id = t.id order by x.version desc limit 1) v on true
          where t.id = $1`, [body.templateId],
      );
      const t = rows[0];
      if (!t) throw notFound('Form not found');
      if (t.status !== 'active') throw badRequest('This form has been retired');
      if (!canStart(viewer, t.filled_by)) throw forbidden(`Your role cannot fill in "${t.title}"`);
      if (t.side === 'vessel') {
        if (who.scope !== 'own_vessel') throw forbidden('Vessel forms are filled on board');
        if (!body.vesselId) throw badRequest('Choose the vessel');
      }
      if (needsVessel(t.starter_key) && !body.vesselId) throw badRequest('Choose the vessel');
      if (body.vesselId && viewer.vessels && !viewer.vessels.includes(body.vesselId)) throw forbidden('You do not work on this vessel');
      checkValues(t.fields, body.values, false);
      const source = body.raisedFromRecordId ? await loadVisible(tx, viewer, body.raisedFromRecordId) : null;

      // on conflict: the same id sent twice at once, or an id another client already holds (not visible here).
      const ins = await tx.query<{ id: string }>(
        `insert into form_records (id, client_id, template_id, template_version_id, vessel_id, "values", raised_from_record_id,
                                   created_by, created_role, filled_at)
         values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::timestamptz, now()))
         on conflict (id) do nothing returning id`,
        [body.id ?? null, who.clientId, t.id, t.version_id, body.vesselId ?? null, JSON.stringify(body.values), source?.id ?? null,
          who.userId, who.roleKey, who.deviceTime],
      );
      if (!ins.rows[0]) throw conflict('A form with this id already exists');
      const id = ins.rows[0].id;
      await addEvent(tx, who, id, 'created', { linkedRecordId: source?.id });
      if (source) await addEvent(tx, who, source.id, 'raised', { linkedRecordId: id });
      const rec = await loadVisible(tx, viewer, id);
      await audit(tx, who, rec, 'create', undefined, strip(rec));
      return strip(rec);
    });
    reply.code(replayed ? 200 : 201);
    return created;
  });

  /** Save changes to a draft or a returned record. Only its author. */
  app.patch('/api/v2/forms/records/:id', async (req) => {
    const who = actor(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ values }), req.body);
    return withContext(db, who, async (tx) => {
      const viewer = await loadViewer(tx, who);
      const before = await loadVisible(tx, viewer, id);
      if (before.createdBy.id !== who.userId) throw forbidden('Only the author can edit this form');
      if (!['draft', 'returned'].includes(before.status)) throw conflict('Only a draft or a returned form can be edited');
      checkValues(before.fields, body.values, false);
      await tx.query(`update form_records set "values" = $2, filled_at = coalesce($3::timestamptz, now()),
           clock_suspect = clock_suspect or $4, updated_at = now() where id = $1`,
        [id, JSON.stringify(body.values), who.deviceTime, Boolean(who.device?.aheadSeconds)]);
      const after = await loadVisible(tx, viewer, id);
      await audit(tx, who, after, 'update', { values: before.values }, { values: after.values });
      return strip(after);
    });
  });

  /** Submit (or resubmit after a return). Gives the record its reference number on first submit. */
  app.post('/api/v2/forms/records/:id/submit', async (req) => {
    const who = actor(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ comment: comment.optional(), differentFrom: differentFromSchema.optional() }), req.body ?? {});
    return withContext(db, who, async (tx) => {
      const viewer = await loadViewer(tx, who);
      let rec = await loadVisible(tx, viewer, id);
      if (rec.createdBy.id !== who.userId) throw forbidden('Only the author can submit this form');
      const isIncident = isIncidentForm(rec.template.starterKey);
      const inspection = isInspection(rec.template.starterKey) && rec.vessel !== null;
      if (isIncident || inspection) {
        await lockIncidents(tx, rec.vessel!.id);
        rec = await loadVisible(tx, viewer, id); // it may have been sent while this one waited
      }
      if (!['draft', 'returned'].includes(rec.status)) throw conflict('This form has already been submitted');
      checkValues(rec.fields, rec.values as Record<string, unknown>, true);
      checkOfficeForm(rec.template.starterKey, rec.values);
      checkShipForm(rec.template.starterKey, rec.values);
      checkPostedList(rec.template.starterKey, rec.values);
      checkVoyageForm(rec.template.starterKey, rec.values);
      checkOperationsForm(rec.template.starterKey, rec.values);
      checkShipCertificate(rec.template.starterKey, rec.values);
      checkStockCount(rec.template.starterKey, rec.values);
      checkBridgeForm(rec.template.starterKey, rec.values);
      checkEquipment(rec.template.starterKey, rec.values);
      checkMachineryForm(rec.template.starterKey, rec.values);
      checkLivingForm(rec.template.starterKey, rec.values);
      checkInspectionForm(rec.template.starterKey, rec.values);
      if (inspection) await checkInspectionNotRepeated(tx, { id, vesselId: rec.vessel!.id, starterKey: rec.template.starterKey!, values: rec.values });
      const restHours = await checkRestHours(tx, { id, starterKey: rec.template.starterKey, authorId: who.userId, values: rec.values });
      const month = await checkMonthlyReport(tx, { id, vesselId: rec.vessel?.id ?? null, starterKey: rec.template.starterKey, values: rec.values });
      const notRepeated = isIncident
        ? await checkNotRepeated(tx, viewer, { id, vesselId: rec.vessel!.id, starterKey: rec.template.starterKey!, values: rec.values }, body.differentFrom)
        : null;

      await attachAnswers(tx, who, rec);

      let reference = rec.reference;
      if (!reference) {
        reference = rec.template.side === 'vessel'
          ? await nextReference(tx, who.clientId, { kind: 'vessel', vesselCode: rec.vessel!.code, rank: viewer.rankCode ?? 'XX', type: rec.template.code })
          : await nextReference(tx, who.clientId, { kind: 'shore', department: rec.template.departmentCode, type: rec.template.code });
      }
      const { step, skipped } = await stepAfter(tx, rec, -1);
      if (step === -1) {
        await tx.query(
          `update form_records set reference = $2, status = 'closed', waiting_step = null, waiting_role = null,
             submitted_at = coalesce(submitted_at, now()), closed_at = now(), closed_by = $3,
             filled_at = coalesce($4::timestamptz, now()), updated_at = now() where id = $1`,
          [id, reference, who.userId, who.deviceTime],
        );
      } else {
        await tx.query(
          `update form_records set reference = $2, status = 'submitted', waiting_step = $3, waiting_role = $4,
             submitted_at = coalesce(submitted_at, now()), filled_at = coalesce($5::timestamptz, now()), updated_at = now() where id = $1`,
          [id, reference, step, rec.reviewChain[step], who.deviceTime],
        );
      }
      await addEvent(tx, who, id, 'submitted', { comment: [body.comment, notRepeated, restHours, month].filter(Boolean).join('\n') || null });
      await noteSkipped(tx, who, id, skipped);
      if (step === -1) {
        await addEvent(tx, who, id, 'closed', { comment: 'No review needed for this form' });
        await publish(tx, who, rec);
      }
      const after = await loadVisible(tx, viewer, id);
      await audit(tx, who, after, 'submit', { status: rec.status }, { status: after.status, reference, waitingOn: after.waitingOn, ...(notRepeated ? { differentFrom: body.differentFrom } : {}) });
      return strip(after);
    });
  });

  /** The reviewer whose turn it is accepts: on to the next step, or closed after the last one. */
  app.post('/api/v2/forms/records/:id/accept', async (req) => {
    const who = actor(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ comment: comment.optional() }), req.body ?? {});
    return withContext(db, who, async (tx) => {
      const viewer = await loadViewer(tx, who);
      const rec = await loadVisible(tx, viewer, id);
      const refusal = await reviewRefusal(tx, who, rec);
      if (refusal) throw forbidden(refusal);
      const { step, skipped } = await stepAfter(tx, rec, rec.waitingOn!.step - 1);
      if (step === -1) {
        await tx.query(
          `update form_records set status = 'closed', waiting_step = null, waiting_role = null, closed_at = now(), closed_by = $2,
             updated_at = now() where id = $1`, [id, who.userId],
        );
        await addEvent(tx, who, id, 'closed', { comment: body.comment });
        await publish(tx, who, rec);
      } else {
        await tx.query(
          `update form_records set status = 'under_review', waiting_step = $2, waiting_role = $3, updated_at = now() where id = $1`,
          [id, step, rec.reviewChain[step]],
        );
        await addEvent(tx, who, id, 'accepted', { comment: body.comment });
        await noteSkipped(tx, who, id, skipped);
      }
      const after = await loadVisible(tx, viewer, id).catch(() => null);
      const result = after ?? { ...strip(rec), status: step === -1 ? 'closed' : 'under_review' };
      await audit(tx, who, rec, step === -1 ? 'close' : 'accept', { status: rec.status, waitingOn: rec.waitingOn },
        { status: result.status, waitingOn: after?.waitingOn ?? null });
      return after ? strip(after) : result;
    });
  });

  /** The reviewer whose turn it is sends it back to the author, with a comment saying why. */
  app.post('/api/v2/forms/records/:id/return', async (req) => {
    const who = actor(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ comment }), req.body);
    return withContext(db, who, async (tx) => {
      const viewer = await loadViewer(tx, who);
      const rec = await loadVisible(tx, viewer, id);
      const refusal = await reviewRefusal(tx, who, rec);
      if (refusal) throw forbidden(refusal);
      await tx.query(
        `update form_records set status = 'returned', waiting_step = null, waiting_role = null, updated_at = now() where id = $1`, [id],
      );
      await addEvent(tx, who, id, 'returned', { comment: body.comment });
      await audit(tx, who, rec, 'return', { status: rec.status, waitingOn: rec.waitingOn }, { status: 'returned' }, body.comment);
      return { ...strip(rec), status: 'returned', waitingOn: null };
    });
  });

  /** Colleagues to forward to: active users of the client, by name or role, with only name and role shown. */
  app.get('/api/v2/forms/colleagues', async (req) => {
    const who = actor(req);
    const q = parse(z.object({ search: z.string().trim().min(2).max(100) }), req.query);
    return withContext(db, who, async (tx) => {
      const { rows } = await tx.query(
        `select u.id, u.full_name, r.name as role_name from users u join roles r on r.key = u.role_key
          where u.status = 'active' and u.id <> $1 and (u.full_name ilike $2 or r.name ilike $2)
          order by u.full_name limit 20`, [who.userId, `%${q.search}%`],
      );
      return { items: rows.map((u) => ({ id: u.id, name: u.full_name, roleName: u.role_name })) };
    });
  });

  /** Forward to a colleague: they can read the record and its history from now on. */
  app.post('/api/v2/forms/records/:id/forward', async (req) => {
    const who = actor(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ userId: uuid, note: comment }), req.body);
    return withContext(db, who, async (tx) => {
      const viewer = await loadViewer(tx, who);
      const rec = await loadVisible(tx, viewer, id);
      officeOnly(viewer, rec);
      const u = await tx.query<{ status: string }>('select status from users where id = $1', [body.userId]);
      if (!u.rows[0] || u.rows[0].status !== 'active') throw badRequest('Choose an active colleague');
      await tx.query(
        `insert into form_record_participants (client_id, record_id, user_id, added_by) values ($1, $2, $3, $4)
         on conflict (record_id, user_id) do nothing`, [who.clientId, id, body.userId, who.userId],
      );
      await addEvent(tx, who, id, 'forwarded', { comment: body.note, toUserId: body.userId });
      await audit(tx, who, rec, 'forward', undefined, { toUserId: body.userId, note: body.note });
      return { history: await loadHistory(tx, id) };
    });
  });

  /** A comment on the record's history thread, by anyone who can see it. */
  app.post('/api/v2/forms/records/:id/comments', async (req, reply) => {
    const who = actor(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ comment }), req.body);
    const result = await withContext(db, who, async (tx) => {
      const viewer = await loadViewer(tx, who);
      const rec = await loadVisible(tx, viewer, id);
      officeOnly(viewer, rec);
      await addEvent(tx, who, id, 'commented', { comment: body.comment });
      await audit(tx, who, rec, 'comment', undefined, { comment: body.comment });
      return { history: await loadHistory(tx, id) };
    });
    reply.code(201);
    return result;
  });

  /** The Master signs that a circular was read on board; an officer of the watch signs the Master's orders. */
  app.post('/api/v2/forms/records/:id/acknowledge', async (req) => {
    const who = actor(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withContext(db, who, async (tx) => {
      const viewer = await loadViewer(tx, who);
      const rec = await loadVisible(tx, viewer, id);
      if (isOrder(rec.template.starterKey)) {
        if (!signsOrders(who.roleKey)) throw forbidden('Only the officers of the watch sign the orders');
        if (rec.status !== 'closed') throw conflict('These orders were withdrawn');
        await tx.query('select 1 from form_records where id = $1 for update', [id]); // two clicks, one signature
        const mine = (await loadSignatures(tx, id, rec.vessel!.id)).find((s) => s.userId === who.userId);
        if (mine?.at) throw conflict('You already signed these orders');
        await addEvent(tx, who, id, 'acknowledged', {});
        await audit(tx, who, rec, 'acknowledge', undefined, { orders: rec.reference });
        return { signatures: await loadSignatures(tx, id, rec.vessel!.id) };
      }
      if (rec.template.starterKey !== CIRCULAR) throw badRequest('Only a circular or orders are signed as read');
      if (who.roleKey !== SIGNS_ON_BOARD) throw forbidden('Only the Master signs for the ship');
      if (rec.status !== 'closed') throw conflict('This circular was withdrawn');
      const signed = await signOnBoard(tx, viewer, id);
      if (!signed.length) throw conflict('This circular is already signed for your ship');
      const text = `Read on board ${signed.join(', ')}`;
      await addEvent(tx, who, id, 'acknowledged', { comment: text });
      await audit(tx, who, rec, 'acknowledge', undefined, { ships: signed });
      return { receipts: await loadReceipts(tx, viewer, id) };
    });
  });

  /** Cancel a record that should not exist. Kept, marked void, with the reason. */
  app.post('/api/v2/forms/records/:id/void', async (req) => {
    const who = actor(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ reason }), req.body);
    return withContext(db, who, async (tx) => {
      const viewer = await loadViewer(tx, who);
      const rec = await loadVisible(tx, viewer, id);
      if (rec.status === 'void') throw conflict('This form is already void');
      const authorUnsent = rec.createdBy.id === who.userId && ['draft', 'returned'].includes(rec.status);
      if (!authorUnsent) requireTemplateOwner(who);
      await tx.query(
        `update form_records set status = 'void', void_reason = $2, waiting_step = null, waiting_role = null,
           updated_at = now() where id = $1`, [id, body.reason],
      );
      await addEvent(tx, who, id, 'voided', { comment: body.reason });
      await audit(tx, who, rec, 'void', { status: rec.status }, { status: 'void' }, body.reason);
      return strip(await loadVisible(tx, viewer, id));
    });
  });

  /** One record with its form layout and its full history from opening to closing. */
  app.get('/api/v2/forms/records/:id', async (req) => {
    const who = actor(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withContext(db, who, async (tx) => {
      const viewer = await loadViewer(tx, who);
      const rec = await loadVisible(tx, viewer, id);
      const params: unknown[] = [id];
      const vis = visibleRecordsSql(viewer, params);
      const receipts = rec.template.starterKey === CIRCULAR ? await loadReceipts(tx, viewer, id) : [];
      if (isShipCopy(viewer, rec.template.starterKey)) {
        // The circular without the names, comments and follow-up of the office.
        return { ...strip(rec), fields: rec.fields, history: [], raisedRecords: [], canEdit: false, canReview: false,
          receipts, canAcknowledge: canSign(viewer, rec.status, receipts), shipCopy: true };
      }
      const signatures = isOrder(rec.template.starterKey) && rec.status === 'closed' ? await loadSignatures(tx, id, rec.vessel!.id) : [];
      const raised = await tx.query(`${SELECT} where r.raised_from_record_id = $1 and ${vis} order by r.created_at`, params);
      return {
        ...strip(rec),
        fields: rec.fields,
        history: await loadHistory(tx, id),
        raisedRecords: raised.rows.map((r) => { const x = toRecord(r); return { id: x.id, reference: x.reference, title: x.template.title, status: x.status }; }),
        canEdit: rec.createdBy.id === who.userId && ['draft', 'returned'].includes(rec.status),
        canReview: (await reviewRefusal(tx, who, rec)) === null,
        receipts, signatures, canAcknowledge: signatures.some((s) => s.userId === who.userId && !s.at), shipCopy: false,
      };
    });
  });

  /**
   * The records table of the hub. Filters match the screen: department / category tab,
   * form, status, vessel, dates, search on reference or form title, and
   * "waiting on me" for the inbox and dashboard.
   */
  app.get('/api/v2/forms/records', async (req) => {
    const who = actor(req);
    const q = parse(pageQuery.extend({
      side: z.enum(['vessel', 'office']).optional(),
      departmentCode: z.string().regex(/^[A-Z]{3}$/).optional(),
      category: z.string().trim().max(60).optional(),
      templateId: uuid.optional(),
      status: z.enum(STATUSES).optional(),
      vesselId: uuid.optional(),
      from: isoDateTime.optional(),
      to: isoDateTime.optional(),
      waitingOnMe: z.enum(['true', 'false']).optional(),
      mine: z.enum(['true', 'false']).optional(),
      /** Sent forms I wrote, took a step on or was sent, or that my position reviews. For the Live Inbox. */
      involvesMe: z.enum(['true', 'false']).optional(),
      open: z.enum(['true', 'false']).optional(),
      /** Starter form keys, separated by commas. For a portal screen that shows one kind of record. */
      starterKeys: z.string().regex(/^[a-z0-9,-]{1,600}$/).optional(),
      /** Leaves out drafts, and drafts cancelled before they were sent. */
      sent: z.enum(['true', 'false']).optional(),
    }), req.query);
    return withContext(db, who, async (tx) => {
      const viewer = await loadViewer(tx, who);
      const params: unknown[] = [];
      const where = [visibleRecordsSql(viewer, params)];
      const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
      if (q.side) add('t.side = ?', q.side);
      if (q.departmentCode) add('t.department_code = ?', q.departmentCode);
      if (q.category) add('t.category = ?', q.category);
      if (q.templateId) add('r.template_id = ?', q.templateId);
      if (q.status) add('r.status = ?', q.status);
      if (q.vesselId) add('r.vessel_id = ?', q.vesselId);
      if (q.from) add('r.created_at >= ?', q.from);
      if (q.to) add('r.created_at < ?', q.to);
      if (q.search) add('(r.reference ilike ? or t.title ilike ?)', `%${q.search}%`);
      if (q.waitingOnMe === 'true') add('r.waiting_role = ?', who.roleKey);
      if (q.mine === 'true') add('r.created_by = ?', who.userId);
      if (q.involvesMe === 'true') {
        add(`r.submitted_at is not null and (r.created_by = ?
          or exists (select 1 from form_record_events e where e.record_id = r.id and e.actor_user_id = ?)
          or exists (select 1 from form_record_participants fp where fp.record_id = r.id and fp.user_id = ?))`, who.userId);
        const involved = where.pop()!;
        params.push(who.roleKey);
        where.push(`r.submitted_at is not null and (${involved} or $${params.length} = any(v.review_chain))`);
      }
      if (q.starterKeys) add('t.starter_key = any(?::text[])', q.starterKeys.split(','));
      if (q.sent) where.push(`r.submitted_at is ${q.sent === 'true' ? 'not ' : ''}null`);
      if (q.open) where.push(`${q.open === 'true' ? '' : 'not '}(r.status in ('submitted', 'under_review', 'returned'))`);
      const whereSql = `where ${where.join(' and ')}`;
      const total = await tx.query<{ n: string }>(
        `select count(*) as n from form_records r join form_templates t on t.id = r.template_id
           join form_template_versions v on v.id = r.template_version_id ${whereSql}`, params,
      );
      params.push(q.pageSize, (q.page - 1) * q.pageSize);
      const { rows } = await tx.query(
        `${SELECT} ${whereSql} order by r.updated_at desc limit $${params.length - 1} offset $${params.length}`, params,
      );
      return { items: rows.map(toRecord), page: q.page, pageSize: q.pageSize, total: Number(total.rows[0]!.n) };
    });
  });
}
