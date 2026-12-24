/**
 * Risk register and key risk indicators (Risk & Compliance).
 *
 *   GET  /api/v2/risk/risks                     the register
 *   GET  /api/v2/risk/indicators                the indicators with their limits (no values yet)
 *   POST /api/v2/risk/register/load-starter     R1, once: load the starter register (starter-register.ts)
 *   POST /api/v2/risk/risks                     R1: add a risk
 *   PUT  /api/v2/risk/risks/:code               R1: edit a risk, approve a proposed one, retire one
 *   POST /api/v2/risk/indicators                R1: add an indicator
 *   PUT  /api/v2/risk/indicators/:code          R1: rename, approve or retire an indicator
 *
 * Indicator limits (amber, red) are never edited here: they change only when a
 * limit-change workflow (KCH) is approved, see applyApprovedLimitChange().
 * Who reads: Risk & Compliance, client administrators, and the MD / Director.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { parse } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';
import { R1 } from '../workflow/definitions.js';
import { STARTER } from './starter-register.js';

const reason = z.string().trim().min(5, 'Please give a reason (at least 5 characters)').max(1000);
const score = z.number().int().min(1).max(5);

function canRead(who: RequestIdentity) {
  return who.readsAllDepartments || who.isClientAdmin || who.roleKey === 'md-director';
}
function requireR1(who: RequestIdentity) {
  if (who.roleKey !== R1) throw forbidden('Only the Risk & Compliance Manager can change the register');
}

const RISK_SELECT = `select code, title, category, cause, consequence, owner_role as "ownerRole", ro.name as "ownerRoleName",
    inherent_likelihood, inherent_impact, controls, residual_likelihood, residual_impact, status, review_due, risks.updated_at
  from risks left join roles ro on ro.key = risks.owner_role`;

function toRisk(r: Record<string, any>) {
  return {
    code: r.code, title: r.title, category: r.category, cause: r.cause, consequence: r.consequence,
    ownerRole: r.ownerRole, ownerRoleName: r.ownerRoleName,
    inherent: { likelihood: r.inherent_likelihood, impact: r.inherent_impact, score: r.inherent_likelihood * r.inherent_impact },
    controls: r.controls,
    residual: { likelihood: r.residual_likelihood, impact: r.residual_impact, score: r.residual_likelihood * r.residual_impact },
    status: r.status, reviewDue: r.review_due ? r.review_due.toISOString().slice(0, 10) : null, updatedAt: r.updated_at.toISOString(),
  };
}

const IND_SELECT = `select code, risk_code as "riskCode", name, source, unit, amber, red, worse_when as "worseWhen", status, updated_at as "updatedAt" from indicators`;
const toIndicator = (r: Record<string, any>) => ({
  ...r, amber: r.amber === null ? null : Number(r.amber), red: Number(r.red), value: null, updatedAt: r.updatedAt.toISOString(),
});

async function assertRole(tx: Tx, role: string | null | undefined) {
  if (!role) return;
  const r = await tx.query('select 1 from roles where key = $1', [role]);
  if (!r.rowCount) throw badRequest(`Unknown role: ${role}`);
}

/** Used by the workflow engine: a risk or indicator code named in a form must exist. */
export async function assertRegisterCodes(tx: Tx, data: Record<string, any>): Promise<void> {
  if (data.riskId) {
    const r = await tx.query(`select 1 from risks where code = $1 and status <> 'retired'`, [data.riskId]);
    if (!r.rowCount) throw badRequest(`Risk ${data.riskId} is not in the register`);
  }
  if (data.indicatorId) {
    const r = await tx.query(`select 1 from indicators where code = $1 and status <> 'retired'`, [data.indicatorId]);
    if (!r.rowCount) throw badRequest(`Indicator ${data.indicatorId} is not in the register`);
  }
}

