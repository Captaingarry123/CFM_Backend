/** The signed-in user's own profile and the vessels they work on today. */
import type { FastifyInstance } from 'fastify';
import { withContext } from '../../db/context.js';
import type { Db } from '../../db/pool.js';

export function registerMeRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/v2/me', async (req) => {
    const who = req.identity();
    return withContext(db, who, async (tx) => {
      const { rows } = await tx.query(
        `select u.id, u.email, u.full_name, u.role_key, r.name as role_name, r.department_code, r.scope,
                u.access_valid_from, u.access_valid_until
           from users u join roles r on r.key = u.role_key where u.id = $1`, [who.userId],
      );
      const u = rows[0]!;
      return {
        id: u.id, email: u.email, fullName: u.full_name, roleKey: u.role_key, roleName: u.role_name,
        departmentCode: u.department_code, scope: u.scope,
        accessValidFrom: u.access_valid_from.toISOString(), accessValidUntil: u.access_valid_until?.toISOString() ?? null,
      };
    });
  });

  /** Fleet roles: all vessels. Portfolio roles: own vessels (unless on leave), vessels covered today, and, for team leads, the team's vessels. */
  app.get('/api/v2/me/vessels', async (req) => {
    const who = req.identity();
    return withContext(db, who, async (tx) => {
      if (who.scope === 'fleet') {
        const { rows } = await tx.query(`select id, code, imo, name from vessels where status = 'active' order by name`);
        return { scope: who.scope, items: rows.map((v) => ({ ...v, coveringForUserId: null })) };
      }
      const { rows } = await tx.query(
        `select distinct v.id, v.code, v.imo, v.name, c.covering_for_user_id, cu.full_name as covering_for_name
           from vessels v
           left join vessel_assignments c on c.vessel_id = v.id and c.user_id = $1 and c.kind = 'cover' and c.ended_at is null
                and now() >= c.valid_from and now() < c.valid_until
           left join users cu on cu.id = c.covering_for_user_id
          where v.id in (select app_visible_vessel_ids($1))
          order by v.name`, [who.userId],
      );
      return {
        scope: who.scope,
        items: rows.map((v) => ({ id: v.id, code: v.code, imo: v.imo, name: v.name, coveringForUserId: v.covering_for_user_id, coveringForName: v.covering_for_name })),
      };
    });
  });
}
