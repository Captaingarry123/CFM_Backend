/**
 * The company's supplier list.
 *
 *   GET   /api/v2/suppliers            ?search=&status=&page=   shore staff
 *   POST  /api/v2/suppliers            Purchasing, and positions that may ask for spending
 *   PATCH /api/v2/suppliers/:id        Purchasing, with a reason
 *   POST  /api/v2/suppliers/:id/merge  Purchasing: { intoId, reason }, this entry is a double of another
 *   POST  /api/v2/suppliers/:id/screen Purchasing and Risk & Compliance: ask for a new screening
 *
 * WHY a manager who asks for spending may add a supplier: a repair abroad cannot wait
 * for Purchasing. The entry is "not screened yet" until Risk & Compliance has checked
 * it, and adding starts that check. So does a new name, country or registration
 * number, because then it can be another company.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, forbidden, HttpError, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { pageQuery, parse, reason, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';
import { MANAGEMENT_WORKFLOWS } from '../management/workflows.js';
import { raiseRecord } from '../workflow/workflow.routes.js';
import { countryName, isLike, nameKey } from './names.js';
import { COLUMNS, isBlocked, openScreening, statusText, type Supplier } from './suppliers.js';

const KEEPERS = ['purchasing-manager', 'vendor-manager'];
const keeps = (who: RequestIdentity) => KEEPERS.includes(who.roleKey);
const mayAdd = (who: RequestIdentity) => keeps(who) || MANAGEMENT_WORKFLOWS.MAR!.raisers!.includes(who.roleKey);
const onShore = (who: RequestIdentity) => !['VSL', 'EXT'].includes(who.departmentCode);

const optional = (max: number) => z.string().trim().max(max).transform((s) => s || null).nullable();
const fields = {
  name: z.string().trim().min(2).max(200).refine((s) => nameKey(s).length >= 2, 'Write the name of the company'),
  country: z.string().trim().toUpperCase().refine((c) => countryName(c) !== null, 'Choose a country'),
  supplies: optional(200),
  registrationNo: optional(60),
  contactName: optional(200),
  email: z.union([z.literal(''), z.string().trim().email().max(254)]).transform((s) => s || null).nullable(),
  phone: optional(40),
};
const createSchema = z.object(fields).partial().required({ name: true, country: true }).extend({ confirmedNew: z.boolean().default(false) }).strict();
const editSchema = z.object(fields).partial().extend({ reason, confirmedNew: z.boolean().default(false) }).strict();
const listSchema = pageQuery.extend({ status: z.enum(['new', 'clear', 'suspended', 'blacklisted', 'overdue']).optional() });

const COLUMN: Record<string, string> = {
  name: 'name', country: 'country', supplies: 'supplies', registrationNo: 'registration_no', contactName: 'contact_name', email: 'email', phone: 'phone',
};
/** Another value here can mean another company. */
const IDENTITY = ['name', 'country', 'registrationNo'];

const toSupplier = (s: Supplier) => ({
  id: s.id, name: s.name, country: s.country, countryName: countryName(s.country), supplies: s.supplies, registrationNo: s.registration_no,
  contactName: s.contact_name, email: s.email, phone: s.phone, status: s.status, statusText: statusText(s), usable: !isBlocked(s), nextScreening: s.next_screening,
});
/** An entry with its running check, as every route answers. */
const withScreening = async (tx: Tx, id: string) => ({ ...toSupplier(await load(tx, id)), screening: (await openScreening(tx, id))?.ref ?? null });
const snapshot = (s: Supplier) => {
  const { id: _id, usable: _usable, statusText: _text, countryName: _country, ...rest } = toSupplier(s);
  return rest;
};

async function load(tx: Tx, id: string): Promise<Supplier> {
  const { rows } = await tx.query<Supplier>(`select ${COLUMNS} from suppliers s where s.id = $1 for update`, [id]);
  if (!rows[0]) throw notFound('Supplier not found');
  if (rows[0].merged_into) throw new HttpError(409, 'This entry was merged into another one', 'conflict');
  return rows[0];
}

