/**
 * GET /api/v2/audit?entityType=vessel&entityId=... : one endpoint for every History panel.
 * Read-only: there is no route that changes or deletes audit entries, and the database
 * would refuse anyway.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db } from '../../db/pool.js';
import { forbidden, notFound } from '../../shared/errors.js';
import { visibleVesselIds } from '../../shared/permissions.js';
import { parse } from '../../shared/validation.js';
import { listAudit } from './audit.service.js';
import { assertContractAuditVisible } from '../contracts/contracts.routes.js';
import { assertWorkflowAuditVisible } from '../workflow/workflow.routes.js';
import { assertFormAuditVisible } from '../forms/access.js';
import { assertMaintenanceAuditVisible, MAINTENANCE_ENTITIES } from '../maintenance/access.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const query = z.object({ entityType: z.string().regex(/^[a-z_]{2,40}$/), entityId: z.string().min(1).max(100) });

export function registerAuditRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/v2/audit', async (req) => {
    const who = req.identity();
    const q = parse(query, req.query);
    return withContext(db, who, async (tx) => {
      // Who may read whose history. Each new module adds its entity types here.
      if (q.entityType === 'vessel') {
        if (!UUID.test(q.entityId)) throw notFound();
        const exists = await tx.query('select 1 from vessels where id = $1', [q.entityId]); // RLS: own client only
        const visible = await visibleVesselIds(tx, who);
        if (!exists.rowCount || (visible && !visible.includes(q.entityId))) throw notFound();
      } else if (q.entityType === 'user' || q.entityType === 'vessel_assignment' || q.entityType === 'team') {
        if (!who.isClientAdmin && !(q.entityType === 'user' && q.entityId === who.userId)) throw forbidden();
      } else if (q.entityType === 'contract') {
        await assertContractAuditVisible(tx, who, q.entityId);
      } else if (q.entityType === 'crew_member') {
        if (who.departmentCode !== 'CRW' && !who.isClientAdmin && !who.readsAllDepartments) throw forbidden();
      } else if (q.entityType === 'workflow_record') {
        await assertWorkflowAuditVisible(tx, who, q.entityId);
      } else if (q.entityType === 'risk' || q.entityType === 'indicator' || q.entityType === 'risk_register') {
        if (!who.isClientAdmin && !who.readsAllDepartments && who.roleKey !== 'md-director') throw forbidden();
      } else if (q.entityType === 'supplier') {
        if (who.departmentCode !== 'PUR' && !who.isClientAdmin && !who.readsAllDepartments && who.roleKey !== 'md-director') throw forbidden();
      } else if (q.entityType === 'approval_rule') {
        if (!who.isClientAdmin && !who.readsAllDepartments) throw forbidden();
      } else if (q.entityType === 'form_record' || q.entityType === 'form_template') {
        await assertFormAuditVisible(tx, who, q.entityType, q.entityId);
      } else if (MAINTENANCE_ENTITIES[q.entityType]) {
        await assertMaintenanceAuditVisible(tx, who, q.entityType, q.entityId);
      } else {
        throw forbidden('History for this kind of record is not available');
      }
      return { items: await listAudit(tx, q.entityType, q.entityId) };
    });
  });
}
