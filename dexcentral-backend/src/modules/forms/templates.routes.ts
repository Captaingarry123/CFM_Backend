/**
 * Form templates: the client's catalogue of forms, per department.
 *
 * Every signed-in user can read the catalogue (startable=true narrows it to the
 * forms their role may fill). Changing it is limited to the DPA, the QHSE
 * manager and client admins (see access.ts), and each change of content makes
 * a new version with a reason, because SMS forms are controlled documents.
 */
import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { parse, reason, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';
import { requireTemplateOwner } from './access.js';
import { fieldsSchema, type FieldDef } from './fields.js';
import { STARTER_LIBRARY } from './starter-library.js';

const roleList = z.array(z.string().trim().min(2).max(60)).max(20);

const contentSchema = z.object({
  fields: fieldsSchema,
  filledBy: roleList.min(1),
  reviewChain: roleList.default([]),
});

const createSchema = contentSchema.extend({
  side: z.enum(['vessel', 'office']),
  departmentCode: z.string().regex(/^[A-Z]{3}$/),
  category: z.string().trim().min(2).max(60),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,4}$/, 'Form code must be 2 to 4 letters or digits'),
  title: z.string().trim().min(3).max(200),
  basis: z.enum(['format', 'required', 'sms']),
  legalReference: z.string().trim().max(200).optional(),
});
export type TemplateInput = z.infer<typeof createSchema>;

const COLUMNS = `t.id, t.department_code, t.side, t.category, t.code, t.title, t.basis, t.legal_reference, t.starter_key,
  t.status, t.updated_at, v.id as version_id, v.version, v.fields, v.filled_by, v.review_chain, v.approved_at, v.change_reason`;
const LATEST = `join lateral (select * from form_template_versions x where x.template_id = t.id order by x.version desc limit 1) v on true`;

export function toTemplate(r: Record<string, any>) {
  return {
    id: r.id, departmentCode: r.department_code, side: r.side, category: r.category, code: r.code, title: r.title,
    basis: r.basis, legalReference: r.legal_reference, starterKey: r.starter_key, status: r.status,
    updatedAt: r.updated_at?.toISOString() ?? null,
    version: {
      id: r.version_id, number: r.version, fields: r.fields as FieldDef[], filledBy: r.filled_by as string[],
      reviewChain: r.review_chain as string[], approvedAt: r.approved_at?.toISOString() ?? null, changeReason: r.change_reason,
    },
  };
}

async function loadTemplate(tx: Tx, id: string) {
  const { rows } = await tx.query(`select ${COLUMNS} from form_templates t ${LATEST} where t.id = $1`, [id]);
  if (!rows[0]) throw notFound('Form not found');
  return toTemplate(rows[0]);
}

/** Role keys must exist, and must be shipboard ranks for vessel forms and shore roles for office forms. */
async function checkRoles(tx: Tx, side: 'vessel' | 'office', filledBy: string[], reviewChain: string[]) {
  const all = [...new Set([...filledBy, ...reviewChain])];
  const { rows } = await tx.query<{ key: string; department_code: string }>(
    'select key, department_code from roles where key = any($1)', [all],
  );
  const known = new Map(rows.map((r) => [r.key, r.department_code]));
  const unknown = all.filter((k) => !known.has(k));
  if (unknown.length) throw badRequest(`Unknown role: ${unknown.join(', ')}`);
  const wrong = filledBy.filter((k) => (known.get(k) === 'VSL') !== (side === 'vessel'));
  if (wrong.length) {
    throw badRequest(side === 'vessel'
      ? `Vessel forms are filled on board; these roles are not shipboard ranks: ${wrong.join(', ')}`
      : `Office forms are filled ashore; these roles are shipboard ranks: ${wrong.join(', ')}`);
  }
}

const INSTALLED = 'Installed from the DexCentral starter library';
const UPDATED = 'Updated from the DexCentral starter library';

/**
 * Starter forms in the catalogue that DexCentral has improved since, by starter key.
 * Only forms the company never changed itself: its own wording is part of its SMS.
 */
async function outdated(tx: Tx): Promise<Map<string, { id: string }>> {
  const { rows } = await tx.query(
    `select t.id, t.starter_key, v.fields, v.filled_by, v.review_chain
       from form_templates t ${LATEST}
      where t.starter_key is not null and t.status = 'active'
        and not exists (select 1 from form_template_versions o where o.template_id = t.id and o.change_reason <> all($1))`, [[INSTALLED, UPDATED]],
  );
  const old = new Map(rows.map((r) => [r.starter_key as string, r]));
  return new Map(STARTER_LIBRARY.flatMap((s) => {
    const r = old.get(s.key);
    const { fields, filledBy, reviewChain } = parse(contentSchema, { fields: s.fields, filledBy: s.filledBy, reviewChain: s.reviewChain });
    if (!r || isDeepStrictEqual([r.fields, r.filled_by, r.review_chain], [JSON.parse(JSON.stringify(fields)), filledBy, reviewChain])) return [];
    return [[s.key, { id: r.id as string }] as const];
  }));
}

