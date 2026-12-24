/**
 * Lists the fixed lookup tables the admin panel needs to build its forms:
 * departments, assignment areas and roles (with the area each role owns vessels in).
 * These tables are the same for every client, so nothing here is tenant-specific,
 * but the route still requires a signed-in user.
 */
import type { FastifyInstance } from 'fastify';
import type { Db } from '../../db/pool.js';
import { withContext } from '../../db/context.js';

export function registerReferenceDataRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/v2/reference-data', async (req) => {
    const who = req.identity();
    return withContext(db, who, async (tx) => {
      const departments = (await tx.query('select code, name from departments order by code')).rows;
      const areas = (await tx.query(
        'select code, department_code as "departmentCode", name from assignment_areas order by code')).rows;
      const roles = (await tx.query(
        `select key, department_code as "departmentCode", name, level, scope,
                is_client_admin as "isClientAdmin", reads_all_departments as "readsAllDepartments", assignment_area as "assignmentArea"
           from roles order by department_code, level, name`)).rows;
      return { departments, areas, roles };
    });
  });
}