/** Called by the workflow engine when R1 approves a limit change (KCH). Approval is also sign-off. */
export async function applyApprovedLimitChange(tx: Tx, who: RequestIdentity, data: Record<string, any>, recordRef: string) {
  const before = await tx.query('select amber, red, status from indicators where code = $1 for update', [data.indicatorId]);
  if (!before.rows[0]) throw badRequest(`Indicator ${data.indicatorId} is not in the register`);
  await tx.query(
    `update indicators set amber = $2, red = $3, status = 'approved', updated_at = now(), updated_by = $4 where code = $1`,
    [data.indicatorId, data.amber, data.red, who.userId]);
  await recordAudit(tx, who, {
    entityType: 'indicator', entityId: data.indicatorId, action: 'limits-approved', reason: `${recordRef}: ${data.rationale}`,
    before: before.rows[0], after: { amber: data.amber, red: data.red, status: 'approved' },
  });
}

const riskFields = z.object({
  title: z.string().trim().min(3).max(300),
  category: z.string().trim().min(2).max(60),
  cause: z.string().trim().max(2000).default(''),
  consequence: z.string().trim().max(2000).default(''),
  ownerRole: z.string().min(2).max(60).nullable().default(null),
  inherent: z.object({ likelihood: score, impact: score }),
  controls: z.string().trim().max(4000).default(''),
  residual: z.object({ likelihood: score, impact: score }),
  reviewDue: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
}).strict();

