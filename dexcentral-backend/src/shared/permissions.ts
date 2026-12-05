/**
 * Permission checks that are not about tenancy (tenancy is enforced by the
 * database). Kept in one file so every rule about "who may do what" is in one
 * place and easy to review.
 */
import type { Tx } from '../db/pool.js';
import { forbidden } from './errors.js';
import type { RequestIdentity } from './identity.js';

export function requireClientAdmin(who: RequestIdentity): void {
  if (!who.isClientAdmin) throw forbidden('Only a client administrator can do this');
}

/**
 * Client admins, or managers and superintendents (role level 1 to 4) of the
 * department that owns the area, e.g. a Crewing Manager or Crew Superintendent
 * setting leave cover for a crewing officer.
 */
export async function requireAreaManager(tx: Tx, who: RequestIdentity, areaCode: string): Promise<void> {
  if (who.isClientAdmin) return;
  const { rows } = await tx.query<{ ok: boolean }>(
    `select (r.department_code = a.department_code and r.level <= 4) as ok
       from roles r, assignment_areas a where r.key = $1 and a.code = $2`, [who.roleKey, areaCode],
  );
  if (!rows[0]?.ok) throw forbidden('Only a manager of this department or a client administrator can do this');
}

/** Vessel ids the user may see. null means all vessels of the client (fleet scope). */
export async function visibleVesselIds(tx: Tx, who: RequestIdentity): Promise<string[] | null> {
  if (who.scope === 'fleet') return null;
  const { rows } = await tx.query<{ id: string }>('select app_visible_vessel_ids($1) as id', [who.userId]);
  return rows.map((r) => r.id);
}