/** A new version of the form's content. Records already filled keep their own version. */
async function addVersion(tx: Tx, who: RequestIdentity, id: string, content: Pick<TemplateInput, 'fields' | 'filledBy' | 'reviewChain'>, reason: string) {
  const before = await loadTemplate(tx, id);
  await checkRoles(tx, before.side, content.filledBy, content.reviewChain);
  await tx.query(
    `insert into form_template_versions (client_id, template_id, version, fields, filled_by, review_chain, change_reason, approved_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [who.clientId, id, before.version.number + 1, JSON.stringify(content.fields), content.filledBy, content.reviewChain, reason, who.userId],
  );
  await tx.query('update form_templates set updated_at = now(), updated_by = $2 where id = $1', [id, who.userId]);
  const after = await loadTemplate(tx, id);
  await recordAudit(tx, who, { entityType: 'form_template', entityId: id, entityRef: after.code, action: 'new_version', reason, before: before.version, after: after.version });
  return after;
}

export async function createTemplate(tx: Tx, who: RequestIdentity, input: TemplateInput, starterKey: string | null = null) {
  if ((input.side === 'vessel') !== (input.departmentCode === 'VSL')) {
    throw badRequest('Vessel forms belong to department VSL; office forms to a shore department');
  }
  await checkRoles(tx, input.side, input.filledBy, input.reviewChain);
  const { rows } = await tx.query<{ id: string }>(
    `insert into form_templates (client_id, department_code, side, category, code, title, basis, legal_reference,
       starter_key, created_by, updated_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) returning id`,
    [who.clientId, input.departmentCode, input.side, input.category, input.code, input.title, input.basis,
      input.legalReference ?? null, starterKey, who.userId],
  );
  const id = rows[0]!.id;
  await tx.query(
    `insert into form_template_versions (client_id, template_id, version, fields, filled_by, review_chain, change_reason, approved_by)
     values ($1, $2, 1, $3, $4, $5, $6, $7)`,
    [who.clientId, id, JSON.stringify(input.fields), input.filledBy, input.reviewChain,
      starterKey ? INSTALLED : 'First version', who.userId],
  );
  const created = await loadTemplate(tx, id);
  await recordAudit(tx, who, { entityType: 'form_template', entityId: id, entityRef: input.code, action: 'create', after: created });
  return created;
}

export function registerFormTemplateRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/v2/forms/templates', async (req) => {
    const who = req.identity();
    const q = parse(z.object({
      side: z.enum(['vessel', 'office']).optional(),
      departmentCode: z.string().regex(/^[A-Z]{3}$/).optional(),
      category: z.string().trim().max(60).optional(),
      status: z.enum(['active', 'retired', 'all']).default('active'),
      startable: z.enum(['true', 'false']).optional(),
      search: z.string().trim().max(100).optional(),
    }), req.query);
    return withContext(db, who, async (tx) => {
      const where: string[] = [];
      const params: unknown[] = [];
      const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
      if (q.status !== 'all') add('t.status = ?', q.status);
      if (q.side) add('t.side = ?', q.side);
      if (q.departmentCode) add('t.department_code = ?', q.departmentCode);
      if (q.category) add('t.category = ?', q.category);
      if (q.search) add('(t.title ilike ? or t.code ilike ?)', `%${q.search}%`);
      if (q.startable === 'true') add('? = any(v.filled_by)', who.roleKey);
      const whereSql = where.length ? `where ${where.join(' and ')}` : '';
      const { rows } = await tx.query(
        `select ${COLUMNS} from form_templates t ${LATEST} ${whereSql} order by t.department_code, t.category, t.title`, params,
      );
      return { items: rows.map(toTemplate) };
    });
  });

  app.get('/api/v2/forms/templates/:id', async (req) => {
    const who = req.identity();
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withContext(db, who, (tx) => loadTemplate(tx, id));
  });

  app.get('/api/v2/forms/templates/:id/versions', async (req) => {
    const who = req.identity();
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withContext(db, who, async (tx) => {
      await loadTemplate(tx, id);
      const { rows } = await tx.query(
        `select v.id, v.version, v.change_reason, v.approved_at, u.full_name as approved_by_name
           from form_template_versions v left join users u on u.id = v.approved_by
          where v.template_id = $1 order by v.version desc`, [id],
      );
      return {
        items: rows.map((r) => ({
          id: r.id, number: r.version, changeReason: r.change_reason, approvedAt: r.approved_at.toISOString(), approvedByName: r.approved_by_name,
        })),
      };
    });
  });

  app.post('/api/v2/forms/templates', async (req, reply) => {
    const who = req.identity();
    requireTemplateOwner(who);
    const body = parse(createSchema, req.body);
    const created = await withContext(db, who, (tx) => createTemplate(tx, who, body));
    reply.code(201);
    return created;
  });

  app.post('/api/v2/forms/templates/:id/versions', async (req, reply) => {
    const who = req.identity();
    requireTemplateOwner(who);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(contentSchema.extend({ reason }), req.body);
    const result = await withContext(db, who, (tx) => addVersion(tx, who, id, body, body.reason));
    reply.code(201);
    return result;
  });

  /** Title, category or legal reference, or retiring a form so nobody can start it. Needs a reason. */
  app.patch('/api/v2/forms/templates/:id', async (req) => {
    const who = req.identity();
    requireTemplateOwner(who);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({
      title: z.string().trim().min(3).max(200).optional(),
      category: z.string().trim().min(2).max(60).optional(),
      legalReference: z.string().trim().max(200).nullable().optional(),
      status: z.enum(['active', 'retired']).optional(),
      reason,
    }), req.body);
    return withContext(db, who, async (tx) => {
      const before = await loadTemplate(tx, id);
      await tx.query(
        `update form_templates set title = coalesce($2, title), category = coalesce($3, category),
           legal_reference = case when $4::boolean then $5 else legal_reference end,
           status = coalesce($6, status), updated_at = now(), updated_by = $7 where id = $1`,
        [id, body.title ?? null, body.category ?? null, body.legalReference !== undefined, body.legalReference ?? null, body.status ?? null, who.userId],
      );
      const after = await loadTemplate(tx, id);
      await recordAudit(tx, who, { entityType: 'form_template', entityId: id, entityRef: after.code, action: 'update', reason: body.reason, before, after });
      return after;
    });
  });

  /** The built-in starter library, with whether each form is already in this client's catalogue. */
  app.get('/api/v2/forms/starter-library', async (req) => {
    const who = req.identity();
    return withContext(db, who, async (tx) => {
      const { rows } = await tx.query<{ starter_key: string }>('select starter_key from form_templates where starter_key is not null');
      const installed = new Set(rows.map((r) => r.starter_key));
      const improved = await outdated(tx);
      return {
        items: STARTER_LIBRARY.map((s) => ({
          key: s.key, side: s.side, departmentCode: s.departmentCode, category: s.category, code: s.code, title: s.title,
          basis: s.basis, legalReference: s.legalReference ?? null, installed: installed.has(s.key), update: improved.has(s.key),
        })),
      };
    });
  });

  /** Adds starter forms to the client's catalogue (all, or the keys given). Forms already added
   *  are skipped, or get a new version when DexCentral improved them and the company did not change them. */
  app.post('/api/v2/forms/starter-library/install', async (req) => {
    const who = req.identity();
    requireTemplateOwner(who);
    const body = parse(z.object({ keys: z.array(z.string()).max(200).optional() }), req.body ?? {});
    const wanted = body.keys ? STARTER_LIBRARY.filter((s) => body.keys!.includes(s.key)) : STARTER_LIBRARY;
    if (body.keys && wanted.length !== body.keys.length) throw badRequest('Unknown starter form key');
    return withContext(db, who, async (tx) => {
      const { rows } = await tx.query<{ starter_key: string }>('select starter_key from form_templates where starter_key is not null');
      const have = new Set(rows.map((r) => r.starter_key));
      const improved = await outdated(tx);
      const installed: string[] = [];
      const updated: string[] = [];
      for (const s of wanted) {
        const old = improved.get(s.key);
        if (old) {
          await addVersion(tx, who, old.id, parse(contentSchema, { fields: s.fields, filledBy: s.filledBy, reviewChain: s.reviewChain }), UPDATED);
          updated.push(s.key);
        }
        if (have.has(s.key)) continue;
        const { key, ...input } = s;
        await createTemplate(tx, who, parse(createSchema, input), key);
        installed.push(key);
      }
      return { installed, updated, skipped: wanted.length - installed.length - updated.length };
    });
  });
}