/** Two entries for one company is what the list is there to prevent, so a like name is always asked about. */
async function checkNotDouble(tx: Tx, name: string, country: string, confirmedNew: boolean, exceptId?: string) {
  const key = nameKey(name);
  const { rows } = await tx.query<Supplier>(`select ${COLUMNS} from suppliers s where s.merged_into is null and s.id is distinct from $1::uuid order by s.name`, [exceptId ?? null]);
  const same = rows.find((s) => s.name_key === key && s.country === country);
  if (same) throw new HttpError(409, `${same.name} is already on the list`, 'supplier_exists', { matches: [toSupplier(same)] });
  const like = rows.filter((s) => isLike(s.name_key, key)).slice(0, 8);
  if (like.length && !confirmedNew) {
    throw new HttpError(409, 'A supplier with a similar name is already on the list', 'supplier_similar', { matches: like.map(toSupplier) });
  }
}

const screen = (tx: Tx, who: RequestIdentity, s: Supplier, trigger: 'new-party' | 'ownership-change' | 'annual-rescreen') =>
  raiseRecord(tx, who, { workflow: 'SCR', title: `Screen supplier: ${s.name}`, data: { partyType: 'vendor', partyName: s.name, partyRef: s.id, trigger } });

export function registerSupplierRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/v2/suppliers', async (req) => {
    const who = req.identity();
    if (!onShore(who)) throw forbidden();
    const q = parse(listSchema, req.query);
    return withContext(db, who, async (tx) => {
      const key = nameKey(q.search ?? '');
      const where = `where s.merged_into is null
        and ($1 = '' or strpos(s.name_key, $1) > 0 or strpos(lower(s.name), lower($2)) > 0 or strpos(lower(coalesce(s.supplies, '')), lower($2)) > 0)
        and ($3::text is null or case $3 when 'overdue' then s.status = 'clear' and s.next_screening < current_date else s.status = $3 end)`;
      const params = [key, q.search ?? '', q.status ?? null];
      const total = await tx.query(`select count(*)::int as n from suppliers s ${where}`, params);
      const { rows } = await tx.query<Supplier & { screening: string | null }>(
        `select ${COLUMNS}, (select w.ref from workflow_records w where w.workflow = 'SCR' and w.status = 'open' and w.data->>'partyRef' = s.id::text limit 1) as screening
           from suppliers s ${where} order by lower(s.name), s.country limit $4 offset $5`, [...params, q.pageSize, (q.page - 1) * q.pageSize]);
      return {
        items: rows.map((s) => ({ ...toSupplier(s), screening: s.screening })), total: total.rows[0].n, page: q.page, pageSize: q.pageSize,
        may: { add: mayAdd(who), edit: keeps(who), screen: keeps(who) || who.departmentCode === 'RSK' },
      };
    });
  });

  app.post('/api/v2/suppliers', async (req, reply) => {
    const who = req.identity();
    if (!mayAdd(who)) throw forbidden('Your position cannot add suppliers');
    const { confirmedNew, ...b } = parse(createSchema, req.body);
    const supplier = await withContext(db, who, async (tx) => {
      await checkNotDouble(tx, b.name, b.country, confirmedNew);
      const { rows } = await tx.query(
        `insert into suppliers (client_id, name, name_key, country, supplies, registration_no, contact_name, email, phone, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) returning id`,
        [who.clientId, b.name, nameKey(b.name), b.country, b.supplies ?? null, b.registrationNo ?? null, b.contactName ?? null, b.email ?? null, b.phone ?? null, who.userId]);
      const s = await load(tx, rows[0].id);
      await recordAudit(tx, who, { entityType: 'supplier', entityId: s.id, entityRef: s.name, action: 'add', after: snapshot(s) });
      await screen(tx, who, s, 'new-party');
      return withScreening(tx, s.id);
    });
    reply.code(201);
    return supplier;
  });

  app.patch('/api/v2/suppliers/:id', async (req) => {
    const who = req.identity();
    if (!keeps(who)) throw forbidden('Only Purchasing changes the supplier list');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const { reason: why, confirmedNew, ...b } = parse(editSchema, req.body);
    return withContext(db, who, async (tx) => {
      const before = await load(tx, id);
      const old = toSupplier(before) as Record<string, unknown>;
      const changed = Object.entries(b).filter(([k, v]) => v !== undefined && v !== old[k]);
      if (!changed.length) throw badRequest('Nothing was changed');
      const isOther = changed.some(([k]) => IDENTITY.includes(k));
      if (isOther && isBlocked(before)) throw badRequest(`${before.name} is ${before.status}, so its name, country and registration number stay as they are`);
      const running = isOther ? await openScreening(tx, id) : null;
      if (running && running.step !== 'screen') throw new HttpError(409, `Risk & Compliance is deciding on this supplier now: ${running.ref}`, 'conflict');
      if (b.name || b.country) await checkNotDouble(tx, b.name ?? before.name, b.country ?? before.country, confirmedNew, id);
      const sets = changed.map(([k], i) => `${COLUMN[k]} = $${i + 3}`);
      await tx.query(`update suppliers set ${sets.join(', ')}, updated_by = $2, updated_at = now() where id = $1`, [id, who.userId, ...changed.map(([, v]) => v)]);
      await tx.query('update suppliers set name_key = $2, status = case when $3 then \'new\' else status end, next_screening = case when $3 then null else next_screening end where id = $1',
        [id, nameKey(b.name ?? before.name), isOther]);
      const after = await load(tx, id);
      await recordAudit(tx, who, { entityType: 'supplier', entityId: id, entityRef: after.name, action: 'change', reason: why, before: snapshot(before), after: snapshot(after) });
      if (isOther) {
        // The running check was about the old name.
        if (running) await stopScreening(tx, who, running.id, `The supplier is now ${after.name}, ${countryName(after.country)}`);
        await screen(tx, who, after, 'ownership-change');
      }
      return withScreening(tx, id);
    });
  });

  app.post('/api/v2/suppliers/:id/merge', async (req) => {
    const who = req.identity();
    if (!keeps(who)) throw forbidden('Only Purchasing changes the supplier list');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const b = parse(z.object({ intoId: uuid, reason }).strict(), req.body);
    if (b.intoId === id) throw badRequest('Choose the other entry');
    return withContext(db, who, async (tx) => {
      const double = await load(tx, id);
      const stays = await load(tx, b.intoId);
      // Otherwise a decision of Risk & Compliance would disappear behind a clean name.
      if (isBlocked(double)) throw badRequest(`${double.name} is ${double.status}. Keep that entry and merge the other one into it`);
      const running = await openScreening(tx, id);
      if (running && running.step !== 'screen') throw new HttpError(409, `Risk & Compliance is deciding on this supplier now: ${running.ref}`, 'conflict');
      if (running) await stopScreening(tx, who, running.id, `Double entry of ${stays.name}`);
      await tx.query('update suppliers set merged_into = $2, updated_by = $3, updated_at = now() where id = $1 or merged_into = $1', [id, b.intoId, who.userId]);
      await recordAudit(tx, who, { entityType: 'supplier', entityId: id, entityRef: double.name, action: 'merge', reason: b.reason, before: { mergedInto: null }, after: { mergedInto: stays.name } });
      await recordAudit(tx, who, { entityType: 'supplier', entityId: stays.id, entityRef: stays.name, action: 'merge', reason: `${double.name} was a double entry: ${b.reason}` });
      return withScreening(tx, stays.id);
    });
  });

  app.post('/api/v2/suppliers/:id/screen', async (req, reply) => {
    const who = req.identity();
    if (!keeps(who) && who.departmentCode !== 'RSK') throw forbidden();
    const { id } = parse(z.object({ id: uuid }), req.params);
    const supplier = await withContext(db, who, async (tx) => {
      await screen(tx, who, await load(tx, id), 'annual-rescreen');
      return withScreening(tx, id);
    });
    reply.code(201);
    return supplier;
  });
}

/** Ends a check that has not been looked at yet, with the reason in its history. */
async function stopScreening(tx: Tx, who: RequestIdentity, recordId: string, note: string) {
  await tx.query(`update workflow_records set status = 'cancelled', outcome = 'cancelled', owner_role = null, owner_user_id = null, due_at = null, updated_at = now() where id = $1`, [recordId]);
  await tx.query(
    `insert into workflow_events (client_id, record_id, from_step, to_step, action, by_user, by_role, note) values ($1, $2, 'screen', 'cancelled', 'cancel', $3, $4, $5)`,
    [who.clientId, recordId, who.userId, who.roleKey, note]);
  await recordAudit(tx, who, { entityType: 'workflow_record', entityId: recordId, action: 'cancel', reason: note, before: { status: 'open' }, after: { status: 'cancelled' } });
}