export function registerRiskRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/v2/risk/risks', async (req) => {
    const who = req.identity();
    if (!canRead(who)) throw forbidden();
    return withContext(db, who, async (tx) => ({ items: (await tx.query(`${RISK_SELECT} order by code`)).rows.map(toRisk) }));
  });

  app.get('/api/v2/risk/indicators', async (req) => {
    const who = req.identity();
    if (!canRead(who)) throw forbidden();
    return withContext(db, who, async (tx) => ({ items: (await tx.query(`${IND_SELECT} order by code`)).rows.map(toIndicator) }));
  });

  app.post('/api/v2/risk/register/load-starter', async (req, reply) => {
    const who = req.identity();
    requireR1(who);
    const result = await withContext(db, who, async (tx) => {
      const existing = await tx.query('select 1 from risks limit 1');
      if (existing.rowCount) throw conflict('The register already has risks; the starter register can only be loaded into an empty one');
      for (const r of STARTER.risks) {
        await tx.query(
          `insert into risks (client_id, code, title, category, cause, consequence, owner_role, inherent_likelihood, inherent_impact,
                              controls, residual_likelihood, residual_impact, status, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [who.clientId, r.code, r.title, r.category, r.cause, r.consequence, r.ownerRole, r.inherent[0], r.inherent[1],
            r.controls, r.residual[0], r.residual[1], r.status, who.userId]);
      }
      for (const i of STARTER.indicators) {
        await tx.query(
          `insert into indicators (client_id, code, risk_code, name, source, unit, amber, red, worse_when, status, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [who.clientId, i.code, i.riskCode, i.name, i.source, i.unit, i.amber, i.red, i.worseWhen, i.status, who.userId]);
      }
      await recordAudit(tx, who, { entityType: 'risk_register', entityId: 'starter', action: 'load-starter',
        after: { risks: STARTER.risks.length, indicators: STARTER.indicators.length } });
      return { risks: STARTER.risks.length, indicators: STARTER.indicators.length };
    });
    reply.code(201);
    return result;
  });

  app.post('/api/v2/risk/risks', async (req, reply) => {
    const who = req.identity();
    requireR1(who);
    const body = parse(riskFields.extend({ code: z.string().regex(/^R[0-9]{2,3}$/, 'Use R and a number, e.g. R19') }), req.body);
    const risk = await withContext(db, who, async (tx) => {
      await assertRole(tx, body.ownerRole);
      await tx.query(
        `insert into risks (client_id, code, title, category, cause, consequence, owner_role, inherent_likelihood, inherent_impact,
                            controls, residual_likelihood, residual_impact, review_due, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [who.clientId, body.code, body.title, body.category, body.cause, body.consequence, body.ownerRole,
          body.inherent.likelihood, body.inherent.impact, body.controls, body.residual.likelihood, body.residual.impact, body.reviewDue, who.userId]);
      const row = (await tx.query(`${RISK_SELECT} where code = $1`, [body.code])).rows[0];
      await recordAudit(tx, who, { entityType: 'risk', entityId: body.code, action: 'create', after: toRisk(row) });
      return toRisk(row);
    });
    reply.code(201);
    return risk;
  });

  app.put('/api/v2/risk/risks/:code', async (req) => {
    const who = req.identity();
    requireR1(who);
    const { code } = parse(z.object({ code: z.string().regex(/^R[0-9]{2,3}$/) }), req.params);
    const body = parse(riskFields.partial().extend({ status: z.enum(['approved', 'retired']).optional(), reason }).strict(), req.body);
    return withContext(db, who, async (tx) => {
      const before = (await tx.query(`${RISK_SELECT} where code = $1 for update of risks`, [code])).rows[0];
      if (!before) throw notFound('Risk not found');
      await assertRole(tx, body.ownerRole);
      const cols: Record<string, unknown> = {
        title: body.title, category: body.category, cause: body.cause, consequence: body.consequence, owner_role: body.ownerRole,
        inherent_likelihood: body.inherent?.likelihood, inherent_impact: body.inherent?.impact, controls: body.controls,
        residual_likelihood: body.residual?.likelihood, residual_impact: body.residual?.impact, review_due: body.reviewDue, status: body.status,
      };
      const set = Object.entries(cols).filter(([, v]) => v !== undefined);
      const params: unknown[] = [code, who.userId, ...set.map(([, v]) => v)];
      await tx.query(`update risks set ${set.map(([k], i) => `${k} = $${i + 3}`).concat('updated_at = now()', 'updated_by = $2').join(', ')} where code = $1`, params);
      const after = toRisk((await tx.query(`${RISK_SELECT} where code = $1`, [code])).rows[0]);
      await recordAudit(tx, who, { entityType: 'risk', entityId: code, action: 'update', reason: body.reason, before: toRisk(before), after });
      return after;
    });
  });

  app.post('/api/v2/risk/indicators', async (req, reply) => {
    const who = req.identity();
    requireR1(who);
    const body = parse(z.object({
      code: z.string().regex(/^K[0-9]{2,3}$/, 'Use K and a number, e.g. K45'),
      riskCode: z.string().regex(/^R[0-9]{2,3}$/),
      name: z.string().trim().min(3).max(300),
      source: z.string().trim().min(2).max(60),
      unit: z.string().trim().max(10).default(''),
      amber: z.number().nullable(),
      red: z.number(),
      worseWhen: z.enum(['higher', 'lower']),
    }).strict(), req.body);
    const ind = await withContext(db, who, async (tx) => {
      await tx.query(
        `insert into indicators (client_id, code, risk_code, name, source, unit, amber, red, worse_when, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [who.clientId, body.code, body.riskCode, body.name, body.source, body.unit, body.amber, body.red, body.worseWhen, who.userId]);
      const row = toIndicator((await tx.query(`${IND_SELECT} where code = $1`, [body.code])).rows[0]);
      await recordAudit(tx, who, { entityType: 'indicator', entityId: body.code, action: 'create', after: row });
      return row;
    });
    reply.code(201);
    return ind;
  });

  app.put('/api/v2/risk/indicators/:code', async (req) => {
    const who = req.identity();
    requireR1(who);
    const { code } = parse(z.object({ code: z.string().regex(/^K[0-9]{2,3}$/) }), req.params);
    const body = parse(z.object({
      name: z.string().trim().min(3).max(300).optional(),
      source: z.string().trim().min(2).max(60).optional(),
      status: z.enum(['approved', 'retired']).optional(),
      reason,
    }).strict(), req.body);
    return withContext(db, who, async (tx) => {
      const before = (await tx.query(`${IND_SELECT} where code = $1 for update`, [code])).rows[0];
      if (!before) throw notFound('Indicator not found');
      await tx.query(
        `update indicators set name = coalesce($2, name), source = coalesce($3, source), status = coalesce($4, status),
                updated_at = now(), updated_by = $5 where code = $1`,
        [code, body.name ?? null, body.source ?? null, body.status ?? null, who.userId]);
      const after = toIndicator((await tx.query(`${IND_SELECT} where code = $1`, [code])).rows[0]);
      await recordAudit(tx, who, { entityType: 'indicator', entityId: code, action: 'update', reason: body.reason, before: toIndicator(before), after });
      return after;
    });
  });
}
