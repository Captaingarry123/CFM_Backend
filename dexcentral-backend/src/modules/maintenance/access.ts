/**
 * Who may do what in the planned maintenance of a ship. All rules in one file.
 *
 *   read             everyone on board; ashore Technical, QHSE, directors and Risk & Compliance,
 *                    each for the vessels they may see
 *   equipment, plans the head of the department on board, the Master, and Technical ashore
 *   ease a plan      a plan that is statutory or priority A gets a longer interval, a lower
 *                    priority or is retired only by Technical ashore, because the head of
 *                    department would be deciding on their own overdue work
 *   report hours     everyone on board
 *   raise a job      everyone on board, and Technical ashore
 *   close a job      the rank it is for, or anyone above that rank on board. Never from ashore:
 *                    whoever closes a job says they did it or stood next to it
 *   verify           see verifierFor
 */
import type { Tx } from '../../db/pool.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { visibleVesselIds } from '../../shared/permissions.js';
import { loadReportingLine } from '../management/reporting-line.js';

export const DEPARTMENTS = ['deck', 'engine', 'elec', 'bridge', 'catering', 'shared'] as const;
export type Department = (typeof DEPARTMENTS)[number];

const TECHNICAL_ASHORE = ['tech-director', 'assist-technical-manager', 'tech-superintendent', 'port-engineer'];
/** Departments a rank plans the maintenance of. */
const PLANS_FOR: Record<string, readonly Department[]> = {
  master: DEPARTMENTS,
  'chief-engineer': ['engine', 'elec', 'shared'],
  'second-engineer': ['engine', 'elec', 'shared'],
  'chief-officer': ['deck', 'bridge', 'catering', 'shared'],
};
/** Who verifies the work of a department, first choice first. */
const VERIFIERS: Record<Department, string[]> = {
  engine: ['chief-engineer', 'master'],
  elec: ['chief-engineer', 'master'],
  deck: ['chief-officer', 'master'],
  catering: ['chief-officer', 'master'],
  bridge: ['master', 'chief-officer'],
  shared: ['master', 'chief-engineer', 'chief-officer'],
};

export const isAboard = (who: RequestIdentity) => who.departmentCode === 'VSL';
export const isTechnicalAshore = (who: RequestIdentity) => TECHNICAL_ASHORE.includes(who.roleKey);
export const planDepartments = (who: RequestIdentity): readonly Department[] =>
  (isTechnicalAshore(who) ? DEPARTMENTS : PLANS_FOR[who.roleKey] ?? []);

/** Vessels whose maintenance this person may read. null = all of the client. */
export async function readableVessels(tx: Tx, who: RequestIdentity): Promise<string[] | null> {
  if (who.isClientAdmin || who.readsAllDepartments) return null;
  if (!['VSL', 'TEC', 'QHS'].includes(who.departmentCode) && !['md-director', 'fleet-director'].includes(who.roleKey)) {
    throw forbidden('Your position does not work with the maintenance of ships');
  }
  return visibleVesselIds(tx, who);
}

/** 404, not 403, so that ids cannot be probed. */
export async function assertVesselReadable(tx: Tx, who: RequestIdentity, vesselId: string): Promise<void> {
  const mine = await readableVessels(tx, who);
  const exists = await tx.query('select 1 from vessels where id = $1', [vesselId]);
  if (!exists.rowCount || (mine && !mine.includes(vesselId))) throw notFound('Vessel not found');
}

/** Entity types in the audit trail, with their table. */
export const MAINTENANCE_ENTITIES: Record<string, string> = { pms_equipment: 'pms_equipment', pms_plan: 'pms_plans', maintenance_job: 'pms_jobs' };

/** For the History panel. */
export async function assertMaintenanceAuditVisible(tx: Tx, who: RequestIdentity, entityType: string, id: string): Promise<void> {
  const { rows } = await tx.query<{ vessel_id: string }>(`select vessel_id from ${MAINTENANCE_ENTITIES[entityType]} where id::text = $1`, [id]);
  if (!rows[0]) throw notFound();
  await assertVesselReadable(tx, who, rows[0].vessel_id);
}

export function assertMayPlan(who: RequestIdentity, department?: Department): void {
  const mine = planDepartments(who);
  if (!mine.length || (department && !mine.includes(department))) {
    throw forbidden('Only the head of this department on board, the Master or Technical ashore can do this');
  }
}

export function assertMayRaise(who: RequestIdentity): void {
  if (!isAboard(who) && !isTechnicalAshore(who)) throw forbidden('Jobs are raised on board or by Technical');
}

/** A plan or job is for a rank on board. */
export async function assertRank(tx: Tx, roleKey: string): Promise<void> {
  const { rowCount } = await tx.query(`select 1 from roles where key = $1 and department_code = 'VSL'`, [roleKey]);
  if (!rowCount) throw badRequest('Choose a rank on board');
}

export async function mayCloseJob(tx: Tx, who: RequestIdentity, jobRole: string): Promise<boolean> {
  if (!isAboard(who)) return false;
  const { rows } = await tx.query<{ key: string }>(
    `with recursive above as (
       select key, reports_to from roles where key = $1
       union select r.key, r.reports_to from roles r join above a on r.key = a.reports_to)
     select key from above`, [jobRole]);
  return rows.some((r) => r.key === who.roleKey);
}

/**
 * The position that verifies a job: the head of the department, unless they did it
 * themselves or nobody on board holds that position, then the next one. With nobody
 * else on board it goes to the Technical Superintendent.
 */
export async function verifierFor(tx: Tx, who: RequestIdentity, vesselId: string, department: Department): Promise<string> {
  const { rows } = await tx.query<{ role_key: string }>(
    `select distinct role_key from users u
      where role_key = any($1) and status = 'active' and id <> $2 and now() >= access_valid_from
        and (access_valid_until is null or now() < access_valid_until) and $3::uuid in (select app_visible_vessel_ids(u.id))`,
    [VERIFIERS[department], who.userId, vesselId]);
  const aboard = VERIFIERS[department].find((role) => role !== who.roleKey && rows.some((r) => r.role_key === role));
  const role = aboard ?? (await loadReportingLine(tx, vesselId)).filled('tech-superintendent')?.role;
  if (!role) throw badRequest('Nobody else on board or in Technical has a login to verify this job; ask a client administrator');
  return role;
}
