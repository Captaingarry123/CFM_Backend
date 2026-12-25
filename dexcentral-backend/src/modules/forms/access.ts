/**
 * Who may see, start and act on forms. Every rule about form access is in this
 * file so it can be reviewed in one place.
 *
 * Seeing a record
 *   - Client admins: everything.
 *   - Anyone the record was forwarded to, and its author.
 *   - Vessel records: only on vessels the user may see (visibleVesselIds), and then
 *       shipboard heads of department (Master, Chief Officer, Chief Engineer,
 *       Second Engineer): every record of their vessel;
 *       A crew appraisal, a complaint or a welfare request is about a person, and a security log must be
 *       kept from people who do not need it (ISPS Code A/10.4), so on board only its
 *       author, the Master and the rank it waits on see it;
 *       other ranks: their own records and records waiting on their rank;
 *       whoever counts a store, checks equipment, takes readings or writes a daily report: every accepted one, also by the person before them;
 *       everyone on board: a muster list or watch schedule once it was accepted, weather observations, the menu, work plans and the welfare fund;
 *       officers of the watch: also the Master's orders, voyage and cargo plans once accepted, and the other
 *       voyage and cargo records once sent;
 *       shore staff: records whose review chain includes their department,
 *       plus directors and the DPA (level 1-2), who oversee every department.
 *     So a crewing officer does not see engine-room permits, and an office
 *     superintendent sees only the vessels in their portfolio.
 *   - Office records: users of the form's department, plus directors and the DPA.
 *     A safety circular, once approved: also everyone on board the ships it was sent to.
 *
 * Starting a form: the user's role must be in the version's filled_by list.
 * Vessel forms are started only on board, for the user's own vessel. Office
 * staff review vessel forms; they never fill them in the ship's name.
 *
 * Changing templates (the client's controlled SMS forms): client admin, DPA or
 * QHSE manager.
 */
