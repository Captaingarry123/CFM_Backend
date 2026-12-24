/**
 * Who a person reports to today, as a position and, where a team says so, by name.
 *
 * Starts from roles.reports_to and corrects it for real companies:
 *   - a team member's work goes to their team lead by name, not to everybody who
 *     holds the lead's position (a company has many technical superintendents);
 *   - a position nobody holds is skipped, so work never waits on an empty chair;
 *   - for work about one vessel, a holder counts only if they may see that vessel.
 */
import type { Tx } from '../../db/pool.js';

export interface Destination { role: string; userId: string | null }
interface Role { name: string; reportsTo: string | null }

export interface ReportingLine {
  roles: Map<string, Role>;
  /** `role` itself when somebody can take it, otherwise the next position up that has somebody. */
  filled(role: string | null, exceptUserId?: string): Destination | null;
  /** The manager of a person, or of a position when no user is given. */
  managerOf(role: string, userId?: string): Destination | null;
}

export async function loadReportingLine(tx: Tx, vesselId: string | null = null): Promise<ReportingLine> {
  const roleRows = await tx.query<{ key: string; name: string; reports_to: string | null }>('select key, name, reports_to from roles');
  const roles = new Map(roleRows.rows.map((r) => [r.key, { name: r.name, reportsTo: r.reports_to }]));

  const holderRows = await tx.query<{ id: string; role_key: string }>(
    `select u.id, u.role_key from users u join roles r on r.key = u.role_key
      where u.status = 'active' and now() >= u.access_valid_from and (u.access_valid_until is null or now() < u.access_valid_until)
        and r.department_code not in ('VSL', 'EXT', 'ADM')
        and ($1::uuid is null or r.scope = 'fleet' or $1::uuid in (select app_visible_vessel_ids(u.id)))`, [vesselId]);
  const holders = new Map<string, string[]>();
  const roleOf = new Map<string, string>();
  for (const h of holderRows.rows) {
    holders.set(h.role_key, [...(holders.get(h.role_key) ?? []), h.id]);
    roleOf.set(h.id, h.role_key);
  }

  const leadRows = await tx.query<{ user_id: string; lead: string }>(
    `select m.user_id, t.lead_user_id as lead from team_members m join teams t on t.id = m.team_id
      where t.lead_user_id is not null and t.lead_user_id <> m.user_id order by t.name`);

  const filled = (role: string | null, exceptUserId?: string): Destination | null => {
    for (let key = role; key; key = roles.get(key)?.reportsTo ?? null) {
      if ((holders.get(key) ?? []).some((id) => id !== exceptUserId)) return { role: key, userId: null };
    }
    return null;
  };
  return {
    roles,
    filled,
    managerOf(role, userId) {
      const above = roles.get(role)?.reportsTo ?? null;
      const lead = leadRows.rows.find((r) => r.user_id === userId && roleOf.get(r.lead) === above)?.lead;
      return above && lead ? { role: above, userId: lead } : filled(above, userId);
    },
  };
}