import type { Tx } from '../../db/pool.js';
import { forbidden, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { visibleVesselIds } from '../../shared/permissions.js';
import { ORDERS } from './orders.js';
import { BRIDGE_SHARED, WEATHER } from './bridge-forms.js';
import { EQUIPMENT_CHECKS } from './equipment-checks.js';
import { MACHINERY_SHARED } from './machinery-forms.js';
import { LIVING_POSTED, LIVING_SHARED, WELFARE_REQUEST } from './living-forms.js';
import { POSTED } from './posted-lists.js';
import { STOCK } from './stock-counts.js';
import { WATCH_READS_ACCEPTED, WATCH_READS_SENT } from './voyage-forms.js';

const WATCH_OFFICERS = ['second-officer', 'third-officer'];
/** Everyone on board reads these once they are closed. */
const READ_BY_ALL = [...POSTED, WEATHER, ...LIVING_POSTED];
/** Whoever fills these in reads the accepted ones before theirs. */
const READ_BY_FILLERS = [...STOCK, ...EQUIPMENT_CHECKS, ...BRIDGE_SHARED, ...MACHINERY_SHARED, ...LIVING_SHARED];
export const SHIPBOARD_HEADS = ['master', 'chief-officer', 'chief-engineer', 'second-engineer'];
/** About a named person, or about security: not for the other heads of department on board. */
export const CONFIDENTIAL = ['crew-appraisal', 'onboard-complaint', 'security-log', WELFARE_REQUEST];
const TEMPLATE_OWNERS = ['dpa', 'qhse-manager'];

export interface Viewer {
  who: RequestIdentity;
  level: number;
  rankCode: string | null;
  /** null = every vessel of the client */
  vessels: string[] | null;
}

export async function loadViewer(tx: Tx, who: RequestIdentity): Promise<Viewer> {
  const { rows } = await tx.query<{ level: number; rank_code: string | null }>(
    'select level, rank_code from roles where key = $1', [who.roleKey],
  );
  return { who, level: rows[0]!.level, rankCode: rows[0]!.rank_code, vessels: await visibleVesselIds(tx, who) };
}

export function requireTemplateOwner(who: RequestIdentity): void {
  if (who.isClientAdmin || TEMPLATE_OWNERS.includes(who.roleKey)) return;
  throw forbidden('Only the DPA, the QHSE manager or a client administrator can change forms');
}

/**
 * SQL condition limiting form_records r (joined with form_templates t and
 * form_template_versions v) to what the viewer may see. Appends its values to
 * params, so it composes with the caller's own filters. `circulars: false` leaves out
 * what a ship sees only because a circular was sent to it, for the office's own history.
 */
export function visibleRecordsSql(viewer: Viewer, params: unknown[], { circulars = true } = {}): string {
  const { who } = viewer;
  const p = (value: unknown) => { params.push(value); return `$${params.length}`; };
  const me = p(who.userId);
  // Drafts are private to their author until submitted, and stay private if cancelled unsent.
  const notOthersDraft = `(r.submitted_at is not null or r.created_by = ${me})`;
  if (who.isClientAdmin) return notOthersDraft;
  const mine = `(r.created_by = ${me} or exists (select 1 from form_record_participants fp where fp.record_id = r.id and fp.user_id = ${me}))`;
  const senior = viewer.level <= 2 && who.departmentCode !== 'VSL';
  const onMyVessels = viewer.vessels ? `r.vessel_id = any(${p(viewer.vessels)}::uuid[])` : 'true';

  const onWatch = WATCH_OFFICERS.includes(who.roleKey);
  let vesselRule: string;
  if (who.scope === 'own_vessel') {
    vesselRule = who.roleKey === 'master' ? onMyVessels : SHIPBOARD_HEADS.includes(who.roleKey)
      ? `(${onMyVessels} and (r.waiting_role = ${p(who.roleKey)} or coalesce(t.starter_key, '') <> all(${p(CONFIDENTIAL)}::text[])))`
      : `(${onMyVessels} and (r.waiting_role = ${p(who.roleKey)} or (r.status = 'closed' and t.starter_key = any(${p(onWatch ? [...READ_BY_ALL, ...ORDERS, ...WATCH_READS_ACCEPTED] : READ_BY_ALL)}::text[]))
          or (r.status = 'closed' and t.starter_key = any(${p(READ_BY_FILLERS)}::text[]) and ${p(who.roleKey)} = any(v.filled_by))${
          onWatch ? ` or t.starter_key = any(${p(WATCH_READS_SENT)}::text[])` : ''}))`;
  } else if (senior) {
    vesselRule = onMyVessels;
  } else {
    vesselRule = `(${onMyVessels} and exists (select 1 from roles rr where rr.key = any(v.review_chain) and rr.department_code = ${p(who.departmentCode)}))`;
  }
  // Office records may name a vessel (an inspection report, an NCR); they stay
  // with the department that owns the form. Ship staff never see office records
  // unless forwarded to them, or a circular that was sent to their ship.
  let officeRule: string;
  if (who.scope === 'own_vessel') {
    officeRule = circulars
      ? `exists (select 1 from circular_receipts cr where cr.record_id = r.id and cr.vessel_id = any(${p(viewer.vessels ?? [])}::uuid[]))`
      : 'false';
  }
  else if (senior) officeRule = 'true';
  else officeRule = `t.department_code = ${p(who.departmentCode)}`;
  return `(${notOthersDraft} and (${mine} or (t.side = 'vessel' and ${vesselRule}) or (t.side = 'office' and ${officeRule})))`;
}

export function canStart(viewer: Viewer, filledBy: string[]): boolean {
  return filledBy.includes(viewer.who.roleKey);
}

/** For modules that keep something with a record, such as files: throws not found unless the caller may read the record. */
export async function assertFormReadable(tx: Tx, who: RequestIdentity, recordId: string): Promise<void> {
  const params: unknown[] = [recordId];
  const vis = visibleRecordsSql(await loadViewer(tx, who), params);
  const r = await tx.query(
    `select 1 from form_records r join form_templates t on t.id = r.template_id
       join form_template_versions v on v.id = r.template_version_id where r.id = $1 and ${vis}`, params,
  );
  if (!r.rowCount) throw notFound('Form record not found');
}

/**
 * Used by GET /api/v2/audit: the field-level history of a form record is readable
 * by whoever may see the record; a template's history by every signed-in user,
 * like the catalogue itself. Throws not found otherwise.
 */
export async function assertFormAuditVisible(tx: Tx, who: RequestIdentity, entityType: string, entityId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(entityId)) throw notFound();
  if (entityType === 'form_template') {
    const t = await tx.query('select 1 from form_templates where id = $1', [entityId]);
    if (!t.rowCount) throw notFound();
    return;
  }
  const viewer = await loadViewer(tx, who);
  const params: unknown[] = [entityId];
  const vis = visibleRecordsSql(viewer, params, { circulars: false });
  const r = await tx.query(
    `select 1 from form_records r join form_templates t on t.id = r.template_id
       join form_template_versions v on v.id = r.template_version_id where r.id = $1 and ${vis}`, params,
  );
  if (!r.rowCount) throw notFound();
}
